/**
 * 双模式 API 抽象层（Tauri 桌面 / Web 浏览器 共用一套前端代码）。
 * - 桌面（Tauri）：走 invoke / listen，行为与改造前完全一致。
 * - Web：走 REST fetch / WebSocket（后端 axum 服务，端口 17999）。
 * 通过 `isTauri()` 在运行时自动切换，业务代码不感知传输层差异。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { logWarn } from "./logger";
import type {
  GitStatusPayload,
  GitDiffPayload,
  GitFileLogPayload,
  SqliteDbPayload,
} from "./types";

/** 是否运行在 Tauri 桌面环境（浏览器里没有 __TAURI_INTERNALS__）。 */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface PtyStatusPayload {
  status: string;
  exit_code: number | null;
}

/** Web 模式 PTY WebSocket 协议消息（与后端 server.rs 保持一致）。 */
export type PtyWsMessage =
  | { type: "output"; data: string }
  | { type: "status"; status: string; exit_code: number | null };

// ---------- Web 模式 REST 辅助 ----------

async function request<T>(path: string, method: "GET" | "POST", body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      if (j?.error) detail = String(j.error);
    } catch {
      /* ignore non-json error body */
    }
    // 带上 HTTP 状态码：调用方需要区分 409（尺寸控制权被拒）/404（会话没了）等语义
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}

// ---------- Web 模式 PTY WebSocket 订阅管理 ----------
// 每个 session 只维护一条 WS 连接，多个订阅者共享；最后一个退订时关闭。
// ⚠️ 自动重连（手机端关键）：锁屏 / 切后台 / frp 抖动都会断开 WS。此前只重试
// 10 次（约 35 秒）就永久放弃 —— 手机锁屏一分钟回来终端就"假死"，输出不再刷新，
// 只能整页刷新。现在改为：只要还有订阅者就无限重连（退避上限 8s），并在
// online / visibilitychange（页面重新可见）时立即唤醒，不等退避计时器。
// ⚠️ 重连不重复回放：服务端每次 WS 连接都会先推最近 64KB 输出快照；客户端 xterm
// 里已经有这些内容，重连再写一遍会整屏重复/乱码（锁屏恢复会频繁触发）。所以
// 只有首次连接（含页面刷新）带 replay=1 取快照，重连一律 replay=0。

interface PtyWsEntry {
  ws: WebSocket | null;
  subs: Set<(msg: PtyWsMessage) => void>;
  /** 立即重连（online / 页面重新可见时调用）。 */
  reconnect: () => void;
}
const wsBySession = new Map<string, PtyWsEntry>();

/** 页面恢复可见 / 网络恢复：把所有断开的连接立刻拉起来（不等退避计时器）。 */
function wakeAllConnections(): void {
  for (const entry of wsBySession.values()) entry.reconnect();
  sessionsWs?.reconnect();
}
let wakeListenersAttached = false;
function ensureWakeListeners(): void {
  if (wakeListenersAttached || typeof window === "undefined") return;
  wakeListenersAttached = true;
  window.addEventListener("online", wakeAllConnections);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") wakeAllConnections();
  });
}

function wsUrl(sessionId: string, replay: boolean): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws/pty/${sessionId}?replay=${replay ? 1 : 0}`;
}

function subscribePtyWeb(sessionId: string, cb: (msg: PtyWsMessage) => void): () => void {
  ensureWakeListeners();
  let entry = wsBySession.get(sessionId);
  if (!entry) {
    const subs = new Set<(msg: PtyWsMessage) => void>();
    let retryCount = 0;
    let everOpened = false;
    let closed = false;
    let retryTimer: number | null = null;
    const entryRef: PtyWsEntry = { ws: null, subs, reconnect: () => {} };
    wsBySession.set(sessionId, entryRef);

    const clearRetry = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const notifyExited = () => {
      for (const s of [...subs]) s({ type: "status", status: "exited", exit_code: null });
    };

    const cleanup = () => {
      closed = true;
      clearRetry();
      if (wsBySession.get(sessionId) === entryRef) wsBySession.delete(sessionId);
    };

    const scheduleConnect = (delay: number) => {
      if (closed || retryTimer !== null) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      // 已被全部退订清理 → 不再重连
      if (closed || wsBySession.get(sessionId) !== entryRef) return;
      const rs = entryRef.ws?.readyState;
      if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) return;
      const ws = new WebSocket(wsUrl(sessionId, !everOpened));
      entryRef.ws = ws;
      ws.onmessage = (ev) => {
        const raw = String(ev.data);
        // 会话确实不存在（pty 已关 / 宿主重启）：服务端发这行后关闭连接。
        // 无限重连不能用在"真没了"的会话上，否则永远重试 —— 直接标记退出。
        if (raw === "ERROR:session-not-found") {
          logWarn("[ws] PTY session not found, stop reconnecting", { sessionId });
          notifyExited();
          cleanup();
          return;
        }
        try {
          const msg = JSON.parse(raw) as PtyWsMessage;
          for (const s of [...subs]) s(msg);
        } catch {
          /* 忽略无法解析的消息 */
        }
      };
      ws.onopen = () => {
        everOpened = true;
        if (retryCount > 0) logWarn("[ws] PTY WS reconnected", { sessionId, retry: retryCount });
        retryCount = 0;
      };
      ws.onclose = () => {
        if (closed || wsBySession.get(sessionId) !== entryRef) return; // 已退订清理
        if (subs.size === 0) {
          cleanup();
          return;
        }
        retryCount++;
        const delay = Math.min(500 * retryCount, 8000);
        logWarn("[ws] PTY WS closed, will reconnect", { sessionId, retry: retryCount, delayMs: delay });
        scheduleConnect(delay);
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      };
    };

    entryRef.reconnect = () => {
      if (closed) return;
      const rs = entryRef.ws?.readyState;
      if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) return;
      clearRetry();
      retryCount = 0;
      connect();
    };

    connect();

    entry = entryRef;
  }
  entry.subs.add(cb);
  return () => {
    const e = wsBySession.get(sessionId);
    if (!e) return;
    e.subs.delete(cb);
    if (e.subs.size === 0) {
      try {
        e.ws?.close();
      } catch {
        /* ignore */
      }
      wsBySession.delete(sessionId);
    }
  };
}

// ---------- 终端：创建 / 写入 / resize / 关闭 / 状态 ----------

export interface TerminalCreateOptions {
  cwd?: string | null;
  envVars?: Record<string, string> | null;
  shell?: string | null;
  /** 是否底部终端面板会话（VS Code 风格 panel），两端同步时决定注入主栏还是底部面板 */
  panel?: boolean;
  /** 初始列数（可选）：PTY 一出生就用正确尺寸，避免创建后 resize 触发 ConPTY 重绘（光标跳第二行） */
  cols?: number;
  /** 初始行数（可选） */
  rows?: number;
  /**
   * 启动命令（如 "claude --resume <id>"）。只做「记录」，不会被执行 ——
   * 后端写进会话元数据，另一端就能知道「这个终端已经打开了哪条会话」，
   * 点侧边栏那条会话时直接切过去，而不是再开一个 PTY 跑 --resume（两个进程抢同一份
   * transcript 会互相打断）。
   */
  startupCmd?: string | null;
}

/** 记忆的上次终端尺寸：新建 PTY 时作为初始尺寸，让 PowerShell 提示符直接按正确宽度渲染 */
const LAST_TERM_SIZE_KEY = "cli-manager:last-term-size";
export function loadLastTermSize(): { cols: number; rows: number } {
  try {
    const raw = localStorage.getItem(LAST_TERM_SIZE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { cols: number; rows: number };
      if (parsed.cols >= 20 && parsed.cols <= 500 && parsed.rows >= 5 && parsed.rows <= 200) return parsed;
    }
  } catch {
    /* ignore */
  }
  return { cols: 80, rows: 24 };
}
export function saveLastTermSize(cols: number, rows: number) {
  try {
    localStorage.setItem(LAST_TERM_SIZE_KEY, JSON.stringify({ cols, rows }));
  } catch {
    /* ignore */
  }
}

export async function terminalCreate(opts: TerminalCreateOptions): Promise<string> {
  if (isTauri()) {
    return invoke<string>("pty_create", {
      cwd: opts.cwd ?? null,
      envVars: opts.envVars ?? null,
      shell: opts.shell ?? null,
      panel: opts.panel ?? false,
      cols: opts.cols ?? null,
      rows: opts.rows ?? null,
      startupCmd: opts.startupCmd ?? null,
    });
  }
  const data = await request<{ session_id: string }>("/api/terminal/create", "POST", {
    cwd: opts.cwd ?? null,
    env_vars: opts.envVars ?? null,
    shell: opts.shell ?? null,
    panel: opts.panel ?? false,
    cols: opts.cols ?? null,
    rows: opts.rows ?? null,
    startup_cmd: opts.startupCmd ?? null,
  });
  return data.session_id;
}

export async function terminalWrite(sessionId: string, data: string): Promise<void> {
  if (isTauri()) {
    await invoke("pty_write", { sessionId, data });
    return;
  }
  // Web 模式：优先走已建立的 WS 连接（单向推送，省掉每次击键 HTTP POST 的 RTT + TLS 握手，
  // 延迟从 ~2×RTT 降到 ~1×RTT）。首次击键时 WS 可能尚未建立/未 open，回退 HTTP POST 兜底。
  const entry = wsBySession.get(sessionId);
  if (entry && entry.ws && entry.ws.readyState === WebSocket.OPEN) {
    entry.ws.send(JSON.stringify({ type: "write", data }));
    return;
  }
  await request("/api/terminal/write", "POST", { session_id: sessionId, data });
}

export async function terminalResize(sessionId: string, cols: number, rows: number): Promise<void> {
  if (isTauri()) {
    await invoke("pty_resize", { sessionId, cols, rows });
    return;
  }
  await request("/api/terminal/resize", "POST", { session_id: sessionId, cols, rows });
}

/**
 * 接管终端尺寸控制权（把自己变成 owner）。
 * 只有对端创建的终端需要这个：接管后本端可以按自己屏幕改宽度，对端会同步成同一列数。
 */
export async function terminalTakeOver(sessionId: string): Promise<void> {
  if (isTauri()) {
    await invoke("pty_take_over", { sessionId });
    return;
  }
  await request("/api/terminal/take-over", "POST", { session_id: sessionId });
}

export async function terminalClose(sessionId: string): Promise<void> {
  if (isTauri()) {
    await invoke("pty_close", { sessionId });
    return;
  }
  await request("/api/terminal/close", "POST", { session_id: sessionId });
}

export async function terminalStatus(): Promise<Record<string, PtyStatusPayload>> {
  if (isTauri()) {
    return invoke<Record<string, PtyStatusPayload>>("pty_status");
  }
  return request<Record<string, PtyStatusPayload>>("/api/terminal/status", "GET");
}

/** 会话元数据（list 接口，用于 web 刷新后重新发现 exe 已开的活跃会话）。 */
export interface SessionMetaInfo {
  session_id: string;
  cwd: string | null;
  shell: string | null;
  env_vars: Record<string, string> | null;
  /** 底部终端面板会话标记（panel=true 应注入 panelSessions 而非主栏） */
  panel?: boolean;
  /** 启动命令（"claude --resume <id>"）：另一端据此把终端和会话对应起来（不重复开 PTY） */
  startup_cmd?: string | null;
  /** 当前 PTY 尺寸 [cols, rows]：另一端据此"照抄"列数，而不是按自己屏幕去改宽度 */
  size?: [number, number] | null;
  /** 创建者 "desktop" | "web"：只有创建者有权改这个终端的尺寸 */
  owner?: string | null;
}

/** 列出所有活跃会话元数据。 */
export async function terminalListSessions(): Promise<SessionMetaInfo[]> {
  if (isTauri()) {
    return invoke<SessionMetaInfo[]>("pty_list_sessions");
  }
  return request<SessionMetaInfo[]>("/api/terminal/sessions", "GET");
}

// ---------- 事件监听：输出 / 状态 ----------

// ---------- 会话生命周期广播（跨端共享发现） ----------

/** 会话生命周期事件（exe/web 双向共享：对方建/关终端时实时收到）。 */
export type PtySessionEvent =
  | {
      type: "created";
      session_id: string;
      cwd: string | null;
      shell: string | null;
      env_vars: Record<string, string> | null;
      panel?: boolean;
      startup_cmd?: string | null;
      owner?: string;
      size?: [number, number] | null;
    }
  | { type: "closed"; session_id: string }
  | { type: "status"; session_id: string; status: string; exit_code: number | null }
  /** 尺寸广播：任一端（只有创建者能改）改了 PTY 列数，其他端照抄，画面才不会一端折行一端不折行 */
  | { type: "resized"; session_id: string; cols: number; rows: number }
  /** 尺寸控制权转移（接管）：另一端立即改成「照抄尺寸」模式 */
  | { type: "owner-changed"; session_id: string; owner: string };

// Web 端 /ws/sessions：单条全局连接，多个监听方共享；最后一个退订时关闭。
// 自动重连：断线后只要还有订阅者就无限重连（退避上限 8s），online / 页面重新可见
// 时立即唤醒 —— 手机锁屏回来后会话生命周期广播能自己恢复，不用刷新页面。
interface SessionsWsEntry {
  ws: WebSocket | null;
  subs: Set<(ev: PtySessionEvent) => void>;
  reconnect: () => void;
  dispose: () => void;
}
let sessionsWs: SessionsWsEntry | null = null;

function subscribeSessionsWeb(cb: (ev: PtySessionEvent) => void): () => void {
  ensureWakeListeners();
  if (!sessionsWs) {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const subs = new Set<(ev: PtySessionEvent) => void>();
    let retryCount = 0;
    let closed = false;
    let retryTimer: number | null = null;
    const entryRef: SessionsWsEntry = {
      ws: null,
      subs,
      reconnect: () => {},
      dispose: () => {},
    };
    sessionsWs = entryRef;

    const clearRetry = () => {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const scheduleConnect = (delay: number) => {
      if (closed || retryTimer !== null) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (closed || sessionsWs !== entryRef) return;
      const rs = entryRef.ws?.readyState;
      if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) return;
      const ws = new WebSocket(`${proto}://${location.host}/ws/sessions`);
      entryRef.ws = ws;
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as PtySessionEvent;
          for (const s of [...subs]) s(msg);
        } catch {
          /* 忽略无法解析的消息 */
        }
      };
      ws.onopen = () => {
        retryCount = 0;
      };
      ws.onclose = () => {
        if (closed || sessionsWs !== entryRef) return;
        if (subs.size === 0) {
          dispose();
          return;
        }
        retryCount++;
        scheduleConnect(Math.min(500 * retryCount, 8000));
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      };
    };

    const dispose = () => {
      closed = true;
      clearRetry();
      if (sessionsWs === entryRef) sessionsWs = null;
    };

    entryRef.reconnect = () => {
      if (closed) return;
      const rs = entryRef.ws?.readyState;
      if (rs === WebSocket.OPEN || rs === WebSocket.CONNECTING) return;
      clearRetry();
      retryCount = 0;
      connect();
    };
    entryRef.dispose = dispose;

    connect();
  }
  sessionsWs.subs.add(cb);
  return () => {
    const e = sessionsWs;
    if (!e) return;
    e.subs.delete(cb);
    if (e.subs.size === 0) {
      try {
        e.ws?.close();
      } catch {
        /* ignore */
      }
      e.dispose();
    }
  };
}

/** 监听全局会话生命周期事件（桌面走 Tauri 事件，Web 走 /ws/sessions）。返回退订函数。 */
export async function subscribeSessions(cb: (ev: PtySessionEvent) => void): Promise<() => void> {
  if (isTauri()) {
    return await listen<PtySessionEvent>("pty-session-event", (e) => cb(e.payload));
  }
  return subscribeSessionsWeb(cb);
}

/** 监听 PTY 输出（base64 块，需自行解码为字节）。返回退订函数。 */
export async function onPtyOutput(
  sessionId: string,
  cb: (base64: string) => void
): Promise<() => void> {
  if (isTauri()) {
    return await listen<string>(`pty-output-${sessionId}`, (e) => cb(e.payload));
  }
  return subscribePtyWeb(sessionId, (msg) => {
    if (msg.type === "output") cb(msg.data);
  });
}

/** 监听 PTY 会话状态。返回退订函数。 */
export async function onPtyStatus(
  sessionId: string,
  cb: (payload: PtyStatusPayload) => void
): Promise<() => void> {
  if (isTauri()) {
    return await listen<PtyStatusPayload>(`pty-status-${sessionId}`, (e) => cb(e.payload));
  }
  return subscribePtyWeb(sessionId, (msg) => {
    if (msg.type === "status") cb({ status: msg.status, exit_code: msg.exit_code });
  });
}

// =====================================================================
// 通用命令双模式（invoke / REST）
// =====================================================================

// ---------- 文件/系统 ----------

/** 检查一组路径是否存在。 */
export async function checkPathsExist(paths: string[]): Promise<boolean[]> {
  if (isTauri()) return invoke<boolean[]>("check_paths_exist", { paths });
  return request<boolean[]>("/api/fs/check-paths-exist", "POST", { paths });
}

/** 设置调试日志开关。 */
export async function setDebugLogging(enabled: boolean): Promise<void> {
  if (isTauri()) {
    await invoke("set_debug_logging", { enabled });
    return;
  }
  await request("/api/logging/set-debug", "POST", { enabled });
}

// ---------- Git ----------

export async function gitStatus(projectPath: string): Promise<GitStatusPayload> {
  if (isTauri()) return invoke<GitStatusPayload>("git_status", { projectPath });
  return request<GitStatusPayload>("/api/git/status", "POST", { project_path: projectPath });
}

export async function gitInit(projectPath: string): Promise<void> {
  if (isTauri()) {
    await invoke("git_init", { projectPath });
    return;
  }
  await request("/api/git/init", "POST", { project_path: projectPath });
}

export async function gitDiff(projectPath: string, filePath: string): Promise<GitDiffPayload> {
  if (isTauri()) return invoke<GitDiffPayload>("git_diff", { projectPath, filePath });
  return request<GitDiffPayload>("/api/git/diff", "POST", {
    project_path: projectPath,
    file_path: filePath,
  });
}

export async function gitFileLog(
  projectPath: string,
  filePath: string | null,
  maxCount?: number
): Promise<GitFileLogPayload> {
  if (isTauri()) {
    return invoke<GitFileLogPayload>("git_file_log", {
      projectPath,
      filePath,
      maxCount: maxCount ?? null,
    });
  }
  return request<GitFileLogPayload>("/api/git/file-log", "POST", {
    project_path: projectPath,
    file_path: filePath,
    max_count: maxCount,
  });
}

// ---------- 文件树 ----------

/** 文件树节点（与 store 内 FileTreeNode 同构，避免循环 import）。 */
export interface FsTreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: FsTreeNode[];
  gitStatus?: string;
  additions?: number;
  deletions?: number;
}

export interface FsTreePayload {
  name: string;
  children: FsTreeNode[];
}

/** 文件内容读取结果（对应 Rust FileContentPayload）。 */
export interface FileContentPayload {
  path: string;
  content: string;
  size: number;
  is_binary: boolean;
  mime_type: string;
}

export async function listProjectFiles(projectPath: string): Promise<FsTreePayload> {
  if (isTauri()) {
    return invoke<FsTreePayload>("list_project_files", { projectPath });
  }
  return request<FsTreePayload>("/api/file-tree/list", "POST", { project_path: projectPath });
}

export async function readFileContent(filePath: string): Promise<FileContentPayload> {
  if (isTauri()) return invoke<FileContentPayload>("read_file_content", { filePath });
  return request<FileContentPayload>("/api/file-tree/read", "POST", { file_path: filePath });
}

export async function writeFileContent(filePath: string, content: string): Promise<void> {
  if (isTauri()) {
    await invoke("write_file_content", { filePath, content });
    return;
  }
  await request("/api/file-tree/write", "POST", { file_path: filePath, content });
}

export async function createFile(filePath: string, content?: string): Promise<void> {
  if (isTauri()) {
    await invoke("create_file", { filePath, content: content || "" });
    return;
  }
  await request("/api/file-tree/create-file", "POST", {
    file_path: filePath,
    content: content || "",
  });
}

export async function createFolder(folderPath: string): Promise<void> {
  if (isTauri()) {
    await invoke("create_folder", { folderPath });
    return;
  }
  await request("/api/file-tree/create-folder", "POST", { folder_path: folderPath });
}

export async function deleteFile(filePath: string): Promise<void> {
  if (isTauri()) {
    await invoke("delete_file", { filePath });
    return;
  }
  await request("/api/file-tree/delete", "POST", { file_path: filePath });
}

export async function renameFile(oldPath: string, newPath: string): Promise<void> {
  if (isTauri()) {
    await invoke("rename_file", { oldPath, newPath });
    return;
  }
  await request("/api/file-tree/rename", "POST", { old_path: oldPath, new_path: newPath });
}

export async function copyFile(sourcePath: string, destPath: string): Promise<void> {
  if (isTauri()) {
    await invoke("copy_file", { sourcePath, destPath });
    return;
  }
  await request("/api/file-tree/copy", "POST", { source_path: sourcePath, dest_path: destPath });
}

export async function moveFile(sourcePath: string, destPath: string): Promise<void> {
  if (isTauri()) {
    await invoke("move_file", { sourcePath, destPath });
    return;
  }
  await request("/api/file-tree/move", "POST", { source_path: sourcePath, dest_path: destPath });
}

export async function readSqliteDb(filePath: string): Promise<SqliteDbPayload> {
  if (isTauri()) return invoke<SqliteDbPayload>("read_sqlite_db", { filePath });
  return request<SqliteDbPayload>("/api/file-tree/sqlite", "POST", { file_path: filePath });
}

/** 读取系统剪贴板中的文件路径列表。Web 模式无系统剪贴板访问，返回空数组。 */
export async function getClipboardFiles(): Promise<string[]> {
  if (isTauri()) return invoke<string[]>("get_clipboard_files");
  return [];
}

// ---------- 同步 ----------

export interface SyncConfigInput {
  url: string;
  username: string;
  password: string;
}

export interface SyncData {
  version: number;
  device_id: string;
  last_modified: string;
  data: {
    projects: Record<string, unknown>[];
    groups: Record<string, unknown>[];
    command_templates: Record<string, unknown>[];
    settings: Record<string, unknown>;
  };
}

export interface SyncConflictInfo {
  local_modified: string;
  remote_modified: string;
  local_projects: number;
  remote_projects: number;
  local_groups: number;
  remote_groups: number;
  local_templates: number;
  remote_templates: number;
}

export async function syncTestConnection(
  config: SyncConfigInput
): Promise<{ success: boolean; message: string }> {
  if (isTauri()) {
    return invoke<{ success: boolean; message: string }>("sync_test_connection", { config });
  }
  return request<{ success: boolean; message: string }>("/api/sync/test", "POST", config);
}

export async function syncUpload(config: SyncConfigInput, data: SyncData): Promise<void> {
  if (isTauri()) {
    await invoke("sync_upload", { config, data });
    return;
  }
  await request("/api/sync/upload", "POST", { config, data });
}

export async function syncDownload(
  config: SyncConfigInput,
  localData: SyncData | null,
  force: boolean
): Promise<{
  success: boolean;
  has_conflict: boolean;
  conflict_info: SyncConflictInfo | null;
  data: SyncData | null;
}> {
  if (isTauri()) {
    return invoke("sync_download", { config, localData, force });
  }
  return request("/api/sync/download", "POST", { config, local_data: localData, force });
}

// ---------- 历史（与 invoke 命令一一对应） ----------

function withQuery(path: string, params: Record<string, unknown>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

export async function historyListSessions(
  source: string | null,
  query: string | null,
  limit: number
): Promise<unknown[]> {
  if (isTauri()) {
    return invoke<unknown[]>("history_list_sessions", { source, query, limit });
  }
  return request<unknown[]>(
    withQuery("/api/history/sessions", { source, query, limit }),
    "GET"
  );
}

export async function historyGetSession(
  filePath: string,
  source: string,
  projectKey: string
): Promise<unknown> {
  if (isTauri()) {
    return invoke<unknown>("history_get_session", { filePath, source, projectKey });
  }
  return request<unknown>("/api/history/session", "POST", {
    file_path: filePath,
    source,
    project_key: projectKey,
  });
}

export async function historySearch(
  query: string,
  source: string | null,
  limit: number
): Promise<unknown[]> {
  if (isTauri()) {
    return invoke<unknown[]>("history_search", { query, source, limit });
  }
  return request<unknown[]>(withQuery("/api/history/search", { query, source, limit }), "GET");
}

export async function historyListPrompts(options: {
  scope: string;
  source: string | null;
  query: string | null;
  projectKey: string | null;
  filePath: string | null;
  limit: number;
}): Promise<unknown[]> {
  if (isTauri()) {
    return invoke<unknown[]>("history_list_prompts", { ...options });
  }
  return request<unknown[]>(
    withQuery("/api/history/prompts", {
      scope: options.scope,
      source: options.source,
      query: options.query,
      project_key: options.projectKey,
      file_path: options.filePath,
      limit: options.limit,
    }),
    "GET"
  );
}

export async function historyGetStats(
  source: string | null,
  projectKey: string | null,
  rangeDays: number
): Promise<unknown> {
  if (isTauri()) {
    return invoke<unknown>("history_get_stats", { source, projectKey, rangeDays });
  }
  return request<unknown>(
    withQuery("/api/history/stats", { source, project_key: projectKey, range_days: rangeDays }),
    "GET"
  );
}

// ---------- 版本 ----------

export async function getAppVersion(): Promise<{ version: string; name: string }> {
  if (isTauri()) {
    return invoke<{ version: string; name: string }>("get_app_version");
  }
  return request<{ version: string; name: string }>("/api/version", "GET");
}

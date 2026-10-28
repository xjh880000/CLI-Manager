import { create } from "zustand";
import { type UnlistenFn } from "@tauri-apps/api/event";
import {
  terminalCreate,
  terminalWrite,
  terminalClose,
  onPtyStatus,
  subscribeSessions,
  terminalListSessions,
  loadLastTermSize,
  checkPathsExist,
  terminalTakeOver,
  isTauri,
  type SessionMetaInfo,
} from "../lib/api";
import { toast } from "sonner";
import type { TerminalSession, PersistedSplit, Project } from "../lib/types";
import { logError, logWarn } from "../lib/logger";
import { useSettingsStore } from "./settingsStore";
import { useSessionStore } from "./sessionStore";
import { useProjectStore } from "./projectStore";
import { normalizeShellKey } from "../lib/shell";

export type SessionStatus = "running" | "exited" | "error";

export interface SplitState {
  direction: "horizontal" | "vertical";
  secondSessionId: string;
  ratio: number;
  /** 额外的堆叠终端（按顺序往下排列），第0个是原有�?secondSessionId */
  stackIds?: string[];
  stackRatios?: number[];
}

interface TerminalStore {
  sessions: TerminalSession[];
  activeSessionId: string | null;
  sessionStatuses: Record<string, SessionStatus>;
  statusListeners: Record<string, UnlistenFn>;
  /**
   * 各会话 PTY 的当前尺寸（后端广播的真相，非本端屏幕尺寸）。
   * 非 owner 端用它"照抄"列数 —— 一端的显示尺寸永远不写进对方的 PTY。
   */
  sessionSizes: Record<string, { cols: number; rows: number }>;
  splits: Record<string, SplitState>;
  loaded: boolean;
  createSession: (projectId?: string, cwd?: string, title?: string, startupCmd?: string, envVars?: Record<string, string>, shell?: string) => Promise<string>;
  /** 新建通用终端（不绑定项目），cwd 取设置里的「新终端默认目录」。 */
  createDefaultSession: (title?: string) => Promise<string>;
  closeSession: (id: string) => Promise<void>;
  setActive: (id: string) => void;
  /** 接管终端尺寸控制权（把 owner 改成自己所在的端），之后本端才能按自己屏幕改宽度 */
  takeOverSession: (id: string) => Promise<void>;
  reorderSessions: (fromId: string, toId: string) => void;
  splitTerminal: (sessionId: string, direction: "horizontal" | "vertical", cwd?: string, shell?: string, ratio?: number) => Promise<void>;
  unsplitTerminal: (sessionId: string) => Promise<void>;
  setSplitRatio: (sessionId: string, ratio: number) => void;
  pushStackTerminal: (sessionId: string, cwd?: string, shell?: string) => Promise<string | null>;
  restoreSessions: (projectMap: Map<string, Project>, projectHealth: Record<string, boolean>) => Promise<Record<string, string>>;
  // 会话跨端共享（exe/web 双向发现）：拉全量活跃会�?+ 订阅生命周期广播
  initSessionSync: () => Promise<void>;
  sessionSyncUnlisten: UnlistenFn | null;
  // 底部面板终端
  panelSessions: TerminalSession[];
  panelActiveSessionId: string | null;
  createPanelSession: (projectId?: string, cwd?: string, title?: string, startupCmd?: string, envVars?: Record<string, string>, shell?: string) => Promise<string>;
  /** 底部面板新建通用终端，cwd 取设置里的「新终端默认目录」。 */
  createDefaultPanelSession: (title?: string) => Promise<string>;
  closePanelSession: (id: string) => Promise<void>;
  setPanelActiveSession: (id: string) => void;
  restorePanelSessions: () => Promise<void>;
}

/** 当前端身份：决定谁是终端尺寸的 owner（创建者可改宽度，另一端只照抄）。 */
function myEnd(): "desktop" | "web" {
  return isTauri() ? "desktop" : "web";
}

/** initSessionSync 防止 StrictMode 双调�?*/
let sessionSyncInited = false;

// ===== 新建通用终端的默认目录 =====
// 设置里配置了「新终端默认目录」时，新建的通用终端（不绑定项目的）落在该目录。
// 目录不存在（被删除/改名）时回退到系统默认目录（用户主目录）并提示一次，
// 避免 PTY spawn 因 cwd 不存在直接失败。同一失效路径每次会话只提示一次。
const warnedMissingDefaultCwd = new Set<string>();
async function resolveDefaultNewTerminalCwd(): Promise<string | undefined> {
  const raw = useSettingsStore.getState().defaultNewTerminalCwd;
  if (!raw || !raw.trim()) return undefined;
  // 去掉从资源管理器复制路径时可能带上的首尾引号
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!cleaned) return undefined;
  try {
    const [exists] = await checkPathsExist([cleaned]);
    if (exists) return cleaned;
  } catch (err) {
    logWarn("[default-cwd] check path failed", { cleaned, err });
  }
  if (!warnedMissingDefaultCwd.has(cleaned)) {
    warnedMissingDefaultCwd.add(cleaned);
    toast.warning("新终端默认目录不存在，已回退到系统默认目录", { description: cleaned });
    logWarn("[default-cwd] missing, fallback to system default", { cleaned });
  }
  return undefined;
}

// ===== 已删除会话墓碑（localStorage 持久化） =====
// 用户在本端删除会话时立即�?session id + cwd 落盘。刷新时即使后端 PTY 尚未被杀�?
// （或 kill 失败�?catch 吞掉），initSessionSync / restoreSessions 也不会把该会�?
// 重新注入/恢复 —�?解决"删除后刷新又出现"。墓碑同时记�?cwd：后端可能残�?
// �?cwd 的另一�?PTY（如底部面板旧会�?/ 历史重复），刷新时会被注入主栏，
// 看起来像"删掉的又复活"——按 cwd 一并挡住。后端确认会话真死后在下次全量同步清理�?
// 墓碑 TTL 60 秒：超过后过期，下次刷新时若后端仍存活则正常显示（用户可能已改变主意）�?
const DELETED_SESSIONS_KEY = "cli-manager:deleted-sessions";
const DELETED_TTL_MS = 60_000;
interface DeletedEntry { id: string; cwd?: string; ts: number; }
function loadDeletedEntries(): DeletedEntry[] {
  try {
    const raw = localStorage.getItem(DELETED_SESSIONS_KEY);
    if (!raw) return [];
    const entries: DeletedEntry[] = JSON.parse(raw);
    const now = Date.now();
    return entries.filter((e) => now - e.ts < DELETED_TTL_MS);
  } catch {
    return [];
  }
}
function isDeletedSession(id: string): boolean {
  return loadDeletedEntries().some((e) => e.id === id);
}
function isDeletedCwd(cwd?: string): boolean {
  if (!cwd) return false;
  return loadDeletedEntries().some((e) => e.cwd === cwd);
}
function markSessionDeleted(id: string, cwd?: string) {
  const entries = loadDeletedEntries().filter((e) => e.id !== id);
  entries.push({ id, cwd, ts: Date.now() });
  try {
    localStorage.setItem(DELETED_SESSIONS_KEY, JSON.stringify(entries));
  } catch {
    /* 配额等静默，下次写再�?*/
  }
}
/**
 * 跨端发现的会话注入：构�?TerminalSession（反�?projectId）、按"同项目靠�?插入
 * sessions、注�?onPtyStatus 监听。幂等：本地已有�?id 时跳过�?
 * �?initSessionSync 的全量拉�?+ 增量 created 事件共用�?
 */
function discoverSession(input: {
  id: string;
  cwd?: string;
  shell?: string;
  envVars?: Record<string, string>;
  /** 底部终端面板会话：注�?panelSessions 而非主栏 sessions，实现两端底部面�?1:1 */
  panel?: boolean;
  /** 启动命令（"claude --resume <id>"）：让本端知道这个终端已经开了哪条会话 */
  startupCmd?: string;
  /** 创建者 "desktop" | "web"：只有创建者能改这个终端的尺寸 */
  owner?: string;
  /** 进程当前尺寸 [cols, rows] */
  size?: [number, number];
}): void {
  const store = useTerminalStore.getState();
  const isPanel = input.panel === true;

  // 用户已删除的会话（墓碑）：即使后�?PTY 仍活跃也禁止注入，防�?删除后刷新又出现"
  if (isDeletedSession(input.id)) {
    return;
  }
  // �?cwd �?PTY 也挡住：后端残留的同 cwd 会话（底部面板旧会话 / 历史重复）刷新会被注入主�?
  if (input.cwd && isDeletedCwd(input.cwd)) {
    return;
  }

  // 记录进程当前尺寸（后续 resized 广播会持续更新）
  const sizePatch = input.size
    ? {
        sessionSizes: {
          ...store.sessionSizes,
          [input.id]: { cols: input.size[0], rows: input.size[1] },
        },
      }
    : {};

  if (isPanel) {
    // 底部面板注入：仅 panelSessions 内去�?+ �?cwd 去重，不碰主�?
    if (store.panelSessions.some((s) => s.id === input.id)) {
      return;
    }
    if (input.cwd && store.panelSessions.some((s) => s.cwd === input.cwd)) {
      return;
    }
  } else {
    if (store.sessions.some((s) => s.id === input.id)) {
      return;
    }
    // �?cwd 去重：后端可能累积多个同项目 PTY（历史刷新重建没清理旧的），
    // 只显示一个，避免刷新后出现一堆相同标签；本地主动多开（createSession）不受影�?
    if (input.cwd && store.sessions.some((s) => s.cwd === input.cwd)) {
      return;
    }
  }

  const projects = useProjectStore.getState().projects;
  const project = input.cwd ? projects.find((p) => p.path === input.cwd) : undefined;
  const session: TerminalSession = {
    id: input.id,
    projectId: project?.id,
    title: project?.name ?? "Terminal",
    cwd: input.cwd,
    shell: input.shell,
    envVars: input.envVars,
    startupCmd: input.startupCmd,
    owner: input.owner,
    // 跨端注入的临时会话：不持久化，关闭即消失（防�?saveSessions 污染 localStorage 后刷新复活）
    discovered: true,
  };

  if (isPanel) {
    // 底部面板 append 到末尾（�?createPanelSession 相同�?
    const newPanel = [...store.panelSessions, session];
    useTerminalStore.setState({
      panelSessions: newPanel,
      panelActiveSessionId: input.id,
      sessionStatuses: { ...store.sessionStatuses, [input.id]: "running" },
      ...sizePatch,
    });
  } else {
    // 同项目靠拢插入（�?createSession 相同的分组逻辑�?
    const current = [...store.sessions];
    const projectId = session.projectId;
    let insertIndex = current.length;
    if (projectId) {
      for (let i = current.length - 1; i >= 0; i--) {
        if (current[i].projectId === projectId) {
          insertIndex = i + 1;
          break;
        }
      }
    } else {
      for (let i = current.length - 1; i >= 0; i--) {
        if (!current[i].projectId) {
          insertIndex = i + 1;
          break;
        }
      }
    }
    current.splice(insertIndex, 0, session);

    useTerminalStore.setState({
      sessions: current,
      sessionStatuses: { ...store.sessionStatuses, [input.id]: "running" },
      ...sizePatch,
    });
  }

  // 注册状态监听（远端退出时同步 status�?
  onPtyStatus(input.id, (payload) => {
    const status = payload.status as SessionStatus;
    useTerminalStore.setState((state) => ({
      sessionStatuses: { ...state.sessionStatuses, [input.id]: status },
    }));
  }).then((fn) => {
    useTerminalStore.setState((state) => ({
      statusListeners: { ...state.statusListeners, [input.id]: fn },
    }));
  });
}

// 防止 StrictMode 双重调用
let restoreInProgress = false;

// 底部面板持久�?
const PANEL_STORAGE_KEY = "bottom-panel-sessions";
function savePanelSessions(sessions: TerminalSession[], activeId: string | null) {
  // 只持久化用户主动创建的会话；跨端注入�?discovered 临时会话不落盘（避免刷新后复活）
  const data = sessions
    .filter((s) => !s.discovered)
    .map((s) => ({
      projectId: s.projectId,
      cwd: s.cwd,
      title: s.title,
      shell: s.shell,
      envVars: s.envVars,
      startupCmd: s.startupCmd,
    }));
  localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify({ sessions: data, activeId }));
}
function loadPanelSessionsData(): { sessions: Array<{ projectId?: string; cwd?: string; title?: string; shell?: string; envVars?: Record<string, string>; startupCmd?: string }>; activeId?: string } {
  try {
    const raw = localStorage.getItem(PANEL_STORAGE_KEY);
    if (!raw) return { sessions: [] };
    const parsed = JSON.parse(raw);
    // 兼容旧格式（纯数组）
    if (Array.isArray(parsed)) return { sessions: parsed };
    return parsed;
  } catch {
    return { sessions: [] };
  }
}

export const useTerminalStore = create<TerminalStore>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  sessionStatuses: {},
  statusListeners: {},
  sessionSizes: {},
  splits: {},
  loaded: false,
  sessionSyncUnlisten: null,
  // 底部面板终端
  panelSessions: [],
  panelActiveSessionId: null,

  createSession: async (projectId, cwd, title, startupCmd, envVars, shell) => {
    const normalizedInputShell = normalizeShellKey(shell);
    const normalizedDefaultShell = normalizeShellKey(useSettingsStore.getState().defaultShell);
    const resolvedShell =
      normalizedInputShell ?? (projectId ? null : (normalizedDefaultShell ?? null));

    let sessionId: string;
    try {
      sessionId = await terminalCreate({
        cols: loadLastTermSize().cols,
        rows: loadLastTermSize().rows,
        cwd: cwd ?? null,
        envVars: envVars ?? null,
        shell: resolvedShell,
        // 记录启动命令（后端只存不执行）：另一端据此认领同一会话，不再重复开 PTY
        startupCmd: startupCmd ?? null,
      });
    } catch (err) {
      const description = String(err);
      toast.error("创建终端失败", { description });
      logError("terminalCreate failed", {
        projectId: projectId ?? null,
        cwd: cwd ?? null,
        shell: resolvedShell,
        err,
      });
      throw err;
    }
    const session: TerminalSession = {
      id: sessionId,
      projectId,
      title: title ?? "Terminal",
      cwd,
      shell: resolvedShell,
      envVars,
      startupCmd,
      owner: myEnd(),
    };

    // 确保 loaded 状态为 true
    set({ loaded: true });

    const unlisten = await onPtyStatus(sessionId, (payload) => {
      const status = payload.status as SessionStatus;
      set((state) => ({
        sessionStatuses: { ...state.sessionStatuses, [sessionId]: status },
      }));
    });

    // 去重：后�?create 时立刻广�?created，前�?subscribeSessions 可能已抢�?
    // discoverSession 注入�?id 的会话（sessions 里已有）——先过滤，避免同一终端出现两个标签
    const currentSessions = get().sessions;
    const dedupSessions = currentSessions.filter((s) => s.id !== sessionId);

    // 把同项目的标签放在一起：找到同项目最后一个标签的位置，在它后面插入�?
    // ⚠️ 必须基于 dedupSessions（不含自身）计算 insertIndex：若抢先注入把自�?
    // append 到了末尾，用含自身的数组从后往前找"同组最�?，第一个命中的是它自己
    // �?算出的位置是数组末尾，新标签被扔到最后不分组（回归，已修复）�?
    let insertIndex = dedupSessions.length;
    if (projectId) {
      // 从后往前找最后一个同项目的标�?
      for (let i = dedupSessions.length - 1; i >= 0; i--) {
        if (dedupSessions[i].projectId === projectId) {
          insertIndex = i + 1;
          break;
        }
      }
    } else {
      // 不带项目ID的通用 Terminal 也自动分组在一�?
      for (let i = dedupSessions.length - 1; i >= 0; i--) {
        if (!dedupSessions[i].projectId) {
          insertIndex = i + 1;
          break;
        }
      }
    }
    const newSessions = [...dedupSessions.slice(0, insertIndex), session, ...dedupSessions.slice(insertIndex)];

    // �?discoverSession 已抢先注册同 id 的状态监听，先清理（避免重复监听�?
    const oldStatusListener = get().statusListeners[sessionId];
    if (oldStatusListener) {
      try {
        oldStatusListener();
      } catch {
        /* ignore */
      }
    }

    set({
      sessions: newSessions,
      activeSessionId: sessionId,
      sessionStatuses: { ...get().sessionStatuses, [sessionId]: "running" },
      statusListeners: { ...get().statusListeners, [sessionId]: unlisten },
    });

    // 持久化到 sessionStore
    await useSessionStore.getState().saveSessions(newSessions);
    await useSessionStore.getState().saveActiveSessionId(sessionId);
    logWarn("[persist] createSession saved", {
      id: sessionId,
      cwd: cwd ?? null,
      projectId: projectId ?? null,
    });

    if (startupCmd) {
      setTimeout(() => {
        terminalWrite(sessionId, startupCmd + "\r").catch((err) => {
          toast.error("启动命令写入失败", { description: String(err) });
          logError("Failed to write startup command", { sessionId, startupCmd, err });
        });
      }, 500);
    }

    return sessionId;
  },

  createDefaultSession: async (title) => {
    const cwd = await resolveDefaultNewTerminalCwd();
    return get().createSession(undefined, cwd, title ?? "Terminal");
  },

  takeOverSession: async (id) => {
    await terminalTakeOver(id);
    const patch = (list: TerminalSession[]) =>
      list.map((s) => (s.id === id ? { ...s, owner: myEnd() } : s));
    set((state) => ({
      sessions: patch(state.sessions),
      panelSessions: patch(state.panelSessions),
    }));
    logWarn("[pty] take over", { id, owner: myEnd() });
  },

  closeSession: async (id) => {
    const split = get().splits[id];
    const stackIds = split?.stackIds ?? [];
    const deletedCwd = get().sessions.find((s) => s.id === id)?.cwd;

    // 1) 先算本地移除后的状�?
    const remaining = get().sessions.filter((s) => s.id !== id);
    const newStatuses = { ...get().sessionStatuses };
    const newListeners = { ...get().statusListeners };
    const newSplits = { ...get().splits };

    delete newStatuses[id];
    delete newListeners[id];
    delete newSplits[id];
    if (split) {
      delete newStatuses[split.secondSessionId];
      delete newListeners[split.secondSessionId];
      for (const sid of stackIds) {
        delete newStatuses[sid];
        delete newListeners[sid];
      }
    }

    const newActiveId =
      get().activeSessionId === id
        ? remaining[remaining.length - 1]?.id ?? null
        : get().activeSessionId;

    // 2) 先移�?UI + 立即持久化（localStorage 同步写入），
    //    消除"关闭后立即刷新又恢复"的竞态：�?× 时持久化先落盘，刷新读到的是新数据�?
    set({
      sessions: remaining,
      activeSessionId: newActiveId,
      sessionStatuses: newStatuses,
      statusListeners: newListeners,
      splits: newSplits,
    });
    await useSessionStore.getState().saveSessions(remaining);
    await useSessionStore.getState().saveActiveSessionId(newActiveId);

    // 更新 splits（移除已关闭的主会话对应�?split�?
    const persistedSplits = useSessionStore.getState().splits.filter(
      (s) => s.primarySessionIndex !== get().sessions.findIndex((sess) => sess.id === id)
    );
    await useSessionStore.getState().saveSplits(persistedSplits);

    // 3) 标记删除墓碑（同步落盘）：即�?PTY 杀失败/未及时完成，刷新�?
    //    initSessionSync 也不会把后端仍活跃的会话注入回来�?删除后刷新又出现"）�?
    markSessionDeleted(id, deletedCwd);
    if (split) markSessionDeleted(split.secondSessionId, deletedCwd);
    for (const sid of stackIds) markSessionDeleted(sid, deletedCwd);
    logWarn("[persist] closeSession", { id, cwd: deletedCwd ?? null });

    // 4) 再后台异步杀 PTY（关闭堆叠的额外终端 �?second �?主）。失败不影响 UI 关闭�?
    const closeTargets = [...stackIds];
    if (split) closeTargets.push(split.secondSessionId);
    closeTargets.push(id);
    for (const sid of closeTargets) {
      get().statusListeners[sid]?.();
      try {
        await terminalClose(sid);
      } catch {
        // PTY 杀不掉不阻塞标签关闭；墓碑会挡住刷新时的重新注�?
      }
    }
  },

  setActive: (id) => {
    set({ activeSessionId: id });
    useSessionStore.getState().saveActiveSessionId(id).catch(() => {});
  },

  reorderSessions: (fromId, toId) => {
    const list = [...get().sessions];
    const fromIdx = list.findIndex((s) => s.id === fromId);
    const toIdx = list.findIndex((s) => s.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    set({ sessions: list });
    useSessionStore.getState().saveSessions(list).catch(() => {});
  },

  splitTerminal: async (sessionId, direction, cwd, shell, ratio = 0.5) => {
    if (get().splits[sessionId]) return;

    const normalizedInputShell = normalizeShellKey(shell);
    const normalizedDefaultShell = normalizeShellKey(useSettingsStore.getState().defaultShell);
    const resolvedShell = normalizedInputShell ?? (normalizedDefaultShell ?? null);

    let secondSessionId: string;
    try {
      secondSessionId = await terminalCreate({
        cols: loadLastTermSize().cols,
        rows: loadLastTermSize().rows,
        cwd: cwd ?? null,
        envVars: null,
        shell: resolvedShell,
      });
    } catch (err) {
      const description = String(err);
      toast.error("创建分屏终端失败", { description });
      logError("terminalCreate failed for split terminal", {
        sessionId,
        cwd: cwd ?? null,
        shell: resolvedShell,
        err,
      });
      throw err;
    }

    const unlisten = await onPtyStatus(secondSessionId, (payload) => {
      const status = payload.status as SessionStatus;
      set((state) => ({
        sessionStatuses: { ...state.sessionStatuses, [secondSessionId]: status },
      }));
    });

    set((state) => ({
      splits: {
        ...state.splits,
        [sessionId]: { direction, secondSessionId, ratio },
      },
      sessionStatuses: { ...state.sessionStatuses, [secondSessionId]: "running" },
      statusListeners: { ...state.statusListeners, [secondSessionId]: unlisten },
    }));

    // 持久化分屏信�?
    const primaryIndex = get().sessions.findIndex((s) => s.id === sessionId);
    if (primaryIndex >= 0) {
      const currentSplits = useSessionStore.getState().splits;
      const newPersistedSplits: PersistedSplit[] = [
        ...currentSplits.filter((s) => s.primarySessionIndex !== primaryIndex),
        {
          primarySessionIndex: primaryIndex,
          direction,
          secondSessionCwd: cwd,
          secondSessionShell: resolvedShell,
          ratio,
        },
      ];
      await useSessionStore.getState().saveSplits(newPersistedSplits);
    }
  },

  unsplitTerminal: async (sessionId) => {
    const split = get().splits[sessionId];
    if (!split) return;

    get().statusListeners[split.secondSessionId]?.();
    await terminalClose(split.secondSessionId).catch(() => {});

    const newStatuses = { ...get().sessionStatuses };
    const newListeners = { ...get().statusListeners };
    const newSplits = { ...get().splits };
    delete newStatuses[split.secondSessionId];
    delete newListeners[split.secondSessionId];
    delete newSplits[sessionId];

    set({ sessionStatuses: newStatuses, statusListeners: newListeners, splits: newSplits });

    // 更新持久�?splits
    const primaryIndex = get().sessions.findIndex((s) => s.id === sessionId);
    const persistedSplits = useSessionStore.getState().splits.filter(
      (s) => s.primarySessionIndex !== primaryIndex
    );
    await useSessionStore.getState().saveSplits(persistedSplits);
  },

  setSplitRatio: (sessionId, ratio) => {
    const split = get().splits[sessionId];
    if (!split) return;
    const clampedRatio = Math.max(0.2, Math.min(0.8, ratio));
    set((state) => ({
      splits: {
        ...state.splits,
        [sessionId]: { ...split, ratio: clampedRatio },
      },
    }));

    // 更新持久�?ratio
    const primaryIndex = get().sessions.findIndex((s) => s.id === sessionId);
    if (primaryIndex >= 0) {
      const currentSplits = useSessionStore.getState().splits;
      const newPersistedSplits = currentSplits.map((s) =>
        s.primarySessionIndex === primaryIndex ? { ...s, ratio: clampedRatio } : s
      );
      useSessionStore.getState().saveSplits(newPersistedSplits).catch(() => {});
    }
  },

  pushStackTerminal: async (sessionId, cwd, shell) => {
    const split = get().splits[sessionId];
    if (!split) return null;

    const normalizedInputShell = normalizeShellKey(shell);
    const normalizedDefaultShell = normalizeShellKey(useSettingsStore.getState().defaultShell);
    const resolvedShell = normalizedInputShell ?? (normalizedDefaultShell ?? null);

    let newSid: string;
    try {
      newSid = await terminalCreate({
        cols: loadLastTermSize().cols,
        rows: loadLastTermSize().rows,
        cwd: cwd ?? null,
        envVars: null,
        shell: resolvedShell,
      });
    } catch (err) {
      toast.error("创建堆叠终端失败", { description: String(err) });
      logError("pushStackTerminal failed", { sessionId, cwd, err });
      return null;
    }

    const unlisten = await onPtyStatus(newSid, (payload) => {
      const status = payload.status as SessionStatus;
      set((state) => ({ sessionStatuses: { ...state.sessionStatuses, [newSid]: status } }));
    });

    const stackIds = [...(split.stackIds ?? [split.secondSessionId]), newSid];
    const n = stackIds.length;
    // 比例分配：第一�?80%，剩余的均分 20%（或根据数量调整�?
    const ratios = n === 1 ? [1] : [1 - (n - 1) * 0.1, ...Array(n - 1).fill(0.1)];

    set((state) => ({
      splits: {
        ...state.splits,
        [sessionId]: { ...split, stackIds, stackRatios: ratios },
      },
      sessionStatuses: { ...state.sessionStatuses, [newSid]: "running" },
      statusListeners: { ...state.statusListeners, [newSid]: unlisten },
    }));

    return newSid;
  },

  restoreSessions: async (projectMap, projectHealth) => {
    // 防止 StrictMode 双重调用
    if (restoreInProgress) return {};
    restoreInProgress = true;

    try {
      const sessionStore = useSessionStore.getState();
      const persistedSessions = sessionStore.sessions;
      const persistedSplits = sessionStore.splits;
      const persistedActiveId = sessionStore.activeSessionId;

      if (persistedSessions.length === 0) {
        set({ loaded: true });
        return {};
      }

    // [诊断] 刷新恢复：只打一条汇总，不刷屏（排查时临时打开详细日志�?
    logWarn("[persist] restoreSessions begin", {
      persistedCount: persistedSessions.length,
      activeSessionId: persistedActiveId,
    });

    const restoredSessions: TerminalSession[] = [];
    const restoredStatuses: Record<string, SessionStatus> = {};
    const restoredListeners: Record<string, UnlistenFn> = {};
    const restoredSplits: Record<string, SplitState> = {};
    const skippedSessions: string[] = [];

    const newIdMap: Record<string, string> = {}; // oldId -> newId

    // 跨端去重：后端已有活跃会话的 cwd，恢复时跳过重建（由 initSessionSync 注入展示），
    // 避免"restore 重建 + 全量注入"叠加导致同一项目终端重复出现�?
    const activeCwdSet = new Set<string>();
    let aliveMetas: SessionMetaInfo[] = [];
    try {
      aliveMetas = await terminalListSessions();
      for (const meta of aliveMetas) if (meta.cwd) activeCwdSet.add(meta.cwd);
    } catch {
      // 拉取失败则全部重建（本地恢复优先，不产生重复�?
    }

    for (let i = 0; i < persistedSessions.length; i++) {
      const ps = persistedSessions[i];

      // 跳过用户已删除的会话（墓碑）：后端可能仍活跃，恢复会"删除后刷新又出现"
      if (isDeletedSession(ps.id)) {
        skippedSessions.push(ps.title ?? "已删除会话");
        continue;
      }

      // 只清理被标记 discovered 的孤儿（跨端注入临时会话被误持久化的残留）：
      // 无项目、无 cwd、默认标题。用户主动新建的通用终端（discovered 未设）
      // 必须正常恢复，否则"新建终端后刷新消失"。
      if (ps.discovered === true && !ps.projectId && !ps.cwd && (ps.title === "Terminal" || ps.title == null)) {
        skippedSessions.push(ps.title ?? "孤儿终端");
        continue;
      }

      // 复用后端活跃 PTY（同 id）：刷新时后端该会话还活着（用户只是刷新，不是关闭），
      // 直接接管而非 terminalCreate 重建 —�?否则每次刷新都新建一�?PTY 造成泄漏
      // （历�?bug：cwd=null 通用终端每刷新重建一次，后端 PTY 无限累积到几十个）�?
      const aliveMeta = aliveMetas.find((m) => m.session_id === ps.id);
      if (aliveMeta) {
        const unlisten = await onPtyStatus(ps.id, (payload) => {
          const status = payload.status as SessionStatus;
          useTerminalStore.setState((state) => ({
            sessionStatuses: { ...state.sessionStatuses, [ps.id]: status },
          }));
        });
        restoredSessions.push({ ...ps, id: ps.id });
        restoredStatuses[ps.id] = "running";
        restoredListeners[ps.id] = unlisten;
        newIdMap[ps.id] = ps.id;
        continue;
      }

      // 后端已活跃同 cwd：跳过重建（initSessionSync 会以 discovered 形式注入，不重复显示�?
      if (ps.cwd && activeCwdSet.has(ps.cwd)) {
        continue;
      }

      // 检查项目是否存�?
      if (ps.projectId) {
        const project = projectMap.get(ps.projectId);
        if (!project) {
          skippedSessions.push(ps.title ?? `会话 ${i + 1}`);
          continue;
        }
        // 检查路径是否有�?
        if (!projectHealth[ps.projectId]) {
          // 路径无效但仍创建终端，显示警�?
          toast.warning(`项目路径无效: ${project.name}`, {
            description: `路径 ${project.path} 不存在，终端可能无法正常工作`,
          });
        }
      }

      // 重建 PTY
      const normalizedShell = normalizeShellKey(ps.shell);
      const resolvedShell = normalizedShell ?? (ps.projectId ? null : normalizeShellKey(useSettingsStore.getState().defaultShell) ?? null);

      let newSessionId: string;
      try {
        newSessionId = await terminalCreate({
          cols: loadLastTermSize().cols,
          rows: loadLastTermSize().rows,
          cwd: ps.cwd ?? null,
          envVars: ps.envVars ?? null,
          shell: resolvedShell,
        });
      } catch (err) {
        logError("Failed to restore session", { session: ps, err });
        skippedSessions.push(ps.title ?? `会话 ${i + 1}`);
        continue;
      }

      newIdMap[ps.id] = newSessionId;

      const unlisten = await onPtyStatus(newSessionId, (payload) => {
        const status = payload.status as SessionStatus;
        useTerminalStore.setState((state) => ({
          sessionStatuses: { ...state.sessionStatuses, [newSessionId]: status },
        }));
      });

      const restoredSession: TerminalSession = {
        id: newSessionId,
        projectId: ps.projectId,
        title: ps.title,
        cwd: ps.cwd,
        shell: resolvedShell,
        envVars: ps.envVars,
        startupCmd: ps.startupCmd,
      };

      restoredSessions.push(restoredSession);
      restoredStatuses[newSessionId] = "running";
      restoredListeners[newSessionId] = unlisten;

      // 执行启动命令
      if (ps.startupCmd) {
        setTimeout(() => {
          terminalWrite(newSessionId, ps.startupCmd + "\r").catch((err) => {
            logError("Failed to write startup command on restore", { sessionId: newSessionId, startupCmd: ps.startupCmd, err });
          });
        }, 500);
      }
    }

    // 恢复分屏
    for (const ps of persistedSplits) {
      const oldPrimaryId = persistedSessions[ps.primarySessionIndex]?.id;
      const newPrimaryId = newIdMap[oldPrimaryId];
      if (!newPrimaryId) continue;

      // 创建第二个终�?
      const normalizedShell = normalizeShellKey(ps.secondSessionShell);
      const resolvedShell = normalizedShell ?? normalizeShellKey(useSettingsStore.getState().defaultShell) ?? null;

      let secondSessionId: string;
      try {
        secondSessionId = await terminalCreate({
          cols: loadLastTermSize().cols,
          rows: loadLastTermSize().rows,
          cwd: ps.secondSessionCwd ?? null,
          envVars: null,
          shell: resolvedShell,
        });
      } catch (err) {
        logError("Failed to restore split session", { split: ps, err });
        continue;
      }

      const unlisten = await onPtyStatus(secondSessionId, (payload) => {
        const status = payload.status as SessionStatus;
        useTerminalStore.setState((state) => ({
          sessionStatuses: { ...state.sessionStatuses, [secondSessionId]: status },
        }));
      });

      restoredSplits[newPrimaryId] = {
        direction: ps.direction,
        secondSessionId,
        ratio: ps.ratio,
      };
      restoredStatuses[secondSessionId] = "running";
      restoredListeners[secondSessionId] = unlisten;
    }

    // 确定恢复后的 activeSessionId
    let newActiveId: string | null = null;
    if (persistedActiveId && newIdMap[persistedActiveId]) {
      newActiveId = newIdMap[persistedActiveId];
    } else if (restoredSessions.length > 0) {
      newActiveId = restoredSessions[restoredSessions.length - 1].id;
    }

    set({
      sessions: restoredSessions,
      activeSessionId: newActiveId,
      sessionStatuses: restoredStatuses,
      statusListeners: restoredListeners,
      splits: restoredSplits,
      loaded: true,
    });

    // �?projectId 重组：同项目标签归组，无 projectId 的通用 Terminal 归组到底�?
    const grouped: TerminalSession[] = [];
    const groupMap = new Map<string | undefined, TerminalSession[]>();
    for (const s of restoredSessions) {
      const key = s.projectId ?? '__generic__';
      if (!groupMap.has(key)) groupMap.set(key, []);
      groupMap.get(key)!.push(s);
    }
    // �?projectId 的组按出现顺序排�?
    for (const s of restoredSessions) {
      const key = s.projectId ?? '__generic__';
      if (key !== '__generic__' && groupMap.has(key)) {
        grouped.push(...groupMap.get(key)!);
        groupMap.delete(key);
      }
    }
    // 最后放通用 Terminal
    const genericGroup = groupMap.get('__generic__');
    if (genericGroup) grouped.push(...genericGroup);

    // 更新为重组后的顺序（newActiveId 保持不变，指向同一 session�?
    set({ sessions: grouped });
    restoredSessions.length = 0;
    restoredSessions.push(...grouped);

    // 更新 sessionStore 的持久化数据（使用新 ID�?
    const updatedPersistedSessions = grouped.map((s) => ({
      ...s,
      id: s.id, // 已经是新 ID
    }));
    const updatedPersistedSplits = persistedSplits
      .filter((ps) => {
        const oldPrimaryId = persistedSessions[ps.primarySessionIndex]?.id;
        return newIdMap[oldPrimaryId] && restoredSplits[newIdMap[oldPrimaryId]];
      })
      .map((ps) => {
        const oldPrimaryId = persistedSessions[ps.primarySessionIndex]?.id;
        const newPrimaryId = newIdMap[oldPrimaryId];
        const newPrimaryIndex = restoredSessions.findIndex((s) => s.id === newPrimaryId);
        return {
          ...ps,
          primarySessionIndex: newPrimaryIndex,
        };
      });

    await sessionStore.saveSessions(updatedPersistedSessions);
    await sessionStore.saveSplits(updatedPersistedSplits);
    await sessionStore.saveActiveSessionId(newActiveId);

    // 显示恢复结果提示
      if (skippedSessions.length > 0) {
        toast.info("部分终端会话未恢复", {
          description: `以下会话已跳过（项目不存在 / 创建失败 / 已清理的孤儿终端）: ${skippedSessions.join(", ")}`,
        });
      }
      if (restoredSessions.length > 0) {
        toast.success(`已恢复 ${restoredSessions.length} 个终端会话`);
      }
      return newIdMap;
    } finally {
      restoreInProgress = false;
    }
  },

  // ===== 会话跨端同步：拉全量 + 订阅生命周期广播 =====

  initSessionSync: async () => {
    if (sessionSyncInited) return;
    sessionSyncInited = true;

    // 1) 拉全量活跃会话（web 刷新后重新发�?exe 已开的终端），与增量 created 同逻辑
    let metadatas: SessionMetaInfo[] = [];
    try {
      metadatas = await terminalListSessions();
    } catch {
      // 静默失败（不影响使用�?
    }
    // 墓碑只靠 TTL 自然过期清理，绝不主�?prune�?
    // 墓碑同时记录 cwd，用来挡"后端残留的同 cwd 其他 PTY"。若在此处按"后端已无�?id"
    // 清理墓碑，会连同 cwd 墓碑一起清�?�?用户删除的会话（cwd）刷新时又被残留 PTY 顶上来，
    // 表现就是"删了又出�?（曾�?pruneDeletedSessions 导致 tombstones 被清空，见日志）�?
    // [诊断] 全量拉取：只打数量（全量数组太肥�?2 个会话时刷屏�?
    logWarn("[persist] initSessionSync full pull", { backendCount: metadatas.length });
    for (const meta of metadatas) {
      // 跳过 cwd=null 的孤儿通用终端（无项目归属，多为历史测试残留）�?
      // 不自动出现在标签栏，避免"点新�?看历�?时冒出多余的 Terminal 标签�?
      // 用户主动新建的通用终端通过 created 广播实时显示，刷新后不恢复�?
      if (!meta.cwd) {
        continue;
      }
      discoverSession({
        id: meta.session_id,
        cwd: meta.cwd ?? undefined,
        shell: meta.shell ?? undefined,
        envVars: meta.env_vars ?? undefined,
        // panel 会话注入底部面板，实现两端底部面�?1:1
        panel: meta.panel,
        startupCmd: meta.startup_cmd ?? undefined,
        owner: meta.owner ?? undefined,
        size: meta.size ?? undefined,
      });
    }

    // 修正选中标签：restoreSessions �?后端活跃跳过重建"的会话不�?newIdMap�?
    // 选中会回退到最后一个标签；这里按持久化�?activeSessionId 重新匹配注入�?
    // �?id 会话（注�?id = 后端�?id），恢复用户刷新前的选中�?
    const persistedActiveId = useSessionStore.getState().activeSessionId;
    const curState = useTerminalStore.getState();
    if (
      persistedActiveId &&
      curState.activeSessionId !== persistedActiveId &&
      curState.sessions.some((s) => s.id === persistedActiveId)
    ) {
      useTerminalStore.setState({ activeSessionId: persistedActiveId });
    }

    // 2) 订阅增量生命周期事件
    try {
      const unlisten = await subscribeSessions((ev) => {
        const store = useTerminalStore.getState();
        if (ev.type === "created") {
          // 幂等：本地已有（自己创建的）跳过
          if (store.sessions.some((s) => s.id === ev.session_id)) return;
          if (ev.panel && store.panelSessions.some((s) => s.id === ev.session_id)) return;
          discoverSession({
            id: ev.session_id,
            cwd: ev.cwd ?? undefined,
            shell: ev.shell ?? undefined,
            envVars: ev.env_vars ?? undefined,
            panel: ev.panel,
            startupCmd: ev.startup_cmd ?? undefined,
            owner: ev.owner ?? undefined,
            size: ev.size ?? undefined,
          });
        } else if (ev.type === "closed") {
          // 从主 sessions + panelSessions 移除
          const remaining = store.sessions.filter((s) => s.id !== ev.session_id);
          const remainingPanel = store.panelSessions.filter((s) => s.id !== ev.session_id);
          if (
            remaining.length !== store.sessions.length ||
            remainingPanel.length !== store.panelSessions.length
          ) {
            const newStatuses = { ...store.sessionStatuses };
            const newListeners = { ...store.statusListeners };
            store.statusListeners[ev.session_id]?.();
            delete newStatuses[ev.session_id];
            delete newListeners[ev.session_id];
            const newSplits = { ...store.splits };
            const newSizes = { ...store.sessionSizes };
            delete newSizes[ev.session_id];
            // 清理 splits 中指向该 session 的引用（second / stack�?
            for (const [pid, split] of Object.entries(newSplits)) {
              if (
                split.secondSessionId === ev.session_id ||
                (split.stackIds ?? []).includes(ev.session_id)
              ) {
                delete newSplits[pid];
              }
            }
            const newActive =
              get().activeSessionId === ev.session_id
                ? remaining[remaining.length - 1]?.id ?? null
                : get().activeSessionId;
            const newPanelActive =
              get().panelActiveSessionId === ev.session_id
                ? remainingPanel[remainingPanel.length - 1]?.id ?? null
                : get().panelActiveSessionId;
            useTerminalStore.setState({
              sessions: remaining,
              panelSessions: remainingPanel,
              activeSessionId: newActive,
              panelActiveSessionId: newPanelActive,
              sessionStatuses: newStatuses,
              statusListeners: newListeners,
              splits: newSplits,
              sessionSizes: newSizes,
            });
            // 同步清理持久化：对端关闭的会话不残留 localStorage，刷新后不会恢复重建
            useSessionStore.getState().saveSessions(remaining).catch(() => {});
            useSessionStore.getState().saveActiveSessionId(newActive).catch(() => {});
          }
        } else if (ev.type === "status") {
          useTerminalStore.setState((state) => ({
            sessionStatuses: {
              ...state.sessionStatuses,
              [ev.session_id]: ev.status as SessionStatus,
            },
          }));
        } else if (ev.type === "owner-changed") {
          // 控制权转移：接管方之外的端立刻变成"照抄尺寸"，不再按自己屏幕改 PTY
          const patchOwner = (list: TerminalSession[]) =>
            list.map((s) => (s.id === ev.session_id ? { ...s, owner: ev.owner } : s));
          useTerminalStore.setState((state) => ({
            sessions: patchOwner(state.sessions),
            panelSessions: patchOwner(state.panelSessions),
          }));
        } else if (ev.type === "resized") {
          // 尺寸广播：owner 改了 PTY 列数 → 所有端照抄，避免一端按宽列画、一端按窄列画
          // （各端屏幕尺寸不同只会影响"看得见多少"，不影响进程实际列数）。
          useTerminalStore.setState((state) => ({
            sessionSizes: {
              ...state.sessionSizes,
              [ev.session_id]: { cols: ev.cols, rows: ev.rows },
            },
          }));
        }
      });
      useTerminalStore.setState({ sessionSyncUnlisten: unlisten });
    } catch {
      // 订阅失败静默处理（不影响桌面端正常使用）
    }
  },

  // ===== 底部面板终端方法 =====
  createPanelSession: async (projectId, cwd, title, startupCmd, envVars, shell) => {
    const normalizedInputShell = normalizeShellKey(shell);
    const normalizedDefaultShell = normalizeShellKey(useSettingsStore.getState().defaultShell);
    const resolvedShell = normalizedInputShell ?? (projectId ? null : (normalizedDefaultShell ?? null));

    let sessionId: string;
    try {
      sessionId = await terminalCreate({
        cols: loadLastTermSize().cols,
        rows: loadLastTermSize().rows,
        cwd: cwd ?? null,
        envVars: envVars ?? null,
        shell: resolvedShell,
        panel: true,
        startupCmd: startupCmd ?? null,
      });
    } catch (err) {
      toast.error("创建面板终端失败", { description: String(err) });
      throw err;
    }

    const session: TerminalSession = {
      id: sessionId,
      projectId,
      title: title ?? "Terminal",
      cwd,
      shell: resolvedShell,
      envVars,
      startupCmd,
      owner: myEnd(),
    };

    const unlisten = await onPtyStatus(sessionId, (payload) => {
      const status = payload.status as SessionStatus;
      set((state) => ({
        sessionStatuses: { ...state.sessionStatuses, [sessionId]: status },
      }));
    });

    set((state) => {
      const newSessions = [...state.panelSessions, session];
      savePanelSessions(newSessions, sessionId);
      return {
        panelSessions: newSessions,
        panelActiveSessionId: sessionId,
        sessionStatuses: { ...state.sessionStatuses, [sessionId]: "running" },
        statusListeners: { ...state.statusListeners, [sessionId]: unlisten },
      };
    });
    logWarn("[persist] createPanelSession saved", { id: sessionId, cwd: cwd ?? null, projectId: projectId ?? null, title: title ?? "Terminal" });

    if (startupCmd) {
      setTimeout(() => {
        terminalWrite(sessionId, startupCmd + "\r").catch(() => {});
      }, 500);
    }

    return sessionId;
  },

  createDefaultPanelSession: async (title) => {
    const cwd = await resolveDefaultNewTerminalCwd();
    return get().createPanelSession(undefined, cwd, title ?? "Terminal");
  },

  closePanelSession: async (id) => {
    // 墓碑：防止后�?PTY 仍活跃时刷新�?initSessionSync 重新注入
    const closedCwd = get().panelSessions.find((s) => s.id === id)?.cwd;
    markSessionDeleted(id, closedCwd);
    logWarn("[persist] closePanelSession", { id, cwd: closedCwd ?? null });
    get().statusListeners[id]?.();
    await terminalClose(id).catch(() => {});

    const currentSessions = get().panelSessions;
    const closedIdx = currentSessions.findIndex((s) => s.id === id);
    const remaining = currentSessions.filter((s) => s.id !== id);
    const newStatuses = { ...get().sessionStatuses };
    const newListeners = { ...get().statusListeners };
    delete newStatuses[id];
    delete newListeners[id];

    let newActiveId = get().panelActiveSessionId;
    if (get().panelActiveSessionId === id && remaining.length > 0) {
      // 选下一个，如果是最后一个则选前一�?
      const nextIdx = Math.min(closedIdx, remaining.length - 1);
      newActiveId = remaining[nextIdx].id;
    }

    savePanelSessions(remaining, newActiveId);
    set({
      panelSessions: remaining,
      panelActiveSessionId: newActiveId,
      sessionStatuses: newStatuses,
      statusListeners: newListeners,
    });
  },

  setPanelActiveSession: (id) => {
    set({ panelActiveSessionId: id });
    savePanelSessions(get().panelSessions, id);
  },

  restorePanelSessions: async () => {
    const { sessions: savedData, activeId: savedActiveId } = loadPanelSessionsData();
    if (savedData.length === 0) return;

    const newSessions: TerminalSession[] = [];
    for (const sd of savedData) {
      const normalizedShell = normalizeShellKey(sd.shell);
      const resolvedShell = normalizedShell ?? (sd.projectId ? null : normalizeShellKey(useSettingsStore.getState().defaultShell) ?? null);

      let sessionId: string;
      try {
        sessionId = await terminalCreate({
          cols: loadLastTermSize().cols,
          rows: loadLastTermSize().rows,
          cwd: sd.cwd ?? null,
          envVars: sd.envVars ?? null,
          shell: resolvedShell,
          panel: true, // 保持面板会话身份，避�?initSessionSync 把它当主栏会话重复注�?
        });
      } catch {
        continue;
      }

      const unlisten = await onPtyStatus(sessionId, (payload) => {
        const status = payload.status as SessionStatus;
        useTerminalStore.setState((state) => ({
          sessionStatuses: { ...state.sessionStatuses, [sessionId]: status },
        }));
      });

      const session: TerminalSession = {
        id: sessionId,
        projectId: sd.projectId,
        title: sd.title ?? "Terminal",
        cwd: sd.cwd,
        shell: resolvedShell,
        envVars: sd.envVars,
        startupCmd: sd.startupCmd,
      };

      newSessions.push(session);

      useTerminalStore.setState((state) => ({
        sessionStatuses: { ...state.sessionStatuses, [sessionId]: "running" },
        statusListeners: { ...state.statusListeners, [sessionId]: unlisten },
      }));

      if (sd.startupCmd) {
        setTimeout(() => {
          terminalWrite(sessionId, sd.startupCmd + "\r").catch(() => {});
        }, 500);
      }
    }

    if (newSessions.length > 0) {
      const activeId = savedActiveId && newSessions.find((s) => s.id === savedActiveId)
        ? savedActiveId
        : newSessions[newSessions.length - 1].id;
      set({
        panelSessions: newSessions,
        panelActiveSessionId: activeId,
      });
    }
  },
}));
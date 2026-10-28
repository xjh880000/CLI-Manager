/**
 * 会话实时视图（DSH 式「记录文件」模式）。
 *
 * 为什么需要它：一个 PTY 进程只有一个宽度。桌面端开着 120 列的会话，手机在 390px
 * 屏幕上如果也用 xterm 直接看，只能看到横向被截断的 TUI，既看不清也不能改宽度
 * （改宽度就会把桌面端的画面重画成窄列，满屏叠字）。
 *
 * 这个视图改读 Claude Code / Codex 自己写的 transcript（.jsonl 记录文件），
 * 按手机屏幕宽度重新排版 —— 每台设备渲染自己的尺寸，共享的是同一份对话内容。
 * 输入仍然写进同一个 PTY 的 stdin（写输入不改变宽度），所以两端可以同时说话、实时同步。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  historyGetSession,
  historyListSessions,
  terminalWrite,
  onPtyOutput,
} from "../lib/api";
import type {
  HistoryMessage,
  HistorySessionDetail,
  HistorySessionSummary,
} from "../lib/types";
import { useTerminalStore } from "../stores/terminalStore";
import { logWarn } from "../lib/logger";

export interface ConversationRef {
  id: string;
  source: "claude" | "codex";
}

/**
 * 从启动命令里认出「这个终端正在跑哪条会话」。
 * 例：`claude --resume 0f6b41a-...` / `codex resume 0f6b41a-...`
 */
export function extractConversationRef(startupCmd?: string | null): ConversationRef | null {
  if (!startupCmd) return null;
  const text = startupCmd.trim();
  if (!text) return null;
  const claude = text.match(/claude\b[^\n]*?(?:--resume|-r|--continue)\s+([0-9a-zA-Z_-]{8,})/);
  if (claude) return { id: claude[1], source: "claude" };
  const codex = text.match(/codex\b[^\n]*?resume\s+([0-9a-zA-Z_-]{6,})/);
  if (codex) return { id: codex[1], source: "codex" };
  return null;
}

/** 手机/窄屏才默认用「对话」视图（桌面上 xterm 本来就合适）。 */
export function isNarrowScreen(): boolean {
  return typeof window !== "undefined" && window.innerWidth <= 768;
}

const ANSI_OSC = new RegExp("\\x1b\\][^\\x07]*\\x07", "g");
const ANSI_CSI = new RegExp("\\x1b\\[[0-9;?]*[ -/]*[@-~]", "g");
const ANSI_ESC = new RegExp("\\x1b[@-Z\\\\-_]", "g");
const CTRL_CHARS = new RegExp("[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]", "g");

/** 去掉 ANSI 控制序列：只给"实时输出"那一行看，不需要颜色/光标定位。 */
function stripAnsi(text: string): string {
  return text
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(ANSI_ESC, "")
    .replace(CTRL_CHARS, "");
}

function roleLabel(role: string): string {
  switch (role) {
    case "user":
      return "你";
    case "assistant":
      return "助手";
    case "system":
      return "系统";
    case "tool":
      return "工具";
    default:
      return role;
  }
}

interface Props {
  sessionId: string;
  conversation: ConversationRef;
}

export function LiveConversation({ sessionId, conversation }: Props) {
  const [detail, setDetail] = useState<HistorySessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  /**
   * 最新一行原始输出（ANSI 剥掉）。转录不是逐字落盘的（Claude Code 一轮回复结束才写文件），
   * 只等轮询会让手机端"看着像卡死"，这一行用来证明它正在干活。
   */
  const [liveLine, setLiveLine] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  /** 第一次在列表里认领到该会话后记住位置，之后只读它，不再反复扫全量列表。 */
  const targetRef = useRef<HistorySessionSummary | null>(null);
  const running = useTerminalStore((s) => s.sessionStatuses[sessionId] === "running");

  // 轮询 transcript。两层节流，避免手机走 frp 时每 2 秒拉一次整份会话：
  //  ① 先只拉「会话列表」（摘要，后端按 mtime/size 缓存，很轻），拿到 updated_at + message_count；
  //  ② 只有这两个值变了（说明文件真的写了新内容）才去拉完整消息。
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    /** 上一次已拉取的版本签名，用来跳过没变化的整份拉取 */
    let lastSig = "";
    let attempts = 0;

    const tick = async () => {
      attempts++;
      try {
        const target = targetRef.current;
        // 已经认领会话时，列表只用来判断"有没有新内容"，4 秒扫一次就够
        // 找不到会话时（比如 --resume 的 id 对应的记录文件不在本机）不要把 CPU 烧在扫描上：
        // 前 30 次（约 1 分钟）每 2 秒找一次，之后降到每 10 秒一次。
        const shouldScanList = target
          ? attempts % 2 === 1
          : attempts <= 30 || attempts % 5 === 0;
        if (shouldScanList) {
          const list = (await historyListSessions(null, null, 300)) as HistorySessionSummary[];
          const found = list.find((item) => item.session_id === conversation.id) ?? null;
          if (found) {
            if (!targetRef.current) {
              logWarn("[live-conversation] session located", {
                id: conversation.id,
                file: found.file_path,
              });
            }
            targetRef.current = found;
            const sig = `${found.updated_at}:${found.message_count}`;
            if (sig !== lastSig) {
              const next = (await historyGetSession(
                found.file_path,
                found.source,
                found.project_key
              )) as HistorySessionDetail;
              lastSig = sig;
              if (!cancelled) {
                setDetail(next);
                setError(null);
              }
            }
          }
        }
      } catch (err) {
        if (!cancelled) setError(String(err));
      }
      if (!cancelled) {
        const delay = targetRef.current || attempts <= 30 ? 2000 : 10000;
        timer = window.setTimeout(tick, delay);
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [conversation.id]);

  // 实时行：订阅同一份 PTY 输出，节流成 700ms 更新一次（只读，不写 PTY，不影响任何一端尺寸）
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let raw = "";
    const decoder = new TextDecoder("utf-8");

    void onPtyOutput(sessionId, (base64) => {
      try {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        raw += decoder.decode(bytes);
      } catch {
        return;
      }
      if (raw.length > 4000) raw = raw.slice(-2000);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    const timer = window.setInterval(() => {
      const lines = stripAnsi(raw)
        .split(/\r\n|\n|\r/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length === 0) return;
      const last = lines[lines.length - 1];
      setLiveLine(last.length > 160 ? last.slice(-160) : last);
    }, 700);

    return () => {
      disposed = true;
      unlisten?.();
      window.clearInterval(timer);
    };
  }, [sessionId]);

  const messages: HistoryMessage[] = detail?.messages ?? [];

  // 新消息到达时：只在用户本来就贴着底部时才自动滚到底，别打断向上翻看
  useEffect(() => {
    const el = listRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending) return;
    if (!running) {
      setError("该终端已退出，无法发送");
      return;
    }
    setSending(true);
    try {
      await terminalWrite(sessionId, `${text}\r`);
      setDraft("");
      stickToBottomRef.current = true;
    } catch (err) {
      setError(`发送失败：${String(err)}`);
    } finally {
      setSending(false);
    }
  }, [draft, running, sending, sessionId]);

  return (
    <div className="ui-live-conv">
      <div ref={listRef} className="ui-live-conv-list" onScroll={handleScroll}>
        {messages.length === 0 && !error && (
          <div className="ui-live-conv-empty">
            {targetRef.current ? "正在读取会话记录…" : "等待会话记录落盘…"}
          </div>
        )}
        {messages.map((msg, idx) => (
          <div
            key={`${idx}-${msg.timestamp ?? ""}`}
            className={`ui-live-conv-msg ui-live-conv-${msg.role}`}
          >
            <div className="ui-live-conv-role">{roleLabel(msg.role)}</div>
            <pre>{msg.content}</pre>
          </div>
        ))}
        {error && <div className="ui-live-conv-error">{error}</div>}
      </div>

      {liveLine && (
        <div className="ui-live-conv-live">
          <span className="ui-live-conv-live-dot" />
          <span className="ui-live-conv-live-text">{liveLine}</span>
        </div>
      )}

      <div className="ui-live-conv-input">
        <textarea
          value={draft}
          placeholder={running ? "输入内容，回车发送" : "终端已退出"}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button type="button" onClick={() => void send()} disabled={sending || !draft.trim()}>
          发送
        </button>
      </div>
    </div>
  );
}

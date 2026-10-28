import { useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { HistorySessionView, HistorySource } from "../../lib/types";
import { SessionRow } from "./SessionRow";

/** 项目默认展示的会话条数（默认展示 3 条）。 */
export const SESSION_DEFAULT_LIMIT = 3;

export interface ProjectSessionsProps {
  /** 该项目关联的历史会话（已按更新时间倒序）。 */
  sessions: HistorySessionView[];
  /** 当前选中的数据源（用于显示来源标记）。 */
  source: "all" | HistorySource;
  /** 会话行点击：在项目目录打开对应 CLI 终端并 resume 到该会话。 */
  onOpenSession: (session: HistorySessionView) => void;
  /** 右键会话：置顶 / 重命名 / 在历史中打开。 */
  onContextMenuSession?: (e: ReactMouseEvent, session: HistorySessionView) => void;
  /** 当前终端正打开的历史会话 session_id 集合。 */
  activeSessionIds?: Set<string>;
  /** 正在行内重命名的会话 key。 */
  renamingSessionKey?: string | null;
  onRenameConfirm?: (session: HistorySessionView, name: string) => void;
  onRenameCancel?: () => void;
  /** 是否正在加载。 */
  loading?: boolean;
  /** 密度。 */
  density?: "compact" | "comfortable";
  /** 会话行左缩进（由父级根据项目名起始位置计算，保证缩进在项目名右侧）。 */
  indent?: number;
}

/**
 * 单个项目的「近期对话」折叠区。
 * 默认显示最近 SESSION_DEFAULT_LIMIT 条；项目节点前的箭头展开后显示
 * SESSION_EXPAND_LIMIT 条，超过再显示「展开 N 条」。
 * 会话行：来源徽标 + 标题（截断）+ 右侧相对时间；hover 显示完整标题与绝对时间。
 */
export function ProjectSessions({
  sessions,
  source,
  onOpenSession,
  onContextMenuSession,
  activeSessionIds,
  renamingSessionKey = null,
  onRenameConfirm,
  onRenameCancel,
  loading = false,
  density = "comfortable",
  indent,
}: ProjectSessionsProps) {
  const [showAll, setShowAll] = useState(false);
  const compact = density === "compact";
  // 相对时间每 60 秒走一格：否则「刚刚」会一直停在组件挂载的那一刻，
  // 列表不刷新时时间标签也不会变（配合 20 秒会话轮询）。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const padLeft = indent ?? (compact ? 24 : 30);

  if (loading) {
    return (
      <div
        className={`ui-session-list flex flex-col ${compact ? "gap-0.5 py-0.5" : "gap-0.5 py-1"}`}
        style={{ paddingLeft: padLeft }}
      >
        <div className="ui-session-loading text-[11px] text-text-muted">加载近期对话…</div>
      </div>
    );
  }

  // 无会话时不渲染，避免空占位挤压侧边栏空间。
  if (sessions.length === 0) {
    return null;
  }

  const visible = showAll ? sessions : sessions.slice(0, SESSION_DEFAULT_LIMIT);
  const hiddenCount = sessions.length - visible.length;

  return (
    <div
      className={`ui-session-list flex flex-col ${compact ? "gap-0.5 py-0.5" : "gap-0.5 py-1"}`}
      style={{ paddingLeft: padLeft }}
      role="group"
      aria-label="近期对话"
    >
      {visible.map((session) => (
        <SessionRow
          key={session.sessionKey}
          session={session}
          now={now}
          compact={compact}
          showSource={source === "all"}
          active={activeSessionIds?.has(session.session_id) ?? false}
          marker={activeSessionIds?.has(session.session_id) ? "open" : null}
          pinned={session.starred}
          renaming={renamingSessionKey === session.sessionKey}
          onRenameConfirm={(name) => onRenameConfirm?.(session, name)}
          onRenameCancel={onRenameCancel}
          onClick={() => onOpenSession(session)}
          onContextMenu={(e) => onContextMenuSession?.(e, session)}
        />
      ))}

      {hiddenCount > 0 && (
        <button
          type="button"
          className={`ui-session-overflow inline-flex items-center gap-0.5 self-start rounded px-1 text-[10px] font-medium text-text-muted transition-colors hover:text-text-primary ${
            compact ? "py-0.5" : "py-1"
          }`}
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? "收起" : `展开 ${hiddenCount} 条`}
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            style={{ transform: showAll ? "rotate(180deg)" : "none", transition: "transform 150ms" }}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      )}
    </div>
  );
}

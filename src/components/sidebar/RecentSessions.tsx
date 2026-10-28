import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { HistorySessionView, HistorySource } from "../../lib/types";
import { SessionRow } from "./SessionRow";
import { ChevronRight, Pin } from "../icons";

/** 最近列表默认展示条数（与 DSH 的「最近」一致：先露 8 条，其余展开）。 */
export const RECENT_DEFAULT_LIMIT = 8;
const PINNED_EXPANDED_KEY = "sidebar.pinnedExpanded";

export interface RecentSessionsProps {
  /** 全量会话（已按数据源过滤、按 updated_at 倒序）。 */
  sessions: HistorySessionView[];
  /** sessionKey -> 项目名，用于跨项目列表里的项目标签。 */
  projectNameBySessionKey: Map<string, string>;
  /** 当前终端正打开的历史会话 session_id 集合。 */
  activeSessionIds: Set<string>;
  /** 侧边栏搜索框内容（项目名 / 会话标题都能匹配）。 */
  searchQuery: string;
  /** 当前数据源（all 时显示 C/X 徽标）。 */
  source: "all" | HistorySource;
  loading: boolean;
  density: "compact" | "comfortable";
  onOpenSession: (session: HistorySessionView) => void;
  onContextMenuSession: (e: ReactMouseEvent, session: HistorySessionView) => void;
  renamingSessionKey: string | null;
  onRenameConfirm: (session: HistorySessionView, name: string) => void;
  onRenameCancel: () => void;
}

/**
 * 侧边栏上半部分的「最近」区：
 * - 置顶会话：复用历史会话的 starred（收藏）数据，折叠区 + 数量；
 * - 最近列表：跨项目按更新时间倒序，默认 8 条，可展开；
 * - 置顶项同时保留在最近列表里（与 DSH 默认行为一致），用图钉区分。
 */
export function RecentSessions({
  sessions,
  projectNameBySessionKey,
  activeSessionIds,
  searchQuery,
  source,
  loading,
  density,
  onOpenSession,
  onContextMenuSession,
  renamingSessionKey,
  onRenameConfirm,
  onRenameCancel,
}: RecentSessionsProps) {
  const compact = density === "compact";
  const [showAll, setShowAll] = useState(false);
  const [pinnedExpanded, setPinnedExpanded] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(PINNED_EXPANDED_KEY);
      return raw === null ? true : raw === "1";
    } catch {
      return true;
    }
  });
  // 相对时间每 60 秒走一格，列表不刷新时「刚刚」也不会停住。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const togglePinnedExpanded = () => {
    setPinnedExpanded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(PINNED_EXPANDED_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const query = searchQuery.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!query) return sessions;
    return sessions.filter((session) => {
      const projectName = projectNameBySessionKey.get(session.sessionKey) ?? "";
      return (
        (session.displayTitle || session.title).toLowerCase().includes(query) ||
        projectName.toLowerCase().includes(query)
      );
    });
  }, [sessions, query, projectNameBySessionKey]);

  const pinned = useMemo(() => filtered.filter((session) => session.starred), [filtered]);
  const visible = query
    ? filtered
    : filtered.slice(0, showAll ? filtered.length : RECENT_DEFAULT_LIMIT);
  const hiddenCount = filtered.length - visible.length;

  if (loading && sessions.length === 0) {
    return (
      <div className="ui-recent-scroll">
        <div className="ui-session-empty">加载近期会话…</div>
      </div>
    );
  }

  return (
    <div className="ui-recent-shell">
      <div className="ui-sidebar-section-head">
        <span className="ui-sidebar-section-title">最近</span>
        <span className="ui-sidebar-section-count">{filtered.length}</span>
        <span className="ui-sidebar-section-hint">按更新时间</span>
      </div>

      <div className="ui-recent-scroll">
        {pinned.length > 0 && (
          <div className="ui-pinned-block">
            <button
              type="button"
              className="ui-pinned-head ui-focus-ring"
              onClick={togglePinnedExpanded}
              aria-expanded={pinnedExpanded}
              title={pinnedExpanded ? "收起置顶会话" : "展开置顶会话"}
            >
              <ChevronRight
                size={11}
                strokeWidth={2}
                style={{
                  transform: pinnedExpanded ? "rotate(90deg)" : "none",
                  transition: "transform 150ms",
                }}
              />
              <Pin size={11} strokeWidth={1.7} />
              <span>置顶会话</span>
              <span className="ui-pinned-count">{pinned.length}</span>
            </button>
            {pinnedExpanded && (
              <div className="ui-pinned-list">
                {pinned.map((session) => (
                  <SessionRow
                    key={`pinned:${session.sessionKey}`}
                    session={session}
                    now={now}
                    compact={compact}
                    showSource={source === "all"}
                    projectName={projectNameBySessionKey.get(session.sessionKey)}
                    pinned
                    active={activeSessionIds.has(session.session_id)}
                    marker={activeSessionIds.has(session.session_id) ? "open" : null}
                    renaming={
                      renamingSessionKey === session.sessionKey &&
                      // 同一条会话也出现在下面的最近列表里时，只让最近列表渲染输入框。
                      !visible.some((item) => item.sessionKey === session.sessionKey)
                    }
                    onRenameConfirm={(name) => onRenameConfirm(session, name)}
                    onRenameCancel={onRenameCancel}
                    onClick={() => onOpenSession(session)}
                    onContextMenu={(e) => onContextMenuSession(e, session)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {visible.length === 0 ? (
          <div className="ui-session-empty">
            {query ? "无匹配会话" : "暂无会话，聊完会自动出现在这里"}
          </div>
        ) : (
          visible.map((session) => (
            <SessionRow
              key={session.sessionKey}
              session={session}
              now={now}
              compact={compact}
              showSource={source === "all"}
              projectName={projectNameBySessionKey.get(session.sessionKey)}
              pinned={session.starred}
              active={activeSessionIds.has(session.session_id)}
              marker={activeSessionIds.has(session.session_id) ? "open" : null}
              renaming={renamingSessionKey === session.sessionKey}
              onRenameConfirm={(name) => onRenameConfirm(session, name)}
              onRenameCancel={onRenameCancel}
              onClick={() => onOpenSession(session)}
              onContextMenu={(e) => onContextMenuSession(e, session)}
            />
          ))
        )}

        {hiddenCount > 0 && (
          <button
            type="button"
            className="ui-session-overflow inline-flex items-center gap-0.5 self-start rounded px-1 py-0.5 text-[10px] font-medium text-text-muted transition-colors hover:text-text-primary"
            onClick={() => setShowAll(true)}
          >
            展开其余 {hiddenCount} 个会话
            <ChevronRight size={10} strokeWidth={2.5} style={{ transform: "rotate(90deg)" }} />
          </button>
        )}
        {showAll && filtered.length > RECENT_DEFAULT_LIMIT && !query && (
          <button
            type="button"
            className="ui-session-overflow inline-flex items-center gap-0.5 self-start rounded px-1 py-0.5 text-[10px] font-medium text-text-muted transition-colors hover:text-text-primary"
            onClick={() => setShowAll(false)}
          >
            收起
            <ChevronRight size={10} strokeWidth={2.5} style={{ transform: "rotate(-90deg)" }} />
          </button>
        )}
      </div>
    </div>
  );
}

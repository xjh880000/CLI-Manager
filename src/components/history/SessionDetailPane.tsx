import { ArrowLeft, BookCopy, GitCompare, Star, X } from "lucide-react";
import type { HistoryMessage, HistorySessionDetail, HistorySessionView } from "../../lib/types";
import { EmptyState } from "../ui/EmptyState";
import { MetaEditor } from "./MetaEditor";
import { formatTime, highlightText, makeSessionLabel, roleBadge } from "./historyViewUtils";
import { useEffect, type RefObject } from "react";

interface SessionDetailPaneProps {
  activeView: HistorySessionView | null;
  activeSession: HistorySessionDetail | null;
  loadingSessionDetail: boolean;
  aliasDraft: string;
  tagsDraft: string;
  sessionQuery: string;
  matchIndices: number[];
  matchCursor: number;
  focusedMessageIndex: number | null;
  visibleMessages: HistoryMessage[];
  visibleMessageCount: number;
  hasMoreMessages: boolean;
  totalMessageCount: number;
  messageListRef: RefObject<HTMLDivElement | null>;
  sessionSearchRef: RefObject<HTMLInputElement | null>;
  messageRefs: RefObject<Record<number, HTMLDivElement | null>>;
  onMessageListScroll: () => void;
  onAliasDraftChange: (value: string) => void;
  onTagsDraftChange: (value: string) => void;
  onSessionQueryChange: (value: string) => void;
  onSaveMeta: () => void;
  onJumpPrev: () => void;
  onJumpNext: () => void;
  onOpenPrompt: () => void;
  onOpenDiff: () => void;
  onToggleStar: () => void;
  onLoadMoreMessages: () => void;
  /** 移动端专用：返回会话列表 / 关闭历史工作区（桌面端隐藏） */
  onOpenList: () => void;
  onCloseHistory: () => void;
}

export function SessionDetailPane({
  activeView,
  activeSession,
  loadingSessionDetail,
  aliasDraft,
  tagsDraft,
  sessionQuery,
  matchIndices,
  matchCursor,
  focusedMessageIndex,
  visibleMessages,
  visibleMessageCount,
  hasMoreMessages,
  totalMessageCount,
  messageListRef,
  sessionSearchRef,
  messageRefs,
  onMessageListScroll,
  onAliasDraftChange,
  onTagsDraftChange,
  onSessionQueryChange,
  onSaveMeta,
  onJumpPrev,
  onJumpNext,
  onOpenPrompt,
  onOpenDiff,
  onToggleStar,
  onLoadMoreMessages,
  onOpenList,
  onCloseHistory,
}: SessionDetailPaneProps) {
  // 滚轮加速：默认滚一格只挪一点，放大滚动距离（主流 Web App 做法，Ctrl/Cmd+滚轮缩放除外）
  useEffect(() => {
    const el = messageListRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy = e.deltaY * 48; // 行 → 像素
      else if (e.deltaMode === 2) dy = e.deltaY * 40; // 页 → 像素
      if (Math.abs(dy) < 1) return;
      e.preventDefault();
      el.scrollTop += dy * 2.5;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [messageListRef]);

  if (!activeView) {
    return (
      <div className="row-span-2 flex min-h-0 items-center justify-center">
        <EmptyState
          icon={<BookCopy size={34} strokeWidth={1.5} />}
          title="未选择会话"
          description="从左侧选择会话查看详情"
        />
      </div>
    );
  }

  return (
    <>
      <div className="ui-history-detail-top [grid-row:1] min-h-0 shrink-0 overflow-y-auto p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-text-primary">{activeView.displayTitle}</h3>
            <div className="ui-dev-label mt-1 text-[11px] text-text-muted">
              {activeView.source} · {makeSessionLabel(activeView)} · 更新于 {formatTime(activeView.updated_at)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* 移动端：返回会话列表 / 关闭历史（桌面端由 CSS 隐藏） */}
            <button
              onClick={onOpenList}
              aria-label="返回会话列表"
              className="ui-flat-action ui-toolbar-button ui-toolbar-button-compact ui-history-back-to-list"
              title="返回会话列表"
            >
              <ArrowLeft size={12} />
              列表
            </button>
            <button
              onClick={onCloseHistory}
              aria-label="关闭历史会话面板"
              className="ui-flat-action ui-toolbar-button ui-toolbar-button-compact ui-history-close-btn"
              title="关闭历史"
            >
              <X size={12} />
              关闭
            </button>
            <button
              onClick={onOpenPrompt}
              aria-label="打开历史 Prompt 库"
              className="ui-flat-action ui-toolbar-button ui-toolbar-button-compact"
              title="历史 Prompt 库"
            >
              <BookCopy size={12} />
              历史Prompt
            </button>
            <button
              onClick={onOpenDiff}
              aria-label="打开 Diff 视图"
              className="ui-flat-action ui-toolbar-button ui-toolbar-button-compact"
              title="Diff 视图"
            >
              <GitCompare size={12} />
              Diff
            </button>
            <button
              onClick={onToggleStar}
              aria-label={activeView.starred ? "取消收藏会话" : "收藏会话"}
              className="ui-flat-action ui-toolbar-button ui-toolbar-button-compact"
              style={{ color: activeView.starred ? "var(--warning)" : undefined }}
              title="收藏"
            >
              <Star size={12} fill={activeView.starred ? "currentColor" : "none"} />
              {activeView.starred ? "已收藏" : "收藏"}
            </button>
          </div>
        </div>

        <MetaEditor
          aliasDraft={aliasDraft}
          tagsDraft={tagsDraft}
          sessionQuery={sessionQuery}
          sessionSearchRef={sessionSearchRef}
          matchCursor={matchCursor}
          matchCount={matchIndices.length}
          onAliasDraftChange={onAliasDraftChange}
          onTagsDraftChange={onTagsDraftChange}
          onSessionQueryChange={onSessionQueryChange}
          onSaveMeta={onSaveMeta}
          onJumpPrev={onJumpPrev}
          onJumpNext={onJumpNext}
        />
      </div>

      <div ref={messageListRef} onScroll={onMessageListScroll} className="ui-history-message-list [grid-row:2] min-h-0 h-full overflow-x-hidden overflow-y-auto p-3 space-y-2.5">
        {loadingSessionDetail && <div className="text-xs text-text-muted">正在读取会话详情...</div>}

        {!loadingSessionDetail && activeSession?.messages.length === 0 && (
          <div className="text-xs text-text-muted">当前会话没有可显示的消息</div>
        )}

        {!loadingSessionDetail &&
          visibleMessages.map((msg, idx) => {
            const isMatched = matchIndices.includes(idx);
            const isFocused = focusedMessageIndex === idx;
            const badge = roleBadge(msg.role);
            return (
              <div
                key={`${msg.role}-${idx}`}
                ref={(el) => {
                  messageRefs.current[idx] = el;
                }}
                className="ui-history-message-card p-2.5"
                style={{
                  borderColor: isFocused ? "var(--warning)" : isMatched ? "var(--accent)" : "var(--border)",
                }}
              >
                <div className="ui-dev-label mb-1 flex items-center justify-between text-[11px] text-text-muted">
                  <span
                    className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide"
                    style={{
                      color: badge.color,
                      backgroundColor: badge.bg,
                      border: `1px solid ${badge.border}`,
                    }}
                  >
                    {badge.label}
                  </span>
                  <span>{msg.timestamp ?? "-"}</span>
                </div>
                <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs text-text-primary">
                  {highlightText(msg.content, sessionQuery)}
                </pre>
              </div>
            );
          })}

        {!loadingSessionDetail && hasMoreMessages && (
          <button onClick={onLoadMoreMessages} className="ui-btn w-full" aria-label="加载更多消息">
            加载更多消息 ({visibleMessageCount}/{totalMessageCount})
          </button>
        )}
      </div>
    </>
  );
}

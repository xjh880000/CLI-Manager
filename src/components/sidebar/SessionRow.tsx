import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { HistorySessionView, HistorySource } from "../../lib/types";
import { absoluteTimeLabel, relativeTimeLabel } from "../../lib/relativeTime";
import { Pin } from "../icons";

/** 会话行左侧的状态标记：P1 只有「终端已打开」，P2 会加未读/待回。 */
export type SessionMarker = "unread" | "todo" | "open" | null;

const SOURCE_LABEL: Record<HistorySource, string> = {
  claude: "Claude",
  codex: "Codex",
};

function SourceBadge({ source }: { source: HistorySource }) {
  const claude = source === "claude";
  return (
    <span
      className="ui-session-source-badge inline-flex shrink-0 items-center rounded px-1 py-px text-[9px] font-semibold leading-tight"
      data-source={source}
      title={SOURCE_LABEL[source]}
    >
      {claude ? "C" : "X"}
    </span>
  );
}

function Marker({ marker }: { marker: SessionMarker }) {
  if (!marker) return null;
  if (marker === "todo") {
    return (
      <span className="ui-session-marker" data-kind="todo" title="已读待回：你看过了但还没接话">
        ⚑
      </span>
    );
  }
  return (
    <span
      className="ui-session-marker"
      data-kind={marker}
      title={marker === "unread" ? "未读：它答完了你还没看" : "终端已打开"}
    />
  );
}

function RenameRow({
  initial,
  compact,
  onConfirm,
  onCancel,
}: {
  initial: string;
  compact: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  // Esc 取消后输入框卸载时可能还会触发一次 blur：用标记拦住，避免「取消」又被当成确认。
  const cancelledRef = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const submit = () => {
    if (cancelledRef.current) return;
    const trimmed = value.trim();
    if (trimmed) onConfirm(trimmed);
    else onCancel();
  };

  return (
    <div className={`flex w-full items-center ${compact ? "px-1 py-0.5" : "px-1.5 py-1"}`}>
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={submit}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") {
            cancelledRef.current = true;
            onCancel();
          }
        }}
        className="ui-tree-inline-input ui-focus-ring h-6 w-full px-1.5 text-[11px] outline-none"
        aria-label="重命名会话"
      />
    </div>
  );
}

export interface SessionRowProps {
  session: HistorySessionView;
  /** 由父级统一维护的当前时间，用于相对时间标签（避免每行一个定时器）。 */
  now: number;
  compact: boolean;
  /** 是否显示来源徽标（数据源为 all 时显示）。 */
  showSource: boolean;
  /** 跨项目列表里显示的项目名；项目树内部不传。 */
  projectName?: string;
  /** 是否已置顶（显示图钉）。 */
  pinned?: boolean;
  /** 当前终端是否正打开这条会话。 */
  active?: boolean;
  marker?: SessionMarker;
  /** 正在行内重命名。 */
  renaming?: boolean;
  onRenameConfirm?: (name: string) => void;
  onRenameCancel?: () => void;
  onClick: () => void;
  onContextMenu?: (e: ReactMouseEvent) => void;
}

/**
 * 统一会话行：来源徽标 + 状态点 + 图钉 + 标题 + 项目标签 + 相对时间。
 * 侧边栏「最近」「置顶」「项目近期对话」三处共用，保证样式和信息密度一致。
 */
export function SessionRow({
  session,
  now,
  compact,
  showSource,
  projectName,
  pinned = false,
  active = false,
  marker = null,
  renaming = false,
  onRenameConfirm,
  onRenameCancel,
  onClick,
  onContextMenu,
}: SessionRowProps) {
  const title = session.displayTitle || session.title || "未命名会话";

  // 手机上没有右键：长按 500ms 弹同一套「置顶 / 重命名 / 更多」菜单。
  // 手指移动超过 10px 视为滚动，取消长按；长按触发后浏览器补发的 click 要拦掉，
  // 否则菜单刚弹出就被"打开会话"覆盖。
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const clearLongPress = () => {
    if (longPressRef.current) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  };

  if (renaming) {
    return (
      <RenameRow
        initial={title}
        compact={compact}
        onConfirm={(name) => onRenameConfirm?.(name)}
        onCancel={() => onRenameCancel?.()}
      />
    );
  }

  return (
    <button
      type="button"
      className={`ui-session-row ui-focus-ring group/srow flex w-full items-center gap-1.5 rounded-md text-left transition-colors ${
        compact ? "px-1 py-0.5 text-[11px]" : "px-1.5 py-1 text-[12px]"
      }`}
      data-active={active ? "true" : "false"}
      title={`${title}\n${absoluteTimeLabel(session.updated_at)}${
        projectName ? `\n项目：${projectName}` : ""
      }\n右键 / 长按：置顶 / 重命名 / 更多`}
      onClick={(e) => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onClick();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e);
      }}
      onTouchStart={(e) => {
        if (e.touches.length !== 1 || !onContextMenu) return;
        const touch = e.touches[0];
        const x = touch.clientX;
        const y = touch.clientY;
        clearLongPress();
        longPressRef.current = {
          x,
          y,
          timer: window.setTimeout(() => {
            longPressRef.current = null;
            suppressClickRef.current = true;
            // 有些浏览器长按后不会再补发 click；到点强制复位，避免吞掉下一次正常点击
            window.setTimeout(() => {
              suppressClickRef.current = false;
            }, 800);
            navigator.vibrate?.(10);
            // 父级只用到 preventDefault / stopPropagation / clientX / clientY
            onContextMenu({
              preventDefault() {},
              stopPropagation() {},
              clientX: x,
              clientY: y,
            } as unknown as ReactMouseEvent);
          }, 500),
        };
      }}
      onTouchMove={(e) => {
        const lp = longPressRef.current;
        if (!lp) return;
        const touch = e.touches[0];
        if (!touch || Math.abs(touch.clientX - lp.x) > 10 || Math.abs(touch.clientY - lp.y) > 10) {
          clearLongPress();
        }
      }}
      onTouchEnd={clearLongPress}
      onTouchCancel={clearLongPress}
    >
      {showSource && <SourceBadge source={session.source} />}
      <Marker marker={marker} />
      {pinned && (
        <span className="ui-session-pin" title="已置顶" aria-label="已置顶">
          <Pin size={10} strokeWidth={1.7} />
        </span>
      )}
      <span className="block min-w-0 flex-1 truncate text-text-secondary group-hover/srow:text-text-primary">
        {title}
      </span>
      {projectName && <span className="ui-session-project-tag">{projectName}</span>}
      <span className="ui-session-time shrink-0 text-[10px] text-text-muted">
        {relativeTimeLabel(session.updated_at, now)}
      </span>
    </button>
  );
}

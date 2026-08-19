import { useEffect, useRef, useState } from "react";
import type { HistorySource } from "../../lib/types";
import { ChevronRight, FolderPlus, Plus } from "../icons";

type SessionSource = "all" | HistorySource;

const SOURCE_OPTIONS: { value: SessionSource; label: string }[] = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "all", label: "全部" },
];

interface SidebarHeaderProps {
  collapsed: boolean;
  density: "compact" | "comfortable";
  onToggleCollapse: () => void;
  onCreateGroup: () => void;
  onCreateProject: () => void;
  /** 近期对话数据源。 */
  sessionSource: SessionSource;
  onChangeSessionSource: (source: SessionSource) => void;
}

function SourceSwitcher({
  value,
  onChange,
  density,
}: {
  value: SessionSource;
  onChange: (source: SessionSource) => void;
  density: "compact" | "comfortable";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const compact = density === "compact";
  const current = SOURCE_OPTIONS.find((o) => o.value === value) ?? SOURCE_OPTIONS[0];

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative inline-flex">
      <button
        onClick={() => setOpen((v) => !v)}
        className={`ui-flat-action ui-session-source-switcher inline-flex items-center gap-0.5 font-medium ${
          compact ? "h-7 px-1.5 text-[10px]" : "h-8 px-2 text-[11px]"
        }`}
        title="切换近期对话数据源"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="ui-session-source-dot" data-source={value} />
        <span>{current.label}</span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 150ms" }}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div
          className="ui-session-source-menu absolute left-0 top-full z-30 mt-1 min-w-[110px] overflow-hidden rounded-lg border border-border bg-bg-secondary shadow-lg"
          role="listbox"
        >
          {SOURCE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              className={`flex w-full items-center gap-1.5 px-2.5 text-left transition-colors hover:bg-bg-tertiary ${
                compact ? "py-1 text-[11px]" : "py-1.5 text-xs"
              } ${opt.value === value ? "font-semibold text-text-primary" : "text-text-secondary"}`}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
            >
              <span className="ui-session-source-dot" data-source={opt.value} />
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function SidebarHeader({
  collapsed,
  density,
  onToggleCollapse,
  onCreateGroup,
  onCreateProject,
  sessionSource,
  onChangeSessionSource,
}: SidebarHeaderProps) {
  const compact = density === "compact";
  if (collapsed) {
    return (
      <div className={`flex flex-col items-center ${compact ? "gap-1 px-1.5 pb-1.5 pt-2.5" : "gap-1.5 px-2 pb-2 pt-3"}`}>
        <button
          onClick={onToggleCollapse}
          className={`ui-flat-action ui-toolbar-button-compact px-0 ${compact ? "h-7 w-7" : "h-8 w-8"}`}
          title="展开侧边栏"
          aria-label="展开侧边栏"
        >
          <ChevronRight size={14} strokeWidth={1.8} />
        </button>
        <button
          onClick={onCreateGroup}
          className={`ui-flat-action ui-toolbar-button-compact px-0 ${compact ? "h-7 w-7" : "h-8 w-8"}`}
          title="新建分组"
          aria-label="新建分组"
        >
          <FolderPlus size={14} strokeWidth={1.5} />
        </button>
        <button
          onClick={onCreateProject}
          className={`ui-flat-action ui-primary-action px-0 ${compact ? "h-7 w-7" : "h-8 w-8"}`}
          title="新建终端"
          aria-label="新建终端"
        >
          <Plus size={13} strokeWidth={2} />
        </button>
      </div>
    );
  }

  return (
    <div className={`flex items-center justify-between ${compact ? "px-2.5 pb-1.5 pt-2.5" : "px-3 pb-2 pt-3"}`}>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 text-[12px] font-semibold tracking-[0.03em] text-on-surface-variant">Projects</span>
        <SourceSwitcher value={sessionSource} onChange={onChangeSessionSource} density={density} />
      </div>
      <div className={`flex items-center ${compact ? "gap-0.5" : "gap-1"}`}>
        <button
          onClick={onToggleCollapse}
          className={`ui-flat-action ui-toolbar-button-compact px-0 ${compact ? "h-7 w-7" : "h-8 w-8"}`}
          title="折叠侧边栏"
          aria-label="折叠侧边栏"
        >
          <ChevronRight size={14} strokeWidth={1.8} className="rotate-180" />
        </button>
        <button
          onClick={onCreateGroup}
          className={`ui-flat-action ui-toolbar-button-compact ${compact ? "h-7 w-7 px-0" : "px-2.5 text-xs"}`}
          title="新建分组"
          aria-label="新建分组"
        >
          <FolderPlus size={14} strokeWidth={1.5} />
        </button>
        <button
          onClick={onCreateProject}
          className={`ui-flat-action ui-primary-action ui-toolbar-button-compact ${compact ? "h-7 px-2 text-[12px]" : "px-2.5 text-[12px]"}`}
          aria-label="新建终端"
        >
          + 新建
        </button>
      </div>
    </div>
  );
}

import { useEffect, useState, useRef, useCallback, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useTerminalStore, type SessionStatus } from "../stores/terminalStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useProjectStore } from "../stores/projectStore";
import { useGitStore } from "../stores/gitStore";
import { SplitTerminalView } from "./SplitTerminalView";
import { CommandTemplatePanel } from "./CommandTemplatePanel";
import { CommandHistoryPanel } from "./CommandHistoryPanel";
import { HistoryWorkspace } from "./HistoryWorkspace";
import { MobileTerminalKeys } from "./MobileTerminalKeys";
import { openWindowsTerminal } from "../lib/externalTerminal";
import { Terminal, Plus, Search, GitBranch } from "./icons";
import { EmptyState } from "./ui/EmptyState";
import { useHistoryStore } from "../stores/historyStore";
import { Portal } from "./ui/Portal";
import { getTerminalBackground } from "../lib/terminalThemes";

const STATUS_COLORS: Record<SessionStatus, string> = {
  running: "#9ece6a",
  exited: "#ff9e64",
  error: "#f7768e",
};

interface SortableTabProps {
  id: string;
  title: string;
  isActive: boolean;
  status: SessionStatus;
  onActivate: () => void;
  onClose: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
}

function SortableTab({ id, title, isActive, status, onActivate, onClose, onContextMenu }: SortableTabProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="ui-interactive ui-tab-trigger mx-1 flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-[12px] font-medium"
      data-selected={isActive ? "true" : "false"}
      onClick={onActivate}
      onContextMenu={onContextMenu}
      aria-selected={isActive}
      id={`terminal-tab-${id}`}
      {...attributes}
      {...listeners}
    >
      <span
        className="w-2 h-2 rounded-full shrink-0"
        style={{ backgroundColor: STATUS_COLORS[status] }}
        role="status"
        aria-label={`Terminal ${status}`}
        title={status}
      />
      <span className="max-w-[140px] truncate tracking-[0.01em]">{title}</span>
      <button
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        onPointerDown={(e) => e.stopPropagation()}
        className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded text-on-surface-variant opacity-60 transition-opacity hover:opacity-100"
        aria-label={`关闭终端 ${title}`}
        title={`关闭终端 ${title}`}
      >
        &times;
      </button>
    </div>
  );
}

export function TerminalTabs() {
  // Git 面板开关：直接接 gitStore 原生 togglePanel（此前该机制从未接任何按钮，
  // 手机端 Git 覆盖浮层关掉后无法重新打开）
  const gitPanelOpen = useGitStore((s) => s.isOpen);
  const toggleGitPanel = useGitStore((s) => s.togglePanel);
  const { sessions, activeSessionId, sessionStatuses, splits, loaded, setActive, closeSession, createDefaultSession, reorderSessions, splitTerminal, unsplitTerminal } = useTerminalStore();
  const projects = useProjectStore((s) => s.projects);
  const externalTerminalMode = useSettingsStore((s) => s.externalTerminalMode);
  const fontSize = useSettingsStore((s) => s.fontSize);
  const fontFamily = useSettingsStore((s) => s.fontFamily);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const terminalThemeMode = useSettingsStore((s) => s.terminalThemeMode);
  const terminalThemeName = useSettingsStore((s) => s.terminalThemeName);
  const lightThemePalette = useSettingsStore((s) => s.lightThemePalette);
  const darkThemePalette = useSettingsStore((s) => s.darkThemePalette);
  const historyOpen = useHistoryStore((s) => s.isOpen);
  const toggleHistory = useHistoryStore((s) => s.toggleHistory);
  const syncGitProject = useGitStore((s) => s.syncProject);
  const clearGitSelection = useGitStore((s) => s.clearSelection);
  const [contextMenu, setContextMenu] = useState<null | { sessionId: string; x: number; y: number }>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);


  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  // Auto-scroll active tab into view
  useEffect(() => {
    if (!activeSessionId) return;
    const el = document.getElementById(`terminal-tab-${activeSessionId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  }, [activeSessionId]);

  // Sync Git panel when active tab changes or sessions/projects load
  useEffect(() => {
    if (!loaded && sessions.length === 0) return;
    const activeSession = sessions.find((s) => s.id === activeSessionId);
    const project = activeSession?.projectId
      ? projects.find((p) => p.id === activeSession.projectId)
      : null;
    clearGitSelection();
    syncGitProject(project?.path);
  }, [activeSessionId, sessions, projects, loaded]);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      reorderSessions(active.id as string, over.id as string);
    }
  }, [reorderSessions]);

  const handleNewTab = async () => {
    if (externalTerminalMode === "external") {
      await openWindowsTerminal([{ title: "Terminal" }]);
      return;
    }
    // cwd 取设置里的「新终端默认目录」（未配置 = 系统默认目录）
    await createDefaultSession("Terminal");
  };

  useEffect(() => {
    if (!contextMenu) return;
    const handler = (e: Event) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(e.target as Node)) return;
      setContextMenu(null);
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("scroll", handler, true);
    window.addEventListener("resize", handler);
    window.addEventListener("keydown", keyHandler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("scroll", handler, true);
      window.removeEventListener("resize", handler);
      window.removeEventListener("keydown", keyHandler);
    };
  }, [contextMenu]);

  const handleContextMenu = (e: ReactMouseEvent, sessionId: string) => {
    e.preventDefault();
    setActive(sessionId);
    setContextMenu({ sessionId, x: e.clientX, y: e.clientY });
  };

  const handleCloseOthers = (sessionId: string) => {
    sessions.filter((s) => s.id !== sessionId).forEach((s) => closeSession(s.id));
  };

  const menuX = contextMenu ? Math.min(contextMenu.x, window.innerWidth - 180) : 0;
  const menuY = contextMenu ? Math.min(contextMenu.y, window.innerHeight - 200) : 0;

  const sessionIds = sessions.map((s) => s.id);
  const effectiveTerminalThemeName = terminalThemeMode === "follow-app" ? "auto" : terminalThemeName;
  const terminalBridgeColor = getTerminalBackground(
    effectiveTerminalThemeName,
    resolvedTheme,
    lightThemePalette,
    darkThemePalette
  );
  const terminalWellStyle: CSSProperties = {
    "--terminal-bridge-color": terminalBridgeColor,
  } as CSSProperties;

  return (
    <div className="ui-terminal-tabs-shell flex h-full min-h-0 flex-col flex-1 min-w-0">
      <div className="ui-terminal-chrome">
        {/* 标签栏：只显示当前项目的终端 */}
        <div className="ui-terminal-tab-scroll flex h-full min-w-0 flex-1 items-center overflow-x-auto px-1.5">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={sessionIds} strategy={horizontalListSortingStrategy}>
              {sessions.map((s) => (
                <SortableTab
                  key={s.id}
                  id={s.id}
                  title={s.title}
                  isActive={s.id === activeSessionId}
                  status={sessionStatuses[s.id] ?? "running"}
                  onActivate={() => setActive(s.id)}
                  onClose={() => closeSession(s.id)}
                  onContextMenu={(e) => handleContextMenu(e, s.id)}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>
        <div className="ui-terminal-actions flex h-full shrink-0 items-center gap-1 px-2">
          <button
            onClick={handleNewTab}
            className="ui-flat-action ui-toolbar-button ui-primary-action"
            title="新建终端"
            aria-label="新建终端"
          >
            <Plus size={12} strokeWidth={2} />
            <Terminal size={14} strokeWidth={1.5} />
            <span>新建</span>
          </button>
          <CommandTemplatePanel />
          <CommandHistoryPanel compact />
          {/* Git 面板开关：直接接 gitStore 原生 togglePanel */}
          <button
            onClick={toggleGitPanel}
            className={`ui-flat-action ui-toolbar-button ${gitPanelOpen ? "ui-primary-action" : "ui-history-primary"}`}
            title={gitPanelOpen ? "关闭 Git 面板" : "打开 Git 面板"}
            aria-label={gitPanelOpen ? "关闭 Git 面板" : "打开 Git 面板"}
            aria-pressed={gitPanelOpen}
          >
            <GitBranch size={13} strokeWidth={1.8} />
            <span>Git</span>
          </button>
          <button
            onClick={() => { void toggleHistory(); }}
            className={`ui-flat-action ui-toolbar-button ${historyOpen ? "ui-primary-action" : "ui-history-primary"}`}
            title="历史会话（Ctrl+K）"
            aria-label={historyOpen ? "关闭历史会话面板" : "打开历史会话面板"}
            aria-controls="history-workspace"
            aria-expanded={historyOpen}
          >
            <Search size={13} strokeWidth={1.8} />
            <span>会话历史</span>
          </button>
        </div>
      </div>

      {/* 手机端快捷键条：软键盘没有 Esc/Tab/方向键/Ctrl，TUI 里点不了菜单 */}
      {!historyOpen && <MobileTerminalKeys sessionId={activeSessionId} />}

      {/* Context menu */}
      {contextMenu && (
        <Portal>
          <div className="context-menu" style={{ left: menuX, top: menuY }} ref={contextMenuRef} role="menu">
            <button className="context-menu-item" role="menuitem"
              onClick={() => { closeSession(contextMenu.sessionId); setContextMenu(null); }}>关闭终端</button>
            <button className="context-menu-item" role="menuitem"
              onClick={() => { handleCloseOthers(contextMenu.sessionId); setContextMenu(null); }}>关闭其它终端</button>
            <button className="context-menu-item" role="menuitem"
              onClick={() => { handleNewTab(); setContextMenu(null); }}>新建终端</button>
            <div className="my-1 h-px bg-surface-container-high" />
            {splits[contextMenu.sessionId] ? (
              <button className="context-menu-item" role="menuitem"
                onClick={() => { unsplitTerminal(contextMenu.sessionId); setContextMenu(null); }}>取消分屏</button>
            ) : (
              <>
                <button className="context-menu-item" role="menuitem"
                  onClick={() => { const ses = sessions.find(s => s.id === contextMenu.sessionId); const p = ses?.projectId ? projects.find(pr => pr.id === ses.projectId) : undefined; splitTerminal(contextMenu.sessionId, "horizontal", p?.path, p?.shell); setContextMenu(null); }}>水平分屏</button>
                <button className="context-menu-item" role="menuitem"
                  onClick={() => { const ses = sessions.find(s => s.id === contextMenu.sessionId); const p = ses?.projectId ? projects.find(pr => pr.id === ses.projectId) : undefined; splitTerminal(contextMenu.sessionId, "vertical", p?.path, p?.shell); setContextMenu(null); }}>垂直分屏</button>
              </>
            )}
          </div>
        </Portal>
      )}

      <div className="flex-1 min-h-0 overflow-hidden px-3 pb-3 pt-3">
        {historyOpen ? (
          <div className="ui-surface-card h-full min-h-0 overflow-hidden"><HistoryWorkspace /></div>
        ) : (
          <div className="ui-terminal-well relative h-full min-h-0" data-terminal-mode={terminalThemeMode} style={terminalWellStyle}>
            {sessions.map((s) => (
              <div key={s.id} className="absolute inset-0"
                style={{ display: s.id === activeSessionId ? "block" : "none" }}>
                <SplitTerminalView
                  sessionId={s.id}
                  split={splits[s.id]}
                  isActive={s.id === activeSessionId}
                  fontSize={fontSize} fontFamily={fontFamily} resolvedTheme={resolvedTheme}
                  terminalThemeName={effectiveTerminalThemeName}
                  lightThemePalette={lightThemePalette} darkThemePalette={darkThemePalette} />
              </div>
            ))}
            {sessions.length === 0 && externalTerminalMode === "internal" && (
              <div className="flex h-full items-center justify-center">
                <EmptyState icon={<Terminal size={40} strokeWidth={1} />}
                  title="无活跃终端" description="Ctrl+Shift+` 新建终端，或从左侧项目列表双击启动"
                  tone="inverse" action={{ label: "打开终端", onClick: handleNewTab }} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

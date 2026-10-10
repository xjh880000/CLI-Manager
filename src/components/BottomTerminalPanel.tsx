import { useMemo, useCallback } from "react";
import { X, Plus } from "lucide-react";
import { useTerminalStore, type SessionStatus } from "../stores/terminalStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useProjectStore } from "../stores/projectStore";
import { XTermTerminal } from "./XTermTerminal";
import { getTerminalBackground } from "../lib/terminalThemes";

const STATUS_COLORS: Record<SessionStatus, string> = {
  running: "#9ece6a",
  exited: "#ff9e64",
  error: "#f7768e",
};

interface Props {
  onClose: () => void;
}

export function BottomTerminalPanel({ onClose }: Props) {
  const panelSessions = useTerminalStore((s) => s.panelSessions);
  const panelActiveSessionId = useTerminalStore((s) => s.panelActiveSessionId);
  const setPanelActive = useTerminalStore((s) => s.setPanelActiveSession);
  const closePanelSession = useTerminalStore((s) => s.closePanelSession);
  const createPanelSession = useTerminalStore((s) => s.createPanelSession);
  const createDefaultPanelSession = useTerminalStore((s) => s.createDefaultPanelSession);
  const sessionStatuses = useTerminalStore((s) => s.sessionStatuses);
  const projects = useProjectStore((s) => s.projects);

  const fontSize = useSettingsStore((s) => s.fontSize);
  const fontFamily = useSettingsStore((s) => s.fontFamily);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const terminalThemeMode = useSettingsStore((s) => s.terminalThemeMode);
  const terminalThemeName = useSettingsStore((s) => s.terminalThemeName);
  const lightThemePalette = useSettingsStore((s) => s.lightThemePalette);
  const darkThemePalette = useSettingsStore((s) => s.darkThemePalette);

  const effectiveTerminalThemeName = terminalThemeMode === "follow-app" ? "auto" : terminalThemeName;
  const terminalBridgeColor = getTerminalBackground(
    effectiveTerminalThemeName,
    resolvedTheme,
    lightThemePalette,
    darkThemePalette
  );

  const activeSession = useMemo(
    () => panelSessions.find((s) => s.id === panelActiveSessionId),
    [panelSessions, panelActiveSessionId]
  );

  const handleNewTerminal = useCallback(() => {
    if (activeSession?.projectId) {
      const project = projects.find((p) => p.id === activeSession.projectId);
      if (project) {
        const cmd = project.startup_cmd || project.cli_tool || undefined;
        const shell = project.shell && project.shell !== "powershell" ? project.shell : undefined;
        let envVars: Record<string, string> | undefined;
        try {
          const p = JSON.parse(project.env_vars);
          if (typeof p === "object" && p && Object.keys(p).length > 0) envVars = p;
        } catch {}
        createPanelSession(project.id, project.path, project.name, cmd, envVars, shell);
        return;
      }
    }
    // 无活跃项目时走通用终端（cwd 取「新终端默认目录」设置）
    createDefaultPanelSession("Terminal");
  }, [activeSession, projects, createPanelSession, createDefaultPanelSession]);

  return (
    <div className="flex h-full min-h-0" style={{ "--terminal-bridge-color": terminalBridgeColor } as React.CSSProperties}>
      {/* 终端内容（左侧） */}
      <div className="flex-1 min-w-0 min-h-0 relative" data-panel="bottom-terminal">
        {panelSessions.map((s) => (
          <div
            key={s.id}
            className="absolute inset-0"
            style={{ display: s.id === panelActiveSessionId ? "block" : "none" }}
          >
            <XTermTerminal
              sessionId={s.id}
              isActive={s.id === panelActiveSessionId}
              fontSize={fontSize}
              fontFamily={fontFamily}
              resolvedTheme={resolvedTheme}
              terminalThemeName={effectiveTerminalThemeName}
              lightThemePalette={lightThemePalette}
              darkThemePalette={darkThemePalette}
            />
          </div>
        ))}
        {panelSessions.length === 0 && (
          <div className="flex items-center justify-center h-full text-text-tertiary text-[12px]">
            <span>按 <kbd className="px-1.5 py-0.5 rounded bg-bg-tertiary text-text-secondary text-[10px] font-mono mx-0.5">Ctrl+Shift+`</kbd> 新建终端</span>
          </div>
        )}
      </div>

      {/* 右侧终端实例列表（竖排） */}
      <div className="w-[140px] shrink-0 border-l border-border flex flex-col bg-bg-secondary">
        {/* 操作按钮行 */}
        <div className="flex items-center justify-between px-2 py-1.5 border-b border-border shrink-0">
          <span className="text-[10px] text-text-tertiary font-medium">终端</span>
          <div className="flex items-center gap-0.5">
            <button
              onClick={handleNewTerminal}
              className="p-1 rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-secondary transition-colors"
              title="新建终端"
            >
              <Plus size={11} />
            </button>
            <button
              onClick={onClose}
              className="p-1 rounded text-text-tertiary hover:bg-bg-tertiary hover:text-text-secondary transition-colors"
              title="关闭面板"
            >
              <X size={11} />
            </button>
          </div>
        </div>

        {/* 终端列表 */}
        <div className="flex-1 overflow-y-auto min-h-0">
          {panelSessions.map((s) => {
            const isActive = s.id === panelActiveSessionId;
            const status = sessionStatuses[s.id] ?? "running";
            return (
              <div
                key={s.id}
                onClick={() => setPanelActive(s.id)}
                className={`flex items-center gap-1.5 px-2 py-1.5 cursor-pointer text-[11px] transition-colors border-l-2 ${
                  isActive
                    ? "bg-accent/10 text-accent border-l-accent"
                    : "text-text-tertiary hover:bg-bg-tertiary hover:text-text-secondary border-l-transparent"
                }`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: STATUS_COLORS[status] }}
                />
                <span className="truncate flex-1">{s.title}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    closePanelSession(s.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 hover:opacity-100 opacity-50 hover:opacity-100 transition-opacity shrink-0"
                >
                  <X size={9} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

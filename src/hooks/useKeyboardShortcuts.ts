import { useEffect } from "react";
import { useTerminalStore } from "../stores/terminalStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useProjectStore } from "../stores/projectStore";
import { useCommandPaletteStore } from "../components/CommandPalette";
import { useHistoryStore } from "../stores/historyStore";
import { useFileTreeStore } from "../stores/fileTreeStore";
import { toast } from "sonner";

/** Convert a KeyboardEvent to a combo string like "Ctrl+Shift+T" */
export function eventToCombo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");
  if (e.metaKey) parts.push("Meta");

  const key = e.key;
  // Ignore modifier-only presses
  if (["Control", "Shift", "Alt", "Meta"].includes(key)) return "";

  // 反引号键特殊处理：Shift+反引号在 e.key 中为 "~"
  // 但用户习惯说 "Ctrl+Shift+`" 而非 "Ctrl+Shift+~"
  if (e.code === "Backquote") {
    parts.push("`");
    return parts.join("+");
  }

  // Normalize key name
  const normalized = key.length === 1 ? key.toUpperCase() : key;
  parts.push(normalized);
  return parts.join("+");
}

export function useKeyboardShortcuts(bottomPanelOpen?: boolean, toggleBottomPanel?: () => void) {
  const sessions = useTerminalStore((s) => s.sessions);
  const activeSessionId = useTerminalStore((s) => s.activeSessionId);
  const setActive = useTerminalStore((s) => s.setActive);
  const closeSession = useTerminalStore((s) => s.closeSession);
  const createDefaultSession = useTerminalStore((s) => s.createDefaultSession);
  const createPanelSession = useTerminalStore((s) => s.createPanelSession);
  const createDefaultPanelSession = useTerminalStore((s) => s.createDefaultPanelSession);
  const panelActiveSessionId = useTerminalStore((s) => s.panelActiveSessionId);
  const setPanelActiveSession = useTerminalStore((s) => s.setPanelActiveSession);
  const shortcuts = useSettingsStore((s) => s.keyboardShortcuts);
  const viewMode = useSettingsStore((s) => s.viewMode);

  useEffect(() => {
    const handler = async (e: KeyboardEvent) => {
      const combo = eventToCombo(e);
      if (!combo) return;

      // Command palette toggle works regardless of focus context
      if (combo === shortcuts.commandPalette) {
        e.preventDefault();
        useCommandPaletteStore.getState().toggle();
        return;
      }

      // Close terminal works everywhere (including when xterm is focused)
      if (combo === shortcuts.closeTerminal) {
        if (viewMode === "compact") return;
        e.preventDefault();
        // 检测焦点是否在底部面板
        const target = e.target as HTMLElement | null;
        const inBottomPanel = target?.closest("[data-panel='bottom-terminal']");
        if (inBottomPanel) {
          const panelActiveId = useTerminalStore.getState().panelActiveSessionId;
          if (panelActiveId) useTerminalStore.getState().closePanelSession(panelActiveId);
        } else if (activeSessionId) {
          closeSession(activeSessionId);
        }
        return;
      }

      // Tab switching works everywhere (including when xterm is focused)
      if (combo === shortcuts.nextTab) {
        if (viewMode === "compact") return;
        e.preventDefault();
        e.stopPropagation();
        if (sessions.length < 2) return;
        const idx = sessions.findIndex((s) => s.id === activeSessionId);
        const next = (idx + 1) % sessions.length;
        setActive(sessions[next].id);
        return;
      }

      if (combo === shortcuts.prevTab) {
        if (viewMode === "compact") return;
        e.preventDefault();
        e.stopPropagation();
        if (sessions.length < 2) return;
        const idx = sessions.findIndex((s) => s.id === activeSessionId);
        const prev = (idx - 1 + sessions.length) % sessions.length;
        setActive(sessions[prev].id);
        return;
      }

      // Global history search
      if (combo === "Ctrl+K") {
        e.preventDefault();
        void useHistoryStore.getState().openHistory();
        useHistoryStore.getState().triggerGlobalSearchFocus();
        return;
      }

      // In-session history search
      if (combo === "Ctrl+F" && useHistoryStore.getState().isOpen) {
        e.preventDefault();
        useHistoryStore.getState().triggerSessionSearchFocus();
        return;
      }


      // Ctrl+T: 新建默认终端（纯终端，不绑定项目）
      if (combo === "Ctrl+T") {
        if (viewMode === "compact") return;
        e.preventDefault();
        e.stopPropagation();
        createDefaultSession("Terminal");
        return;
      }

      // Ctrl+Shift+`: VSCode 风格 - 唤醒/隐藏底部集成终端面板
      if (combo === shortcuts.newTerminal || combo === "Ctrl+Shift+`") {
        if (viewMode === "compact") return;
        e.preventDefault();
        // 先确保面板打开
        if (!bottomPanelOpen && toggleBottomPanel) {
          toggleBottomPanel();
        }
        // 面板已打开时，创建新终端到面板
        const activeSession = activeSessionId ? sessions.find((s) => s.id === activeSessionId) : null;
        if (activeSession?.projectId) {
          const project = useProjectStore.getState().projects.find((p) => p.id === activeSession.projectId);
          if (project) {
            const cmd = project.startup_cmd || project.cli_tool || undefined;
            const shell = project.shell && project.shell !== "powershell" ? project.shell : undefined;
            let envVars;
            try { const p = JSON.parse(project.env_vars); if (typeof p === "object" && p && Object.keys(p).length > 0) envVars = p; } catch {}
            createPanelSession(project.id, project.path, project.name, cmd, envVars, shell);
            return;
          }
        }
        createDefaultPanelSession("Terminal");
        return;
      }

      // Ctrl+PgUp/PgDn: 底部面板终端实例切换
      if (combo === "Ctrl+PageUp" || combo === "Ctrl+PageDown") {
        const target = e.target as HTMLElement | null;
        const inBottomPanel = target?.closest("[data-panel='bottom-terminal']");
        if (!inBottomPanel) return;
        e.preventDefault();
        e.stopPropagation();
        const store = useTerminalStore.getState();
        const list = store.panelSessions;
        if (list.length < 2) return;
        const idx = list.findIndex((s) => s.id === store.panelActiveSessionId);
        const next = combo === "Ctrl+PageDown"
          ? (idx + 1) % list.length
          : (idx - 1 + list.length) % list.length;
        store.setPanelActiveSession(list[next].id);
        return;
      }

      // Split terminal shortcut (Ctrl+Shift+5 by default, like VSCode)
      if (combo === shortcuts.splitTerminal) {
        if (viewMode === "compact" || !activeSessionId) return;
        e.preventDefault();
        const terminalStore = useTerminalStore.getState();
        const activeSession = terminalStore.sessions.find((s) => s.id === activeSessionId);
        // 已分屏则不重复分屏
        if (terminalStore.splits[activeSessionId]) return;
        const project = activeSession?.projectId
          ? useProjectStore.getState().projects.find((p) => p.id === activeSession.projectId)
          : undefined;
        terminalStore.splitTerminal(activeSessionId, "horizontal", project?.path, project?.shell);
        return;
      }

      // New terminal in current project shortcut (Ctrl+Shift+N by default)
      if (combo === shortcuts.newProjectTerminal) {
        if (viewMode === "compact" || !activeSessionId) return;
        e.preventDefault();
        const terminalStore = useTerminalStore.getState();
        const activeSession = terminalStore.sessions.find((s) => s.id === activeSessionId);
        if (activeSession?.projectId) {
          const project = useProjectStore.getState().projects.find((p) => p.id === activeSession.projectId);
          if (project) {
            const cmd = project.startup_cmd || project.cli_tool || undefined;
            const shell = project.shell && project.shell !== "powershell" ? project.shell : undefined;
            let envVars: Record<string, string> | undefined;
            try {
              const parsed = JSON.parse(project.env_vars);
              if (typeof parsed === "object" && parsed !== null && Object.keys(parsed).length > 0) {
                envVars = parsed;
              }
            } catch { /* ignore invalid env json */ }
            terminalStore.createSession(project.id, project.path, project.name, cmd, envVars, shell);
            return;
          }
        }
        // 没有项目时 fallback 到通用终端（cwd 取「新终端默认目录」设置）
        terminalStore.createDefaultSession("Terminal");
        return;
      }

      // Skip global shortcuts while user is typing/editing (including xterm textarea).
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        !!target?.closest(".xterm") ||
        !!target?.closest("[contenteditable='true']")
      ) {
        return;
      }

      // 文件树操作快捷键
      const fileTreeState = useFileTreeStore.getState();

      // F2 重命名
      if (combo === "F2") {
        const selectedPath = fileTreeState.selectedPath;
        if (selectedPath) {
          e.preventDefault();
          fileTreeState.startRename(selectedPath);
        }
        return;
      }

      // Ctrl+C 复制文件
      if (combo === "Ctrl+C") {
        const selectedPath = fileTreeState.selectedPath;
        if (selectedPath) {
          e.preventDefault();
          fileTreeState.copyFile(selectedPath);
          toast.success("已复制");
        }
        return;
      }

      // Ctrl+X 剪切文件
      if (combo === "Ctrl+X") {
        const selectedPath = fileTreeState.selectedPath;
        if (selectedPath) {
          e.preventDefault();
          fileTreeState.cutFile(selectedPath);
          toast.success("已剪切");
        }
        return;
      }

      // Ctrl+V 粘贴文件
      if (combo === "Ctrl+V") {
        const { focusedPath, currentProjectPath, clipboard } = fileTreeState;
        console.log("[Shortcut] Ctrl+V: focusedPath =", focusedPath, "currentProjectPath =", currentProjectPath);
        // 目标目录：优先用聚焦路径，否则用项目根目录
        const targetDir = focusedPath || currentProjectPath;
        console.log("[Shortcut] Ctrl+V: targetDir =", targetDir);
        if (!targetDir) return;

        e.preventDefault();

        // 优先使用内部剪贴板
        if (clipboard) {
          fileTreeState.pasteFile(targetDir).then((success) => {
            if (success) toast.success("已粘贴");
            else toast.error("粘贴失败，目标可能已存在");
          });
        } else {
          // 尝试从系统剪贴板粘贴外部文件
          fileTreeState.pasteExternalFiles(targetDir).then((count) => {
            if (count > 0) {
              toast.success(`已粘贴 ${count} 个文件`);
            } else {
              toast.error("剪贴板中没有可粘贴的文件");
            }
          });
        }
        return;
      }
    };

    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [sessions, activeSessionId, setActive, closeSession, createDefaultSession, createPanelSession, createDefaultPanelSession, panelActiveSessionId, setPanelActiveSession, shortcuts, viewMode, bottomPanelOpen, toggleBottomPanel]);
}

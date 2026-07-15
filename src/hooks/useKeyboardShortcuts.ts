import { useEffect } from "react";
import { useTerminalStore } from "../stores/terminalStore";
import { useSettingsStore } from "../stores/settingsStore";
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

  // Normalize key name
  const normalized = key.length === 1 ? key.toUpperCase() : key;
  parts.push(normalized);
  return parts.join("+");
}

export function useKeyboardShortcuts() {
  const sessions = useTerminalStore((s) => s.sessions);
  const activeSessionId = useTerminalStore((s) => s.activeSessionId);
  const setActive = useTerminalStore((s) => s.setActive);
  const closeSession = useTerminalStore((s) => s.closeSession);
  const createSession = useTerminalStore((s) => s.createSession);
  const shortcuts = useSettingsStore((s) => s.keyboardShortcuts);
  const viewMode = useSettingsStore((s) => s.viewMode);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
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
        if (activeSessionId) closeSession(activeSessionId);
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


      if (combo === shortcuts.newTerminal) {
        if (viewMode === "compact") return;
        e.preventDefault();
        // 始终创建通用 Terminal，createSession 会自动与同类型标签分组
        createSession(undefined, undefined, "Terminal");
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
  }, [sessions, activeSessionId, setActive, closeSession, createSession, shortcuts, viewMode]);
}

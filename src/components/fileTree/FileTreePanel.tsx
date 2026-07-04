import { useCallback, useEffect } from "react";
import { FolderTree, X, Loader2, RefreshCw } from "lucide-react";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { useProjectStore } from "../../stores/projectStore";
import { useTerminalStore } from "../../stores/terminalStore";
import { FileTreeList } from "./FileTreeList";

export function FileTreePanel() {
  const {
    isOpen,
    rootName,
    tree,
    loading,
    expandedPaths,
    currentProjectPath,
    closePanel,
    loadTree,
    toggleExpand,
    selectedPath,
  } = useFileTreeStore();

  const projects = useProjectStore((s) => s.projects);
  const activeSessionId = useTerminalStore((s) => s.activeSessionId);
  const sessions = useTerminalStore((s) => s.sessions);

  const currentProjectPathResolved = useCallback(() => {
    const activeSession = sessions.find((s) => s.id === activeSessionId);
    const project = activeSession?.projectId
      ? projects.find((p) => p.id === activeSession.projectId)
      : null;
    return project?.path || null;
  }, [activeSessionId, sessions, projects]);

  const handleRefresh = useCallback(() => {
    const path = currentProjectPathResolved();
    if (path) loadTree(path);
  }, [currentProjectPathResolved, loadTree]);

  const handleSelectFile = useCallback((_path: string) => {
    // TODO: open file content
  }, []);

  // Auto-load when panel opens
  useEffect(() => {
    if (!isOpen) return;
    const path = currentProjectPathResolved();
    if (path && tree.length === 0) {
      loadTree(path);
    }
  }, [isOpen, currentProjectPathResolved]);

  // Reload when tab changes
  useEffect(() => {
    if (!isOpen) return;
    const path = currentProjectPathResolved();
    if (path) loadTree(path);
  }, [activeSessionId]);

  // ESC to close
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePanel();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isOpen, closePanel]);

  if (!isOpen) return null;

  return (
    <div
      className="flex flex-col border-l border-border bg-bg-secondary shrink-0 h-full"
      style={{ width: "320px" }}
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border shrink-0">
        <FolderTree size={14} className="text-text-secondary shrink-0" />
        <span className="text-[12px] font-semibold text-text-primary truncate">
          {rootName || "Explorer"}
        </span>
        {currentProjectPath && (
          <span className="text-[10px] text-text-tertiary truncate ml-1 shrink-0" title={currentProjectPath}>
            {currentProjectPath.split(/[\\/]/).pop()}
          </span>
        )}
        <div className="flex items-center gap-1 ml-auto shrink-0">
          <button
            onClick={handleRefresh}
            disabled={loading}
            className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors disabled:opacity-50"
            title="Refresh"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          </button>
          <button
            onClick={closePanel}
            className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors"
            title="Close panel"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* File tree */}
      {loading && tree.length === 0 ? (
        <div className="flex flex-col items-center justify-center flex-1 px-4 text-center">
          <Loader2 size={24} className="text-text-tertiary opacity-30 mb-3 animate-spin" />
          <p className="text-[12px] text-text-tertiary">Loading...</p>
        </div>
      ) : (
        <FileTreeList
          tree={tree}
          selectedPath={selectedPath}
          expandedPaths={expandedPaths}
          onSelectFile={handleSelectFile}
          onToggleExpand={toggleExpand}
          projectPath={currentProjectPath}
        />
      )}
    </div>
  );
}

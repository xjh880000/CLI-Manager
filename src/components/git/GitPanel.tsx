import { useCallback, useRef } from "react";
import { GitBranch, RefreshCw, X, Loader2, GitCompareArrows } from "lucide-react";
import { useGitStore } from "../../stores/gitStore";
import { GitChangesList } from "./GitChangesList";
import { GitDiffView } from "./GitDiffView";

export function GitPanel() {
  const {
    isOpen,
    width,
    branch,
    files,
    isGitRepo,
    selectedFile,
    diff,
    loading,
    diffLoading,
    currentProjectPath,
    closePanel,
    setWidth,
    loadStatus,
    loadDiff,
    clearSelection,
  } = useGitStore();

  const panelRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragging.current = true;
      startX.current = e.clientX;
      startWidth.current = width;

      const handleMouseMove = (ev: MouseEvent) => {
        if (!dragging.current) return;
        const delta = startX.current - ev.clientX;
        setWidth(startWidth.current + delta);
      };

      const handleMouseUp = () => {
        dragging.current = false;
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", handleMouseUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [width, setWidth]
  );

  const handleRefresh = useCallback(() => {
    if (currentProjectPath) {
      loadStatus(currentProjectPath);
    }
  }, [currentProjectPath, loadStatus]);

  const handleSelectFile = useCallback(
    (filePath: string) => {
      if (currentProjectPath) {
        loadDiff(currentProjectPath, filePath);
      }
    },
    [currentProjectPath, loadDiff]
  );

  if (!isOpen) return null;

  return (
    <div
      ref={panelRef}
      className="flex flex-col border-l border-border bg-bg-secondary shrink-0 h-full"
      style={{ width: `${width}px` }}
    >
      <div
        className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-accent/30 transition-colors z-10"
        onMouseDown={handleDragStart}
      />

      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border shrink-0">
        <GitCompareArrows size={14} className="text-text-secondary shrink-0" />
        <span className="text-[12px] font-semibold text-text-primary">Git Changes</span>
        {branch && (
          <span className="flex items-center gap-1 text-[10px] text-text-tertiary ml-1">
            <GitBranch size={10} />
            {branch}
          </span>
        )}
        <div className="flex items-center gap-1 ml-auto">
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

      {!isGitRepo ? (
        <div className="flex flex-col items-center justify-center flex-1 px-4 text-center">
          <GitCompareArrows size={32} className="text-text-tertiary opacity-30 mb-3" />
          <p className="text-[12px] text-text-tertiary leading-relaxed">
            This project is not a Git repository
          </p>
        </div>
      ) : (
        <>
          <GitChangesList
            files={files}
            selectedFile={selectedFile}
            onSelectFile={handleSelectFile}
          />
          {selectedFile && (
            <GitDiffView
              filePath={selectedFile}
              diff={diff}
              loading={diffLoading}
              onClose={clearSelection}
            />
          )}
        </>
      )}
    </div>
  );
}

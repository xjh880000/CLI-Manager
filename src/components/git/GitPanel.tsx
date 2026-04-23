import { useCallback, useRef, useEffect, useState } from "react";
import { GitBranch, RefreshCw, X, Loader2, GitCompareArrows, FileCode2, FileText, Copy, Check, ChevronRight, ImageIcon } from "lucide-react";
import { useGitStore } from "../../stores/gitStore";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { GitChangesList } from "./GitChangesList";
import { GitDiffView } from "./GitDiffView";
import { FileTreeList } from "../fileTree/FileTreeList";
import { toast } from "sonner";

export function GitPanel() {
  const {
    isOpen,
    branch,
    files,
    isGitRepo,
    selectedFile,
    diff,
    diffLoading,
    currentProjectPath,
    loading,
    closePanel,
    loadStatus,
    loadDiff,
    clearSelection,
    startAutoRefresh,
    stopAutoRefresh,
  } = useGitStore();

  const {
    tree,
    expandedPaths,
    selectedPath,
    selectedFileContent,
    selectedFileSize,
    selectedMimeType,
    contentLoading,
    loadTree,
    toggleExpand,
    selectFile,
    clearSelection: clearFileSelection,
    mergeGitStatus,
  } = useFileTreeStore();

  const gitPanelLeftRatio = useSettingsStore((s) => s.gitPanelLeftRatio);
  const gitPanelSide = useSettingsStore((s) => s.gitPanelSide);
  const updateSetting = useSettingsStore((s) => s.update);
  const isLeftSide = gitPanelSide === "left";
  const [copied, setCopied] = useState(false);

  // Panel resize (left edge drag) - 拖动改变面板在 flex 容器中的宽度
  const dragging = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);
  const [panelWidth, setPanelWidth] = useState(500);

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragging.current = true;
      startX.current = e.clientX;
      startWidth.current = panelWidth;

      const handleMouseMove = (ev: MouseEvent) => {
        if (!dragging.current) return;
        
        // 根据面板位置决定拖拽方向
        const delta = isLeftSide 
          ? ev.clientX - startX.current  // 左侧：向右拖增加宽度
          : startX.current - ev.clientX;  // 右侧：向左拖增加宽度
        
        const maxW = window.innerWidth - 400;
        const newWidth = Math.max(280, Math.min(maxW, startWidth.current + delta));
        setPanelWidth(newWidth);

        // 检测是否拖动到屏幕另一侧（超过中心线）
        const centerX = window.innerWidth / 2;
        const currentSide = gitPanelSide;
        if (currentSide === "right" && ev.clientX < centerX - 100) {
          updateSetting("gitPanelSide", "left");
        } else if (currentSide === "left" && ev.clientX > centerX + 100) {
          updateSetting("gitPanelSide", "right");
        }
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
    [panelWidth, gitPanelSide, isLeftSide, updateSetting]
  );

  // Column divider drag (between git changes and file tree)
  const contentRef = useRef<HTMLDivElement>(null);
  const colDragging = useRef(false);
  const colStartX = useRef(0);
  const colStartRatio = useRef(0.5);

  const handleColDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      colDragging.current = true;
      colStartX.current = e.clientX;
      colStartRatio.current = gitPanelLeftRatio;

      const handleMouseMove = (ev: MouseEvent) => {
        if (!colDragging.current || !contentRef.current) return;
        const rect = contentRef.current.getBoundingClientRect();
        const delta = ev.clientX - colStartX.current;
        const newRatio = colStartRatio.current + delta / rect.width;
        const clamped = Math.max(0.2, Math.min(0.8, newRatio));
        updateSetting("gitPanelLeftRatio", clamped);
      };

      const handleMouseUp = () => {
        colDragging.current = false;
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
    [gitPanelLeftRatio, updateSetting]
  );

  const handleRefresh = useCallback(() => {
    if (currentProjectPath) {
      loadStatus(currentProjectPath);
      loadTree(currentProjectPath);
    }
  }, [currentProjectPath, loadStatus, loadTree]);

  // 从 Git changes 列表点击文件 - 显示 diff
  const handleSelectGitFile = useCallback(
    (filePath: string) => {
      if (currentProjectPath) {
        loadDiff(currentProjectPath, filePath);
        clearFileSelection(); // 清除文件树选择
      }
    },
    [currentProjectPath, loadDiff, clearFileSelection]
  );

  // 从文件树点击文件 - 显示文件内容
  const handleSelectTreeFile = useCallback(
    (filePath: string) => {
      selectFile(filePath);
      clearSelection(); // 清除 Git diff 选择
    },
    [selectFile, clearSelection]
  );

  // 复制文件内容
  const handleCopyContent = useCallback(() => {
    if (selectedFileContent) {
      navigator.clipboard.writeText(selectedFileContent);
      setCopied(true);
      toast.success("已复制到剪贴板");
      setTimeout(() => setCopied(false), 2000);
    }
  }, [selectedFileContent]);

  // Load file tree when panel opens
  useEffect(() => {
    if (isOpen && currentProjectPath) {
      loadTree(currentProjectPath);
      startAutoRefresh();
    } else {
      stopAutoRefresh();
    }
    return () => stopAutoRefresh();
  }, [isOpen, currentProjectPath, loadTree, startAutoRefresh, stopAutoRefresh]);

  // 合并 Git 状态到文件树 - 只在 files 变化时触发，避免无限循环
  useEffect(() => {
    if (files.length > 0) {
      mergeGitStatus(files);
    }
  }, [files]);

  // ESC 关闭查看面板
  useEffect(() => {
    if (!selectedFile && !selectedPath) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (selectedFile) clearSelection();
        if (selectedPath) clearFileSelection();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedFile, selectedPath, clearSelection, clearFileSelection]);

  if (!isOpen) return null;

  const leftPct = `${gitPanelLeftRatio * 100}%`;
  const rightPct = `${(1 - gitPanelLeftRatio) * 100}%`;

  return (
    <div
      className="relative flex flex-col border-border bg-bg-secondary h-full"
      style={{
        width: `${panelWidth}px`,
        flexShrink: 0,
        borderLeft: isLeftSide ? "none" : "1px solid var(--border)",
        borderRight: isLeftSide ? "1px solid var(--border)" : "none",
      }}
    >
      {/* 拖拽手柄 - 根据位置在不同侧 */}
      <div
        className={`absolute top-0 bottom-0 w-[5px] cursor-col-resize group z-10 flex items-center justify-center hover:bg-accent/30 active:bg-accent/50 transition-colors ${
          isLeftSide ? "right-0" : "left-0"
        }`}
        onMouseDown={handleDragStart}
      >
        <div className="w-px h-8 bg-text-tertiary/40 group-hover:bg-accent group-active:bg-accent rounded-full" />
      </div>

      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border shrink-0">
        <GitCompareArrows size={14} className="text-text-secondary shrink-0" />
        <span className="text-[12px] font-semibold text-text-primary">Git Changes</span>
        {branch && (
          <span className="flex items-center gap-1 text-[10px] text-text-tertiary ml-1">
            <GitBranch size={10} />
            {branch}
          </span>
        )}
        <span className="text-[10px] text-text-tertiary ml-1">{files.length} changed</span>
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
        <div ref={contentRef} className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left Column: Git Changes */}
          <div className="flex flex-col min-h-0 overflow-hidden" style={{ width: leftPct, minWidth: 0 }}>
            <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border shrink-0 text-[13px] text-text-secondary font-medium">
              <span>Git changes</span>
              <span className="text-text-tertiary ml-auto">{files.length}</span>
            </div>
            <GitChangesList
              files={files}
              selectedFile={selectedFile}
              onSelectFile={handleSelectGitFile}
            />
          </div>

          {/* Draggable Divider */}
          <div
            className="w-[5px] shrink-0 cursor-col-resize group flex items-center justify-center hover:bg-accent/30 active:bg-accent/50 transition-colors"
            onMouseDown={handleColDragStart}
          >
            <div className="w-px h-8 bg-text-tertiary/40 group-hover:bg-accent group-active:bg-accent rounded-full" />
          </div>

          {/* Right Column: File Tree or File Content */}
          <div className="flex flex-col min-h-0 overflow-hidden" style={{ width: rightPct, minWidth: 0 }}>
            {selectedPath ? (
              // 文件内容预览（替换文件树）
              <div className="flex flex-col min-h-0 overflow-hidden">
                <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border shrink-0">
                  <button
                    onClick={clearFileSelection}
                    className="p-0.5 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors"
                    title="返回文件树"
                  >
                    <ChevronRight size={14} className="rotate-180" />
                  </button>
                  {selectedMimeType ? (
                    <ImageIcon size={12} className="text-text-secondary shrink-0" />
                  ) : (
                    <FileText size={12} className="text-text-secondary shrink-0" />
                  )}
                  <span className="text-[13px] font-medium text-text-primary truncate flex-1">
                    {selectedPath.split(/[/\\]/).pop()}
                  </span>
                  {selectedFileSize !== null && (
                    <span className="text-[10px] text-text-tertiary shrink-0">
                      {selectedFileSize > 1024
                        ? `${(selectedFileSize / 1024).toFixed(1)} KB`
                        : `${selectedFileSize} B`}
                    </span>
                  )}
                  <button
                    onClick={handleCopyContent}
                    disabled={!selectedFileContent || !!selectedMimeType}
                    className="p-0.5 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors disabled:opacity-50"
                    title="复制内容"
                  >
                    {copied ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
                  </button>
                </div>
                <div className="flex-1 overflow-auto bg-bg-primary min-h-0">
                  {contentLoading ? (
                    <div className="flex items-center justify-center py-4">
                      <Loader2 size={16} className="animate-spin text-text-tertiary" />
                    </div>
                  ) : selectedFileContent ? (
                    selectedMimeType ? (
                      <div className="flex items-center justify-center p-3">
                        <img src={selectedFileContent} alt={selectedPath} className="max-w-full max-h-full object-contain" />
                      </div>
                    ) : (
                      <pre className="text-[12px] text-text-primary p-3 whitespace-pre-wrap break-all font-mono leading-relaxed">
                        {selectedFileContent}
                      </pre>
                    )
                  ) : (
                    <div className="flex items-center justify-center py-4 text-text-tertiary text-[12px]">
                      无法读取文件内容
                    </div>
                  )}
                </div>
              </div>
            ) : (
              // 文件树
              <>
                <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border shrink-0 text-[13px] text-text-secondary font-medium">
                  <span>所有文件</span>
                </div>
                {tree.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-8 text-text-tertiary text-[12px]">
                    <FileCode2 size={20} className="mb-2 opacity-40" />
                    <span>No files</span>
                  </div>
                ) : (
                  <FileTreeList
                    tree={tree}
                    selectedPath={selectedPath}
                    expandedPaths={expandedPaths}
                    onSelectFile={handleSelectTreeFile}
                    onToggleExpand={toggleExpand}
                  />
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Diff View (bottom, when Git file selected) */}
      {selectedFile && (
        <div className="border-t border-border" style={{ maxHeight: "45%" }}>
          <GitDiffView
            filePath={selectedFile}
            diff={diff}
            loading={diffLoading}
            onClose={clearSelection}
          />
        </div>
      )}
    </div>
  );
}

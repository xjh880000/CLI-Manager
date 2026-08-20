import { useCallback, useRef, useEffect, useState, useMemo } from "react";
import { GitBranch, RefreshCw, X, Loader2, GitCompareArrows, FileCode2, FileText, Copy, Check, ChevronRight, ImageIcon, ListTree, List, ChevronsDown, ChevronsRight, FilePlus, Save, Pencil, Clock, ChevronDown } from "lucide-react";
import { useGitStore } from "../../stores/gitStore";
import { useFileTreeStore } from "../../stores/fileTreeStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { GitChangesList } from "./GitChangesList";
import { GitDiffView } from "./GitDiffView";
import { GitTimelineView } from "./GitTimelineView";
import { SqliteViewer } from "../sqlite/SqliteViewer";
import { FileTreeList } from "../fileTree/FileTreeList";
import { SyntaxHighlight } from "../SyntaxHighlight";
import { toast } from "sonner";
import type { FileTreeNode } from "../../stores/fileTreeStore";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";

// 检查文件是否为 Markdown 文件
function isMarkdownFile(filePath: string | null): boolean {
  if (!filePath) return false;
  const ext = filePath.split(/[/\\]/).pop()?.split(".").pop()?.toLowerCase();
  return ext === "md" || ext === "markdown" || ext === "mdown" || ext === "mkd";
}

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
    loadFileTimeline,
    clearSelection,
    startAutoRefresh,
    stopAutoRefresh,
    timeline,
    timelineLoading,
  } = useGitStore();

  const {
    tree,
    expandedPaths,
    selectedPath,
    selectedFileContent,
    selectedFileSize,
    selectedMimeType,
    contentLoading,
    isEditing,
    editContent,
    loadTree,
    toggleExpand,
    expandAll,
    collapseAll,
    selectFile,
    clearSelection: clearFileSelection,
    mergeGitStatus,
    startEditing,
    cancelEditing,
    setEditContent,
    saveFile,
    createFile,
    deleteFile,
    sqliteTables,
    sqliteLoading,
    sqliteError,
  } = useFileTreeStore();

  const gitPanelLeftRatio = useSettingsStore((s) => s.gitPanelLeftRatio);
  const gitPanelSide = useSettingsStore((s) => s.gitPanelSide);
  const gitPanelWidth = useSettingsStore((s) => s.gitPanelWidth);
  const updateSetting = useSettingsStore((s) => s.update);
  const isLeftSide = gitPanelSide === "left";
  const [copied, setCopied] = useState(false);
  const [markdownViewMode, setMarkdownViewMode] = useState<"rendered" | "source">("rendered");
  const [showCopyMenu, setShowCopyMenu] = useState(false);
  const copyMenuRef = useRef<HTMLDivElement>(null);
  const activeTab = useSettingsStore((s) => s.gitPanelActiveTab);
  const [changesViewMode, setChangesViewMode] = useState<"flat" | "tree">("flat");
  const [showNewFileInput, setShowNewFileInput] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const newFileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 构建 Git 变更文件的层级树
  const changesTree = useMemo(() => {
    if (files.length === 0) return [];
    const root: FileTreeNode[] = [];
    for (const file of files) {
      const parts = file.path.replace(/\\/g, "/").split("/");
      let current = root;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const isLast = i === parts.length - 1;
        const existing = current.find((n) => n.name === part);
        if (existing) {
          if (isLast) {
            existing.gitStatus = file.status;
            existing.additions = file.additions;
            existing.deletions = file.deletions;
          } else {
            current = existing.children;
          }
        } else {
          const node: FileTreeNode = {
            name: part,
            path: parts.slice(0, i + 1).join("/"),
            is_dir: !isLast,
            children: [],
            gitStatus: isLast ? file.status : undefined,
            additions: isLast ? file.additions : undefined,
            deletions: isLast ? file.deletions : undefined,
          };
          current.push(node);
          current = node.children;
        }
      }
    }
    return root;
  }, [files]);

  // Panel resize (left edge drag) - 拖动改变面板在 flex 容器中的宽度
  const dragging = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragging.current = true;
      startX.current = e.clientX;
      startWidth.current = gitPanelWidth;

      const handleMouseMove = (ev: MouseEvent) => {
        if (!dragging.current) return;

        // 根据面板位置决定拖拽方向
        const delta = isLeftSide
          ? ev.clientX - startX.current  // 左侧：向右拖增加宽度
          : startX.current - ev.clientX;  // 右侧：向左拖增加宽度

        const maxW = window.innerWidth - 400;
        const newWidth = Math.max(280, Math.min(maxW, startWidth.current + delta));
        updateSetting("gitPanelWidth", newWidth);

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
    [gitPanelWidth, gitPanelSide, isLeftSide, updateSetting]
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

  // 双击文件 - 直接进入编辑模式
  const handleDoubleClickFile = useCallback(
    async (filePath: string) => {
      // 先选择文件并等待内容加载
      await selectFile(filePath);
      clearSelection();
      // 等待状态更新后进入编辑模式
      setTimeout(() => {
        startEditing();
      }, 50);
    },
    [selectFile, clearSelection, startEditing]
  );

  // 复制文件内容（源码）
  const handleCopySource = useCallback(() => {
    if (selectedFileContent) {
      navigator.clipboard.writeText(selectedFileContent);
      setCopied(true);
      setShowCopyMenu(false);
      toast.success("已复制 Markdown 源码");
      setTimeout(() => setCopied(false), 2000);
    }
  }, [selectedFileContent]);

  // 复制渲染后的纯文本
  const handleCopyRendered = useCallback(() => {
    if (selectedFileContent && markdownPreviewRef.current) {
      const text = markdownPreviewRef.current.innerText || markdownPreviewRef.current.textContent || "";
      navigator.clipboard.writeText(text);
      setCopied(true);
      setShowCopyMenu(false);
      toast.success("已复制渲染文本");
      setTimeout(() => setCopied(false), 2000);
    }
  }, [selectedFileContent]);

  const markdownPreviewRef = useRef<HTMLDivElement>(null);

  // 保存文件
  const handleSave = useCallback(async () => {
    const success = await saveFile();
    if (success) {
      toast.success("文件已保存");
      // 刷新 Git 状态
      if (currentProjectPath) {
        loadStatus(currentProjectPath);
      }
    } else {
      toast.error("保存失败");
    }
  }, [saveFile, currentProjectPath, loadStatus]);

  // 新建文件 - 基于当前选中的目录
  const handleCreateFile = useCallback(async () => {
    if (!newFileName.trim() || !currentProjectPath) return;

    // 确定基础目录
    let basePath = currentProjectPath;
    if (selectedPath) {
      // 如果有选中的文件/目录，使用其所在目录
      if (selectedPath.includes("/") || selectedPath.includes("\\")) {
        basePath = selectedPath.replace(/[/\\][^/\\]+$/, "");
      }
    }

    // 构建完整路径
    let filePath = newFileName.trim();
    if (!filePath.includes("/") && !filePath.includes("\\")) {
      // 如果只是文件名，放在基础目录下
      filePath = `${basePath}/${filePath}`;
    } else if (!filePath.startsWith(currentProjectPath)) {
      // 如果是相对路径，拼接项目路径
      filePath = `${currentProjectPath}/${filePath}`;
    }

    const success = await createFile(filePath);
    if (success) {
      toast.success("文件已创建");
      setShowNewFileInput(false);
      setNewFileName("");
      // 刷新 Git 状态
      loadStatus(currentProjectPath);
    } else {
      toast.error("创建失败，文件可能已存在");
    }
  }, [newFileName, currentProjectPath, selectedPath, createFile, loadStatus]);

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

  // 自动加载项目级 Git 时间线（展示全部提交历史）
  useEffect(() => {
    const projectPath = currentProjectPath || useFileTreeStore.getState().currentProjectPath;
    if (!projectPath) return;
    loadFileTimeline(projectPath);
  }, [currentProjectPath, loadFileTimeline]);

  // ESC 关闭查看面板
  useEffect(() => {
    if (!selectedFile && !selectedPath && !showNewFileInput) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isEditing) {
          cancelEditing();
        } else if (showNewFileInput) {
          setShowNewFileInput(false);
          setNewFileName("");
        } else if (selectedFile) {
          clearSelection();
        } else if (selectedPath) {
          clearFileSelection();
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedFile, selectedPath, showNewFileInput, isEditing, clearSelection, clearFileSelection, cancelEditing]);

  // Delete 键删除选中文件
  useEffect(() => {
    const targetPath = selectedPath || selectedFile;
    if (!targetPath) return;

    let pendingDelete = false;
    const fileName = targetPath.split(/[/\\]/).pop() || targetPath;

    const handler = (e: KeyboardEvent) => {
      if (e.key === "Delete" && !isEditing && !showNewFileInput && !pendingDelete) {
        pendingDelete = true;
        const toastId = toast("删除文件?", {
          description: fileName,
          action: {
            label: "确认删除",
            onClick: async () => {
              const success = await deleteFile(targetPath);
              if (success) {
                toast.success("已删除");
                if (selectedFile) clearSelection();
              } else {
                toast.error("删除失败");
              }
              pendingDelete = false;
            },
          },
          duration: 8000,
        });

        // 监听 Enter 键确认删除
        const enterHandler = (ev: KeyboardEvent) => {
          if (ev.key === "Enter" && pendingDelete) {
            toast.dismiss(toastId);
            deleteFile(targetPath).then((success) => {
              if (success) {
                toast.success("已删除");
                if (selectedFile) clearSelection();
              } else {
                toast.error("删除失败");
              }
              pendingDelete = false;
            });
            window.removeEventListener("keydown", enterHandler);
          }
        };
        window.addEventListener("keydown", enterHandler);

        // 8秒后自动移除监听器
        setTimeout(() => {
          window.removeEventListener("keydown", enterHandler);
          pendingDelete = false;
        }, 8000);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedPath, selectedFile, isEditing, showNewFileInput, deleteFile, clearSelection]);

  // 新建文件输入框自动聚焦
  useEffect(() => {
    if (showNewFileInput && newFileInputRef.current) {
      newFileInputRef.current.focus();
    }
  }, [showNewFileInput]);

  // Ctrl+S 保存文件
  useEffect(() => {
    if (!isEditing) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isEditing, handleSave]);

  // 点击外部关闭复制菜单
  useEffect(() => {
    if (!showCopyMenu) return;
    const handler = (e: MouseEvent) => {
      if (copyMenuRef.current && !copyMenuRef.current.contains(e.target as Node)) {
        setShowCopyMenu(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showCopyMenu]);

  if (!isOpen) return null;

  const leftPct = `${gitPanelLeftRatio * 100}%`;
  const rightPct = `${(1 - gitPanelLeftRatio) * 100}%`;

  return (
    <div
      className="ui-git-panel relative flex flex-col border-border bg-bg-secondary h-full"
      data-git-side={isLeftSide ? "left" : "right"}
      style={{
        width: `${gitPanelWidth}px`,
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
          {/* 新建文件按钮 */}
          <button
            onClick={() => setShowNewFileInput(!showNewFileInput)}
            className="p-1 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors"
            title="新建文件"
          >
            <FilePlus size={12} />
          </button>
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

      {/* 新建文件输入框 */}
      {showNewFileInput && (
        <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border bg-bg-tertiary/50 shrink-0">
          <FilePlus size={12} className="text-text-tertiary shrink-0" />
          <input
            ref={newFileInputRef}
            type="text"
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateFile();
              if (e.key === "Escape") {
                setShowNewFileInput(false);
                setNewFileName("");
              }
            }}
            placeholder="文件名或路径 (如: src/new-file.ts)"
            className="flex-1 bg-bg-primary border border-border rounded px-2 py-1 text-[12px] text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
          />
          <button
            onClick={handleCreateFile}
            disabled={!newFileName.trim()}
            className="px-2 py-1 text-[11px] font-medium rounded bg-accent text-white hover:bg-accent/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            创建
          </button>
        </div>
      )}

      {!isGitRepo ? (
        <div className="flex flex-col items-center justify-center flex-1 px-4 text-center gap-3">
          <GitCompareArrows size={32} className="text-text-tertiary opacity-30" />
          <div>
            <p className="text-[12px] text-text-tertiary leading-relaxed mb-1">
              该项目尚未初始化 Git 仓库
            </p>
            <p className="text-[11px] text-text-tertiary/60">
              初始化后可跟踪文件变更、查看差异
            </p>
          </div>
          <button
            onClick={async () => {
              if (!currentProjectPath) return;
              const ok = await useGitStore.getState().initGit(currentProjectPath);
              if (ok) toast.success("Git 仓库已初始化");
              else toast.error("Git 初始化失败");
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-accent/15 text-accent hover:bg-accent/25 active:bg-accent/35 transition-colors"
          >
            <GitBranch size={14} />
            <span>初始化 Git 仓库</span>
          </button>
        </div>
      ) : (
        <div ref={contentRef} className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left Column: Changed Files List + File Content Preview + Timeline (35:65 split) */}
          <div className="flex flex-col min-h-0 overflow-hidden" style={{ width: leftPct, minWidth: 0 }}>
            {/* Top: 文件内容预览或已更改文件列表 — 可伸缩，配合时间线拖拽 */}
            <div className="flex flex-col min-h-0 overflow-hidden" style={{ flex: "1 1 auto", minHeight: "80px" }}>
              {selectedPath ? (
                <>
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
                    <span className="text-[12px] font-medium text-text-primary truncate flex-1">
                      {selectedPath.split(/[/\\]/).pop()}
                    </span>
                    {selectedFileSize !== null && (
                      <span className="text-[10px] text-text-tertiary shrink-0">
                        {selectedFileSize > 1024
                          ? `${(selectedFileSize / 1024).toFixed(1)} KB`
                          : `${selectedFileSize} B`}
                      </span>
                    )}
                    {isMarkdownFile(selectedPath) && !isEditing && !selectedMimeType && (
                      <button onClick={() => setMarkdownViewMode(markdownViewMode === "rendered" ? "source" : "rendered")}
                        className="p-0.5 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors"
                        title={markdownViewMode === "rendered" ? "查看源码" : "查看渲染"}>
                        {markdownViewMode === "rendered" ? <FileCode2 size={11} /> : <FileText size={11} />}
                      </button>
                    )}
                    {!selectedMimeType && !isEditing && (
                      <button onClick={startEditing} className="p-0.5 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors" title="编辑文件">
                        <Pencil size={11} />
                      </button>
                    )}
                    {isEditing && (
                      <button onClick={handleSave} className="p-0.5 rounded hover:bg-accent/20 text-accent transition-colors" title="保存 (Ctrl+S)">
                        <Save size={11} />
                      </button>
                    )}
                    <div className="relative" ref={copyMenuRef}>
                      <button onClick={() => { if (isMarkdownFile(selectedPath)) setShowCopyMenu(!showCopyMenu); else handleCopySource(); }}
                        disabled={!selectedFileContent || !!selectedMimeType}
                        className="p-0.5 rounded hover:bg-bg-tertiary text-text-tertiary hover:text-text-primary transition-colors disabled:opacity-50" title="复制内容">
                        {copied ? <Check size={11} className="text-green-500" /> : <Copy size={11} />}
                      </button>
                      {showCopyMenu && isMarkdownFile(selectedPath) && (
                        <div className="absolute right-0 top-full mt-1 bg-bg-secondary border border-border rounded-lg shadow-xl py-1 z-50 min-w-[140px]">
                          <button onClick={handleCopySource} className="flex items-center gap-2 w-full px-3 py-1.5 text-[11px] text-text-primary hover:bg-accent/15 transition-colors"><Copy size={11} /><span>复制源码</span></button>
                          <button onClick={handleCopyRendered} className="flex items-center gap-2 w-full px-3 py-1.5 text-[11px] text-text-primary hover:bg-accent/15 transition-colors"><FileText size={11} /><span>复制渲染文本</span></button>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex-1 overflow-auto bg-bg-primary min-h-0">
                    {sqliteTables.length > 0 ? (
                      <SqliteViewer tables={sqliteTables} loading={sqliteLoading} error={sqliteError} fileName={selectedPath?.split(/[/\\]/).pop() ?? ""} />
                    ) : sqliteLoading || contentLoading ? (
                      <div className="flex items-center justify-center py-4"><Loader2 size={16} className="animate-spin text-text-tertiary" /></div>
                    ) : selectedFileContent !== null ? (
                      selectedMimeType ? (
                        <div className="flex items-center justify-center p-3"><img src={selectedFileContent} alt={selectedPath} className="max-w-full max-h-full object-contain" /></div>
                      ) : isEditing ? (
                        <textarea ref={textareaRef} value={editContent} onChange={(e) => setEditContent(e.target.value)}
                          className="w-full h-full bg-bg-primary text-text-primary p-3 text-[12px] font-mono leading-relaxed resize-none focus:outline-none" spellCheck={false} />
                      ) : isMarkdownFile(selectedPath) ? (
                        markdownViewMode === "rendered" ? (
                          <div ref={markdownPreviewRef} className="p-3 markdown-preview prose prose-sm prose-invert max-w-none"><Markdown remarkPlugins={[remarkGfm, remarkBreaks]}>{selectedFileContent || ""}</Markdown></div>
                        ) : (
                          <SyntaxHighlight code={selectedFileContent || ""} filePath={selectedPath} />
                        )
                      ) : (
                        <SyntaxHighlight code={selectedFileContent || ""} filePath={selectedPath} />
                      )
                    ) : (
                      <div className="flex items-center justify-center py-4 text-text-tertiary text-[12px]">无法读取文件内容</div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border shrink-0 text-[13px] text-text-secondary font-medium">
                    <List size={12} className="text-text-tertiary shrink-0" />
                    <span>已更改</span>
                    <span className="text-text-tertiary ml-auto">{files.length}</span>
                  </div>
                  <GitChangesList files={files} selectedFile={selectedFile} onSelectFile={handleSelectGitFile} projectPath={currentProjectPath} />
                </>
              )}
            </div>
            {/* 时间线：左侧列底部展示项目提交历史 (65%) */}
            <TimelineSection
              branch={branch}
              timeline={timeline}
              timelineLoading={timelineLoading}
            />
          </div>

          {/* Draggable Divider */}
          <div
            className="w-[5px] shrink-0 cursor-col-resize group flex items-center justify-center hover:bg-accent/30 active:bg-accent/50 transition-colors"
            onMouseDown={handleColDragStart}
          >
            <div className="w-px h-8 bg-text-tertiary/40 group-hover:bg-accent group-active:bg-accent rounded-full" />
          </div>

          {/* Right Column: Tab Switching (更改 / 所有文件) */}
          <div className="flex flex-col min-h-0 overflow-hidden" style={{ width: rightPct, minWidth: 0 }}>
            {/* Tab Bar */}
            <div className="flex items-center border-b border-border shrink-0">
              <button
                onClick={() => updateSetting("gitPanelActiveTab", "changes")}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium transition-colors border-b-2 ${
                  activeTab === "changes"
                    ? "border-accent text-accent"
                    : "border-transparent text-text-tertiary hover:text-text-secondary"
                }`}
              >
                <GitCompareArrows size={12} />
                <span>更改</span>
                {files.length > 0 && (
                  <span className="text-[10px] px-1 py-0 rounded-full bg-accent/15 text-accent">{files.length}</span>
                )}
              </button>
              <button
                onClick={() => updateSetting("gitPanelActiveTab", "allFiles")}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium transition-colors border-b-2 ${
                  activeTab === "allFiles"
                    ? "border-accent text-accent"
                    : "border-transparent text-text-tertiary hover:text-text-secondary"
                }`}
              >
                <FileCode2 size={12} />
                <span>所有文件</span>
              </button>
              <div className="flex-1" />
              {/* View mode toggle (only for changes tab) */}
              {activeTab === "changes" && files.length > 0 && (
                <div className="flex items-center gap-0.5 px-2">
                  <button
                    onClick={() => setChangesViewMode("flat")}
                    className={`p-1 rounded transition-colors ${
                      changesViewMode === "flat"
                        ? "bg-accent/15 text-accent"
                        : "text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary"
                    }`}
                    title="平铺列表"
                  >
                    <List size={12} />
                  </button>
                  <button
                    onClick={() => setChangesViewMode("tree")}
                    className={`p-1 rounded transition-colors ${
                      changesViewMode === "tree"
                        ? "bg-accent/15 text-accent"
                        : "text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary"
                    }`}
                    title="层级树"
                  >
                    <ListTree size={12} />
                  </button>
                </div>
              )}
              {/* Expand/Collapse all (only for allFiles tab) */}
              {activeTab === "allFiles" && tree.length > 0 && (
                <div className="flex items-center gap-0.5 px-2">
                  <button
                    onClick={expandAll}
                    className="p-1 rounded text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary transition-colors"
                    title="展开全部"
                  >
                    <ChevronsDown size={12} />
                  </button>
                  <button
                    onClick={collapseAll}
                    className="p-1 rounded text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary transition-colors"
                    title="折叠全部"
                  >
                    <ChevronsRight size={12} />
                  </button>
                </div>
              )}
            </div>

            {/* Tab Content */}
            <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
              {activeTab === "changes" ? (
                // 更改 tab - 层级树视图
                <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                  {changesTree.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-8 text-text-tertiary text-[12px]">
                      <GitCompareArrows size={20} className="mb-2 opacity-40" />
                      <span>没有更改</span>
                    </div>
                  ) : (
                    <FileTreeList
                      tree={changesTree}
                      selectedPath={selectedPath}
                      expandedPaths={expandedPaths}
                      onSelectFile={handleSelectTreeFile}
                      onDoubleClickFile={handleDoubleClickFile}
                      onToggleExpand={toggleExpand}
                      projectPath={currentProjectPath}
                    />
                  )}
                </div>
              ) : (
                // 所有文件 tab - 完整文件树
                <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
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
                      onDoubleClickFile={handleDoubleClickFile}
                      onToggleExpand={toggleExpand}
                      projectPath={currentProjectPath}
                    />
                  )}
                </div>
              )}
            </div>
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

/** Timeline section at the bottom of the file tree column (VSCode-style) */
function TimelineSection({
  branch,
  timeline,
  timelineLoading,
}: {
  branch: string | null;
  timeline: import("../../lib/types").GitFileLogEntry[];
  timelineLoading: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [ratio, setRatio] = useState(() => {
    const saved = localStorage.getItem("git-timeline-ratio");
    return saved ? parseFloat(saved) : 0.65;
  });
  const draggingRef = useRef(false);
  const startYRef = useRef(0);
  const startRatioRef = useRef(0.65);
  const containerRef = useRef<HTMLElement | null>(null);

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    // 手柄结构: drag handle → timeline section → left column wrapper
    const handle = e.currentTarget as HTMLElement;
    const timelineSection = handle.parentElement;
    const leftColumn = timelineSection?.parentElement;
    if (!leftColumn) return;
    // 再往上一层是整个 Git 面板的容器（flex-col row），用它做比例参考
    const container = leftColumn.parentElement;
    if (!container) return;
    containerRef.current = container;
    draggingRef.current = true;
    startYRef.current = e.clientY;
    startRatioRef.current = ratio;

    const onMove = (ev: MouseEvent) => {
      if (!draggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.height < 50) return;
      const delta = ev.clientY - startYRef.current;
      const newRatio = Math.max(0.2, Math.min(0.8, startRatioRef.current - delta / rect.height));
      setRatio(newRatio);
      localStorage.setItem("git-timeline-ratio", String(newRatio));
    };

    const onUp = () => {
      draggingRef.current = false;
      containerRef.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [ratio]);

  return (
    <div className="border-t border-border flex flex-col min-h-0 overflow-hidden" style={{ flex: `0 0 ${ratio * 100}%` }}>
      {/* Drag handle (top edge) - 8px 高便于点击 */}
      <div
        className="h-[8px] shrink-0 cursor-row-resize group flex items-center justify-center hover:bg-accent/20 active:bg-accent/30 transition-colors"
        onMouseDown={handleDragStart}
      >
        <div className="w-10 h-[3px] bg-border group-hover:bg-accent/60 group-active:bg-accent rounded-full transition-colors" />
      </div>

      {/* Header - clickable to collapse/expand */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center gap-1.5 w-full px-2 py-1.5 hover:bg-bg-tertiary/20 transition-colors text-left shrink-0"
      >
        <Clock size={11} className="text-text-tertiary shrink-0" />
        <span className="text-[11px] font-medium text-text-secondary">时间线</span>
        {branch && (
          <span className="text-[10px] text-text-tertiary">{branch}</span>
        )}
        {timeline.length > 0 && (
          <span className="text-[10px] text-text-tertiary ml-auto shrink-0">{timeline.length} 次提交</span>
        )}
        <ChevronDown
          size={11}
          className={`text-text-tertiary shrink-0 transition-transform ml-1 ${collapsed ? "-rotate-90" : ""}`}
        />
      </button>

      {/* Content */}
      {!collapsed && (
        <div className="flex-1 overflow-y-auto min-h-0">
          <GitTimelineView
            entries={timeline}
            loading={timelineLoading}
          />
        </div>
      )}
    </div>
  );
}

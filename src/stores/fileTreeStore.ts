import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { GitFileChange, GitFileStatus, SqliteTableInfo, SqliteDbPayload } from "../lib/types";
import { useGitStore } from "./gitStore";
import { useSettingsStore } from "./settingsStore";

export interface FileTreeNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: FileTreeNode[];
  gitStatus?: string; // 'modified', 'added', 'deleted', 'untracked', 'renamed'
  additions?: number;
  deletions?: number;
}

export interface FileTreePayload {
  name: string;
  children: FileTreeNode[];
}

export interface FileContentPayload {
  path: string;
  content: string;
  size: number;
  is_binary: boolean;
  mime_type: string;
}

interface FileTreeState {
  tree: FileTreeNode[];
  rootName: string;
  loading: boolean;
  expandedPaths: Set<string>;
  isOpen: boolean;
  selectedPath: string | null;
  selectedFileContent: string | null;
  selectedFileSize: number | null;
  selectedMimeType: string | null;
  contentLoading: boolean;
  // SQLite 数据
  sqliteTables: SqliteTableInfo[];
  sqliteLoading: boolean;
  sqliteError: string | null;
  currentProjectPath: string | null;
  isEditing: boolean;
  editContent: string;
  // 重命名状态
  isRenaming: boolean;
  renamingPath: string | null;
  renamingName: string;
  // 剪贴板状态（复制/剪切）
  clipboard: { path: string; isCut: boolean } | null;
  // 当前聚焦的路径（文件或文件夹），用于粘贴目标
  focusedPath: string | null;

  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  loadTree: (projectPath: string) => Promise<void>;
  toggleExpand: (path: string) => void;
  expandAll: () => void;
  collapseAll: () => void;
  selectFile: (path: string, silent?: boolean) => Promise<void>;
  clearSelection: () => void;
  isSqliteFile: (path: string) => boolean;
  startContentAutoRefresh: () => void;
  stopContentAutoRefresh: () => void;
  clear: () => void;
  syncProject: (projectPath: string | undefined) => void;
  mergeGitStatus: (gitFiles: GitFileChange[]) => void;
  startEditing: () => void;
  cancelEditing: () => void;
  setEditContent: (content: string) => void;
  saveFile: () => Promise<boolean>;
  createFile: (filePath: string, content?: string) => Promise<boolean>;
  createFolder: (folderPath: string) => Promise<boolean>;
  deleteFile: (filePath: string) => Promise<boolean>;
  renameFile: (oldPath: string, newPath: string) => Promise<boolean>;
  // 重命名操作
  startRename: (path: string) => void;
  cancelRename: () => void;
  setRenamingName: (name: string) => void;
  confirmRename: () => Promise<boolean>;
  // 剪贴板操作
  copyFile: (path: string) => void;
  cutFile: (path: string) => void;
  pasteFile: (targetDir: string) => Promise<boolean>;
  pasteExternalFiles: (targetDir: string) => Promise<number>;
  // 聚焦路径
  setFocusedPath: (path: string | null) => void;
}

// 将 Git 状态合并到文件树节点
function mergeGitStatusToNode(node: FileTreeNode, gitFiles: GitFileChange[], rootPath: string): FileTreeNode {
  // 将绝对路径转换为相对路径进行匹配
  const relativePath = node.path.startsWith(rootPath)
    ? node.path.slice(rootPath.length).replace(/^[\\/]/, '').replace(/\\/g, '/')
    : node.path.replace(/\\/g, '/');

  // 查找匹配的 Git 文件（支持绝对路径和相对路径匹配）
  const gitFile = gitFiles.find(f => {
    const gitPath = f.path.replace(/\\/g, '/');
    return gitPath === relativePath || node.path.endsWith(gitPath) || gitPath.endsWith(relativePath);
  });

  // 先递归处理子节点
  let children = node.children;
  if (node.children.length > 0) {
    children = node.children.map(child => mergeGitStatusToNode(child, gitFiles, rootPath));
  }

  // 目录节点：如果没有直接匹配的 gitFile，则从子节点继承状态
  let gitStatus = gitFile?.status;
  let additions = gitFile?.additions;
  let deletions = gitFile?.deletions;

  if (node.is_dir && !gitStatus) {
    const childStatuses = children.filter(c => c.gitStatus).map(c => c.gitStatus as GitFileStatus);
    if (childStatuses.length > 0) {
      // 优先显示 modified，否则取第一个子节点的状态
      gitStatus = childStatuses.includes('modified') ? 'modified' : childStatuses[0];
      additions = children.reduce((sum, c) => sum + (c.additions ?? 0), 0);
      deletions = children.reduce((sum, c) => sum + (c.deletions ?? 0), 0);
    }
  }

  return {
    ...node,
    gitStatus,
    additions,
    deletions,
    children,
  };
}

let _treeRequestSeq = 0;

// 当前打开文件内容的自动刷新（外部 AI / 其他软件修改后实时同步到预览）
let contentRefreshTimer: ReturnType<typeof setInterval> | null = null;
const CONTENT_REFRESH_INTERVAL = 3000;

export const useFileTreeStore = create<FileTreeState>((set, get) => ({
  tree: [],
  rootName: "",
  loading: false,
  expandedPaths: new Set<string>(),
  isOpen: false,
  selectedPath: null,
  selectedFileContent: null,
  selectedFileSize: null,
  selectedMimeType: null,
  contentLoading: false,
  sqliteTables: [],
  sqliteLoading: false,
  sqliteError: null,
  currentProjectPath: null,
  isEditing: false,
  editContent: "",
  isRenaming: false,
  renamingPath: null,
  renamingName: "",
  clipboard: null,
  focusedPath: null,

  openPanel: () => set({ isOpen: true }),
  closePanel: () => set({ isOpen: false }),
  togglePanel: () => set((s) => ({ isOpen: !s.isOpen })),

  loadTree: async (projectPath: string) => {
    const seq = ++_treeRequestSeq;
    set({ loading: true, currentProjectPath: projectPath });
    try {
      const payload = await invoke<FileTreePayload>("list_project_files", { projectPath });
      if (seq !== _treeRequestSeq) return; // 过期响应丢弃
      // 从 settings 恢复展开状态
      const savedPaths = useSettingsStore.getState().gitPanelExpandedPaths;
      set({
        tree: payload.children,
        rootName: payload.name,
        loading: false,
        expandedPaths: new Set<string>(savedPaths),
      });
      // tree 加载后，尝试合并当前 Git 状态
      const gitFiles = useGitStore?.getState?.()?.files;
      if (gitFiles && gitFiles.length > 0) {
        const rootPath = projectPath;
        const mergedTree = payload.children.map(node => mergeGitStatusToNode(node, gitFiles, rootPath));
        set({ tree: mergedTree });
      }
    } catch (err) {
      if (seq !== _treeRequestSeq) return; // 过期响应丢弃
      console.error("list_project_files failed:", err);
      set({ loading: false, tree: [], rootName: "" });
    }
  },

  toggleExpand: (path: string) => {
    const next = new Set(get().expandedPaths);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
    }
    set({ expandedPaths: next });
    // 持久化到 settings
    useSettingsStore.getState().update("gitPanelExpandedPaths", Array.from(next));
  },

  expandAll: () => {
    const allDirs = new Set<string>();
    const collectDirs = (nodes: FileTreeNode[]) => {
      for (const node of nodes) {
        if (node.is_dir) {
          allDirs.add(node.path);
          collectDirs(node.children);
        }
      }
    };
    collectDirs(get().tree);
    set({ expandedPaths: allDirs });
    useSettingsStore.getState().update("gitPanelExpandedPaths", Array.from(allDirs));
  },

  collapseAll: () => {
    set({ expandedPaths: new Set<string>() });
    useSettingsStore.getState().update("gitPanelExpandedPaths", []);
  },

  isSqliteFile: (path: string) => {
    const ext = path.split(/[/\\]/).pop()?.split(".").pop()?.toLowerCase();
    return ext === "db" || ext === "sqlite" || ext === "sqlite3";
  },

  selectFile: async (path: string, silent?: boolean) => {
    if (silent) {
      // 静默刷新：不清空旧内容、不闪加载态；仅当内容变化时才更新
      set({ contentLoading: false });
    } else {
      set({ selectedPath: path, contentLoading: true, selectedFileContent: null, selectedMimeType: null, sqliteTables: [], sqliteError: null });
    }

    // SQLite 文件特殊处理（静默刷新不处理 sqlite，由 isSqliteFile 调用方守卫）
    if (get().isSqliteFile(path)) {
      set({ sqliteLoading: true });
      try {
        const payload = await invoke<SqliteDbPayload>("read_sqlite_db", { filePath: path });
        if (payload.error) {
          set({ sqliteError: payload.error, sqliteTables: [], sqliteLoading: false, contentLoading: false });
        } else {
          set({ sqliteTables: payload.tables, sqliteError: null, sqliteLoading: false, contentLoading: false });
        }
      } catch (err) {
        console.error("read_sqlite_db failed:", err);
        set({ sqliteLoading: false, sqliteError: String(err), contentLoading: false });
      }
      return;
    }

    try {
      const payload = await invoke<FileContentPayload>("read_file_content", { filePath: path });
      if (silent) {
        // 静默模式：内容没有变化就不更新 state，避免无谓重渲染
        if (get().selectedFileContent !== payload.content) {
          set({
            selectedFileContent: payload.content,
            selectedFileSize: payload.size,
            selectedMimeType: payload.mime_type,
            contentLoading: false,
          });
        }
      } else {
        set({
          selectedFileContent: payload.content,
          selectedFileSize: payload.size,
          selectedMimeType: payload.mime_type,
          contentLoading: false,
        });
      }
    } catch (err) {
      console.error("read_file_content failed:", err);
      if (!silent) set({ contentLoading: false, selectedFileContent: null, selectedMimeType: null });
    }
  },

  clearSelection: () => set({ selectedPath: null, selectedFileContent: null, selectedFileSize: null, selectedMimeType: null, contentLoading: false, isEditing: false, editContent: "", sqliteTables: [], sqliteError: null, sqliteLoading: false }),

  startContentAutoRefresh: () => {
    if (contentRefreshTimer) return;
    contentRefreshTimer = setInterval(() => {
      const st = useFileTreeStore.getState();
      if (!st.selectedPath) return;
      // 编辑中 / 图片 / sqlite 不刷新：避免覆盖正在编辑的内容、误刷新二进制
      if (st.isEditing) return;
      if (st.selectedMimeType) return;
      if (st.isSqliteFile(st.selectedPath)) return;
      void st.selectFile(st.selectedPath, true);
    }, CONTENT_REFRESH_INTERVAL);
  },

  stopContentAutoRefresh: () => {
    if (contentRefreshTimer) {
      clearInterval(contentRefreshTimer);
      contentRefreshTimer = null;
    }
  },

  clear: () => set({ tree: [], rootName: "", selectedPath: null, expandedPaths: new Set(), currentProjectPath: null, selectedFileContent: null, selectedMimeType: null, isEditing: false, editContent: "", sqliteTables: [], sqliteError: null, sqliteLoading: false }),

  syncProject: (projectPath) => {
    if (!projectPath) {
      set({ tree: [], rootName: "", selectedPath: null, expandedPaths: new Set(), currentProjectPath: null });
      return;
    }
    get().loadTree(projectPath);
  },

  mergeGitStatus: (gitFiles) => {
    const currentTree = get().tree;
    if (currentTree.length === 0) return;
    const rootPath = get().currentProjectPath || '';
    const mergedTree = currentTree.map(node => mergeGitStatusToNode(node, gitFiles, rootPath));
    set({ tree: mergedTree });
  },

  startEditing: () => {
    const { selectedFileContent } = get();
    if (selectedFileContent !== null) {
      set({ isEditing: true, editContent: selectedFileContent });
    }
  },

  cancelEditing: () => set({ isEditing: false, editContent: "" }),

  setEditContent: (content: string) => set({ editContent: content }),

  saveFile: async () => {
    const { selectedPath, editContent } = get();
    if (!selectedPath) return false;
    try {
      await invoke("write_file_content", { filePath: selectedPath, content: editContent });
      set({ selectedFileContent: editContent, isEditing: false, editContent: "" });
      return true;
    } catch (err) {
      console.error("write_file_content failed:", err);
      return false;
    }
  },

  createFile: async (filePath: string, content?: string) => {
    try {
      await invoke("create_file", { filePath, content: content || "" });
      // 刷新文件树
      const projectPath = get().currentProjectPath;
      if (projectPath) {
        await get().loadTree(projectPath);
      }
      return true;
    } catch (err) {
      console.error("create_file failed:", err);
      return false;
    }
  },

  createFolder: async (folderPath: string) => {
    try {
      await invoke("create_folder", { folderPath });
      // 刷新文件树
      const projectPath = get().currentProjectPath;
      if (projectPath) {
        await get().loadTree(projectPath);
      }
      return true;
    } catch (err) {
      console.error("create_folder failed:", err);
      return false;
    }
  },

  deleteFile: async (filePath: string) => {
    try {
      await invoke("delete_file", { filePath });
      // 刷新文件树
      const projectPath = get().currentProjectPath;
      if (projectPath) {
        await get().loadTree(projectPath);
      }
      // 如果删除的是当前选中的文件，清除选择
      if (get().selectedPath === filePath) {
        get().clearSelection();
      }
      return true;
    } catch (err) {
      console.error("delete_file failed:", err);
      return false;
    }
  },

  renameFile: async (oldPath: string, newPath: string) => {
    try {
      await invoke("rename_file", { oldPath, newPath });
      // 刷新文件树
      const projectPath = get().currentProjectPath;
      if (projectPath) {
        await get().loadTree(projectPath);
      }
      // 如果重命名的是当前选中的文件，更新选择
      if (get().selectedPath === oldPath) {
        set({ selectedPath: newPath });
      }
      return true;
    } catch (err) {
      console.error("rename_file failed:", err);
      return false;
    }
  },

  // 重命名操作
  startRename: (path: string) => {
    const fileName = path.split(/[/\\]/).pop() || "";
    set({ isRenaming: true, renamingPath: path, renamingName: fileName });
  },

  cancelRename: () => {
    set({ isRenaming: false, renamingPath: null, renamingName: "" });
  },

  setRenamingName: (name: string) => {
    set({ renamingName: name });
  },

  confirmRename: async () => {
    const { renamingPath, renamingName } = get();
    if (!renamingPath || !renamingName.trim()) return false;

    const oldName = renamingPath.split(/[/\\]/).pop() || "";
    if (renamingName.trim() === oldName) {
      // 名称未改变，直接取消
      set({ isRenaming: false, renamingPath: null, renamingName: "" });
      return true;
    }

    // 构建新路径
    const dirPath = renamingPath.replace(/[/\\][^/\\]+$/, "");
    const separator = dirPath.includes("\\") ? "\\" : "/";
    const newPath = `${dirPath}${separator}${renamingName.trim()}`;

    const success = await get().renameFile(renamingPath, newPath);
    set({ isRenaming: false, renamingPath: null, renamingName: "" });
    return success;
  },

  // 剪贴板操作
  copyFile: (path: string) => {
    set({ clipboard: { path, isCut: false } });
  },

  cutFile: (path: string) => {
    set({ clipboard: { path, isCut: true } });
  },

  pasteFile: async (targetDir: string) => {
    const { clipboard } = get();
    if (!clipboard) return false;

    const sourceName = clipboard.path.split(/[\\/]/).pop() || "";
    const separator = targetDir.includes("\\") ? "\\" : "/";
    const destPath = `${targetDir}${separator}${sourceName}`;

    try {
      if (clipboard.isCut) {
        await invoke("move_file", { sourcePath: clipboard.path, destPath });
      } else {
        await invoke("copy_file", { sourcePath: clipboard.path, destPath });
      }
      // 刷新文件树
      const projectPath = get().currentProjectPath;
      if (projectPath) {
        await get().loadTree(projectPath);
      }
      // 剪切后清空剪贴板
      if (clipboard.isCut) {
        set({ clipboard: null });
      }
      return true;
    } catch (err) {
      console.error("paste failed:", err);
      return false;
    }
  },

  // 从系统剪贴板粘贴外部文件
  pasteExternalFiles: async (targetDir: string): Promise<number> => {
    try {
      console.log("[FileTree] pasteExternalFiles: targetDir =", targetDir);
      const files = await invoke<string[]>("get_clipboard_files");
      console.log("[FileTree] pasteExternalFiles: files from clipboard =", files);
      if (!files || files.length === 0) return 0;

      let successCount = 0;
      const separator = targetDir.includes("\\") ? "\\" : "/";
      console.log("[FileTree] pasteExternalFiles: separator =", separator);

      for (const sourcePath of files) {
        const sourceName = sourcePath.split(/[\\/]/).pop() || "";
        const destPath = `${targetDir}${separator}${sourceName}`;
        console.log(`[FileTree] pasteExternalFiles: copying ${sourcePath} -> ${destPath}`);

        try {
          await invoke("copy_file", { sourcePath, destPath });
          successCount++;
        } catch (err) {
          console.error(`粘贴文件失败: ${sourcePath}`, err);
        }
      }

      // 刷新文件树
      if (successCount > 0) {
        const projectPath = get().currentProjectPath;
        if (projectPath) {
          await get().loadTree(projectPath);
        }
      }

      return successCount;
    } catch (err) {
      console.error("读取剪贴板失败:", err);
      return 0;
    }
  },

  // 聚焦路径
  setFocusedPath: (path: string | null) => {
    set({ focusedPath: path });
  },
}));

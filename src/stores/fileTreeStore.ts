import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { GitFileChange, GitFileStatus } from "../lib/types";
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
  currentProjectPath: string | null;
  isEditing: boolean;
  editContent: string;

  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  loadTree: (projectPath: string) => Promise<void>;
  toggleExpand: (path: string) => void;
  expandAll: () => void;
  collapseAll: () => void;
  selectFile: (path: string) => Promise<void>;
  clearSelection: () => void;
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
  currentProjectPath: null,
  isEditing: false,
  editContent: "",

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

  selectFile: async (path: string) => {
    set({ selectedPath: path, contentLoading: true, selectedFileContent: null, selectedMimeType: null });
    try {
      const payload = await invoke<FileContentPayload>("read_file_content", { filePath: path });
      set({
        selectedFileContent: payload.content,
        selectedFileSize: payload.size,
        selectedMimeType: payload.mime_type,
        contentLoading: false,
      });
    } catch (err) {
      console.error("read_file_content failed:", err);
      set({ contentLoading: false, selectedFileContent: null, selectedMimeType: null });
    }
  },

  clearSelection: () => set({ selectedPath: null, selectedFileContent: null, selectedFileSize: null, selectedMimeType: null, contentLoading: false, isEditing: false, editContent: "" }),

  clear: () => set({ tree: [], rootName: "", selectedPath: null, expandedPaths: new Set(), currentProjectPath: null, selectedFileContent: null, selectedMimeType: null, isEditing: false, editContent: "" }),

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
}));

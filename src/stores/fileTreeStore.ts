import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { GitFileChange } from "../lib/types";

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

  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  loadTree: (projectPath: string) => Promise<void>;
  toggleExpand: (path: string) => void;
  selectFile: (path: string) => Promise<void>;
  clearSelection: () => void;
  clear: () => void;
  syncProject: (projectPath: string | undefined) => void;
  mergeGitStatus: (gitFiles: GitFileChange[]) => void;
}

// 将 Git 状态合并到文件树节点
function mergeGitStatusToNode(node: FileTreeNode, gitFiles: GitFileChange[]): FileTreeNode {
  // 查找匹配的 Git 文件
  const gitFile = gitFiles.find(f => f.path === node.path);

  const newNode: FileTreeNode = {
    ...node,
    gitStatus: gitFile?.status,
    additions: gitFile?.additions,
    deletions: gitFile?.deletions,
  };

  if (node.children.length > 0) {
    newNode.children = node.children.map(child => mergeGitStatusToNode(child, gitFiles));
  }

  return newNode;
}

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

  openPanel: () => set({ isOpen: true }),
  closePanel: () => set({ isOpen: false }),
  togglePanel: () => set((s) => ({ isOpen: !s.isOpen })),

  loadTree: async (projectPath: string) => {
    set({ loading: true, currentProjectPath: projectPath });
    try {
      const payload = await invoke<FileTreePayload>("list_project_files", { projectPath });
      const autoExpanded = new Set<string>();
      for (const child of payload.children) {
        if (child.is_dir) autoExpanded.add(child.path);
      }
      set({
        tree: payload.children,
        rootName: payload.name,
        loading: false,
        expandedPaths: autoExpanded,
      });
    } catch (err) {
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

  clearSelection: () => set({ selectedPath: null, selectedFileContent: null, selectedFileSize: null, selectedMimeType: null, contentLoading: false }),

  clear: () => set({ tree: [], rootName: "", selectedPath: null, expandedPaths: new Set(), currentProjectPath: null, selectedFileContent: null, selectedMimeType: null }),

  syncProject: (projectPath) => {
    if (!projectPath) {
      set({ tree: [], rootName: "", selectedPath: null, expandedPaths: new Set(), currentProjectPath: null });
      return;
    }
    get().loadTree(projectPath);
  },

  mergeGitStatus: (gitFiles) => {
    const currentTree = get().tree;
    if (currentTree.length === 0) return; // tree 未加载时不合并
    const mergedTree = currentTree.map(node => mergeGitStatusToNode(node, gitFiles));
    set({ tree: mergedTree });
  },
}));

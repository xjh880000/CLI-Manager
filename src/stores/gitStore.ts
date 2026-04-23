import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { GitFileChange, GitStatusPayload, GitDiffPayload, FileTreeNode } from "../lib/types";

interface GitStore {
  isOpen: boolean;
  width: number;
  branch: string | null;
  files: GitFileChange[];
  isGitRepo: boolean;
  selectedFile: string | null;
  diff: string | null;
  loading: boolean;
  diffLoading: boolean;
  currentProjectPath: string | null;
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  setWidth: (width: number) => void;
  loadStatus: (projectPath: string) => Promise<void>;
  loadDiff: (projectPath: string, filePath: string) => Promise<void>;
  clearSelection: () => void;
  clear: () => void;
}

function buildFileTree(files: GitFileChange[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];

  for (const file of files) {
    const parts = file.path.split(/[/\\]/).filter(Boolean);
    let currentLevel = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;

      const existing = currentLevel.find((n) => n.name === part);

      if (existing) {
        if (isLast) {
          existing.status = file.status;
          existing.additions = file.additions;
          existing.deletions = file.deletions;
          existing.filePath = file.path;
        } else {
          if (!existing.children) existing.children = [];
          currentLevel = existing.children;
        }
      } else {
        const node: FileTreeNode = {
          name: part,
          isDir: !isLast,
          ...(isLast
            ? {
                filePath: file.path,
                status: file.status,
                additions: file.additions,
                deletions: file.deletions,
              }
            : { children: [] }),
        };
        currentLevel.push(node);
        if (!isLast) {
          currentLevel = node.children!;
        }
      }
    }
  }

  return root;
}

export const useGitStore = create<GitStore>((set) => ({
  isOpen: false,
  width: 320,
  branch: null,
  files: [],
  isGitRepo: true,
  selectedFile: null,
  diff: null,
  loading: false,
  diffLoading: false,
  currentProjectPath: null,

  openPanel: () => set({ isOpen: true }),
  closePanel: () => set({ isOpen: false, selectedFile: null, diff: null }),
  togglePanel: () => set((s) => ({ isOpen: !s.isOpen })),
  setWidth: (width) => set({ width: Math.max(240, Math.min(600, width)) }),

  loadStatus: async (projectPath: string) => {
    set({ loading: true, currentProjectPath: projectPath });
    try {
      const payload = await invoke<GitStatusPayload>("git_status", { projectPath });
      set({
        branch: payload.branch,
        files: payload.files,
        isGitRepo: payload.is_git_repo,
        loading: false,
      });
    } catch (err) {
      console.error("git_status failed:", err);
      set({ loading: false, isGitRepo: false, files: [], branch: null });
    }
  },

  loadDiff: async (projectPath: string, filePath: string) => {
    set({ diffLoading: true, selectedFile: filePath, diff: null });
    try {
      const payload = await invoke<GitDiffPayload>("git_diff", {
        projectPath,
        filePath,
      });
      set({ diff: payload.diff, diffLoading: false });
    } catch (err) {
      console.error("git_diff failed:", err);
      set({ diffLoading: false, diff: null });
    }
  },

  clearSelection: () => set({ selectedFile: null, diff: null }),

  clear: () =>
    set({
      branch: null,
      files: [],
      isGitRepo: true,
      selectedFile: null,
      diff: null,
      currentProjectPath: null,
    }),
}));

export { buildFileTree };

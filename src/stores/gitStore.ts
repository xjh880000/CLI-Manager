import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { GitFileChange, GitStatusPayload, GitDiffPayload, GitFileLogPayload, GitFileLogEntry, FileTreeNode } from "../lib/types";
import { useFileTreeStore } from "./fileTreeStore";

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
  // Timeline state
  timelineFile: string | null;
  timeline: GitFileLogEntry[];
  timelineLoading: boolean;
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  setWidth: (width: number) => void;
  loadStatus: (projectPath: string, silent?: boolean) => Promise<void>;
  loadDiff: (projectPath: string, filePath: string) => Promise<void>;
  loadFileTimeline: (projectPath: string, filePath?: string, silent?: boolean) => Promise<void>;
  clearSelection: () => void;
  clear: () => void;
  syncProject: (projectPath: string | undefined) => void;
  startAutoRefresh: () => void;
  stopAutoRefresh: () => void;
  initGit: (projectPath: string) => Promise<boolean>;
}

const AUTO_REFRESH_INTERVAL = 5000; // 5秒自动刷新
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let _gitRequestSeq = 0; // 用于废弃过期请求的响应
let _timelineRequestSeq = 0;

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
  isOpen: true,
  width: 320,
  branch: null,
  files: [],
  isGitRepo: true,
  selectedFile: null,
  diff: null,
  loading: false,
  diffLoading: false,
  currentProjectPath: null,
  timelineFile: null,
  timeline: [],
  timelineLoading: false,

  openPanel: () => set({ isOpen: true }),
  closePanel: () => set({ isOpen: false, selectedFile: null, diff: null }),
  togglePanel: () => set((s) => ({ isOpen: !s.isOpen })),
  setWidth: (width) => set({ width: Math.max(240, Math.min(1400, width)) }),

  loadStatus: async (projectPath: string, silent?: boolean) => {
    const seq = ++_gitRequestSeq;
    if (!silent) set({ loading: true });
    set({ currentProjectPath: projectPath });
    try {
      console.log("[GitStore] loadStatus calling backend:", projectPath);
      const payload = await invoke<GitStatusPayload>("git_status", { projectPath });
      // 如果期间有更新的请求，丢弃这个过期响应
      if (seq !== _gitRequestSeq) {
        console.log("[GitStore] ignoring stale response for:", projectPath);
        return;
      }
      console.log("[GitStore] loadStatus result:", JSON.stringify(payload));
      set({
        branch: payload.branch,
        files: payload.files,
        isGitRepo: payload.is_git_repo,
        loading: false,
      });
    } catch (err) {
      if (seq !== _gitRequestSeq) return; // 过期响应直接丢弃
      console.error("[GitStore] git_status failed:", err);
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

  loadFileTimeline: async (projectPath: string, filePath?: string, silent?: boolean) => {
    const seq = ++_timelineRequestSeq;
    // 静默刷新时保留现有内容，避免自动刷新闪烁；非静默加载才清空并显示加载态
    if (!silent) {
      set({ timelineLoading: true, timelineFile: filePath ?? null, timeline: [] });
    }
    try {
      const payload = await invoke<GitFileLogPayload>("git_file_log", {
        projectPath,
        filePath: filePath ?? null,
        maxCount: 50,
      });
      if (seq !== _timelineRequestSeq) return; // 过期响应丢弃
      set({ timeline: payload.entries, timelineLoading: false });
    } catch (err) {
      if (seq !== _timelineRequestSeq) return;
      console.error("git_file_log failed:", err);
      set({ timelineLoading: false, timeline: [] });
    }
  },

  // 清除 diff/文件选中。时间线是项目级的，不随单个文件点击被清空
  clearSelection: () => set({ selectedFile: null, diff: null }),

  clear: () =>
    set({
      branch: null,
      files: [],
      isGitRepo: true,
      selectedFile: null,
      diff: null,
      currentProjectPath: null,
      timelineFile: null,
      timeline: [],
    }),

  syncProject: (projectPath) => {
    const current = useGitStore.getState();
    console.log("[GitStore] syncProject called:", { projectPath, currentPath: current.currentProjectPath, isGitRepo: current.isGitRepo });
    if (current.currentProjectPath === projectPath) {
      console.log("[GitStore] syncProject: path unchanged, skipping");
      return; // no change
    }
    if (!projectPath) {
      // tab has no project → clear everything
      console.log("[GitStore] syncProject: no project path, clearing");
      // 同时清除文件树选中状态，避免旧文件预览残留
      useFileTreeStore.getState().clearSelection();
      set({
        branch: null,
        files: [],
        isGitRepo: true,
        selectedFile: null,
        diff: null,
        currentProjectPath: null,
        timelineFile: null,
        timeline: [],
      });
      return;
    }
    // project changed → clear old data, then load new
    console.log("[GitStore] syncProject: path changed, loading status for:", projectPath);
    // 清除旧项目的文件树选中状态（文件预览等）
    useFileTreeStore.getState().clearSelection();
    set({
      branch: null,
      files: [],
      isGitRepo: true,
      selectedFile: null,
      diff: null,
      timelineFile: null,
      timeline: [],
    });
    useGitStore.getState().loadStatus(projectPath);
  },

  startAutoRefresh: () => {
    if (refreshTimer) return; // already running
    refreshTimer = setInterval(() => {
      const projectPath = useGitStore.getState().currentProjectPath;
      if (projectPath && useGitStore.getState().isOpen) {
        useGitStore.getState().loadStatus(projectPath, true); // silent: 不触发 loading 动画
        // 同时刷新文件树
        useFileTreeStore.getState().loadTree(projectPath);
        // 静默刷新项目时间线，保证 push/commit 后实时同步
        useGitStore.getState().loadFileTimeline(projectPath, undefined, true);
      }
    }, AUTO_REFRESH_INTERVAL);
  },

  stopAutoRefresh: () => {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  },

  initGit: async (projectPath: string) => {
    try {
      await invoke("git_init", { projectPath });
      // 初始化成功后刷新状态
      await useGitStore.getState().loadStatus(projectPath);
      await useFileTreeStore.getState().loadTree(projectPath);
      return true;
    } catch (err) {
      console.error("git_init failed:", err);
      return false;
    }
  },
}));

export { buildFileTree };
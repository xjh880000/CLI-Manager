import { getAppVersion } from "../lib/api";
import { create } from "zustand";

export interface UpdateInfo {
  version: string;
  releaseDate: string;
  releaseNotes: string;
  downloadUrl: string;
}

interface UpdateState {
  currentVersion: string | null;
  checking: boolean;
  updateAvailable: boolean;
  updateInfo: UpdateInfo | null;
  downloading: boolean;
  downloadProgress: number;
  error: string | null;
  fetchVersion: () => Promise<void>;
  checkUpdate: () => Promise<void>;
  reset: () => void;
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  currentVersion: null,
  checking: false,
  updateAvailable: false,
  updateInfo: null,
  downloading: false,
  downloadProgress: 0,
  error: null,

  fetchVersion: async () => {
    try {
      const result = await getAppVersion();
      set({ currentVersion: result.version });
    } catch (e) {
      console.error("Failed to fetch version:", e);
    }
  },

  checkUpdate: async () => {
    set({ checking: true, error: null });

    try {
      // 调用 GitHub API 检查更新
      const response = await fetch(
        "https://api.github.com/repos/dark-hxx/CLI-Manager/releases/latest"
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      const latestVersion = data.tag_name?.replace(/^[vV]/, "") || "";
      const currentVersion = get().currentVersion;

      if (latestVersion && latestVersion !== currentVersion) {
        set({
          checking: false,
          updateAvailable: true,
          updateInfo: {
            version: latestVersion,
            releaseDate: data.published_at || "",
            releaseNotes: (data.body || "").slice(0, 500),
            downloadUrl: data.html_url || "",
          },
        });
      } else {
        set({ checking: false, updateAvailable: false, updateInfo: null });
      }
    } catch (e) {
      set({
        checking: false,
        error: e instanceof Error ? e.message : "检查更新失败",
      });
    }
  },

  reset: () => {
    set({
      checking: false,
      updateAvailable: false,
      updateInfo: null,
      downloading: false,
      downloadProgress: 0,
      error: null,
    });
  },
}));
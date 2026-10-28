import { create } from "zustand";
import { loadStore } from "../web/storeCompat";
import { setDebugLogging } from "../lib/api";
import { resolveAutoTerminalThemeId } from "../lib/terminalThemes";
import type { HistorySource } from "../lib/types";

export type ThemeMode = "dark" | "light" | "system";
export type LightThemePalette = "warm-paper" | "cream-green" | "ink-red" | "saas-analytics-dashboard";
export type DarkThemePalette = "night-indigo" | "forest-night" | "graphite-red" | "investment-platform";
export type TerminalThemeMode = "follow-app" | "independent";
export type SidebarDensity = "compact" | "comfortable";
export type ViewMode = "standard" | "compact";
export type ExternalTerminalMode = "internal" | "external" | "vscode" | "explorer";
export type GitPanelSide = "right" | "left";
export type GitPanelActiveTab = "changes" | "allFiles" | "timeline";
export type SidebarSessionSource = "all" | HistorySource;
/** 侧边栏视图：双视图（最近 + 工作区）/ 仅最近 / 仅工作区。 */
export type SidebarViewMode = "dual" | "recent" | "workspace";
export type ShortcutAction = "newTerminal" | "closeTerminal" | "nextTab" | "prevTab" | "commandPalette" | "splitTerminal" | "newProjectTerminal";
export type KeyboardShortcutMap = Record<ShortcutAction, string>;

interface Settings {
  theme: ThemeMode;
  lightThemePalette: LightThemePalette;
  darkThemePalette: DarkThemePalette;
  fontSize: number;
  fontFamily: string;
  defaultShell: string;
  /** 新建通用终端（「+ 新建」/ Ctrl+T / 命令面板）的默认目录；留空 = 系统默认（用户主目录）。 */
  defaultNewTerminalCwd: string;
  sidebarWidth: number;
  historySidebarWidth: number;
  gitPanelWidth: number;
  gitPanelLeftRatio: number;
  gitPanelSide: GitPanelSide;
  gitPanelActiveTab: GitPanelActiveTab;
  gitPanelExpandedPaths: string[];
  externalTerminalMode: ExternalTerminalMode;
  debugMode: boolean;
  terminalThemeMode: TerminalThemeMode;
  terminalThemeName: string;
  sidebarDensity: SidebarDensity;
  viewMode: ViewMode;
  /** 侧边栏近期对话的数据源（默认 claude）。 */
  sidebarSessionSource: SidebarSessionSource;
  /** 侧边栏视图：双视图（最近 + 工作区）/ 仅最近 / 仅工作区。 */
  sidebarViewMode: SidebarViewMode;
  keyboardShortcuts: KeyboardShortcutMap;
}

interface SettingsStore extends Settings {
  resolvedTheme: "dark" | "light";
  loaded: boolean;
  load: () => Promise<void>;
  update: <K extends keyof Settings>(key: K, value: Settings[K]) => Promise<void>;
  setTheme: (mode: ThemeMode) => Promise<void>;
  setTerminalThemeMode: (mode: TerminalThemeMode) => Promise<void>;
}

const DEFAULTS: Settings = {
  theme: "system",
  lightThemePalette: "warm-paper",
  darkThemePalette: "night-indigo",
  fontSize: 14,
  fontFamily: "Cascadia Code, Consolas, monospace",
  defaultShell: "powershell.exe",
  defaultNewTerminalCwd: "",
  sidebarWidth: 280,
  historySidebarWidth: 300,
  gitPanelWidth: 500,
  gitPanelLeftRatio: 0.5,
  gitPanelSide: "right",
  gitPanelActiveTab: "changes",
  gitPanelExpandedPaths: [],
  externalTerminalMode: "internal",
  debugMode: false,
  terminalThemeMode: "follow-app",
  terminalThemeName: "auto",
  sidebarDensity: "comfortable",
  viewMode: "standard",
  sidebarSessionSource: "claude",
  sidebarViewMode: "dual",
  keyboardShortcuts: {
    newTerminal: "Ctrl+Shift+`",
    closeTerminal: "Ctrl+W",
    nextTab: "Ctrl+Tab",
    prevTab: "Ctrl+Shift+Tab",
    commandPalette: "Ctrl+P",
    splitTerminal: "Ctrl+Shift+5",
    newProjectTerminal: "Ctrl+Shift+N",
  },
};

const LEGACY_LIGHT_PALETTE_MAP: Partial<Record<string, LightThemePalette>> = {
  "luxury-commerce": "saas-analytics-dashboard",
};

const LEGACY_DARK_PALETTE_MAP: Partial<Record<string, DarkThemePalette>> = {
  "crypto-wallet": "investment-platform",
};

const LEGACY_TERMINAL_THEME_MAP: Partial<Record<string, string>> = {
  luxuryCommerceLight: "saasAnalyticsDashboardLight",
  cryptoWalletDark: "investmentPlatformDark",
};

function getSystemTheme(): "dark" | "light" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveTheme(mode: ThemeMode): "dark" | "light" {
  return mode === "system" ? getSystemTheme() : mode;
}

function migrateLightThemePalette(value: unknown): LightThemePalette | undefined {
  if (typeof value !== "string") return undefined;
  return (LEGACY_LIGHT_PALETTE_MAP[value] ?? value) as LightThemePalette;
}

function migrateDarkThemePalette(value: unknown): DarkThemePalette | undefined {
  if (typeof value !== "string") return undefined;
  return (LEGACY_DARK_PALETTE_MAP[value] ?? value) as DarkThemePalette;
}

function migrateTerminalThemeName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return LEGACY_TERMINAL_THEME_MAP[value] ?? value;
}

let store: Awaited<ReturnType<typeof loadStore>> | null = null;
async function getStore() {
  if (!store) {
    store = await loadStore("settings.json", { autoSave: 100, defaults: {} });
  }
  return store;
}

async function applyDebugMode(enabled: boolean) {
  try {
    await setDebugLogging(enabled);
  } catch (err) {
    console.warn("Failed to set debug logging:", err);
  }
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  ...DEFAULTS,
  resolvedTheme: resolveTheme(DEFAULTS.theme),
  loaded: false,

  load: async () => {
    const s = await getStore();
    const entries: Partial<Settings> = {};
    for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      const val = await s.get<Settings[typeof key]>(key);
      if (val !== null && val !== undefined) {
        (entries as Record<string, unknown>)[key] = val;
      }
    }

    const theme = (entries.theme as ThemeMode) ?? DEFAULTS.theme;
    const debugMode = (entries.debugMode as boolean) ?? DEFAULTS.debugMode;
    const storedTerminalThemeMode = entries.terminalThemeMode as TerminalThemeMode | undefined;
    const resolvedTheme = resolveTheme(theme);

    const storedLightThemePalette = entries.lightThemePalette;
    const lightThemePalette = migrateLightThemePalette(storedLightThemePalette) ?? DEFAULTS.lightThemePalette;
    if (
      typeof storedLightThemePalette === "string" &&
      lightThemePalette !== storedLightThemePalette
    ) {
      await s.set("lightThemePalette", lightThemePalette);
    }
    entries.lightThemePalette = lightThemePalette;

    const storedDarkThemePalette = entries.darkThemePalette;
    const darkThemePalette = migrateDarkThemePalette(storedDarkThemePalette) ?? DEFAULTS.darkThemePalette;
    if (
      typeof storedDarkThemePalette === "string" &&
      darkThemePalette !== storedDarkThemePalette
    ) {
      await s.set("darkThemePalette", darkThemePalette);
    }
    entries.darkThemePalette = darkThemePalette;

    const storedTerminalThemeName = entries.terminalThemeName;
    let terminalThemeName = migrateTerminalThemeName(storedTerminalThemeName) ?? DEFAULTS.terminalThemeName;
    if (
      typeof storedTerminalThemeName === "string" &&
      terminalThemeName !== storedTerminalThemeName
    ) {
      await s.set("terminalThemeName", terminalThemeName);
    }

    const terminalThemeMode =
      storedTerminalThemeMode ??
      (terminalThemeName !== "auto" ? "independent" : "follow-app");

    if (terminalThemeMode === "independent" && terminalThemeName === "auto") {
      terminalThemeName = resolveAutoTerminalThemeId(resolvedTheme, lightThemePalette, darkThemePalette);
      await s.set("terminalThemeName", terminalThemeName);
    }

    entries.terminalThemeName = terminalThemeName;
    entries.terminalThemeMode = terminalThemeMode;

    if (entries.keyboardShortcuts) {
      entries.keyboardShortcuts = { ...DEFAULTS.keyboardShortcuts, ...entries.keyboardShortcuts };
    }

    // 迁移旧的 useExternalTerminal 到新的 externalTerminalMode
    const legacyExternalTerminal = (entries as Record<string, unknown>).useExternalTerminal;
    if (legacyExternalTerminal === true && !entries.externalTerminalMode) {
      entries.externalTerminalMode = "external";
      await s.set("externalTerminalMode", "external");
    }

    set({ ...entries, resolvedTheme, loaded: true });
    void applyDebugMode(debugMode);

    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      const current = get().theme;
      if (current === "system") {
        set({ resolvedTheme: getSystemTheme() });
      }
    });
  },

  update: async (key, value) => {
    const s = await getStore();
    await s.set(key, value);
    set({ [key]: value } as Partial<SettingsStore>);
    if (key === "debugMode") {
      void applyDebugMode(value as boolean);
    }
  },

  setTheme: async (mode) => {
    const s = await getStore();
    await s.set("theme", mode);
    set({ theme: mode, resolvedTheme: resolveTheme(mode) });
  },

  setTerminalThemeMode: async (mode) => {
    const s = await getStore();
    const current = get();
    let nextThemeName = current.terminalThemeName;

    if (mode === "independent" && nextThemeName === "auto") {
      nextThemeName = resolveAutoTerminalThemeId(
        current.resolvedTheme,
        current.lightThemePalette,
        current.darkThemePalette
      );
      await s.set("terminalThemeName", nextThemeName);
    }

    await s.set("terminalThemeMode", mode);
    set({ terminalThemeMode: mode, terminalThemeName: nextThemeName });
  },
}));

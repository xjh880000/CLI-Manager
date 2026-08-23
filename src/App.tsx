import { useCallback, useEffect, useRef, useState } from "react";
import { toast, Toaster } from "sonner";
import { isTauri } from "@tauri-apps/api/core";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Sidebar } from "./components/sidebar";
import { TerminalTabs } from "./components/TerminalTabs";
import { CommandPalette } from "./components/CommandPalette";
import { StatsPanel } from "./components/stats/StatsPanel";
import { GitPanel } from "./components/git/GitPanel";
import { WindowTitleBar } from "./components/WindowTitleBar";
import { BottomTerminalPanel } from "./components/BottomTerminalPanel";
import { Terminal as TerminalIcon, ChevronDown, ChevronUp } from "lucide-react";
import { useSettingsStore } from "./stores/settingsStore";
import { useProjectStore } from "./stores/projectStore";
import { useSessionStore } from "./stores/sessionStore";
import { useTerminalStore } from "./stores/terminalStore";
import { useSyncStore } from "./stores/syncStore";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { useHistoryStore } from "./stores/historyStore";
import { useFileTreeStore } from "./stores/fileTreeStore";
import { createPerfMarker, logWarn } from "./lib/logger";
import "./App.css";

const appStartAt =
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
let firstScreenPerfReported = false;
const COMPACT_WINDOW_WIDTH = 350;
const WINDOW_MIN_HEIGHT = 500;
const IN_TAURI = isTauri();

function App() {
  const loadSettings = useSettingsStore((s) => s.load);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const lightThemePalette = useSettingsStore((s) => s.lightThemePalette);
  const darkThemePalette = useSettingsStore((s) => s.darkThemePalette);
  const historySessions = useHistoryStore((s) => s.sessions);
  const loadHistorySessions = useHistoryStore((s) => s.loadSessions);
  const openHistoryWorkspace = useHistoryStore((s) => s.openHistory);
  const openHistorySession = useHistoryStore((s) => s.openSession);
  const gitPanelSide = useSettingsStore((s) => s.gitPanelSide);
  const viewMode = useSettingsStore((s) => s.viewMode);
  const [statsOpen, setStatsOpen] = useState(false);
  // Git 面板显隐：此前无条件常驻（手机端成为覆盖浮层且无重新打开入口）。
  // 现在带开关 + localStorage 记忆；首次无记忆时按视口宽初始化（桌面开、手机关）。
  const [gitPanelOpen, setGitPanelOpen] = useState(() => {
    const saved = localStorage.getItem("cli-manager:git-panel-open");
    if (saved !== null) return saved === "1";
    return typeof window !== "undefined" && window.innerWidth > 768;
  });
  useEffect(() => {
    localStorage.setItem("cli-manager:git-panel-open", gitPanelOpen ? "1" : "0");
  }, [gitPanelOpen]);
  const restoreWindowWidthRef = useRef<number | null>(null);

  // 底部集成终端面板
  const [bottomPanelOpen, setBottomPanelOpen] = useState(() => {
    // 移动端（≤768px）默认固定显示底部终端（像 dsh 聊天输入框固定在底部）；
    // 桌面端按用户 localStorage 记忆。
    const saved = localStorage.getItem("bottom-panel-open");
    if (saved !== null) return saved === "true";
    return typeof window !== "undefined" && window.innerWidth <= 768;
  });
  const [bottomPanelHeight, setBottomPanelHeight] = useState(() => {
    const saved = localStorage.getItem("bottom-panel-height");
    return saved ? parseInt(saved, 10) : 250;
  });
  const bottomDragRef = useRef(false);
  const bottomStartYRef = useRef(0);
  const bottomStartHRef = useRef(250);

  const toggleBottomPanel = useCallback(() => {
    setBottomPanelOpen((prev) => {
      const next = !prev;
      localStorage.setItem("bottom-panel-open", String(next));
      return next;
    });
  }, []);

  const handleBottomDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    bottomDragRef.current = true;
    bottomStartYRef.current = e.clientY;
    bottomStartHRef.current = bottomPanelHeight;
    const onMove = (ev: MouseEvent) => {
      if (!bottomDragRef.current) return;
      const delta = bottomStartYRef.current - ev.clientY;
      const newH = Math.max(100, Math.min(window.innerHeight - 200, bottomStartHRef.current + delta));
      setBottomPanelHeight(newH);
      localStorage.setItem("bottom-panel-height", String(newH));
    };
    const onUp = () => {
      bottomDragRef.current = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, [bottomPanelHeight]);

  useKeyboardShortcuts(bottomPanelOpen, toggleBottomPanel);

  useEffect(() => {
    const init = async () => {
      // 1. 加载设置
      await loadSettings();

      // 2. 加载同步配置
      await useSyncStore.getState().load();

      // 3. 加载会话持久化数据
      await useSessionStore.getState().load();

      // 4. 加载项目列表
      await useProjectStore.getState().fetchAll();

      // 5. 恢复终端会话（restoreSessions 内部会同步 sessionStore 的 activeSessionId）
      const { projects, projectHealth } = useProjectStore.getState();
      const projectMap = new Map(projects.map((p) => [p.id, p]));
      await useTerminalStore.getState().restoreSessions(projectMap, projectHealth);

      // 6. 恢复底部面板终端
      await useTerminalStore.getState().restorePanelSessions();

      // 6.5 会话跨端同步：拉全量活跃会话 + 订阅生命周期广播
      // （exe/web 双向看到对方建/关终端；自身建/关走原逻辑，广播事件幂等跳过）
      await useTerminalStore.getState().initSessionSync();

      // 7. 启动打开文件内容的自动刷新（AI / 其他软件修改后实时同步预览）
      useFileTreeStore.getState().startContentAutoRefresh();
    };
    init().catch((err) => {
      toast.error("初始化失败", { description: String(err) });
    });
  }, [loadSettings]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", resolvedTheme);
    document.documentElement.setAttribute("data-light-palette", lightThemePalette);
    document.documentElement.setAttribute("data-dark-palette", darkThemePalette);
  }, [resolvedTheme, lightThemePalette, darkThemePalette]);

  // 应用关闭时清除会话持久化数据（不恢复主动关闭时的终端）。Web 模式无窗口关闭事件，跳过。
  useEffect(() => {
    if (!IN_TAURI) return;
    const appWindow = getCurrentWindow();
    let unlistenPromise: Promise<() => void> | null = null;

    unlistenPromise = appWindow.onCloseRequested(async () => {
      await useSessionStore.getState().clear();
    });

    return () => {
      unlistenPromise?.then((fn) => fn()).catch(() => {});
    };
  }, []);

  // 每次页面加载（含热加载/Ctrl+R）都确保窗口最大化
  useEffect(() => {
    if (!IN_TAURI) return;
    const appWindow = getCurrentWindow();
    void (async () => {
      try {
        const maximized = await appWindow.isMaximized();
        if (!maximized) {
          await appWindow.maximize();
        }
      } catch {
        // ignore
      }
    })();
  }, []);

  useEffect(() => {
    if (!IN_TAURI) return;
    const appWindow = getCurrentWindow();
    void (async () => {
      try {
        if (viewMode !== "compact") {
          // 如果窗口已最大化，不要 setSize（会取消最大化）
          if (await appWindow.isMaximized()) return;
          if (restoreWindowWidthRef.current && restoreWindowWidthRef.current > COMPACT_WINDOW_WIDTH) {
            await appWindow.setSize(
              new LogicalSize(restoreWindowWidthRef.current, Math.max(window.innerHeight, WINDOW_MIN_HEIGHT))
            );
          }
          await appWindow.setMinSize(new LogicalSize(800, WINDOW_MIN_HEIGHT));
          restoreWindowWidthRef.current = null;
          return;
        }
        if (restoreWindowWidthRef.current == null) {
          restoreWindowWidthRef.current = window.innerWidth;
        }
        await appWindow.setMinSize(new LogicalSize(COMPACT_WINDOW_WIDTH, WINDOW_MIN_HEIGHT));
        if (await appWindow.isMaximized()) {
          await appWindow.unmaximize();
        }
        await appWindow.setSize(
          new LogicalSize(COMPACT_WINDOW_WIDTH, Math.max(window.innerHeight, WINDOW_MIN_HEIGHT))
        );
      } catch (err) {
        logWarn("Failed to shrink window for compact mode", err);
      }
    })();
  }, [viewMode]);

  const handleOpenStats = useCallback(() => {
    const stopPerf = createPerfMarker("stats.open", {
      sessionsBefore: historySessions.length,
    });
    void (async () => {
      try {
        if (historySessions.length === 0) {
          await loadHistorySessions();
        }
        setStatsOpen(true);
        stopPerf({ sessionsAfter: useHistoryStore.getState().sessions.length });
      } catch (err) {
        stopPerf({ error: String(err) });
        toast.error("加载历史会话失败", { description: String(err) });
      }
    })();
  }, [historySessions.length, loadHistorySessions]);

  const handleOpenSessionFromStats = useCallback(
    async (sessionKey: string) => {
      try {
        await openHistoryWorkspace();
        await openHistorySession(sessionKey);
      } catch (err) {
        toast.error("跳转历史会话失败", { description: String(err) });
        throw err;
      }
    },
    [openHistoryWorkspace, openHistorySession]
  );

  useEffect(() => {
    if (firstScreenPerfReported) return;
    let raf1 = 0;
    let raf2 = 0;
    const stopPerf = createPerfMarker("app.first_screen", {
      bootElapsedMs:
        (typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now()
          : Date.now()) - appStartAt,
    });
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (firstScreenPerfReported) return;
        firstScreenPerfReported = true;
        stopPerf({
          resolvedTheme,
          statsPrefetched: historySessions.length > 0,
          viewMode,
        });
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [resolvedTheme, historySessions.length, viewMode]);

  return (
    <div className="ui-workspace-shell flex h-screen flex-col">
      <a href="#main-content" className="skip-link">
        跳转到主内容
      </a>
      <WindowTitleBar />
      {viewMode === "compact" ? (
        <div id="main-content" className="flex min-h-0 flex-1" tabIndex={-1}>
          <Sidebar onOpenStats={handleOpenStats} compactMode />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <Sidebar onOpenStats={handleOpenStats} />
          <main id="main-content" className="ui-main-shell flex min-w-0 flex-1 flex-col" tabIndex={-1}>
            <div className="flex min-h-0 flex-1" data-panel="main-terminal">
              {gitPanelOpen && gitPanelSide === "left" && <GitPanel />}
              <TerminalTabs
                gitPanelOpen={gitPanelOpen}
                onToggleGitPanel={() => setGitPanelOpen((v) => !v)}
              />
              {gitPanelOpen && gitPanelSide === "right" && <GitPanel />}
            </div>

            {/* 底部面板切换按钮 */}
            <div
              onClick={toggleBottomPanel}
              className="shrink-0 flex items-center justify-center h-[22px] cursor-pointer hover:bg-bg-tertiary/50 transition-colors group border-t border-border/50"
              title={bottomPanelOpen ? "隐藏底部面板" : "显示底部面板"}
            >
              <TerminalIcon size={11} className="text-text-tertiary group-hover:text-text-secondary mr-1" />
              {bottomPanelOpen ? (
                <ChevronDown size={11} className="text-text-tertiary group-hover:text-text-secondary" />
              ) : (
                <ChevronUp size={11} className="text-text-tertiary group-hover:text-text-secondary" />
              )}
            </div>

            {/* 底部集成终端面板 */}
            {bottomPanelOpen && (
              <>
                {/* 拖拽手柄 */}
                <div
                  className="shrink-0 flex items-center justify-center h-[5px] cursor-row-resize group hover:bg-accent/20 active:bg-accent/30 transition-colors"
                  onMouseDown={handleBottomDragStart}
                >
                  <div className="w-10 h-[3px] rounded-full bg-border group-hover:bg-accent/60 group-active:bg-accent transition-colors" />
                </div>
                <div className="shrink-0 border-t border-border overflow-hidden" style={{ height: bottomPanelHeight }}>
                  <BottomTerminalPanel onClose={() => setBottomPanelOpen(false)} />
                </div>
              </>
            )}
          </main>
        </div>
      )}
      <CommandPalette />
      <StatsPanel
        open={statsOpen}
        sessions={historySessions}
        onClose={() => setStatsOpen(false)}
        onOpenSession={handleOpenSessionFromStats}
      />
      <Toaster
        theme={resolvedTheme}
        position="bottom-right"
        toastOptions={{
          classNames: {
            toast: "border border-border bg-bg-secondary text-text-primary",
            description: "text-text-secondary",
          },
        }}
      />
    </div>
  );
}

export default App;

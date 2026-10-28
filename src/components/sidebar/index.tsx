import { useState, useEffect, useRef, useCallback, useMemo, type MouseEvent as ReactMouseEvent } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import { useProjectStore } from "../../stores/projectStore";
import { useTerminalStore, type SessionStatus } from "../../stores/terminalStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useHistoryStore } from "../../stores/historyStore";
import type { Project, TreeNode as TNode, Group, HistorySource, HistorySessionView } from "../../lib/types";
import { sessionBelongsToProject } from "../../lib/projectKeyMatch";
import { ConfigModal } from "../ConfigModal";
import { ConfirmDialog } from "../ConfirmDialog";
import { SettingsModal } from "../SettingsModal";
import { openWindowsTerminal, openInVSCode, openInExplorer } from "../../lib/externalTerminal";
import type { ExternalTerminalMode } from "../../stores/settingsStore";
import { TreeContext, type TreeActions } from "./TreeContext";
import { Portal } from "../ui/Portal";
import { toast } from "sonner";
import { logError } from "../../lib/logger";
import { SidebarHeader } from "./SidebarHeader";
import { SidebarSearch } from "./SidebarSearch";
import { ProjectTree } from "./ProjectTree";
import { SidebarFooter } from "./SidebarFooter";
import { RecentSessions } from "./RecentSessions";
import { Clock, FolderTree, List, RefreshCw } from "../icons";

interface SidebarProps {
  onOpenStats?: () => void;
  compactMode?: boolean;
}

const SIDEBAR_COLLAPSED_WIDTH = 60;
const SIDEBAR_COLLAPSE_THRESHOLD = 150;
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 500;
const SIDEBAR_AUTO_COLLAPSE_BREAKPOINT = 900;

function clampExpandedSidebarWidth(width: number): number {
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, width));
}

function normalizePersistedSidebarWidth(width: number): number {
  if (width <= SIDEBAR_COLLAPSED_WIDTH) return SIDEBAR_COLLAPSED_WIDTH;
  return clampExpandedSidebarWidth(width);
}

export function Sidebar({ onOpenStats, compactMode = false }: SidebarProps) {
  const {
    tree,
    projects,
    groups,
    searchQuery,
    setSearchQuery,
    fetchAll,
    deleteProject,
    createGroup,
    renameGroup,
    deleteGroup,
    projectHealth,
    reorderItems,
  } = useProjectStore();
  const createSession = useTerminalStore((s) => s.createSession);
  const setActiveSession = useTerminalStore((s) => s.setActive);
  const createPanelSession = useTerminalStore((s) => s.createPanelSession);
  const sessions = useTerminalStore((s) => s.sessions);
  const sessionStatuses = useTerminalStore((s) => s.sessionStatuses);
  const externalTerminalMode = useSettingsStore((s) => s.externalTerminalMode);
  const viewMode = useSettingsStore((s) => s.viewMode);
  const sidebarDensity = useSettingsStore((s) => s.sidebarDensity);
  const updateSetting = useSettingsStore((s) => s.update);
  const persistedSidebarWidth = useSettingsStore((s) => s.sidebarWidth);

  const initialSidebarWidth = normalizePersistedSidebarWidth(persistedSidebarWidth);
  const [sidebarWidth, setSidebarWidth] = useState(initialSidebarWidth);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    initialSidebarWidth <= SIDEBAR_COLLAPSED_WIDTH
  );
  const [sidebarResizing, setSidebarResizing] = useState(false);

  const liveSidebarWidthRef = useRef(initialSidebarWidth);
  const isResizingRef = useRef(false);
  const resizeFrameRef = useRef<number | null>(null);
  // 0=尚未自动收起（宽屏/未进入窄屏）；1=窄屏自动收起已完成，之后尊重手动状态
  const autoCollapsedByViewportRef = useRef(0);
  const lastExpandedWidthRef = useRef(
    initialSidebarWidth <= SIDEBAR_COLLAPSED_WIDTH
      ? 280
      : clampExpandedSidebarWidth(initialSidebarWidth)
  );

  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [cloningProject, setCloningProject] = useState<Project | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addToGroupId, setAddToGroupId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<string>>(new Set());
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { kind: "delete-project"; project: Project }
    | { kind: "delete-group"; groupId: string; groupName: string }
  >(null);
  const [contextMenu, setContextMenu] = useState<
    | null
    | { kind: "project"; project: Project; x: number; y: number }
    | { kind: "group"; groupId: string; groupName: string; x: number; y: number }
    | {
        kind: "session";
        session: HistorySessionView;
        project?: Project;
        surface: "recent" | "project";
        x: number;
        y: number;
      }
  >(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  // 同一条会话可能同时出现在「最近」「置顶」「项目树」多处：记录是在哪一处发起重命名的，
  // 只让那一处渲染行内输入框，避免两个输入框抢焦点。
  const [renamingSession, setRenamingSession] = useState<
    { key: string; surface: "recent" | "project" } | null
  >(null);
  const [newGroupParentId, setNewGroupParentId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // —— 项目近期对话 ——
  const historySessions = useHistoryStore((s) => s.sessions);
  const historyLoading = useHistoryStore((s) => s.loadingSessions);
  const refreshHistorySessions = useHistoryStore((s) => s.refreshSessions);
  const updateSessionMeta = useHistoryStore((s) => s.updateMeta);
  const openHistoryWorkspace = useHistoryStore((s) => s.openHistory);
  const openHistorySession = useHistoryStore((s) => s.openSession);
  const sidebarSessionSource = useSettingsStore((s) => s.sidebarSessionSource);
  const sidebarViewMode = useSettingsStore((s) => s.sidebarViewMode);
  // 折叠集合语义：默认空 = 所有项目都展开近期对话（默认显示 3 条）；
  // 用户手动折叠的项目加入集合并持久化。
  const [collapsedSessionProjectIds, setCollapsedSessionProjectIds] = useState<Set<string>>(
    () => {
      try {
        const raw = localStorage.getItem("sidebar.collapsedSessionProjects");
        return raw ? new Set<string>(JSON.parse(raw)) : new Set<string>();
      } catch {
        return new Set<string>();
      }
    }
  );
  // 近两天无会话、但用户手动展开的项目（默认折叠，展开后记入此集合持久化）。
  const [expandedSessionProjectIds, setExpandedSessionProjectIds] = useState<Set<string>>(
    () => {
      try {
        const raw = localStorage.getItem("sidebar.expandedSessionProjects");
        return raw ? new Set<string>(JSON.parse(raw)) : new Set<string>();
      } catch {
        return new Set<string>();
      }
    }
  );
  const [sessionLoadTriggered, setSessionLoadTriggered] = useState(false);

  // 首次需要会话数据时加载历史会话（懒加载，避免启动开销）。
  // 侧边栏默认每个项目展示近期对话，因此挂载后即加载一次全量会话；
  // 若 historyStore 的 sourceFilter 被历史工作区改成单一来源，先重置为 all 再加载。
  useEffect(() => {
    if (sessionLoadTriggered) return;
    setSessionLoadTriggered(true);
    void (async () => {
      try {
        const hs = useHistoryStore.getState();
        if (hs.sourceFilter !== "all") {
          await hs.setSourceFilter("all");
        } else {
          await hs.loadSessions();
        }
      } catch {
        // ignore
      }
    })();
  }, [sessionLoadTriggered]);

  // 近期对话自动刷新：应用常驻（终端管理器的典型用法）时，新开的会话必须能及时
  // 出现在侧边栏，否则列表会冻结在应用启动那一刻（2026-10-28 用户反馈的核心问题）。
  // 触发时机：20 秒轮询 + 窗口重新可见/聚焦；折叠态展开时另有一次立即刷新（见下方 effect）。
  useEffect(() => {
    if (!sessionLoadTriggered) return;
    const REFRESH_INTERVAL_MS = 20_000;
    let lastRefreshAt = 0;
    const refreshIfVisible = () => {
      if (document.hidden) return;
      lastRefreshAt = Date.now();
      void refreshHistorySessions();
    };
    const timer = window.setInterval(refreshIfVisible, REFRESH_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (!document.hidden) refreshIfVisible();
    };
    const onWindowFocus = () => {
      // 聚焦事件可能连续触发，5 秒内只刷新一次
      if (Date.now() - lastRefreshAt < 5_000) return;
      refreshIfVisible();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [sessionLoadTriggered, refreshHistorySessions]);

  // 侧边栏从折叠态（图标条）展开时立即刷新一次：用户「展开后看不到新会话」的
  // 第一现场就是这里，等 20 秒轮询太慢。
  const prevSidebarCollapsedRef = useRef(sidebarCollapsed);
  useEffect(() => {
    const wasCollapsed = prevSidebarCollapsedRef.current;
    prevSidebarCollapsedRef.current = sidebarCollapsed;
    if (wasCollapsed && !sidebarCollapsed) {
      void refreshHistorySessions();
    }
  }, [sidebarCollapsed, refreshHistorySessions]);

  const persistCollapsedSessionProjects = useCallback(
    (next: Set<string> | ((prev: Set<string>) => Set<string>)) => {
      setCollapsedSessionProjectIds((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        try {
          localStorage.setItem("sidebar.collapsedSessionProjects", JSON.stringify([...resolved]));
        } catch {
          // ignore
        }
        return resolved;
      });
    },
    []
  );

  const persistExpandedSessionProjects = useCallback(
    (next: Set<string> | ((prev: Set<string>) => Set<string>)) => {
      setExpandedSessionProjectIds((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        try {
          localStorage.setItem("sidebar.expandedSessionProjects", JSON.stringify([...resolved]));
        } catch {
          // ignore
        }
        return resolved;
      });
    },
    []
  );

  // 每个项目关联的会话（按更新时间倒序），按当前数据源过滤
  const projectSessionsByProject = useMemo(() => {
    const map: Record<string, HistorySessionView[]> = {};
    const source = sidebarSessionSource;
    for (const project of projects) {
      const matched = historySessions.filter(
        (s) =>
          (source === "all" || s.source === source) &&
          sessionBelongsToProject(s.project_key, s.cwd, project.path)
      );
      // 按更新时间倒序
      matched.sort((a, b) => b.updated_at - a.updated_at);
      map[project.id] = matched;
    }
    return map;
  }, [historySessions, projects, sidebarSessionSource]);

  // —— 跨项目「最近」区 ——
  // historyStore 的 sessions 会把 starred 排在最前；最近区必须严格按更新时间，
  // 所以这里重新排序。置顶只在「置顶会话」块里单独展示，同时保留在最近列表里
  // （与 DSH 默认行为一致，用图钉区分）。
  const recentSessions = useMemo(() => {
    const source = sidebarSessionSource;
    return historySessions
      .filter((session) => source === "all" || session.source === source)
      .sort((a, b) => b.updated_at - a.updated_at);
  }, [historySessions, sidebarSessionSource]);

  const projectBySessionKey = useMemo(() => {
    const map = new Map<string, Project>();
    for (const project of projects) {
      for (const session of projectSessionsByProject[project.id] ?? []) {
        map.set(session.sessionKey, project);
      }
    }
    return map;
  }, [projects, projectSessionsByProject]);

  const projectNameBySessionKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const [key, project] of projectBySessionKey) {
      map.set(key, project.name);
    }
    return map;
  }, [projectBySessionKey]);

  // 当前终端里已经打开的历史会话（startupCmd 形如 `claude --resume <id>` /
  // `codex resume <id>`）。用于给对应会话行加高亮和「终端已打开」状态点。
  const activeHistorySessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const session of sessions) {
      const cmd = session.startupCmd ?? "";
      const match = cmd.match(/(?:claude\s+--resume|codex\s+resume)\s+([A-Za-z0-9_-]+)/i);
      if (match) ids.add(match[1]);
    }
    return ids;
  }, [sessions]);

  const sessionLoadingByProject = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const project of projects) {
      map[project.id] = historyLoading;
    }
    return map;
  }, [projects, historyLoading]);

  // 近两天内有会话的项目 id 集合（用于「默认展开」判断）。
  // 只有近两天活跃的项目默认展开近期对话，避免侧边栏被大量展开挤爆。
  const recentProjectIds = useMemo(() => {
    const set = new Set<string>();
    const now = Date.now();
    const windowMs = 48 * 3600 * 1000;
    for (const project of projects) {
      const sessions = projectSessionsByProject[project.id] ?? [];
      if (sessions.some((s) => s.updated_at >= now - windowMs)) {
        set.add(project.id);
      }
    }
    return set;
  }, [projects, projectSessionsByProject]);

  // 切换某项目近期对话的展开/折叠。
  // - 近两天有会话的项目：默认展开，点击后记入「折叠」集合
  // - 近两天无会话的项目：默认折叠，点击后记入「展开」集合
  const toggleProjectSessions = useCallback(
    (projectId: string) => {
      // 展开/收起项目对话时顺带拉一次最新会话：刚聊完的新会话能立刻出现，
      // 而不是等下一轮 20 秒轮询。
      void refreshHistorySessions();
      const isRecent = recentProjectIds.has(projectId);
      if (isRecent) {
        persistCollapsedSessionProjects((prev) => {
          const next = new Set(prev);
          if (next.has(projectId)) next.delete(projectId);
          else next.add(projectId);
          return next;
        });
      } else {
        persistExpandedSessionProjects((prev) => {
          const next = new Set(prev);
          if (next.has(projectId)) next.delete(projectId);
          else next.add(projectId);
          return next;
        });
      }
    },
    [
      recentProjectIds,
      persistCollapsedSessionProjects,
      persistExpandedSessionProjects,
      refreshHistorySessions,
    ]
  );

  // 移动端：打开会话后自动收起侧边栏，回全屏终端。
  const collapseSidebarOnMobile = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth <= 768) {
      setSidebarCollapsed(true);
      setSidebarWidth(SIDEBAR_COLLAPSED_WIDTH);
      liveSidebarWidthRef.current = SIDEBAR_COLLAPSED_WIDTH;
    }
  }, []);

  const buildResumeCommand = useCallback((session: HistorySessionView) => {
    return session.source === "codex"
      ? `codex resume ${session.session_id}`
      : `claude --resume ${session.session_id}`;
  }, []);

  // 该会话是否已经有终端开着：有就切过去，避免连点几次开出一排重复终端。
  const focusExistingSessionTerminal = useCallback(
    (session: HistorySessionView): boolean => {
      const existing = sessions.find((item) =>
        item.startupCmd?.includes(session.session_id)
      );
      if (!existing) return false;
      setActiveSession(existing.id);
      toast.success("已切换到该会话的终端");
      collapseSidebarOnMobile();
      return true;
    },
    [collapseSidebarOnMobile, sessions, setActiveSession]
  );

  // 点击侧边栏历史会话：在项目目录打开对应 CLI 终端，并自动 resume 到该会话历史
  // （省去「cd 项目 → 启动 claude → /resume」的手动步骤，类似 dsh 的打开会话）。
  const handleOpenSession = useCallback(
    (project: Project, session: HistorySessionView) => {
      void (async () => {
        try {
          if (focusExistingSessionTerminal(session)) return;
          const resumeCmd = buildResumeCommand(session);
          const title = `${project.name} · ${session.source === "codex" ? "Codex" : "Claude"}`;
          let envVars: Record<string, string> | undefined;
          try {
            const parsed = JSON.parse(project.env_vars ?? "");
            if (typeof parsed === "object" && parsed !== null && Object.keys(parsed).length > 0) {
              envVars = parsed;
            }
          } catch {
            // ignore invalid env json
          }
          const shell = project.shell && project.shell !== "powershell" ? project.shell : undefined;
          await createSession(project.id, project.path, title, resumeCmd, envVars, shell);
          toast.success("已打开会话，正在恢复历史…");
          collapseSidebarOnMobile();
        } catch (err) {
          toast.error("打开会话失败", { description: String(err) });
        }
      })();
    },
    [buildResumeCommand, collapseSidebarOnMobile, createSession, focusExistingSessionTerminal]
  );

  // 最近区里可能出现「项目已被删除 / 路径对不上」的会话：没有项目可挂时，
  // 直接用会话自带的 cwd 打开终端，避免这一整类会话点了没反应。
  const handleOpenSessionWithoutProject = useCallback(
    (session: HistorySessionView) => {
      void (async () => {
        try {
          if (focusExistingSessionTerminal(session)) return;
          const resumeCmd = buildResumeCommand(session);
          const folder = session.cwd?.split(/[\\/]/).filter(Boolean).pop();
          const title = `${folder || "未分组"} · ${
            session.source === "codex" ? "Codex" : "Claude"
          }`;
          await createSession(undefined, session.cwd ?? undefined, title, resumeCmd);
          toast.success("已打开会话，正在恢复历史…");
          collapseSidebarOnMobile();
        } catch (err) {
          toast.error("打开会话失败", { description: String(err) });
        }
      })();
    },
    [buildResumeCommand, collapseSidebarOnMobile, createSession, focusExistingSessionTerminal]
  );

  const handleOpenRecentSession = useCallback(
    (session: HistorySessionView) => {
      const project = projectBySessionKey.get(session.sessionKey);
      if (project) handleOpenSession(project, session);
      else handleOpenSessionWithoutProject(session);
    },
    [handleOpenSession, handleOpenSessionWithoutProject, projectBySessionKey]
  );

  const handleContextMenuSession = useCallback(
    (
      e: ReactMouseEvent,
      project: Project | undefined,
      session: HistorySessionView,
      surface: "recent" | "project"
    ) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({ kind: "session", session, project, surface, x: e.clientX, y: e.clientY });
    },
    []
  );

  const handleToggleSessionPin = useCallback(
    (session: HistorySessionView) => {
      void (async () => {
        try {
          await updateSessionMeta(session.sessionKey, { starred: !session.starred });
          toast.success(session.starred ? "已取消置顶" : "已置顶会话");
        } catch (err) {
          toast.error("置顶失败", { description: String(err) });
        }
      })();
    },
    [updateSessionMeta]
  );

  const handleRenameSessionConfirm = useCallback(
    (session: HistorySessionView, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        setRenamingSession(null);
        return;
      }
      void (async () => {
        try {
          await updateSessionMeta(session.sessionKey, { alias: trimmed });
          setRenamingSession(null);
          toast.success("会话已重命名");
        } catch (err) {
          toast.error("重命名失败", { description: String(err) });
        }
      })();
    },
    [updateSessionMeta]
  );

  const handleRenameSessionCancel = useCallback(() => {
    setRenamingSession(null);
  }, []);

  const handleOpenSessionInHistory = useCallback(
    (session: HistorySessionView) => {
      void (async () => {
        try {
          await openHistoryWorkspace();
          await openHistorySession(session.sessionKey);
          collapseSidebarOnMobile();
        } catch (err) {
          toast.error("打开历史失败", { description: String(err) });
        }
      })();
    },
    [collapseSidebarOnMobile, openHistorySession, openHistoryWorkspace]
  );

  const handleCopySessionId = useCallback(async (session: HistorySessionView) => {
    try {
      await navigator.clipboard.writeText(session.session_id);
      toast.success("已复制会话 ID");
    } catch {
      toast.error("复制失败");
    }
  }, []);

  const handleChangeSessionSource = useCallback(
    (source: "all" | HistorySource) => {
      void updateSetting("sidebarSessionSource", source);
    },
    [updateSetting]
  );

  useEffect(() => {
    if (compactMode) {
      setSidebarCollapsed(false);
      return;
    }
    if (isResizingRef.current) return;
    const normalized = normalizePersistedSidebarWidth(persistedSidebarWidth);
    setSidebarWidth(normalized);
    setSidebarCollapsed(normalized <= SIDEBAR_COLLAPSED_WIDTH);
    liveSidebarWidthRef.current = normalized;
    if (normalized > SIDEBAR_COLLAPSED_WIDTH) {
      lastExpandedWidthRef.current = normalized;
    }
  }, [compactMode, persistedSidebarWidth]);

  useEffect(() => {
    return () => {
      if (resizeFrameRef.current !== null) {
        cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
      }
    };
  }, []);

  const persistSidebarWidth = useCallback(
    (nextWidth: number) => {
      void updateSetting("sidebarWidth", nextWidth);
    },
    [updateSetting]
  );

  const previewSidebarWidth = useCallback((rawWidth: number) => {
    const clampedRaw = Math.max(SIDEBAR_COLLAPSED_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, rawWidth));
    const shouldCollapse = clampedRaw < SIDEBAR_COLLAPSE_THRESHOLD;
    const nextWidth = shouldCollapse
      ? SIDEBAR_COLLAPSED_WIDTH
      : clampExpandedSidebarWidth(clampedRaw);

    setSidebarCollapsed(shouldCollapse);
    setSidebarWidth(nextWidth);
    liveSidebarWidthRef.current = nextWidth;
    if (!shouldCollapse) {
      lastExpandedWidthRef.current = nextWidth;
    }
  }, []);

  const collapseSidebar = useCallback((persist = true) => {
    setSidebarCollapsed(true);
    setSidebarWidth(SIDEBAR_COLLAPSED_WIDTH);
    liveSidebarWidthRef.current = SIDEBAR_COLLAPSED_WIDTH;
    if (persist) {
      persistSidebarWidth(SIDEBAR_COLLAPSED_WIDTH);
    }
  }, [persistSidebarWidth]);

  const expandSidebar = useCallback((persist = true) => {
    const fallbackWidth = lastExpandedWidthRef.current;
    const nextWidth = clampExpandedSidebarWidth(fallbackWidth);
    setSidebarCollapsed(false);
    setSidebarWidth(nextWidth);
    liveSidebarWidthRef.current = nextWidth;
    lastExpandedWidthRef.current = nextWidth;
    if (persist) {
      persistSidebarWidth(nextWidth);
    }
  }, [persistSidebarWidth]);

  const toggleSidebarCollapsed = useCallback(() => {
    if (sidebarCollapsed) {
      expandSidebar();
    } else {
      collapseSidebar();
    }
  }, [sidebarCollapsed, expandSidebar, collapseSidebar]);

  const ensureSidebarExpanded = useCallback(() => {
    if (sidebarCollapsed) {
      expandSidebar();
    }
  }, [sidebarCollapsed, expandSidebar]);

  useEffect(() => {
    if (compactMode) return;
    const syncViewportCollapse = () => {
      if (window.innerWidth < SIDEBAR_AUTO_COLLAPSE_BREAKPOINT) {
        // 窄屏（含手机浮层模式）：仅首次进入窄屏时自动收起一次，
        // 之后尊重用户手动展开/收起，不再强行收回（否则展开后立刻又被折叠）。
        if (autoCollapsedByViewportRef.current === 0 && !sidebarCollapsed) {
          autoCollapsedByViewportRef.current = 1;
          collapseSidebar(false);
        } else {
          autoCollapsedByViewportRef.current = 1;
        }
        return;
      }

      if (autoCollapsedByViewportRef.current === 1) {
        autoCollapsedByViewportRef.current = 0;
        if (sidebarCollapsed) {
          expandSidebar(false);
        }
      }
    };

    syncViewportCollapse();
    window.addEventListener("resize", syncViewportCollapse);
    return () => {
      window.removeEventListener("resize", syncViewportCollapse);
    };
  }, [compactMode, sidebarCollapsed, collapseSidebar, expandSidebar]);

  const startResize = useCallback(
    (e: ReactMouseEvent) => {
      e.preventDefault();
      isResizingRef.current = true;
      setSidebarResizing(true);

      let latestX = e.clientX;
      const flush = () => {
        resizeFrameRef.current = null;
        previewSidebarWidth(latestX);
      };

      const onMove = (ev: MouseEvent) => {
        latestX = ev.clientX;
        if (resizeFrameRef.current === null) {
          resizeFrameRef.current = requestAnimationFrame(flush);
        }
      };

      const onUp = () => {
        if (resizeFrameRef.current !== null) {
          cancelAnimationFrame(resizeFrameRef.current);
          resizeFrameRef.current = null;
        }
        previewSidebarWidth(latestX);
        isResizingRef.current = false;
        setSidebarResizing(false);
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        persistSidebarWidth(liveSidebarWidthRef.current);
      };

      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    },
    [persistSidebarWidth, previewSidebarWidth]
  );

  const handleDragEnd = useCallback(
    (parentId: string | null, event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const findChildren = (pid: string | null): TNode[] => {
        if (pid === null) return tree;
        const findInTree = (nodes: TNode[]): TNode[] | null => {
          for (const node of nodes) {
            if (node.type === "group" && node.group.id === pid) return node.children;
            if (node.type === "group") {
              const found = findInTree(node.children);
              if (found) return found;
            }
          }
          return null;
        };
        return findInTree(tree) ?? [];
      };

      const children = findChildren(parentId);
      const ids = children.map((c) => (c.type === "group" ? c.group.id : c.project.id));
      const oldIndex = ids.indexOf(active.id as string);
      const newIndex = ids.indexOf(over.id as string);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = [...ids];
      reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, active.id as string);
      void reorderItems(parentId, reordered);
    },
    [reorderItems, tree]
  );

  const loadProjects = useCallback(async () => {
    try {
      setLoadError(null);
      await fetchAll();
    } catch (err) {
      const description = String(err);
      setLoadError(description);
      toast.error("项目加载失败", { description });
      logError("Failed to fetch sidebar projects", err);
    } finally {
      setInitialLoading(false);
    }
  }, [fetchAll]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    if (!contextMenu) return;
    const handler = (e: Event) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(e.target as Node)) return;
      setContextMenu(null);
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("scroll", handler, true);
    window.addEventListener("resize", handler);
    window.addEventListener("keydown", keyHandler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("scroll", handler, true);
      window.removeEventListener("resize", handler);
      window.removeEventListener("keydown", keyHandler);
    };
  }, [contextMenu]);

  const getProjectStatus = useCallback(
    (projectId: string): SessionStatus | null => {
      const projectSessions = sessions.filter((s) => s.projectId === projectId);
      if (projectSessions.length === 0) return null;
      for (const s of projectSessions) {
        if ((sessionStatuses[s.id] ?? "running") === "running") return "running";
      }
      for (const s of projectSessions) {
        if (sessionStatuses[s.id] === "error") return "error";
      }
      return "exited";
    },
    [sessionStatuses, sessions]
  );

  const isPathInvalid = useCallback(
    (projectId: string): boolean => projectHealth[projectId] === false,
    [projectHealth]
  );

  const toggleCollapsed = useCallback((id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const openProjectExternally = useCallback(async (items: Project[]) => {
    if (items.length === 0) return;
    await openWindowsTerminal(
      items.map((project) => ({
        cwd: project.path,
        title: project.cli_tool ? `${project.name} (${project.cli_tool})` : project.name,
        startupCmd: project.startup_cmd || project.cli_tool || undefined,
        shell: project.shell || undefined,
      }))
    );
  }, []);

  const openProjectInVSCode = useCallback(async (items: Project[]) => {
    if (items.length === 0) return;
    for (const project of items) {
      await openInVSCode(project.path);
    }
  }, []);

  const openProjectInExplorer = useCallback(async (items: Project[]) => {
    if (items.length === 0) return;
    for (const project of items) {
      await openInExplorer(project.path);
    }
  }, []);

  const openProjectInternal = async (project: Project) => {
    const title = project.cli_tool ? `${project.name} (${project.cli_tool})` : project.name;
    let envVars: Record<string, string> | undefined;
    try {
      const parsed = JSON.parse(project.env_vars);
      if (typeof parsed === "object" && parsed !== null && Object.keys(parsed).length > 0) {
        envVars = parsed;
      }
    } catch {
      // ignore invalid env json
    }

    const cmd = project.startup_cmd || project.cli_tool || undefined;
    const shell = project.shell && project.shell !== "powershell" ? project.shell : undefined;
    await createSession(project.id, project.path, title, cmd, envVars, shell);
    // 底部面板：已有同项目终端则切换，没有则创建
    const terminalStore = useTerminalStore.getState();
    const existing = terminalStore.panelSessions.find((s) => s.projectId === project.id);
    if (existing) {
      terminalStore.setPanelActiveSession(existing.id);
    } else {
      createPanelSession(project.id, project.path, title, cmd, envVars, shell);
    }
  };

  const openProjects = async (items: Project[]) => {
    if (items.length === 0) return;

    switch (externalTerminalMode) {
      case "external":
        await openProjectExternally(items);
        break;
      case "vscode":
        await openProjectInVSCode(items);
        break;
      case "explorer":
        await openProjectInExplorer(items);
        break;
      case "internal":
      default:
        if (compactMode) {
          await openProjectExternally(items);
        } else {
          for (const project of items) {
            await openProjectInternal(project);
          }
        }
        break;
    }

    // 移动端（≤768px）：打开终端后自动收起侧边栏，终端立即全屏可见，不被侧边栏遮挡
    if (typeof window !== "undefined" && window.innerWidth <= 768) {
      collapseSidebar();
    }
  };

  const handleOpen = useCallback(
    async (project: Project) => {
      await openProjects([project]);
    },
    [openProjects]
  );

  const handleCloneProject = useCallback((project: Project) => {
    setCloningProject(project);
  }, []);

  const handleRequestDeleteProject = useCallback((project: Project) => {
    setConfirmAction({ kind: "delete-project", project });
  }, []);

  const handleRequestDeleteGroup = useCallback((groupId: string, groupName: string) => {
    setConfirmAction({ kind: "delete-group", groupId, groupName });
  }, []);

  const handleSelectProject = useCallback((e: ReactMouseEvent, project: Project) => {
    setSelectedId(project.id);
    if (e.ctrlKey || e.metaKey) {
      setSelectedProjectIds((prev) => {
        const next = new Set(prev);
        if (next.has(project.id)) next.delete(project.id);
        else next.add(project.id);
        return next;
      });
      return;
    }
    setSelectedProjectIds(new Set([project.id]));
  }, []);

  const handleSelectProjectByKeyboard = useCallback((project: Project) => {
    setSelectedId(project.id);
    setSelectedProjectIds(new Set([project.id]));
  }, []);

  const handleToggleSelection = useCallback((project: Project) => {
    setSelectedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(project.id)) next.delete(project.id);
      else next.add(project.id);
      return next;
    });
  }, []);

  const handleRenameGroup = useCallback((id: string, _name: string) => {
    setRenamingGroupId(id);
  }, []);

  const handleRenameConfirm = useCallback(
    async (id: string, newName: string) => {
      await renameGroup(id, newName);
      setRenamingGroupId(null);
    },
    [renameGroup]
  );

  const handleCreateGroup = useCallback(
    (parentId: string | null, name: string) => {
      void createGroup({ name, parent_id: parentId });
      setNewGroupParentId(null);
    },
    [createGroup]
  );

  const handleCancelNewGroup = useCallback(() => {
    setNewGroupParentId(null);
  }, []);

  const handleAddProjectToGroup = useCallback((groupId: string) => {
    setAddToGroupId(groupId);
    setShowAdd(true);
  }, []);

  const handleContextMenuProject = useCallback((e: ReactMouseEvent, project: Project) => {
    e.preventDefault();
    setSelectedId(project.id);
    setContextMenu({ kind: "project", project, x: e.clientX, y: e.clientY });
  }, []);

  const handleContextMenuGroup = useCallback((e: ReactMouseEvent, groupId: string, groupName: string) => {
    e.preventDefault();
    setContextMenu({ kind: "group", groupId, groupName, x: e.clientX, y: e.clientY });
  }, []);

  const handleStartGroup = useCallback(
    async (groupId: string) => {
      const childMap = new Map<string | null, Group[]>();
      for (const group of groups) {
        const arr = childMap.get(group.parent_id) ?? [];
        arr.push(group);
        childMap.set(group.parent_id, arr);
      }
      const groupIds = new Set<string>();
      const walk = (id: string) => {
        if (groupIds.has(id)) return;
        groupIds.add(id);
        (childMap.get(id) ?? []).forEach((child) => walk(child.id));
      };
      walk(groupId);
      await openProjects(projects.filter((p) => p.group_id && groupIds.has(p.group_id)));
    },
    [groups, projects, openProjectExternally, openProjectInVSCode, openProjectInExplorer, compactMode, externalTerminalMode, createSession]
  );

  const filteredProjects = searchQuery
    ? projects.filter(
        (project) =>
          project.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          project.cli_tool.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : [];
  const selectedProjects = projects.filter((p) => selectedProjectIds.has(p.id));

  // 重命名输入框只渲染在发起右键的那一处（最近 / 项目树）。
  const recentRenamingSessionKey =
    renamingSession?.surface === "recent" ? renamingSession.key : null;
  const projectRenamingSessionKey =
    renamingSession?.surface === "project" ? renamingSession.key : null;

  const treeActions = useMemo<TreeActions>(
    () => ({
      selectedId,
      selectedProjectIds,
      newGroupParentId,
      collapsedIds,
      renamingGroupId,
      onSelectProject: handleSelectProject,
      onSelectProjectByKeyboard: handleSelectProjectByKeyboard,
      onOpenProject: handleOpen,
      onEditProject: setEditingProject,
      onCloneProject: handleCloneProject,
      onDeleteProject: handleRequestDeleteProject,
      onAddSubGroup: (id) => setNewGroupParentId(id),
      onAddProjectToGroup: handleAddProjectToGroup,
      onStartGroup: handleStartGroup,
      onRenameGroup: handleRenameGroup,
      onRenameConfirm: handleRenameConfirm,
      onCancelRename: () => setRenamingGroupId(null),
      onDeleteGroup: handleRequestDeleteGroup,
      onContextMenuProject: handleContextMenuProject,
      onContextMenuGroup: handleContextMenuGroup,
      onCreateGroup: handleCreateGroup,
      onCancelNewGroup: handleCancelNewGroup,
      toggleCollapsed,
      getProjectStatus,
      isPathInvalid,
      onDragEnd: handleDragEnd,
      sessionSource: sidebarSessionSource,
      projectSessions: projectSessionsByProject,
      sessionLoading: sessionLoadingByProject,
      collapsedSessionProjectIds,
      expandedSessionProjectIds,
      recentProjectIds,
      onToggleProjectSessions: toggleProjectSessions,
      onOpenSession: handleOpenSession,
      onChangeSessionSource: handleChangeSessionSource,
      activeSessionIds: activeHistorySessionIds,
      onContextMenuSession: handleContextMenuSession,
      renamingSessionKey: projectRenamingSessionKey,
      onRenameSessionConfirm: handleRenameSessionConfirm,
      onRenameSessionCancel: handleRenameSessionCancel,
    }),
    [
      selectedId,
      selectedProjectIds,
      newGroupParentId,
      collapsedIds,
      renamingGroupId,
      handleSelectProject,
      handleSelectProjectByKeyboard,
      handleOpen,
      handleCloneProject,
      handleRequestDeleteProject,
      handleAddProjectToGroup,
      handleStartGroup,
      handleRenameGroup,
      handleRenameConfirm,
      handleRequestDeleteGroup,
      handleContextMenuProject,
      handleContextMenuGroup,
      handleCreateGroup,
      handleCancelNewGroup,
      toggleCollapsed,
      getProjectStatus,
      isPathInvalid,
      handleDragEnd,
      sidebarSessionSource,
      projectSessionsByProject,
      sessionLoadingByProject,
      collapsedSessionProjectIds,
      expandedSessionProjectIds,
      recentProjectIds,
      toggleProjectSessions,
      handleOpenSession,
      handleChangeSessionSource,
      activeHistorySessionIds,
      handleContextMenuSession,
      projectRenamingSessionKey,
      handleRenameSessionConfirm,
      handleRenameSessionCancel,
    ]
  );

  const confirmDialog = (() => {
    if (!confirmAction) return null;
    if (confirmAction.kind === "delete-project") {
      return {
        title: "确认删除终端？",
        message: `将删除 "${confirmAction.project.name}"。此操作不可撤销。`,
        confirmText: "删除",
        danger: true,
        onConfirm: async () => {
          try {
            await deleteProject(confirmAction.project.id);
            toast.success("终端删除成功");
            setConfirmAction(null);
            if (selectedId === confirmAction.project.id) setSelectedId(null);
            setSelectedProjectIds((prev) => {
              const next = new Set(prev);
              next.delete(confirmAction.project.id);
              return next;
            });
          } catch (err) {
            toast.error("终端删除失败", { description: String(err) });
          }
        },
      };
    }

    return {
      title: "确认删除目录？",
      message: `将删除目录 "${confirmAction.groupName}"。`,
      confirmText: "删除",
      danger: true,
      onConfirm: async () => {
        try {
          await deleteGroup(confirmAction.groupId);
          toast.success("目录删除成功");
          setConfirmAction(null);
        } catch (err) {
          toast.error("目录删除失败", { description: String(err) });
        }
      },
    };
  })();

  const menuX = contextMenu ? Math.min(contextMenu.x, window.innerWidth - 200) : 0;
  const menuY = contextMenu ? Math.min(contextMenu.y, window.innerHeight - 220) : 0;

  // 折叠态（60px 图标栏）不渲染视图栏和最近列表；紧凑模式下侧栏始终展开。
  const isSidebarCollapsed = compactMode ? false : sidebarCollapsed;
  // 「仅最近」时收起工作区树，但侧栏折叠后仍要保留图标栏，避免 60px 空条。
  const showWorkspaceTree = isSidebarCollapsed || sidebarViewMode !== "recent";

  return (
    <>
    <aside
      className={`ui-sidebar-shell relative flex select-none flex-col overflow-hidden ${
        compactMode ? "min-w-0 flex-1" : "shrink-0"
      } ${sidebarResizing ? "transition-none" : "transition-[width] duration-150"}`}
      data-sidebar-density={sidebarDensity}
      data-collapsed={compactMode ? false : sidebarCollapsed}
      style={{ width: compactMode ? "100%" : sidebarWidth }}
    >
      <div className="ui-sidebar-top">
        <SidebarHeader
          collapsed={compactMode ? false : sidebarCollapsed}
          density={sidebarDensity}
          onToggleCollapse={toggleSidebarCollapsed}
          sessionSource={sidebarSessionSource}
          onChangeSessionSource={handleChangeSessionSource}
          onCreateGroup={() => {
            ensureSidebarExpanded();
            setNewGroupParentId("__root__");
          }}
          onCreateProject={() => {
            ensureSidebarExpanded();
            setAddToGroupId(null);
            setShowAdd(true);
          }}
        />

        <SidebarSearch
          collapsed={compactMode ? false : sidebarCollapsed}
          density={sidebarDensity}
          searchQuery={searchQuery}
          selectedCount={selectedProjects.length}
          filteredCount={filteredProjects.length}
          onSearchChange={setSearchQuery}
          onStartFiltered={() => {
            void openProjects(filteredProjects);
          }}
          onStartSelected={() => {
            void openProjects(selectedProjects);
          }}
          onClearSelected={() => setSelectedProjectIds(new Set())}
          onExpandSidebar={expandSidebar}
        />
      </div>

      <div className="min-h-0 flex-1 flex flex-col overflow-hidden">
        {!isSidebarCollapsed && (
          <div className="ui-sidebar-viewbar" role="group" aria-label="侧边栏视图">
            {([
              { id: "dual", label: "双视图", Icon: List },
              { id: "recent", label: "仅最近", Icon: Clock },
              { id: "workspace", label: "仅工作区", Icon: FolderTree },
            ] as const).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                className="ui-sidebar-viewbar-btn ui-focus-ring"
                data-active={sidebarViewMode === id ? "true" : "false"}
                title={label}
                aria-label={label}
                aria-pressed={sidebarViewMode === id}
                onClick={() => {
                  if (sidebarViewMode !== id) void updateSetting("sidebarViewMode", id);
                }}
              >
                <Icon size={13} strokeWidth={1.7} />
                <span>{label}</span>
              </button>
            ))}
            <button
              type="button"
              className="ui-sidebar-viewbar-refresh ui-focus-ring"
              title="刷新会话列表"
              aria-label="刷新会话列表"
              onClick={() => {
                void refreshHistorySessions();
              }}
            >
              <RefreshCw size={13} strokeWidth={1.7} />
            </button>
          </div>
        )}

        {!isSidebarCollapsed && sidebarViewMode !== "workspace" && (
          <div className={`ui-sidebar-recent${sidebarViewMode === "recent" ? " is-full" : ""}`}>
            <RecentSessions
              sessions={recentSessions}
              projectNameBySessionKey={projectNameBySessionKey}
              activeSessionIds={activeHistorySessionIds}
              searchQuery={searchQuery}
              source={sidebarSessionSource}
              loading={historyLoading}
              density={sidebarDensity}
              onOpenSession={handleOpenRecentSession}
              onContextMenuSession={(e, session) => {
                handleContextMenuSession(
                  e,
                  projectBySessionKey.get(session.sessionKey),
                  session,
                  "recent"
                );
              }}
              renamingSessionKey={recentRenamingSessionKey}
              onRenameConfirm={handleRenameSessionConfirm}
              onRenameCancel={handleRenameSessionCancel}
            />
          </div>
        )}

        {showWorkspaceTree && (
        <TreeContext.Provider value={treeActions}>
          <ProjectTree
            tree={tree}
            initialLoading={initialLoading}
            loadError={loadError}
            collapsed={compactMode ? false : sidebarCollapsed}
            density={sidebarDensity}
            newGroupParentId={newGroupParentId}
            onCreateRootGroup={(name) => handleCreateGroup(null, name)}
            onCancelRootGroup={handleCancelNewGroup}
            onQuickAddProject={() => {
              ensureSidebarExpanded();
              setAddToGroupId(null);
              setShowAdd(true);
            }}
            onRetry={() => {
              setInitialLoading(true);
              void loadProjects();
            }}
          />
        </TreeContext.Provider>
        )}
      </div>

      <div className="ui-sidebar-footer">
        <SidebarFooter
          collapsed={compactMode ? false : sidebarCollapsed}
          externalTerminalMode={externalTerminalMode}
          compactModeEnabled={viewMode === "compact"}
          onExternalTerminalModeChange={(mode: ExternalTerminalMode) => {
            void updateSetting("externalTerminalMode", mode);
          }}
          onToggleExternalTerminal={(enabled: boolean) => {
            void updateSetting("externalTerminalMode", enabled ? "external" : "internal");
          }}
          onToggleCompactMode={() => {
            void updateSetting("viewMode", viewMode === "compact" ? "standard" : "compact");
          }}
          onOpenStats={onOpenStats}
          onOpenSettings={() => setShowSettings(true)}
        />
      </div>

      {contextMenu && (
        <Portal>
          <div className="context-menu" style={{ left: menuX, top: menuY }} ref={contextMenuRef} role="menu">
            {contextMenu.kind === "project" && (
              <>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    void handleOpen(contextMenu.project);
                    setContextMenu(null);
                  }}
                >
                  {compactMode ? "打开外部终端" : "打开终端"}
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    handleCloneProject(contextMenu.project);
                    setContextMenu(null);
                  }}
                >
                  Clone
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    handleToggleSelection(contextMenu.project);
                    setContextMenu(null);
                  }}
                >
                  {selectedProjectIds.has(contextMenu.project.id) ? "取消选中" : "加入已选"}
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    void openProjects(selectedProjects);
                    setContextMenu(null);
                  }}
                  disabled={selectedProjects.length === 0}
                >
                  启动已选 ({selectedProjects.length})
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setEditingProject(contextMenu.project);
                    setContextMenu(null);
                  }}
                >
                  修改
                </button>
                <button
                  className="context-menu-item danger"
                  onClick={() => {
                    handleRequestDeleteProject(contextMenu.project);
                    setContextMenu(null);
                  }}
                >
                  删除
                </button>
              </>
            )}
            {contextMenu.kind === "group" && (
              <>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    void handleStartGroup(contextMenu.groupId);
                    setContextMenu(null);
                  }}
                >
                  {compactMode ? "打开本目录到外部终端" : "启动本目录"}
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    ensureSidebarExpanded();
                    setNewGroupParentId(contextMenu.groupId);
                    setContextMenu(null);
                  }}
                >
                  新增子目录
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    ensureSidebarExpanded();
                    handleAddProjectToGroup(contextMenu.groupId);
                    setContextMenu(null);
                  }}
                >
                  新增终端
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    ensureSidebarExpanded();
                    handleRenameGroup(contextMenu.groupId, contextMenu.groupName);
                    setContextMenu(null);
                  }}
                >
                  修改名称
                </button>
                <button
                  className="context-menu-item danger"
                  onClick={() => {
                    handleRequestDeleteGroup(contextMenu.groupId, contextMenu.groupName);
                    setContextMenu(null);
                  }}
                >
                  删除目录
                </button>
              </>
            )}
            {contextMenu.kind === "session" && (
              <>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    handleOpenRecentSession(contextMenu.session);
                    setContextMenu(null);
                  }}
                >
                  打开终端
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    handleToggleSessionPin(contextMenu.session);
                    setContextMenu(null);
                  }}
                >
                  {contextMenu.session.starred ? "取消置顶" : "置顶会话"}
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setRenamingSession({
                      key: contextMenu.session.sessionKey,
                      surface: contextMenu.surface,
                    });
                    setContextMenu(null);
                  }}
                >
                  重命名
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    handleOpenSessionInHistory(contextMenu.session);
                    setContextMenu(null);
                  }}
                >
                  在历史中打开
                </button>
                <button
                  className="context-menu-item"
                  role="menuitem"
                  onClick={() => {
                    void handleCopySessionId(contextMenu.session);
                    setContextMenu(null);
                  }}
                >
                  复制会话 ID
                </button>
              </>
            )}
          </div>
        </Portal>
      )}

      {showAdd && (
        <ConfigModal
          defaultGroupId={addToGroupId}
          onClose={() => {
            setShowAdd(false);
            setAddToGroupId(null);
          }}
        />
      )}
      {cloningProject && (
        <ConfigModal
          cloneFrom={cloningProject}
          onClose={() => setCloningProject(null)}
        />
      )}
      {editingProject && <ConfigModal project={editingProject} onClose={() => setEditingProject(null)} />}
      <ConfirmDialog
        open={!!confirmDialog}
        title={confirmDialog?.title ?? ""}
        message={confirmDialog?.message}
        confirmText={confirmDialog?.confirmText ?? "删除"}
        danger={confirmDialog?.danger ?? false}
        onConfirm={confirmDialog?.onConfirm ?? (() => {})}
        onClose={() => setConfirmAction(null)}
      />
      <Portal>
        <SettingsModal open={showSettings} onClose={() => setShowSettings(false)} />
      </Portal>

      {!compactMode && (
        <div
          onMouseDown={startResize}
          className="ui-sidebar-resize-handle absolute bottom-0 right-0 top-0 z-10 w-1.5 cursor-col-resize transition-colors"
          style={{ opacity: 0.8 }}
        />
      )}
    </aside>

    {/* 移动端抽屉遮罩：展开侧边栏时盖住右侧内容，点击即收起（桌面 >768px 下 display:none） */}
    {!compactMode && !sidebarCollapsed && (
      <div
        className="ui-sidebar-mask"
        onClick={() => collapseSidebar()}
        aria-hidden="true"
        title="收起侧边栏"
      />
    )}
    </>
  );
}

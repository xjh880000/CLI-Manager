import { create } from "zustand";
import {
  historyListSessions,
  historyGetSession,
  historySearch,
  historyListPrompts,
  historyGetStats,
} from "../lib/api";
import { getDb } from "../lib/db";
import { createPerfMarker } from "../lib/logger";
import type {
  HistoryPromptItem,
  HistorySearchHit,
  HistorySessionDetail,
  HistorySessionSummary,
  HistorySessionView,
  HistoryStatsDailySeriesItem,
  HistoryStatsHeatmapDay,
  HistoryStatsHourlyActivityItem,
  HistoryStatsModelItem,
  HistoryStatsPayload,
  HistoryStatsProjectEfficiencyItem,
  HistoryStatsProjectItem,
  HistoryStatsSourceItem,
  PromptScope,
  HistorySource,
  HistorySourceFilter,
  SessionMeta,
} from "../lib/types";

type SessionMetaMap = Record<string, SessionMeta>;

interface MetaPatchInput {
  alias?: string;
  starred?: boolean;
  tags?: string[];
}

interface HistoryStore {
  isOpen: boolean;
  loadingSessions: boolean;
  loadingSessionDetail: boolean;
  searching: boolean;
  loadingPrompts: boolean;
  loadingStats: boolean;
  statsError: string | null;
  statsUpdatedAt: number | null;
  sourceFilter: HistorySourceFilter;
  sessions: HistorySessionView[];
  activeSessionKey: string | null;
  activeSession: HistorySessionDetail | null;
  globalQuery: string;
  sessionQuery: string;
  searchHits: HistorySearchHit[];
  prompts: HistoryPromptItem[];
  stats: HistoryStatsPayload | null;
  focusedMessageIndex: number | null;
  focusedMessageSeq: number;
  metaMap: SessionMetaMap;
  focusGlobalSearchSeq: number;
  focusSessionSearchSeq: number;
  ensureMetaTable: () => Promise<void>;
  openHistory: () => Promise<void>;
  closeHistory: () => void;
  toggleHistory: () => Promise<void>;
  setSourceFilter: (filter: HistorySourceFilter) => Promise<void>;
  loadSessions: () => Promise<void>;
  /** 后台静默刷新会话列表（侧边栏近期对话轮询用）：不打断当前选中会话、不闪 loading。 */
  refreshSessions: () => Promise<void>;
  openSession: (sessionKey: string) => Promise<void>;
  setGlobalQuery: (query: string) => void;
  runGlobalSearch: (query: string) => Promise<void>;
  setSessionQuery: (query: string) => void;
  loadPrompts: (options: {
    scope: PromptScope;
    query?: string;
    projectKey?: string | null;
    sessionKey?: string | null;
    limit?: number;
  }) => Promise<void>;
  loadStats: (options?: {
    projectKey?: string | null;
    rangeDays?: number;
    force?: boolean;
  }) => Promise<void>;
  openSessionAtMessage: (sessionKey: string, messageIndex: number) => Promise<void>;
  clearFocusedMessage: () => void;
  updateMeta: (sessionKey: string, patch: MetaPatchInput) => Promise<void>;
  triggerGlobalSearchFocus: () => void;
  triggerSessionSearchFocus: () => void;
}

const DEFAULT_SESSION_LIMIT = 500;
const DEFAULT_SEARCH_LIMIT = 120;
const STATS_CACHE_TTL_MS = 15_000;

interface StatsCacheEntry {
  payload: HistoryStatsPayload;
  cachedAt: number;
  sessionsFingerprint: string;
}

const statsCache = new Map<string, StatsCacheEntry>();

/** 后台静默刷新并发保护（多个触发源同时调用时只跑一次）。 */
let refreshInFlight = false;

function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function normalizeRole(raw: unknown): string {
  const value = asString(raw).trim().toLowerCase();
  if (!value) return "assistant";
  if (value.includes("user") || value.includes("human")) return "user";
  if (value.includes("assistant") || value.includes("model") || value.includes("llm")) {
    return "assistant";
  }
  if (value.includes("system")) return "system";
  if (value.includes("tool")) return "tool";
  return value;
}

function normalizeSummary(raw: unknown): HistorySessionSummary {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    session_id: asString(rec.session_id ?? rec.sessionId),
    source: asString(rec.source) as HistorySource,
    project_key: asString(rec.project_key ?? rec.projectKey),
    title: asString(rec.title),
    file_path: asString(rec.file_path ?? rec.filePath),
    created_at: asNumber(rec.created_at ?? rec.createdAt),
    updated_at: asNumber(rec.updated_at ?? rec.updatedAt),
    message_count: asNumber(rec.message_count ?? rec.messageCount),
    branch: asString(rec.branch || "") || null,
    cwd: asString(rec.cwd || "") || null,
  };
}

function normalizeDetail(raw: unknown): HistorySessionDetail {
  const rec = (raw ?? {}) as Record<string, unknown>;
  const summary = normalizeSummary(rec);
  const messagesRaw = Array.isArray(rec.messages) ? rec.messages : [];
  const messages = messagesRaw.map((msg) => {
    const m = msg as Record<string, unknown>;
    return {
      role: normalizeRole(m.role),
      content: asString(m.content),
      timestamp: asString(m.timestamp ?? "") || null,
    };
  });
  return {
    ...summary,
    messages,
  };
}

function normalizeHit(raw: unknown): HistorySearchHit {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    session_id: asString(rec.session_id ?? rec.sessionId),
    source: asString(rec.source) as HistorySource,
    project_key: asString(rec.project_key ?? rec.projectKey),
    title: asString(rec.title),
    file_path: asString(rec.file_path ?? rec.filePath),
    role: asString(rec.role),
    snippet: asString(rec.snippet),
    timestamp: asString(rec.timestamp ?? "") || null,
  };
}

function normalizePrompt(raw: unknown): HistoryPromptItem {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    session_id: asString(rec.session_id ?? rec.sessionId),
    source: asString(rec.source) as HistorySource,
    project_key: asString(rec.project_key ?? rec.projectKey),
    file_path: asString(rec.file_path ?? rec.filePath),
    session_title: asString(rec.session_title ?? rec.sessionTitle),
    updated_at: asNumber(rec.updated_at ?? rec.updatedAt),
    message_index: asNumber(rec.message_index ?? rec.messageIndex),
    prompt: asString(rec.prompt),
    timestamp: asString(rec.timestamp ?? "") || null,
  };
}

function normalizeStatsProject(raw: unknown): HistoryStatsProjectItem {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    project_key: asString(rec.project_key ?? rec.projectKey),
    sessions: asNumber(rec.sessions),
    messages: asNumber(rec.messages),
    input_tokens: asNumber(rec.input_tokens ?? rec.inputTokens),
    output_tokens: asNumber(rec.output_tokens ?? rec.outputTokens),
  };
}

function normalizeStatsModel(raw: unknown): HistoryStatsModelItem {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    model: asString(rec.model),
    sessions: asNumber(rec.sessions),
    ratio: asNumber(rec.ratio),
  };
}

function normalizeHeatmapDay(raw: unknown): HistoryStatsHeatmapDay {
  const rec = (raw ?? {}) as Record<string, unknown>;
  const sessionRefsRaw = rec.session_refs ?? rec.sessionRefs;
  const sessionRefs = Array.isArray(sessionRefsRaw)
    ? (sessionRefsRaw as unknown[])
    : [];
  return {
    day_start_utc: asNumber(rec.day_start_utc ?? rec.dayStartUtc),
    sessions: asNumber(rec.sessions),
    messages: asNumber(rec.messages),
    level: asNumber(rec.level),
    session_refs: sessionRefs.map((item) => normalizeSummary(item)),
  };
}

function normalizeDailySeries(raw: unknown): HistoryStatsDailySeriesItem {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    day_start_utc: asNumber(rec.day_start_utc ?? rec.dayStartUtc),
    sessions: asNumber(rec.sessions),
    messages: asNumber(rec.messages),
    input_tokens: asNumber(rec.input_tokens ?? rec.inputTokens),
    output_tokens: asNumber(rec.output_tokens ?? rec.outputTokens),
  };
}

function normalizeSourceDistribution(raw: unknown): HistoryStatsSourceItem {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    source: asString(rec.source),
    sessions: asNumber(rec.sessions),
    messages: asNumber(rec.messages),
    input_tokens: asNumber(rec.input_tokens ?? rec.inputTokens),
    output_tokens: asNumber(rec.output_tokens ?? rec.outputTokens),
  };
}

function normalizeProjectEfficiency(raw: unknown): HistoryStatsProjectEfficiencyItem {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    project_key: asString(rec.project_key ?? rec.projectKey),
    sessions: asNumber(rec.sessions),
    messages: asNumber(rec.messages),
    input_tokens: asNumber(rec.input_tokens ?? rec.inputTokens),
    output_tokens: asNumber(rec.output_tokens ?? rec.outputTokens),
    avg_messages_per_session: asNumber(rec.avg_messages_per_session ?? rec.avgMessagesPerSession),
  };
}

function normalizeHourlyActivity(raw: unknown): HistoryStatsHourlyActivityItem {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    hour: asNumber(rec.hour),
    sessions: asNumber(rec.sessions),
    messages: asNumber(rec.messages),
  };
}

function normalizeStats(raw: unknown): HistoryStatsPayload {
  const rec = (raw ?? {}) as Record<string, unknown>;
  const projectRawValue = rec.project_ranking ?? rec.projectRanking;
  const projectRaw = Array.isArray(projectRawValue)
    ? (projectRawValue as unknown[])
    : [];
  const modelRawValue = rec.model_distribution ?? rec.modelDistribution;
  const modelRaw = Array.isArray(modelRawValue)
    ? (modelRawValue as unknown[])
    : [];
  const heatmapRaw = Array.isArray(rec.heatmap) ? (rec.heatmap as unknown[]) : [];
  const dailySeriesRawValue = rec.daily_series ?? rec.dailySeries;
  const dailySeriesRaw = Array.isArray(dailySeriesRawValue)
    ? (dailySeriesRawValue as unknown[])
    : [];
  const sourceRawValue = rec.source_distribution ?? rec.sourceDistribution;
  const sourceRaw = Array.isArray(sourceRawValue)
    ? (sourceRawValue as unknown[])
    : [];
  const efficiencyRawValue = rec.project_efficiency ?? rec.projectEfficiency;
  const efficiencyRaw = Array.isArray(efficiencyRawValue)
    ? (efficiencyRawValue as unknown[])
    : [];
  const hourlyRawValue = rec.hourly_activity ?? rec.hourlyActivity;
  const hourlyRaw = Array.isArray(hourlyRawValue)
    ? (hourlyRawValue as unknown[])
    : [];
  return {
    range_days: asNumber(rec.range_days ?? rec.rangeDays),
    total_sessions: asNumber(rec.total_sessions ?? rec.totalSessions),
    total_messages: asNumber(rec.total_messages ?? rec.totalMessages),
    total_input_tokens: asNumber(rec.total_input_tokens ?? rec.totalInputTokens),
    total_output_tokens: asNumber(rec.total_output_tokens ?? rec.totalOutputTokens),
    project_ranking: projectRaw.map((item) => normalizeStatsProject(item)),
    model_distribution: modelRaw.map((item) => normalizeStatsModel(item)),
    heatmap: heatmapRaw.map((item) => normalizeHeatmapDay(item)),
    daily_series: dailySeriesRaw.map((item) => normalizeDailySeries(item)),
    source_distribution: sourceRaw.map((item) => normalizeSourceDistribution(item)),
    project_efficiency: efficiencyRaw.map((item) => normalizeProjectEfficiency(item)),
    hourly_activity: hourlyRaw.map((item) => normalizeHourlyActivity(item)),
  };
}

function normalizeSourceFilter(filter: HistorySourceFilter): HistorySource | null {
  if (filter === "all") return null;
  return filter;
}

function makeSessionKey(source: HistorySource, sessionId: string, filePath: string): string {
  return `${source}:${sessionId}:${filePath}`;
}

function makeStatsCacheKey(
  source: HistorySourceFilter,
  projectKey: string | null,
  rangeDays: number
): string {
  return `${source}|${projectKey ?? "__all__"}|${rangeDays}`;
}

function sessionsFingerprint(sessions: HistorySessionView[]): string {
  if (sessions.length === 0) return "0:0";
  let maxUpdatedAt = 0;
  for (const session of sessions) {
    if (session.updated_at > maxUpdatedAt) {
      maxUpdatedAt = session.updated_at;
    }
  }
  return `${sessions.length}:${maxUpdatedAt}`;
}

function parseTags(tagsJson: string): string[] {
  try {
    const parsed = JSON.parse(tagsJson);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => String(item).trim())
        .filter((item) => item.length > 0);
    }
  } catch {
    // ignore malformed JSON
  }
  return [];
}

function toView(summary: HistorySessionSummary, meta?: SessionMeta): HistorySessionView {
  const alias = meta?.alias ?? "";
  const starred = meta ? meta.starred === 1 : false;
  const tags = meta ? parseTags(meta.tags_json) : [];
  const displayTitle = alias.trim() || summary.title;
  return {
    ...summary,
    sessionKey: makeSessionKey(summary.source, summary.session_id, summary.file_path),
    alias,
    starred,
    tags,
    displayTitle,
  };
}

function applyMeta(summaries: HistorySessionSummary[], metaMap: SessionMetaMap): HistorySessionView[] {
  const views = summaries.map((summary) => {
    const key = makeSessionKey(summary.source, summary.session_id, summary.file_path);
    return toView(summary, metaMap[key]);
  });
  views.sort((a, b) => {
    if (a.starred !== b.starred) {
      return a.starred ? -1 : 1;
    }
    return b.updated_at - a.updated_at;
  });
  return views;
}

/** 会话列表是否等价（用于后台刷新时跳过无变化的重渲染）。 */
function sessionListsEqual(a: HistorySessionView[], b: HistorySessionView[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.sessionKey !== right.sessionKey ||
      left.updated_at !== right.updated_at ||
      left.displayTitle !== right.displayTitle ||
      left.starred !== right.starred ||
      left.message_count !== right.message_count ||
      left.tags.join("\u0000") !== right.tags.join("\u0000")
    ) {
      return false;
    }
  }
  return true;
}

async function readMetaMap(): Promise<SessionMetaMap> {
  const db = await getDb();
  const rows = await db.select<SessionMeta[]>(
    "SELECT * FROM session_meta ORDER BY updated_at DESC"
  );
  const result: SessionMetaMap = {};
  for (const row of rows) {
    result[row.session_key] = row;
  }
  return result;
}

export const useHistoryStore = create<HistoryStore>((set, get) => ({
  isOpen: false,
  loadingSessions: false,
  loadingSessionDetail: false,
  searching: false,
  loadingPrompts: false,
  loadingStats: false,
  statsError: null,
  statsUpdatedAt: null,
  sourceFilter: "all",
  sessions: [],
  activeSessionKey: null,
  activeSession: null,
  globalQuery: "",
  sessionQuery: "",
  searchHits: [],
  prompts: [],
  stats: null,
  focusedMessageIndex: null,
  focusedMessageSeq: 0,
  metaMap: {},
  focusGlobalSearchSeq: 0,
  focusSessionSearchSeq: 0,

  ensureMetaTable: async () => {
    const db = await getDb();
    await db.execute(`
      CREATE TABLE IF NOT EXISTS session_meta (
        session_key TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL,
        source      TEXT NOT NULL,
        project_key TEXT NOT NULL,
        file_path   TEXT NOT NULL,
        alias       TEXT NOT NULL DEFAULT '',
        starred     INTEGER NOT NULL DEFAULT 0,
        tags_json   TEXT NOT NULL DEFAULT '[]',
        updated_at  TEXT NOT NULL
      )
    `);
    await db.execute(
      "CREATE INDEX IF NOT EXISTS idx_session_meta_source ON session_meta(source)"
    );
    await db.execute(
      "CREATE INDEX IF NOT EXISTS idx_session_meta_updated ON session_meta(updated_at DESC)"
    );
  },

  openHistory: async () => {
    const hasSessions = get().sessions.length > 0;
    const stopPerf = createPerfMarker("history.open", {
      sourceFilter: get().sourceFilter,
      fromCache: hasSessions,
    });
    set({ isOpen: true });
    try {
      if (!hasSessions) {
        await get().loadSessions();
      }
    } finally {
      stopPerf({ sessionCount: get().sessions.length });
    }
  },

  closeHistory: () => {
    set({ isOpen: false });
  },

  toggleHistory: async () => {
    if (get().isOpen) {
      get().closeHistory();
      return;
    }
    await get().openHistory();
  },

  setSourceFilter: async (filter) => {
    set({ sourceFilter: filter });
    await get().loadSessions();
    const query = get().globalQuery.trim();
    if (query) {
      await get().runGlobalSearch(query);
    } else {
      set({ searchHits: [] });
    }
  },

  loadSessions: async () => {
    const stopPerf = createPerfMarker("history.sessions.load", {
      sourceFilter: get().sourceFilter,
    });
    set({ loadingSessions: true });
    try {
      await get().ensureMetaTable();
      // 始终拉全量来源：侧边栏「最近」按自己的数据源过滤，历史工作区再按 sourceFilter
      // 客户端过滤。否则两边共用一份被过滤的列表——历史里切一次来源，侧边栏就会
      // 因为「另一种来源的会话根本不在列表里」而变空，直到重启应用。
      const summariesRaw = await historyListSessions(null, null, DEFAULT_SESSION_LIMIT);
      const summaries = (summariesRaw ?? []).map((item) => normalizeSummary(item));
      const metaMap = await readMetaMap();
      const sessions = applyMeta(summaries, metaMap);
      // 当前选中会话只在「历史工作区当前来源」范围内挑选，避免详情显示一条
      // 已被来源筛选排除的会话。
      const filter = get().sourceFilter;
      const visibleSessions =
        filter === "all" ? sessions : sessions.filter((item) => item.source === filter);
      const activeSessionKey = get().activeSessionKey;
      const activeExists = activeSessionKey
        ? visibleSessions.some((item) => item.sessionKey === activeSessionKey)
        : false;
      const nextActiveKey = activeExists
        ? activeSessionKey
        : visibleSessions[0]?.sessionKey ?? null;
      set({
        sessions,
        metaMap,
        activeSessionKey: nextActiveKey,
        activeSession: activeExists ? get().activeSession : null,
        focusedMessageIndex: null,
      });
      if (nextActiveKey && !activeExists) {
        await get().openSession(nextActiveKey);
      }
    } finally {
      set({ loadingSessions: false });
      stopPerf({
        sessionCount: get().sessions.length,
        activeSessionKey: get().activeSessionKey,
      });
    }
  },

  // 后台静默刷新：侧边栏「近期对话」轮询专用。
  // 与 loadSessions 的区别：不置 loadingSessions（否则每个项目会闪「加载近期对话…」）、
  // 不自动切换/重开当前会话（不打断历史工作区）、列表无变化时不 set（避免无谓重渲染）。
  refreshSessions: async () => {
    if (refreshInFlight || get().loadingSessions) return;
    refreshInFlight = true;
    try {
      await get().ensureMetaTable();
      // 同 loadSessions：后台刷新也拉全量来源，避免侧边栏被历史工作区的来源筛选影响。
      const summariesRaw = await historyListSessions(null, null, DEFAULT_SESSION_LIMIT);
      const summaries = (summariesRaw ?? []).map((item) => normalizeSummary(item));
      const metaMap = await readMetaMap();
      const sessions = applyMeta(summaries, metaMap);
      if (sessionListsEqual(get().sessions, sessions)) {
        return;
      }
      const activeSessionKey = get().activeSessionKey;
      const activeExists = activeSessionKey
        ? sessions.some((item) => item.sessionKey === activeSessionKey)
        : false;
      set({
        sessions,
        metaMap,
        activeSessionKey: activeExists ? activeSessionKey : null,
        activeSession: activeExists ? get().activeSession : null,
      });
    } catch {
      // 后台刷新失败保持旧列表，等下一轮轮询重试；不打扰用户。
    } finally {
      refreshInFlight = false;
    }
  },

  openSession: async (sessionKey) => {
    const stopPerf = createPerfMarker("history.session.detail", { sessionKey });
    const target = get().sessions.find((item) => item.sessionKey === sessionKey);
    if (!target) {
      stopPerf({ skipped: true, reason: "missing-target" });
      return;
    }
    set({ activeSessionKey: sessionKey, loadingSessionDetail: true, focusedMessageIndex: null });
    try {
      const detailRaw = await historyGetSession(
        target.file_path,
        target.source,
        target.project_key
      );
      const detail = normalizeDetail(detailRaw);
      set({ activeSession: detail });
    } finally {
      set({ loadingSessionDetail: false });
      stopPerf({
        messageCount: get().activeSession?.messages.length ?? 0,
      });
    }
  },

  setGlobalQuery: (query) => {
    set({ globalQuery: query });
  },

  runGlobalSearch: async (query) => {
    const normalized = query.trim();
    set({ globalQuery: query });
    if (!normalized) {
      set({ searchHits: [] });
      return;
    }

    set({ searching: true });
    try {
      const source = normalizeSourceFilter(get().sourceFilter);
      const hitsRaw = await historySearch(normalized, source, DEFAULT_SEARCH_LIMIT);
      const hits = (hitsRaw ?? []).map((item) => normalizeHit(item));
      set({ searchHits: hits });
    } finally {
      set({ searching: false });
    }
  },

  setSessionQuery: (query) => {
    set({ sessionQuery: query });
  },

  loadPrompts: async ({ scope, query, projectKey, sessionKey, limit }) => {
    set({ loadingPrompts: true });
    try {
      const source = normalizeSourceFilter(get().sourceFilter);
      const session = sessionKey
        ? get().sessions.find((item) => item.sessionKey === sessionKey) ?? null
        : null;
      const promptsRaw = await historyListPrompts({
        scope,
        source,
        query: query?.trim() || null,
        projectKey: projectKey?.trim() || null,
        filePath: session?.file_path ?? null,
        limit: limit ?? 300,
      });
      const prompts = (promptsRaw ?? []).map((item) => normalizePrompt(item));
      set({ prompts });
    } finally {
      set({ loadingPrompts: false });
    }
  },

  loadStats: async (options) => {
    const projectKey = options?.projectKey?.trim() || null;
    const rangeDays = options?.rangeDays ?? 30;
    const force = options?.force ?? false;
    const sourceFilter = get().sourceFilter;
    const cacheKey = makeStatsCacheKey(sourceFilter, projectKey, rangeDays);
    const now = Date.now();
    const fingerprint = sessionsFingerprint(get().sessions);
    const cached = statsCache.get(cacheKey);
    const stopPerf = createPerfMarker("stats.load", {
      sourceFilter,
      projectKey: projectKey ?? "__all__",
      rangeDays,
    });

    if (
      !force &&
      cached &&
      cached.sessionsFingerprint === fingerprint &&
      now - cached.cachedAt <= STATS_CACHE_TTL_MS
    ) {
      set({
        stats: cached.payload,
        statsError: null,
        statsUpdatedAt: cached.cachedAt,
      });
      stopPerf({
        cacheHit: true,
        heatmapDays: cached.payload.heatmap.length,
      });
      return;
    }

    set({ loadingStats: true, statsError: null });
    try {
      const source = normalizeSourceFilter(sourceFilter);
      const statsRaw = await historyGetStats(source, projectKey, rangeDays);
      const payload = normalizeStats(statsRaw);
      const cachedAt = Date.now();
      statsCache.set(cacheKey, {
        payload,
        cachedAt,
        sessionsFingerprint: fingerprint,
      });
      set({
        stats: payload,
        statsError: null,
        statsUpdatedAt: cachedAt,
      });
      stopPerf({
        cacheHit: false,
        heatmapDays: payload.heatmap.length,
      });
    } catch (err) {
      set({ statsError: String(err) });
      stopPerf({
        cacheHit: false,
        error: String(err),
      });
      throw err;
    } finally {
      set({ loadingStats: false });
    }
  },

  openSessionAtMessage: async (sessionKey, messageIndex) => {
    if (get().activeSessionKey !== sessionKey) {
      await get().openSession(sessionKey);
    }
    const normalizedIndex = Number.isFinite(messageIndex) && messageIndex >= 0 ? messageIndex : 0;
    set((state) => ({
      focusedMessageIndex: normalizedIndex,
      focusedMessageSeq: state.focusedMessageSeq + 1,
    }));
  },

  clearFocusedMessage: () => {
    set({ focusedMessageIndex: null });
  },

  updateMeta: async (sessionKey, patch) => {
    const session = get().sessions.find((item) => item.sessionKey === sessionKey);
    if (!session) return;
    const current = get().metaMap[sessionKey];
    const alias = patch.alias !== undefined ? patch.alias.trim() : current?.alias ?? "";
    const starred =
      patch.starred !== undefined ? (patch.starred ? 1 : 0) : current?.starred ?? 0;
    const tags = patch.tags !== undefined ? patch.tags : parseTags(current?.tags_json ?? "[]");
    const tagsJson = JSON.stringify(
      tags.map((item) => item.trim()).filter((item) => item.length > 0)
    );
    const updatedAt = Date.now().toString();

    const db = await getDb();
    await db.execute(
      `INSERT INTO session_meta
        (session_key, session_id, source, project_key, file_path, alias, starred, tags_json, updated_at)
       VALUES
        ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT(session_key) DO UPDATE SET
        alias = excluded.alias,
        starred = excluded.starred,
        tags_json = excluded.tags_json,
        updated_at = excluded.updated_at`,
      [
        sessionKey,
        session.session_id,
        session.source,
        session.project_key,
        session.file_path,
        alias,
        starred,
        tagsJson,
        updatedAt,
      ]
    );

    const nextMeta: SessionMeta = {
      session_key: sessionKey,
      session_id: session.session_id,
      source: session.source,
      project_key: session.project_key,
      file_path: session.file_path,
      alias,
      starred,
      tags_json: tagsJson,
      updated_at: updatedAt,
    };

    const nextMetaMap = { ...get().metaMap, [sessionKey]: nextMeta };
    const summaries: HistorySessionSummary[] = get().sessions.map((item) => ({
      session_id: item.session_id,
      source: item.source,
      project_key: item.project_key,
      title: item.title,
      file_path: item.file_path,
      created_at: item.created_at,
      updated_at: item.updated_at,
      message_count: item.message_count,
      branch: item.branch,
      cwd: item.cwd,
    }));
    const sessions = applyMeta(summaries, nextMetaMap);
    set({ metaMap: nextMetaMap, sessions });
  },

  triggerGlobalSearchFocus: () => {
    set((state) => ({ focusGlobalSearchSeq: state.focusGlobalSearchSeq + 1 }));
  },

  triggerSessionSearchFocus: () => {
    set((state) => ({ focusSessionSearchSeq: state.focusSessionSearchSeq + 1 }));
  },
}));

import { create } from "zustand";
import { loadStore } from "../web/storeCompat";
import type { TerminalSession, PersistedSplit } from "../lib/types";

interface SessionStore {
  sessions: TerminalSession[];
  splits: PersistedSplit[];
  activeSessionId: string | null;
  loaded: boolean;

  load: () => Promise<void>;
  saveSessions: (sessions: TerminalSession[]) => Promise<void>;
  saveSplits: (splits: PersistedSplit[]) => Promise<void>;
  saveActiveSessionId: (id: string | null) => Promise<void>;
  clear: () => Promise<void>;
}

let store: Awaited<ReturnType<typeof loadStore>> | null = null;
async function getStore() {
  if (!store) {
    store = await loadStore("sessions.json", { autoSave: 100, defaults: {} });
  }
  return store;
}

export const useSessionStore = create<SessionStore>(() => ({
  sessions: [],
  splits: [],
  activeSessionId: null,
  loaded: false,

  load: async () => {
    const s = await getStore();
    const sessions = (await s.get<TerminalSession[]>("sessions")) ?? [];
    const splits = (await s.get<PersistedSplit[]>("splits")) ?? [];
    const activeSessionId = await s.get<string>("activeSessionId");

    useSessionStore.setState({
      sessions,
      splits,
      activeSessionId: activeSessionId ?? null,
      loaded: true,
    });
  },

  saveSessions: async (sessions) => {
    // 过滤跨端发现的临时会话（discovered）：只持久化用户真正创建/恢复的会话，
    // 避免注入的孤儿会话入库后刷新被 restoreSessions 重建而"复活"。
    const persisted = sessions.filter((s) => !s.discovered);
    const s = await getStore();
    await s.set("sessions", persisted);
    // 注意：不要用过滤后的列表覆盖 store.sessions —— 调用方（createSession/
    // closeSession/restoreSessions）已 set 完整列表（含 discovered 跨端会话）。
    // 若在这里覆盖，会把跨端注入的临时会话从当前 UI 误删，直到下次全量同步才回来。
  },

  saveSplits: async (splits) => {
    const s = await getStore();
    await s.set("splits", splits);
    useSessionStore.setState({ splits });
  },

  saveActiveSessionId: async (id) => {
    const s = await getStore();
    if (id === null) {
      await s.set("activeSessionId", null);
    } else {
      await s.set("activeSessionId", id);
    }
    useSessionStore.setState({ activeSessionId: id });
  },

  clear: async () => {
    const s = await getStore();
    await s.set("sessions", []);
    await s.set("splits", []);
    await s.set("activeSessionId", null);
    useSessionStore.setState({
      sessions: [],
      splits: [],
      activeSessionId: null,
    });
  },
}));
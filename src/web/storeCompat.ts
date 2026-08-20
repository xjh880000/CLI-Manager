/**
 * plugin-store 双模式兼容层（settingsStore / sessionStore / syncStore 共用）。
 * - 桌面（Tauri）：直接返回真实 @tauri-apps/plugin-store 的 Store，行为不变。
 * - Web：基于 localStorage 的兼容实现（get/set/delete/save），key 带文件名前缀。
 * store 内部只用到 get/set，接口对齐即可；类型上 cast 成 plugin-store 的 Store。
 */
import { Store as TauriStore } from "@tauri-apps/plugin-store";
import type { Store as TauriStoreType } from "@tauri-apps/plugin-store";
import { isTauri } from "../lib/api";

interface StoreLike {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  save(): Promise<void>;
}

class LocalStore implements StoreLike {
  private key: string;
  private data: Record<string, unknown>;

  constructor(path: string, defaults: Record<string, unknown>) {
    this.key = `cli-manager:store:${path}`;
    try {
      const raw = localStorage.getItem(this.key);
      this.data = raw ? (JSON.parse(raw) as Record<string, unknown>) : { ...defaults };
    } catch {
      this.data = { ...defaults };
    }
  }

  private persist() {
    try {
      localStorage.setItem(this.key, JSON.stringify(this.data));
    } catch {
      /* 配额不足等静默，下次写再试 */
    }
  }

  async get<T>(key: string): Promise<T | null> {
    const v = this.data[key];
    return v === undefined ? null : (v as T);
  }

  async set(key: string, value: unknown): Promise<void> {
    this.data[key] = value;
    this.persist();
  }

  async delete(key: string): Promise<void> {
    delete this.data[key];
    this.persist();
  }

  async save(): Promise<void> {
    this.persist();
  }
}

export async function loadStore(
  path: string,
  opts?: { autoSave?: number; defaults?: Record<string, unknown> }
): Promise<TauriStoreType> {
  if (isTauri()) {
    return (await TauriStore.load(path, {
      autoSave: opts?.autoSave,
      defaults: opts?.defaults ?? {},
    })) as unknown as TauriStoreType;
  }
  return new LocalStore(path, opts?.defaults ?? {}) as unknown as TauriStoreType;
}

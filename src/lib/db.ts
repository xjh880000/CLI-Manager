import Database from "@tauri-apps/plugin-sql";
import { isTauri } from "./api";

/**
 * SQLite 访问统一接口。
 * - 桌面（Tauri）：tauri-plugin-sql 直接连本地 SQLite，行为与改造前完全一致。
 * - Web：走后端 SQL 代理（POST /api/db/select|execute，rest.rs 把 `$N` 转 `?N`）。
 * store 代码零改动，只需 getDb()。
 */
export interface SqlDb {
  /** 与 tauri-plugin-sql 的 Database.select 同语义：T 是完整返回类型（数组）。 */
  select<T>(sql: string, params?: unknown[]): Promise<T>;
  execute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number }>;
  close(): Promise<void>;
}

let db: SqlDb | null = null;

async function webDb(): Promise<SqlDb> {
  return {
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      const res = await fetch("/api/db/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, params }),
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const j = await res.json();
          if (j?.error) detail = String(j.error);
        } catch {
          /* ignore non-json error body */
        }
        throw new Error(detail);
      }
      return (await res.json()) as T;
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ rowsAffected: number }> {
      const res = await fetch("/api/db/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, params }),
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const j = await res.json();
          if (j?.error) detail = String(j.error);
        } catch {
          /* ignore non-json error body */
        }
        throw new Error(detail);
      }
      return (await res.json()) as { rowsAffected: number };
    },
    async close() {
      /* web 模式无连接池，无需关闭 */
    },
  };
}

export async function getDb(): Promise<SqlDb> {
  if (!db) {
    if (isTauri()) {
      db = (await Database.load("sqlite:cli-manager.db")) as unknown as SqlDb;
    } else {
      db = await webDb();
    }
  }
  return db;
}

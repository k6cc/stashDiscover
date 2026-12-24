/**
 * 发现页源站数据集的跨刷新缓存（`ssdDiscoverCache`，store `cache`）。
 *
 * 使用 `ssdDiscoverCache` 的 IndexedDB 库名 / store / 索引结构，记录键统一带
 * `ssd3:` 前缀，不与 `SSD:dp:` 键冲突；记录直接存结构化 value（IDB 原生结构化克隆），
 * 无需 JSON 字符串化或 gzip。
 *
 * SWR 语义：
 *   · 新鲜期（12h）内直接命中，不查源站；
 *   · 陈旧但未超过 7d：先返回缓存内容，调用方再后台刷新并回写；
 *   · 超过 7d 或坏数据：按未命中处理并物理删除。
 *   · 清理：启动时扫一遍 `sweep()`，写入路径每小时最多再扫一次，避免历史键长期堆积。
 */
import { type Db, openDb } from "./idb";

export const VIEW_CACHE_DB = "ssdDiscoverCache";
export const VIEW_CACHE_DB_VER = 1;
export const VIEW_CACHE_STORE = "cache";
export const VIEW_CACHE_FRESH_MS = 12 * 60 * 60 * 1000;
export const VIEW_CACHE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const VIEW_CACHE_SWEEP_MS = 60 * 60 * 1000;

export interface ViewCacheSpec {
  name: string;
  indexes: { name: string; keyPath: string }[];
}

export const VIEW_CACHE_SPECS: readonly ViewCacheSpec[] = [
  {
    name: VIEW_CACHE_STORE,
    indexes: [
      { name: "host", keyPath: "host" },
      { name: "at", keyPath: "at" },
    ],
  },
];

export interface ViewCacheHit<T> {
  value: T;
  fetchedAt: number;
  age: number;
  /** true = 仍在 12h 新鲜期内，不需要请求源站 */
  fresh: boolean;
}

export interface ViewCache {
  read<T>(key: string, now?: number): Promise<ViewCacheHit<T> | null>;
  write<T>(key: string, host: string, family: string, value: T): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** 扫描并物理删除超过 7d / 坏记录，返回删除条数 */
  sweep(at?: number): Promise<number>;
}

interface CacheRecord {
  key: string;
  host?: string;
  family?: string;
  at?: number;
  fetchedAt?: number;
  bytes?: number;
  value?: unknown;
}

function recordValue<T>(record: CacheRecord): T | null {
  if (!("value" in record)) return null;
  return record.value === undefined ? null : (record.value as T);
}

function unusableRecord(record: CacheRecord, at: number): boolean {
  if (recordValue<unknown>(record) === null) return true;
  const fetchedAt = Number(record.fetchedAt ?? record.at ?? 0);
  if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return true;
  const age = at - fetchedAt;
  return age < 0 || age > VIEW_CACHE_MAX_MS;
}

export function createViewCache(db: Db, now: () => number = Date.now): ViewCache {
  let lastSweepAt = now();
  const cache: ViewCache = {
    async read<T>(key: string, at?: number): Promise<ViewCacheHit<T> | null> {
      const record = (await db.get(VIEW_CACHE_STORE, key)) as CacheRecord | null;
      if (record === null || record === undefined) return null;
      const value = recordValue<T>(record);
      const fetchedAt = Number(record.fetchedAt ?? record.at ?? 0);
      if (value === null || !Number.isFinite(fetchedAt) || fetchedAt <= 0) {
        await db.delete(VIEW_CACHE_STORE, key);
        return null;
      }
      const age = (at ?? now()) - fetchedAt;
      if (age < 0 || age > VIEW_CACHE_MAX_MS) {
        await db.delete(VIEW_CACHE_STORE, key);
        return null;
      }
      return { value, fetchedAt, age, fresh: age <= VIEW_CACHE_FRESH_MS };
    },

    async write<T>(key: string, host: string, family: string, value: T): Promise<boolean> {
      const stamp = now();
      let bytes = 0;
      try {
        bytes = JSON.stringify(value)?.length ?? 0;
      } catch {
        bytes = 0;
      }
      const ok = await db.put(VIEW_CACHE_STORE, {
        key,
        host,
        family,
        at: stamp,
        fetchedAt: stamp,
        bytes,
        value,
      });
      if (ok && stamp - lastSweepAt >= VIEW_CACHE_SWEEP_MS) {
        lastSweepAt = stamp;
        void cache.sweep(stamp).catch(() => {});
      }
      return ok;
    },

    async delete(key: string): Promise<void> {
      await db.delete(VIEW_CACHE_STORE, key);
    },

    async sweep(at?: number): Promise<number> {
      const stamp = at ?? now();
      const rows = await db.getAll(VIEW_CACHE_STORE);
      let removed = 0;
      for (const row of rows) {
        const record = row as CacheRecord;
        if (typeof record.key !== "string" || record.key === "") continue;
        if (!unusableRecord(record, stamp)) continue;
        await db.delete(VIEW_CACHE_STORE, record.key);
        removed += 1;
      }
      return removed;
    },
  };
  return cache;
}

let shared: Promise<ViewCache | null> | null = null;

/** 真实运行用的默认缓存连接（隐私模式 / 无 IDB 时返回 null，调用方照常直连源站） */
export function getViewCache(): Promise<ViewCache | null> {
  if (shared === null) {
    shared = openDb(VIEW_CACHE_DB, VIEW_CACHE_DB_VER, VIEW_CACHE_SPECS).then((db) => {
      if (db === null) return null;
      const cache = createViewCache(db);
      void cache.sweep().catch(() => {});
      return cache;
    });
  }
  return shared;
}

/** 启动最早阶段定位缓存键所需的同步提示（存 localStorage，`SSD:` 前缀随初始化一起清） */
export interface ViewBootHint {
  host: string;
  endpoint: string;
  codeDedupe: boolean;
}

export const BOOT_HINT_KEY = "SSD:dp:viewHint.v1";

export function readBootHint(): ViewBootHint | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(BOOT_HINT_KEY);
    if (raw === null) return null;
    const value = JSON.parse(raw) as Partial<ViewBootHint> | null;
    if (value === null || typeof value !== "object" || typeof value.host !== "string") return null;
    if (value.host === "") return null;
    return {
      host: value.host,
      endpoint: typeof value.endpoint === "string" ? value.endpoint : "",
      codeDedupe: value.codeDedupe === true,
    };
  } catch {
    return null;
  }
}

export function writeBootHint(hint: ViewBootHint): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(BOOT_HINT_KEY, JSON.stringify(hint));
  } catch {
    // 隐私模式 / 配额满：下次启动最多回到异步读缓存路径
  }
}

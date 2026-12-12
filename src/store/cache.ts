/**
 * 页面缓存：这台设备为了首屏快，整份可丢，TTL 12h / 旧值最多 7d。
 *
 * 与镜像严格分开：镜像按窗口分块、是共享数据；这里只是「上一次渲染用的整份结构」。
 * 两个版本号分开：`CACHE_KEY_VER` 决定键还算不算数，`CACHE_FMT` 决定 payload 怎么还原。
 */
import { PAGE_CACHE_CAP_BYTES, evictOldest } from "./capacity";
import { type Db, type DbRecord, openDb } from "./idb";

export const CACHE_KEY_VER = 1;
export const CACHE_FMT = 1;
export const CACHE_FRESH_MS = 12 * 3600 * 1000;
export const CACHE_STALE_MS = 7 * 24 * 3600 * 1000;
export const DB_NAME = "ssdDiscoverCache";
export const DB_VER = 1;
export const ST_CACHE = "cache";
const LS_PREFIX = "SSD:cache:";

export interface CacheDeps {
  db: Db | null;
  storage?: Storage | null;
  now?: () => number;
  budgetBytes?: number;
}

export interface CacheHit<T> {
  value: T;
  at: number;
  /** 超过新鲜期但在 7 天旧值窗口内 */
  stale: boolean;
}

let sharedDb: Promise<Db | null> | null = null;

export function getSharedCacheDb(): Promise<Db | null> {
  if (!sharedDb) sharedDb = openDb(DB_NAME, DB_VER, [{ name: ST_CACHE }]);
  return sharedDb;
}

function storageOf(deps: CacheDeps): Storage | null {
  if (deps.storage !== undefined) return deps.storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

async function gzipText(text: string): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function" || typeof Blob !== "function") return null;
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

async function decode(record: DbRecord): Promise<unknown | null> {
  try {
    if (record.gz === true && record.payload instanceof Uint8Array) {
      const payload = record.payload;
      const part = payload.buffer.slice(
        payload.byteOffset,
        payload.byteOffset + payload.byteLength,
      ) as ArrayBuffer;
      const stream = new Blob([part]).stream().pipeThrough(new DecompressionStream("gzip"));
      return JSON.parse(await new Response(stream).text()) as unknown;
    }
    return JSON.parse(String(record.payload)) as unknown;
  } catch {
    return null;
  }
}

function decodeLocal(raw: string): { value: unknown; at: number; fmt: number } | null {
  try {
    const parsed = JSON.parse(raw) as { at?: number; fmt?: number; text?: string };
    if (typeof parsed.text !== "string") return null;
    return {
      value: JSON.parse(parsed.text) as unknown,
      at: Number(parsed.at ?? 0),
      fmt: Number(parsed.fmt ?? 0),
    };
  } catch {
    return null;
  }
}

export async function cacheGet<T>(deps: CacheDeps, key: string): Promise<CacheHit<T> | null> {
  const now = deps.now ?? (() => Date.now());
  const at = now();

  const record = deps.db ? await deps.db.get(ST_CACHE, key) : null;
  if (record) {
    const stamp = Number(record.at ?? 0);
    const age = at - stamp;
    if (age > CACHE_STALE_MS) {
      await deps.db?.delete(ST_CACHE, key);
      return null;
    }
    if (Number(record.fmt ?? 0) !== CACHE_FMT) return null;
    const value = await decode(record);
    if (value === null) return null;
    return { value: value as T, at: stamp, stale: age > CACHE_FRESH_MS };
  }

  // IDB 不可用（隐私模式）时的兜底：localStorage 里的同构记录
  const storage = storageOf(deps);
  const raw = storage?.getItem(LS_PREFIX + key) ?? null;
  if (!raw) return null;
  const local = decodeLocal(raw);
  if (!local || local.fmt !== CACHE_FMT) return null;
  const age = at - local.at;
  if (age > CACHE_STALE_MS) {
    storage?.removeItem(LS_PREFIX + key);
    return null;
  }
  return { value: local.value as T, at: local.at, stale: age > CACHE_FRESH_MS };
}

export async function cachePut<T>(deps: CacheDeps, key: string, value: T): Promise<boolean> {
  const now = deps.now ?? (() => Date.now());
  const text = JSON.stringify(value);
  const packed = await gzipText(text);
  const record: DbRecord = {
    key,
    at: now(),
    fmt: CACHE_FMT,
    bytes: packed ? packed.byteLength : text.length,
    gz: packed !== null,
    payload: packed ?? text,
  };

  let ok = false;
  if (deps.db) ok = await deps.db.put(ST_CACHE, record);
  if (!ok) {
    try {
      storageOf(deps)?.setItem(
        LS_PREFIX + key,
        JSON.stringify({ at: record.at, fmt: CACHE_FMT, text }),
      );
      ok = true;
    } catch {
      ok = false; // 配额满：缓存写不进不是失败，下一轮重新取
    }
  }
  await enforceBudget(deps);
  return ok;
}

export async function enforceBudget(
  deps: CacheDeps,
): Promise<{ evicted: number; remainingBytes: number }> {
  if (!deps.db) return { evicted: 0, remainingBytes: 0 };
  const rows = await deps.db.getAll(ST_CACHE);
  const records = rows.map((row) => ({
    key: String(row.key),
    bytes: Number(row.bytes ?? 0),
    at: Number(row.at ?? 0),
  }));
  return evictOldest(records, deps.budgetBytes ?? PAGE_CACHE_CAP_BYTES, async (key) => {
    await deps.db?.delete(ST_CACHE, key);
  });
}

export async function cacheClear(deps: CacheDeps): Promise<void> {
  await deps.db?.clear(ST_CACHE);
  const storage = storageOf(deps);
  if (!storage) return;
  const stale: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(LS_PREFIX)) stale.push(key);
  }
  for (const key of stale) storage.removeItem(key);
}

export async function cacheStats(deps: CacheDeps): Promise<{ entries: number; bytes: number }> {
  const rows = deps.db ? await deps.db.getAll(ST_CACHE) : [];
  return {
    entries: rows.length,
    bytes: rows.reduce((sum, row) => sum + Number(row.bytes ?? 0), 0),
  };
}

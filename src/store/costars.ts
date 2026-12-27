/**
 * 共演 96 位缓存的 IndexedDB 读写；与场景镜像共用 `ssdDiscoverSync` 的 meta store，
 * 用 `costars:<host>` 独立键，避免影响镜像自己的 host 命名空间。
 */
import { type CoStarCache, COSTAR_CACHE_FM, normalizeCoStarCache } from "../domain/costars";
import { getSharedDb, ST_META } from "./mirror";
import type { Db } from "./idb";

export function coStarCacheKey(host: string): string {
  return `costars:${host}`;
}

export async function readCoStarCache(host: string, db?: Db | null): Promise<CoStarCache | null> {
  const target = db === undefined ? await getSharedDb() : db;
  if (target === null) return null;
  const record = await target.get(ST_META, coStarCacheKey(host));
  if (record === null || record.fm !== COSTAR_CACHE_FM) return null;
  try {
    const raw: unknown = JSON.parse(String(record.payload ?? ""));
    const cache = normalizeCoStarCache(raw, host);
    return cache.ranks.length > 0 || cache.at > 0 ? cache : null;
  } catch {
    return null;
  }
}

export async function writeCoStarCache(
  host: string,
  cache: CoStarCache,
  db?: Db | null,
): Promise<boolean> {
  const target = db === undefined ? await getSharedDb() : db;
  if (target === null) return false;
  return target.put(ST_META, {
    key: coStarCacheKey(host),
    fm: COSTAR_CACHE_FM,
    host,
    at: cache.at,
    payload: JSON.stringify(cache),
  });
}

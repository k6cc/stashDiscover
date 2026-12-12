/**
 * 容量：镜像与页面缓存各自有上限，超了从最旧的记录开始删。
 *
 * 镜像上限从浏览器配额推（旧实现的实测口径）：拿不到配额时 96MB 兜底，
 * 拿到就用到配额的一半，最多 512MB。页面缓存是「这台设备为了首屏快」，固定 32MB。
 */

export const MIRROR_CAP_FLOOR_BYTES = 96 * 1024 * 1024;
export const MIRROR_CAP_SHARE = 0.5;
export const MIRROR_CAP_MAX_BYTES = 512 * 1024 * 1024;
export const PAGE_CACHE_CAP_BYTES = 32 * 1024 * 1024;
/** 淘汰到上限的这个比例（留一截余量，别每写一次就触发一次淘汰） */
export const EVICT_TO_RATIO = 0.85;

export function mirrorLimit(quota: number | null): number {
  if (!quota || quota <= 0) return MIRROR_CAP_FLOOR_BYTES;
  return Math.max(
    MIRROR_CAP_FLOOR_BYTES,
    Math.min(Math.floor(quota * MIRROR_CAP_SHARE), MIRROR_CAP_MAX_BYTES),
  );
}

/** 浏览器配额（拿不到就 null，调用方用兜底值） */
export async function estimateQuota(): Promise<number | null> {
  try {
    const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
    const estimate = await storage?.estimate?.();
    return typeof estimate?.quota === "number" && estimate.quota > 0 ? estimate.quota : null;
  } catch {
    return null;
  }
}

export interface ByteRecord {
  bytes: number;
  at: number;
  key: string;
}

/** 按 at 从旧到新淘汰，直到总量降到 limit * EVICT_TO_RATIO 以下；返回淘汰条数 */
export async function evictOldest(
  records: readonly ByteRecord[],
  limit: number,
  remove: (key: string) => Promise<void>,
): Promise<{ evicted: number; remainingBytes: number }> {
  let total = records.reduce((sum, row) => sum + (row.bytes || 0), 0);
  if (total <= limit) return { evicted: 0, remainingBytes: total };

  const sorted = [...records].sort((a, b) => (a.at || 0) - (b.at || 0));
  let evicted = 0;
  for (const row of sorted) {
    if (total <= limit * EVICT_TO_RATIO) break;
    total -= row.bytes || 0;
    await remove(row.key);
    evicted += 1;
  }
  return { evicted, remainingBytes: Math.max(0, total) };
}

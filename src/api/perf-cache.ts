/**
 * 演员详情缓存：10 分钟内同一个 `endpoint|stashId` 只查一次。
 *
 * 原版口径（stashDiscover.js BOX_PERF_DETAIL_*）：详情一次查询同时供弹窗补全与
 * 「加入库」预览使用；失败与空结果都不缓存；并发的第二次调用共用同一条在途请求；
 * 最多留 64 条，超出淘汰最旧的一条，避免反复浏览把内存撑起来。
 */
export interface PerfDetailCacheOptions {
  ttlMs?: number;
  max?: number;
  now?: () => number;
}

export const PERF_DETAIL_TTL_MS = 10 * 60 * 1000;
export const PERF_DETAIL_MAX = 64;

export function createPerfDetailCache<T>(
  load: (key: string) => Promise<T | null>,
  options: PerfDetailCacheOptions = {},
): (key: string) => Promise<T | null> {
  const ttl = options.ttlMs ?? PERF_DETAIL_TTL_MS;
  const max = options.max ?? PERF_DETAIL_MAX;
  const now = options.now ?? Date.now;
  const cached = new Map<string, { at: number; value: T }>();
  const inflight = new Map<string, Promise<T | null>>();

  function trim(): void {
    while (cached.size > max) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [key, entry] of cached) {
        if (entry.at < oldestAt) {
          oldestAt = entry.at;
          oldestKey = key;
        }
      }
      if (oldestKey === null) return;
      cached.delete(oldestKey);
    }
  }

  return (key: string): Promise<T | null> => {
    const hit = cached.get(key);
    if (hit !== undefined && now() - hit.at < ttl) return Promise.resolve(hit.value);
    const pending = inflight.get(key);
    if (pending !== undefined) return pending;
    const task = load(key)
      .then((value) => {
        // 失败（reject）与空结果都不落缓存：下次还问
        if (value !== null) {
          cached.set(key, { at: now(), value });
          trim();
        }
        return value;
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, task);
    return task;
  };
}

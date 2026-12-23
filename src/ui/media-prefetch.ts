/**
 * 缓存刷新动作里的媒体清理 + 预取调度（前端驱动，跑完即停；页面关闭即停）。
 *
 * 每次主刷新 / 页面驱动的后台更新完成后调用 `runMediaCacheRefreshAction`：
 * 1. 调 media_prefetch_prepare：服务端先清理（持久缓存关闭时清短时预告缓存），
 *    12h 内沿用同一份冻结名单，过期或签名变化才重建；
 * 2. 按设置间隔逐条 mediaProbe + media_prefetch_mark；
 * 3. 名单跑完即停；暂停后可通过 `resumeMediaPrefetch` 续跑。
 */
import {
  mediaCacheStatus,
  mediaConfigGet,
  mediaPrefetchGet,
  mediaPrefetchMark,
  mediaPrefetchPrepare,
  mediaProbe,
  type MediaStats,
  type PrefetchSnapshot,
} from "../api/media";
import { readSettings } from "../api/settings";
import type { MediaConfig } from "../domain/media";
import { buildPrefetchList, prefetchSignature } from "../domain/media";
import type { SceneItem } from "../domain/scene";

let paused = false;
let generation = 0;
let activeDrive = 0;
const listeners = new Set<(stats: MediaStats | null) => void>();
let lastStats: MediaStats | null = null;

function notify(stats: MediaStats | null): void {
  if (stats !== null) lastStats = stats;
  for (const listener of listeners) {
    try {
      listener(lastStats);
    } catch {
      // 状态弹窗重绘失败不影响预取
    }
  }
}

export function subscribeMediaStatus(listener: (stats: MediaStats | null) => void): () => void {
  listeners.add(listener);
  if (lastStats !== null) listener(lastStats);
  return () => {
    listeners.delete(listener);
  };
}

export function mediaPrefetchPaused(): boolean {
  return paused;
}

export function pauseMediaPrefetch(): void {
  paused = true;
  generation += 1;
}

export function resumeMediaPrefetch(): void {
  paused = false;
  const mine = ++generation;
  if (activeDrive === mine) return;
  void (async () => {
    try {
      const { prefetch, stats } = await mediaPrefetchGet();
      notify(stats);
      if (mine !== generation || prefetch === null) return;
      const config = (await mediaConfigGet()).config;
      const settings = await readSettings().catch(() => null);
      await drive(prefetch, config, settings, mine);
    } catch {
      // 恢复失败时可由下一次刷新动作重建
    }
  })();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function drive(
  snapshot: PrefetchSnapshot,
  config: MediaConfig,
  settings: { sceneTrailerEnabled: boolean; sceneShotsEnabled: boolean } | null,
  mine: number,
): Promise<void> {
  if (activeDrive === mine) return;
  activeDrive = mine;
  try {
    const enableTrailer = settings?.sceneTrailerEnabled !== false;
    const enableShots = settings?.sceneShotsEnabled !== false;
    const pending = snapshot.items.filter((item) => item.status === "");
    for (const item of pending) {
      if (mine !== generation || paused) return;
      if (!enableTrailer && !enableShots) {
        const result = await mediaPrefetchMark(item.key, "skip");
        notify(result.stats ?? null);
        continue;
      }
      let status: "ok" | "none" | "error" | "skip" = "none";
      try {
        const probe = await mediaProbe({
          source: item.source,
          scene_id: item.scene_id,
          links: item.links,
          enable_trailer: enableTrailer,
          enable_shots: enableShots,
          persist: true,
        });
        const trailerOk = enableTrailer && probe.trailerStatus === "ok";
        const shotsOk = enableShots && probe.shotsStatus === "ok";
        const hadError =
          (enableTrailer && probe.trailerStatus === "error") ||
          (enableShots && probe.shotsStatus === "error");
        status = trailerOk || shotsOk ? "ok" : hadError ? "error" : "none";
      } catch {
        status = "error";
      }
      if (mine !== generation) return;
      const marked = await mediaPrefetchMark(item.key, status);
      notify(marked.stats ?? null);
      if (mine !== generation || paused) return;
      await wait(Math.max(1, config.prefetchIntervalSec) * 1000);
    }
  } finally {
    if (activeDrive === mine) activeDrive = 0;
    if (mine === generation && !paused) {
      try {
        const stats = await mediaCacheStatus();
        notify(stats);
      } catch {
        // 忽略收尾状态失败
      }
    }
  }
}

export async function runMediaCacheRefreshAction(input: {
  overview: readonly SceneItem[];
  followAll: readonly SceneItem[];
  followUnread: readonly SceneItem[];
}): Promise<void> {
  const mine = ++generation;
  let config: MediaConfig;
  try {
    config = (await mediaConfigGet()).config;
  } catch {
    return;
  }
  const follow = config.followScope === "unread" ? input.followUnread : input.followAll;
  const items =
    config.persistent && config.prefetchEnabled
      ? buildPrefetchList({ overview: input.overview, follow, config })
      : [];
  let prepared: {
    status: string;
    prefetch: PrefetchSnapshot | null;
    stats: MediaStats;
  };
  try {
    prepared = await mediaPrefetchPrepare({
      items,
      signature: prefetchSignature(config, items),
    });
  } catch {
    return;
  }
  notify(prepared.stats ?? null);
  if (mine !== generation || paused) return;
  if (prepared.prefetch === null) return;
  const settings = await readSettings().catch(() => null);
  if (mine !== generation || paused) return;
  await drive(prepared.prefetch, config, settings, mine);
  if (mine === generation && !paused) {
    try {
      notify(await mediaCacheStatus());
    } catch {
      // ignore
    }
  }
}

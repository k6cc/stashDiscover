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
  mediaTrailerEnsure,
  startTrailerTask,
  type MediaStats,
  type PrefetchSnapshot,
  type PrefetchItemState,
} from "../api/media";
import { readSettings } from "../api/settings";
import type { Settings } from "../core/settings";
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

/** 清空全部缓存后取消正在跑的预取驱动（不把 paused 留在 true），下次刷新重建名单。 */
export function resetMediaPrefetch(): void {
  paused = false;
  generation += 1;
  activeDrive = 0;
}

/** 预取开启「下载文件」时：确保预告片完成下载（必要时发起 Stash 任务并逐条等待结果）。 */
async function ensurePrefetchTrailer(
  item: PrefetchItemState,
  trailerUrl: string,
  proxy: string,
  mine: number,
): Promise<{ ok: boolean; cancelled?: boolean }> {
  let taskStarted = false;
  let waitingTask = 0;
  for (let round = 0; round < 600; round += 1) {
    if (mine !== generation || paused) return { ok: false, cancelled: true };
    let ensured: Awaited<ReturnType<typeof mediaTrailerEnsure>>;
    try {
      ensured = await mediaTrailerEnsure({
        source: item.source,
        scene_id: item.scene_id,
        trailer_url: trailerUrl,
        persist: true,
      });
    } catch {
      return { ok: false };
    }
    if (ensured.status === "ok" && ensured.url !== "") return { ok: true };
    if (ensured.status === "error") return { ok: false };
    if (ensured.status === "ready") {
      if (!taskStarted) {
        taskStarted = true;
        waitingTask = 0;
        try {
          await startTrailerTask({
            source: item.source,
            scene_id: item.scene_id,
            trailer_url: trailerUrl,
            persist: true,
            proxy,
          });
        } catch {
          taskStarted = false;
          return { ok: false };
        }
      } else {
        waitingTask += 1;
        if (waitingTask >= 10) return { ok: false };
      }
    } else if (ensured.status === "downloading") {
      waitingTask = 0;
    }
    await wait(1000);
  }
  return { ok: false };
}

async function drive(
  snapshot: PrefetchSnapshot,
  config: MediaConfig,
  settings: Settings | null,
  mine: number,
): Promise<void> {
  if (activeDrive === mine) return;
  activeDrive = mine;
  try {
    const enableTrailer = settings?.sceneTrailerEnabled !== false;
    const enableShots = settings?.sceneShotsEnabled !== false;
    const trailerProxy = (settings?.trailerProxy ?? "").trim();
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
          prefetch: true,
          proxy: enableTrailer ? trailerProxy : "",
        });
        const trailerOk = enableTrailer && probe.trailerStatus === "ok";
        const shotsOk = enableShots && probe.shotsStatus === "ok";
        let hadError =
          (enableTrailer && probe.trailerStatus === "error") ||
          (enableShots && probe.shotsStatus === "error");
        if (config.prefetchDownload && trailerOk && probe.trailerUrl !== "") {
          const downloaded = await ensurePrefetchTrailer(
            item,
            probe.trailerUrl,
            trailerProxy,
            mine,
          );
          if (downloaded.cancelled) return;
          if (!downloaded.ok) hadError = true;
        }
        status = hadError ? "error" : trailerOk || shotsOk ? "ok" : "none";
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

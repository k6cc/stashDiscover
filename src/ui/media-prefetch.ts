/**
 * 缓存刷新动作里的媒体预取调度（服务端短命 worker）。
 *
 * 每次主刷新 / 页面驱动的后台更新完成后调用 `runMediaCacheRefreshAction`：
 * 1. 调 media_prefetch_prepare：服务端先清理（持久缓存关闭时清短时预告缓存），
 *    12h 内沿用同一份冻结名单，过期或签名变化才重建并复用仍有效的探测/文件缓存；
 * 2. 服务端按需拉起一个短命 worker 逐条探测 / 标记 /（开启下载时）下载预告片，
 *    跑完名单、遇到暂停或名单失效即退出；浏览器不再驱动逐条 op，只负责触发展示；
 * 3. 暂停标记存服务端 state，暂停后可通过 `resumeMediaPrefetch` 续跑。
 */
import {
  mediaConfigGet,
  mediaFeatureOff,
  mediaPrefetchEnsure,
  mediaPrefetchPause,
  mediaPrefetchPrepare,
  mediaPrefetchResume,
  type MediaStats,
  type PrefetchSnapshot,
} from "../api/media";
import { readSettings } from "../api/settings";
import type { SceneItem } from "../domain/scene";
import { buildPrefetchList, prefetchSignature } from "../domain/media";

const listeners = new Set<(stats: MediaStats | null) => void>();
let lastStats: MediaStats | null = null;

export interface MediaPrefetchSources {
  latest: SceneItem[];
  trending: SceneItem[];
  preview: SceneItem[];
  studiosAll: SceneItem[];
  studiosUnread: SceneItem[];
  studiosList: SceneItem[];
  followAll: SceneItem[];
  followUnread: SceneItem[];
}

export type MediaRefreshOutcome =
  | { kind: "unchanged" }
  | { kind: "rebuilt"; pending: number }
  | { kind: "off" }
  | { kind: "failed" };

let sourcesProvider: (() => Promise<MediaPrefetchSources> | MediaPrefetchSources) | null = null;

/** 由发现页壳注册：重写名单时按当前设置重新收集总览/关注来源 */
export function setMediaPrefetchSourcesProvider(
  provider: () => Promise<MediaPrefetchSources> | MediaPrefetchSources,
): void {
  sourcesProvider = provider;
}

/** 「重写名单」：按当前来源与预取设置重新 prepare；签名相同且已跑完则不会重复查询 */
export async function rewriteMediaPrefetch(): Promise<MediaRefreshOutcome> {
  if (sourcesProvider === null) return { kind: "failed" };
  try {
    const input = await sourcesProvider();
    return await runMediaCacheRefreshAction(input);
  } catch {
    return { kind: "failed" };
  }
}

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

/** 暂停服务端预取 worker：写服务端暂停标记，当前条目结束后 worker 退出。 */
export async function pauseMediaPrefetch(): Promise<void> {
  const result = await mediaPrefetchPause();
  notify(result.stats ?? null);
}

/** 继续服务端预取：清暂停标记并按需拉起短命 worker。 */
export async function resumeMediaPrefetch(): Promise<void> {
  const settings = await readSettings().catch(() => null);
  if (settings === null) return;
  const enableTrailer = settings.sceneTrailerEnabled === true;
  const enableShots = settings.sceneShotsEnabled === true;
  if (!enableTrailer && !enableShots) {
    const result = await mediaFeatureOff();
    notify(result.stats ?? null);
    return;
  }
  const result = await mediaPrefetchResume({
    enable_trailer: enableTrailer,
    enable_shots: enableShots,
    trailer_proxy: (settings.trailerProxy ?? "").trim(),
  });
  notify(result.stats ?? null);
}

/** 页面启动 / 弹窗打开时恢复：名单仍待处理且未暂停时，确保服务端 worker 在跑。 */
export async function ensureMediaPrefetchWorker(): Promise<void> {
  const settings = await readSettings().catch(() => null);
  if (settings === null) return;
  const enableTrailer = settings.sceneTrailerEnabled === true;
  const enableShots = settings.sceneShotsEnabled === true;
  try {
    if (!enableTrailer && !enableShots) {
      const off = await mediaFeatureOff();
      notify(off.stats ?? null);
      return;
    }
    const result = await mediaPrefetchEnsure();
    notify(result.stats ?? null);
  } catch {
    // 启动恢复失败不阻塞页面；下一次刷新 / 继续预取会再拉起
  }
}

export async function runMediaCacheRefreshAction(
  input: MediaPrefetchSources,
): Promise<MediaRefreshOutcome> {
  let config: Awaited<ReturnType<typeof mediaConfigGet>>["config"];
  try {
    config = (await mediaConfigGet()).config;
  } catch {
    return { kind: "failed" };
  }
  const settings = await readSettings().catch(() => null);
  if (settings === null) return { kind: "failed" };
  const follow = config.followScope === "unread" ? input.followUnread : input.followAll;
  const studios =
    config.studioScope === "list"
      ? input.studiosList
      : config.studioScope === "all"
        ? input.studiosAll
        : input.studiosUnread;
  const items =
    config.persistent && config.prefetchEnabled
      ? buildPrefetchList({
          latest: input.latest,
          trending: input.trending,
          preview: input.preview,
          studios,
          follow,
          config,
        })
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
      enable_trailer: settings.sceneTrailerEnabled === true,
      enable_shots: settings.sceneShotsEnabled === true,
      trailer_proxy: (settings.trailerProxy ?? "").trim(),
    });
  } catch {
    return { kind: "failed" };
  }
  notify(prepared.stats ?? null);
  if (prepared.prefetch === null) return { kind: "off" };
  return prepared.status === "resumed"
    ? { kind: "unchanged" }
    : {
        kind: "rebuilt",
        pending: prepared.prefetch.items.filter((item) => item.status === "").length,
      };
}

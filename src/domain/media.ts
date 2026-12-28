/**
 * 媒体（预告片 / 剧照）与预取的纯逻辑：配置归一化、容量格式化、名单去重。
 * 不碰 DOM / localStorage / fetch。
 */
import type { SceneItem } from "./scene";

export type StudioScope = "all" | "unread" | "list";

export interface MediaConfig {
  persistent: boolean;
  shortLimitMb: number;
  persistentLimitMb: number;
  cacheTtlDays: number;
  prefetchEnabled: boolean;
  prefetchDownload: boolean;
  prefetchSourceLatest: boolean;
  prefetchSourceTrending: boolean;
  prefetchSourcePreview: boolean;
  prefetchSourceStudios: boolean;
  prefetchSourceFollow: boolean;
  prefetchLimitLatest: number;
  prefetchLimitTrending: number;
  prefetchLimitPreview: number;
  prefetchLimitStudios: number;
  prefetchLimitFollow: number;
  followScope: "all" | "unread";
  studioScope: StudioScope;
  prefetchIntervalSec: number;
}

export const DEFAULT_MEDIA_CONFIG: MediaConfig = {
  persistent: false,
  shortLimitMb: 512,
  persistentLimitMb: 4096,
  cacheTtlDays: 30,
  prefetchEnabled: false,
  prefetchDownload: false,
  prefetchSourceLatest: true,
  prefetchSourceTrending: true,
  prefetchSourcePreview: true,
  prefetchSourceStudios: true,
  prefetchSourceFollow: true,
  prefetchLimitLatest: 24,
  prefetchLimitTrending: 24,
  prefetchLimitPreview: 24,
  prefetchLimitStudios: 24,
  prefetchLimitFollow: 24,
  followScope: "unread",
  studioScope: "unread",
  prefetchIntervalSec: 5,
};

export const CACHE_TTL_DAY_PRESETS = [7, 15, 30, 60, 90] as const;

function clampInt(value: unknown, fallback: number, low: number, high: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(low, Math.min(high, Math.trunc(num)));
}

export function normalizeMediaConfig(raw: unknown): MediaConfig {
  const map = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const legacyOverview = map.prefetchSourceOverview !== false;
  const legacyLimit = clampInt(map.prefetchLimit, 24, 1, 200);
  const sourceFlag = (key: string): boolean =>
    map[key] === undefined ? legacyOverview : map[key] !== false;
  const sourceLimit = (key: string): number => clampInt(map[key], legacyLimit, 1, 200);
  return {
    persistent: map.persistent === true,
    shortLimitMb: clampInt(map.shortLimitMb, DEFAULT_MEDIA_CONFIG.shortLimitMb, 64, 8192),
    persistentLimitMb: clampInt(
      map.persistentLimitMb,
      DEFAULT_MEDIA_CONFIG.persistentLimitMb,
      64,
      65536,
    ),
    cacheTtlDays: clampInt(map.cacheTtlDays, DEFAULT_MEDIA_CONFIG.cacheTtlDays, 1, 365),
    prefetchEnabled: map.prefetchEnabled === true,
    prefetchDownload: map.prefetchDownload === true,
    prefetchSourceLatest: sourceFlag("prefetchSourceLatest"),
    prefetchSourceTrending: sourceFlag("prefetchSourceTrending"),
    prefetchSourcePreview: sourceFlag("prefetchSourcePreview"),
    prefetchSourceStudios: sourceFlag("prefetchSourceStudios"),
    prefetchSourceFollow: map.prefetchSourceFollow !== false,
    prefetchLimitLatest: sourceLimit("prefetchLimitLatest"),
    prefetchLimitTrending: sourceLimit("prefetchLimitTrending"),
    prefetchLimitPreview: sourceLimit("prefetchLimitPreview"),
    prefetchLimitStudios: sourceLimit("prefetchLimitStudios"),
    prefetchLimitFollow: sourceLimit("prefetchLimitFollow"),
    followScope: map.followScope === "all" ? "all" : "unread",
    studioScope:
      map.studioScope === "all" || map.studioScope === "list" ? map.studioScope : "unread",
    prefetchIntervalSec: clampInt(
      map.prefetchIntervalSec,
      DEFAULT_MEDIA_CONFIG.prefetchIntervalSec,
      1,
      60,
    ),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface PrefetchItem {
  source: string;
  scene_id: string;
  links: string[];
  title: string;
}

export interface PrefetchScene {
  host: string;
  id: string;
  title: string;
  urls: readonly { url: string }[];
}

export function sceneToPrefetchItem(scene: PrefetchScene): PrefetchItem {
  return {
    source: scene.host,
    scene_id: scene.id,
    links: scene.urls.map((entry) => entry.url).filter((url) => url !== ""),
    title: scene.title || scene.id,
  };
}

export function buildPrefetchList(input: {
  latest: readonly SceneItem[];
  trending: readonly SceneItem[];
  preview: readonly SceneItem[];
  studios: readonly SceneItem[];
  follow: readonly SceneItem[];
  config: MediaConfig;
}): PrefetchItem[] {
  const config = input.config;
  const seen = new Set<string>();
  const out: PrefetchItem[] = [];
  const pushSource = (scenes: readonly SceneItem[], limit: number): void => {
    let added = 0;
    for (const scene of scenes) {
      if (added >= limit) break;
      const key = `${scene.host}|${scene.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(sceneToPrefetchItem(scene));
      added += 1;
    }
  };
  if (config.prefetchSourceLatest) pushSource(input.latest, config.prefetchLimitLatest);
  if (config.prefetchSourceTrending) pushSource(input.trending, config.prefetchLimitTrending);
  if (config.prefetchSourcePreview) pushSource(input.preview, config.prefetchLimitPreview);
  if (config.prefetchSourceStudios) pushSource(input.studios, config.prefetchLimitStudios);
  if (config.prefetchSourceFollow) pushSource(input.follow, config.prefetchLimitFollow);
  return out;
}

/** 名单签名：配置 + 场景键顺序；配置或名单变了，服务端下次刷新重建快照。 */
export function prefetchSignature(config: MediaConfig, items: readonly PrefetchItem[]): string {
  const keys = items.map((item) => `${item.source}|${item.scene_id}`).join(",");
  const cfg = [
    config.prefetchSourceLatest ? 1 : 0,
    config.prefetchSourceTrending ? 1 : 0,
    config.prefetchSourcePreview ? 1 : 0,
    config.prefetchSourceStudios ? 1 : 0,
    config.prefetchSourceFollow ? 1 : 0,
    config.prefetchLimitLatest,
    config.prefetchLimitTrending,
    config.prefetchLimitPreview,
    config.prefetchLimitStudios,
    config.prefetchLimitFollow,
    config.followScope,
    config.studioScope,
    config.prefetchDownload ? 1 : 0,
  ].join(":");
  let hash = 2166136261;
  const text = `${cfg};${keys}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return `${cfg}:${hash.toString(16)}`;
}

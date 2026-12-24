/**
 * 媒体（预告片 / 剧照）与预取的纯逻辑：配置归一化、容量格式化、名单去重。
 * 不碰 DOM / localStorage / fetch。
 */
import type { SceneItem } from "./scene";

export interface MediaConfig {
  persistent: boolean;
  shortLimitMb: number;
  persistentLimitMb: number;
  cacheTtlDays: number;
  prefetchEnabled: boolean;
  prefetchDownload: boolean;
  prefetchSourceOverview: boolean;
  prefetchSourceFollow: boolean;
  followScope: "all" | "unread";
  prefetchLimit: number;
  prefetchIntervalSec: number;
}

export const DEFAULT_MEDIA_CONFIG: MediaConfig = {
  persistent: false,
  shortLimitMb: 512,
  persistentLimitMb: 4096,
  cacheTtlDays: 30,
  prefetchEnabled: false,
  prefetchDownload: false,
  prefetchSourceOverview: true,
  prefetchSourceFollow: true,
  followScope: "unread",
  prefetchLimit: 24,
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
    prefetchSourceOverview: map.prefetchSourceOverview !== false,
    prefetchSourceFollow: map.prefetchSourceFollow !== false,
    followScope: map.followScope === "all" ? "all" : "unread",
    prefetchLimit: clampInt(map.prefetchLimit, DEFAULT_MEDIA_CONFIG.prefetchLimit, 1, 200),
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
  overview: readonly SceneItem[];
  follow: readonly SceneItem[];
  config: MediaConfig;
}): PrefetchItem[] {
  const config = input.config;
  const seen = new Set<string>();
  const out: PrefetchItem[] = [];
  const pushSource = (scenes: readonly SceneItem[]): void => {
    let added = 0;
    for (const scene of scenes) {
      if (added >= config.prefetchLimit) break;
      const key = `${scene.host}|${scene.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(sceneToPrefetchItem(scene));
      added += 1;
    }
  };
  if (config.prefetchSourceOverview) pushSource(input.overview);
  if (config.prefetchSourceFollow) pushSource(input.follow);
  return out;
}

/** 名单签名：配置 + 场景键顺序；配置或名单变了，服务端下次刷新重建快照。 */
export function prefetchSignature(config: MediaConfig, items: readonly PrefetchItem[]): string {
  const keys = items.map((item) => `${item.source}|${item.scene_id}`).join(",");
  const cfg = [
    config.prefetchSourceOverview ? 1 : 0,
    config.prefetchSourceFollow ? 1 : 0,
    config.followScope,
    config.prefetchDownload ? 1 : 0,
    config.prefetchLimit,
  ].join(":");
  let hash = 2166136261;
  const text = `${cfg};${keys}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return `${cfg}:${hash.toString(16)}`;
}

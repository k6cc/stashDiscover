/**
 * 媒体 op 客户端：探测 / 预告片确保与下载 task / 缓存状态 / 预取名单。
 */
import type { MediaConfig, PrefetchItem } from "../domain/media";
import { runPluginOp } from "./plugin-op";
import { gql } from "./stash";

export const MEDIA_PLUGIN_ID = "stashDiscover";

export interface MediaProbeResult {
  key: string;
  trailerUrl: string;
  trailerStatus: string;
  shots: string[];
  /** 与 shots 对齐：该张是否命中服务端本地缓存文件 */
  shotsLocal?: boolean[];
  /** 与 shots 对齐：该张是否仍在后台逐张下载中 */
  shotsPending?: boolean[];
  shotsStatus: string;
  checkedAt: number;
  cached: boolean;
  sourceRule: string;
}

export interface TrailerEnsureResult {
  status: "none" | "ok" | "downloading" | "ready" | "error" | string;
  url: string;
  bytes: number;
  totalBytes: number;
  detail?: string;
}

export interface MediaStats {
  mode: "short" | "persistent";
  config: MediaConfig;
  trailerCount: number;
  trailerBytes: number;
  shotCount: number;
  shotBytes: number;
  totalBytes: number;
  limitBytes: number;
  entryCount: number;
  trailerOkEntries: number;
  shotsOkEntries: number;
  prefetch: {
    createdAt: number;
    expiresAt: number;
    total: number;
    done: number;
    counts: { ok: number; none: number; error: number; skip: number };
    current: string;
    paused: boolean;
  } | null;
}

export interface PrefetchItemState extends PrefetchItem {
  key: string;
  status: string;
}

export interface PrefetchSnapshot {
  createdAt: number;
  expiresAt: number;
  signature: string;
  items: PrefetchItemState[];
  /** 已处理条目的标记顺序（旧到新）；旧版后端可能缺省 */
  markedOrder?: string[];
  paused?: boolean;
}

export async function mediaProbe(
  args: {
    source: string;
    scene_id: string;
    links: string[];
    enable_trailer: boolean;
    enable_shots: boolean;
    persist: boolean;
    /** 预取驱动的探测：是否强制本地化剧照由服务端按 prefetchDownload 配置决定 */
    prefetch?: boolean;
    /** 场景详情后台剧照轮询：失败 / 已结束任务不触发重新探测 */
    poll?: boolean;
    force?: boolean;
    /** 预告片代理（HTTP/HTTPS）；空串直连 */
    proxy?: string;
  },
  options: { signal?: AbortSignal } = {},
): Promise<MediaProbeResult> {
  return runPluginOp<MediaProbeResult>({ mode: "media_probe", ...args }, options);
}

export async function mediaTrailerEnsure(
  args: {
    source: string;
    scene_id: string;
    trailer_url: string;
    persist: boolean;
    force?: boolean;
  },
  options: { signal?: AbortSignal } = {},
): Promise<TrailerEnsureResult> {
  return runPluginOp<TrailerEnsureResult>({ mode: "media_trailer_ensure", ...args }, options);
}

export async function mediaCacheStatus(): Promise<MediaStats> {
  return runPluginOp<MediaStats>({ mode: "media_cache_status" });
}

export async function mediaConfigGet(): Promise<{ config: MediaConfig }> {
  return runPluginOp<{ config: MediaConfig }>({ mode: "media_config_get" });
}

export async function mediaConfigSet(
  patch: Partial<MediaConfig>,
): Promise<{ config: MediaConfig }> {
  return runPluginOp<{ config: MediaConfig }>({ mode: "media_config_set", config: patch });
}

export async function mediaCacheClear(): Promise<MediaStats & { removed: number }> {
  return runPluginOp<MediaStats & { removed: number }>({ mode: "media_cache_clear" });
}

export async function mediaFeatureOff(): Promise<{
  ok: boolean;
  cleared: boolean;
  stats: MediaStats;
}> {
  return runPluginOp<{ ok: boolean; cleared: boolean; stats: MediaStats }>({
    mode: "media_feature_off",
  });
}

export async function mediaPrefetchPrepare(args: {
  items: PrefetchItem[];
  signature: string;
  enable_trailer?: boolean;
  enable_shots?: boolean;
  trailer_proxy?: string;
}): Promise<{ status: string; prefetch: PrefetchSnapshot | null; stats: MediaStats }> {
  return runPluginOp<{ status: string; prefetch: PrefetchSnapshot | null; stats: MediaStats }>({
    mode: "media_prefetch_prepare",
    ...args,
  });
}

export interface PrefetchActionResponse {
  ok?: boolean;
  paused?: boolean;
  started?: boolean;
  alive?: boolean;
  prefetch: PrefetchSnapshot | null;
  stats: MediaStats;
}

export async function mediaPrefetchGet(): Promise<{
  prefetch: PrefetchSnapshot | null;
  stats: MediaStats;
}> {
  return runPluginOp<{ prefetch: PrefetchSnapshot | null; stats: MediaStats }>({
    mode: "media_prefetch_get",
  });
}

export async function mediaPrefetchPause(): Promise<PrefetchActionResponse> {
  return runPluginOp<PrefetchActionResponse>({ mode: "media_prefetch_pause" });
}

export async function mediaPrefetchResume(args: {
  enable_trailer?: boolean;
  enable_shots?: boolean;
  trailer_proxy?: string;
}): Promise<PrefetchActionResponse> {
  return runPluginOp<PrefetchActionResponse>({ mode: "media_prefetch_resume", ...args });
}

export async function mediaPrefetchEnsure(): Promise<PrefetchActionResponse> {
  return runPluginOp<PrefetchActionResponse>({ mode: "media_prefetch_ensure" });
}

/** 触发 Stash 插件后台任务（与 Lite 相同：runPluginTask mutation）。 */
export async function runPluginTask(
  task: string,
  args: Record<string, unknown> = {},
  options: { signal?: AbortSignal } = {},
): Promise<string | null> {
  const data = await gql<{ runPluginTask?: string | null }>(
    "mutation($id:ID!,$t:String,$m:Map){runPluginTask(plugin_id:$id,task_name:$t,args_map:$m)}",
    { id: MEDIA_PLUGIN_ID, t: task, m: args },
    options,
  );
  const job = data.runPluginTask;
  return typeof job === "string" ? job : null;
}

export async function startTrailerTask(
  args: {
    source: string;
    scene_id: string;
    trailer_url: string;
    persist: boolean;
    force?: boolean;
    /** 预告片代理（HTTP/HTTPS）；空串直连 */
    proxy?: string;
  },
  options: { signal?: AbortSignal } = {},
): Promise<string | null> {
  return runPluginTask("Media: Trailer", args, options);
}

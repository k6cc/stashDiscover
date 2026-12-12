/**
 * 找资源 / 推送的客户端：所有请求都走插件后端（`runPluginOperation`），
 * 浏览器不直连 Jackett / 下载器 / Whisparr —— CORS、CSP 与混合内容都不会撞。
 */
import { runPluginOp } from "./plugin-op";

export interface SearchResult {
  title: string;
  magnet: string;
  link: string;
  size: number;
  size_human: string;
  seeders: number;
  leechers: number;
  pub_date: string;
  indexer: string;
}

export interface SearchResponse {
  query: string;
  count: number;
  shown: number;
  truncated: boolean;
  results: SearchResult[];
}

export interface SearchArgs {
  query: string;
  jackettUrl: string;
  jackettApiKey: string;
  jackettTimeout: string;
}

function fail(result: { ok?: boolean; error?: string | null }): never {
  throw new Error(result.error ?? "插件后端没有返回结果");
}

export async function searchResources(args: SearchArgs): Promise<SearchResponse> {
  const result = await runPluginOp<SearchResponse & { ok?: boolean; error?: string | null }>({
    mode: "search",
    ...args,
  });
  if (result.ok === false || (result.error ?? null) !== null) fail(result);
  return result;
}

export interface PushArgs {
  downloaderType: string;
  downloaderUrl: string;
  downloaderUsername: string;
  downloaderPassword: string;
  downloaderCategory: string;
  magnet: string;
  link: string;
}

export interface PushResponse {
  ok: boolean;
  duplicate?: boolean;
  message: string;
}

export async function pushDownload(args: PushArgs): Promise<PushResponse> {
  const result = await runPluginOp<PushResponse & { error?: string | null }>({
    mode: "push_download",
    ...args,
  });
  if (result.ok !== true) fail(result);
  return result;
}

export interface PushTestArgs {
  target: "qbittorrent" | "motrix" | "whisparr";
  downloaderUrl?: string;
  downloaderUsername?: string;
  downloaderPassword?: string;
  downloaderCategory?: string;
  whisparrUrl?: string;
  whisparrApiKey?: string;
}

export async function pushTest(args: PushTestArgs): Promise<Record<string, unknown>> {
  const result = await runPluginOp<
    Record<string, unknown> & { ok?: boolean; error?: string | null }
  >({ mode: "push_test", ...args });
  if (result.ok !== true) fail(result);
  return result;
}

export interface WhisparrProfile {
  id: number;
  name: string;
}

export interface WhisparrProfilesResponse {
  configured: boolean;
  ok?: boolean;
  profiles: WhisparrProfile[];
  error?: string;
}

export async function whisparrProfiles(
  whisparrUrl: string,
  whisparrApiKey: string,
): Promise<WhisparrProfilesResponse> {
  return runPluginOp<WhisparrProfilesResponse>({
    mode: "whisparr_profiles",
    whisparrUrl,
    whisparrApiKey,
  });
}

export interface WhisparrStatusResponse {
  configured: boolean;
  ok?: boolean;
  exists?: boolean;
  has_file?: boolean;
  message?: string;
}

export async function whisparrStatus(
  whisparrUrl: string,
  whisparrApiKey: string,
  stashId: string,
): Promise<WhisparrStatusResponse> {
  return runPluginOp<WhisparrStatusResponse>({
    mode: "whisparr_status",
    whisparrUrl,
    whisparrApiKey,
    stashId,
  });
}

export interface WhisparrPushResponse {
  ok: boolean;
  exists?: boolean;
  fallback?: boolean;
  message: string;
  profile?: WhisparrProfile;
}

export async function whisparrPush(args: {
  whisparrUrl: string;
  whisparrApiKey: string;
  stashId: string;
  title: string;
  year: string;
  profile: string;
}): Promise<WhisparrPushResponse> {
  const result = await runPluginOp<WhisparrPushResponse & { error?: string | null }>({
    mode: "whisparr_push",
    ...args,
  });
  if (result.ok !== true) fail(result);
  return result;
}

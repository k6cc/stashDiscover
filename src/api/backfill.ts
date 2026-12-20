/**
 * 补档（SceneBackfill 并入）后端接口：统一走 runPluginOp 的 backfill_* 模式。
 * 类型见 domain/backfill.ts；本层不做 UI 文案。
 */
import type {
  BackfillControl,
  BackfillHistoryEntry,
  BackfillHistoryResult,
  BackfillListResult,
  BackfillProgressResult,
  BackfillScene,
  BackfillStatusResult,
} from "../domain/backfill";
import type { CheckItem } from "./conn-test";
import type { PluginOpArgs } from "./plugin-op";
import { runPluginOp } from "./plugin-op";

export interface ImportScanScene {
  id: string;
  code: string;
  title: string;
  date: string;
  studio: string;
  performers: string[];
  shot: string;
  subscribed?: boolean;
}

export interface ImportScanResult {
  ok?: boolean;
  total?: number;
  page?: number;
  perPage?: number;
  scenes?: ImportScanScene[];
}

export interface SubscribeItem {
  host?: string;
  remoteId?: string;
  sceneId?: string;
  code?: string;
  title?: string;
  studio?: string;
  performers?: string[];
  date?: string;
  image?: string;
  links?: string[];
}

export interface SubscribeResult {
  ok?: boolean;
  added?: string[];
  skipped?: { key: string; reason: string }[];
  duplicate?: boolean;
  message?: string;
}

export function fetchBackfillStatus(): Promise<BackfillStatusResult> {
  return runPluginOp<BackfillStatusResult>({ mode: "backfill_status" });
}

export function fetchBackfillList(): Promise<BackfillListResult> {
  return runPluginOp<BackfillListResult>({ mode: "backfill_list" });
}

export function fetchBackfillHistory(): Promise<BackfillHistoryResult> {
  return runPluginOp<BackfillHistoryResult>({ mode: "backfill_history" });
}

export interface BackfillCapsuleResult {
  status: BackfillStatusResult;
  history: BackfillHistoryResult;
  progress: BackfillProgressResult;
}

/** 胶囊轮询：status + history + progress 一次请求，少启 Python 且胶囊「下载中」读实时进度 */
export function fetchBackfillCapsule(): Promise<BackfillCapsuleResult> {
  return runPluginOp<BackfillCapsuleResult>({ mode: "backfill_capsule" });
}

export function scanBackfillImport(page = 1, perPage = 100): Promise<ImportScanResult> {
  return runPluginOp<ImportScanResult>({ mode: "backfill_import_scan", page, perPage });
}

export function pickBackfillImport(
  ids: readonly string[],
): Promise<{ added?: string[]; skipped?: string[] }> {
  return runPluginOp({ mode: "backfill_import", ids: [...ids] });
}

export function subscribeBackfill(items: readonly SubscribeItem[]): Promise<SubscribeResult> {
  return runPluginOp<SubscribeResult>({ mode: "backfill_subscribe", items: [...items] });
}

export function deleteBackfill(
  ids: readonly string[],
): Promise<{ ok?: boolean; removed?: string[] }> {
  return runPluginOp({ mode: "backfill_delete", ids: [...ids] });
}

export function retryBackfill(id: string): Promise<{ ok?: boolean; status?: string }> {
  return runPluginOp({ mode: "backfill_retry", id });
}

export function deleteBackfillHistory(
  entry: BackfillHistoryEntry,
): Promise<{ ok?: boolean; removed?: number }> {
  return runPluginOp({ mode: "backfill_history_delete", item: entry });
}

export function resubscribeBackfill(entry: BackfillHistoryEntry): Promise<SubscribeResult> {
  return runPluginOp<SubscribeResult>({ mode: "backfill_resubscribe", item: entry });
}

export function pushBackfill(
  sceneId: string,
  index = 0,
  fileIndex = "",
): Promise<Record<string, unknown>> {
  return runPluginOp({ mode: "backfill_push", sceneId, index, fileIndex });
}

/** 下载页待关联对象：手动关联单个场景入库（后端 _import_one） */
export function importBackfillScene(sceneId: string): Promise<Record<string, unknown>> {
  return runPluginOp({ mode: "backfill_import", sceneId });
}

export interface BackfillPrefetchJob {
  sid?: string;
  total?: number;
  done?: number;
  failed?: number;
  status?: string;
}

export interface BackfillPrefetchStatusResult {
  ok?: boolean;
  job?: BackfillPrefetchJob | null;
  jobs?: Record<string, BackfillPrefetchJob>;
  pending?: boolean;
}

export function searchBackfill(sceneId: string): Promise<Record<string, unknown>> {
  return runPluginOp({ mode: "backfill_search", sceneId });
}

/** 取清单（prefetch）队列状态：详情弹窗的「取清单中…」进度条轮询 */
export function fetchBackfillPrefetchStatus(
  sceneId?: string,
): Promise<BackfillPrefetchStatusResult> {
  const payload: PluginOpArgs = { mode: "backfill_prefetch_status" };
  if (sceneId) payload.sceneId = sceneId;
  return runPluginOp<BackfillPrefetchStatusResult>(payload);
}

export function ignoreBackfill(
  ids: readonly string[],
  restore = false,
): Promise<{ ok?: boolean; count?: number; status?: string }> {
  const payload: PluginOpArgs = { mode: "backfill_ignore", ids: [...ids] };
  if (restore) payload.restore = "1";
  return runPluginOp(payload);
}

export type BackfillTorrentAction = "pause" | "resume" | "remove" | "remove_missing";

export function torrentBackfill(
  action: BackfillTorrentAction,
  ids: readonly string[] = [],
): Promise<{ ok?: boolean; action?: string; count?: number }> {
  const payload: PluginOpArgs = { mode: "backfill_torrent", action, bulk: "1" };
  if (ids.length > 0) payload.ids = [...ids];
  return runPluginOp(payload);
}

export interface BackfillDaemonInfo {
  alive?: boolean;
  ago?: number;
  stopping?: boolean;
  lastAction?: string;
}

export interface BackfillControlResult {
  control?: BackfillControl;
  daemon?: BackfillDaemonInfo;
  daemonError?: string;
  gate?: { used?: number; limit?: number; open?: boolean; reason?: string };
  search?: { hour?: number };
}

export function fetchBackfillControl(): Promise<BackfillControlResult> {
  return runPluginOp<BackfillControlResult>({ mode: "backfill_control" });
}

export function runBackfillWorker(
  action: "start" | "stop" | "auto",
): Promise<{ ok?: boolean; daemon?: BackfillDaemonInfo; note?: string }> {
  return runPluginOp({ mode: "backfill_worker", action });
}

export interface BackfillRuleError {
  line: number;
  text: string;
  error: string;
}

export interface BackfillRules {
  text?: string;
  fileSelect?: string;
  fileExclude?: string;
  fileMinShare?: number;
  unknown?: string;
  preferSuffix?: boolean;
  preferAdFile?: boolean;
  suffixList?: string[];
  adFileList?: string[];
  prefetchLevel?: string;
  fallbackVerify?: boolean;
  fallbackCount?: number;
}

export interface BackfillRulesResult {
  rules?: BackfillRules;
  errors?: BackfillRuleError[];
  defaults?: BackfillRules;
}

export function fetchBackfillRules(): Promise<BackfillRulesResult> {
  return runPluginOp<BackfillRulesResult>({ mode: "backfill_rules" });
}

export function saveBackfillRules(patch: BackfillRules): Promise<BackfillRulesResult> {
  const payload: PluginOpArgs = { mode: "backfill_rules", save: "1" };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) payload[key] = value;
  }
  return runPluginOp<BackfillRulesResult>(payload);
}

export interface BackfillPushSettings {
  pipeline?: string;
  downloader?: string;
  whisparrProfile?: string;
  pushTags?: string;
  pushCategory?: string;
  pushTagsOn?: boolean;
  profiles?: { id?: string | number; name?: string }[];
  profilesError?: string;
  error?: string;
}

export function fetchBackfillSettings(): Promise<BackfillPushSettings> {
  return runPluginOp<BackfillPushSettings>({ mode: "backfill_settings" });
}

export interface BackfillPushValues {
  pushCategory: string;
  pushTags: string;
  pushTagsOn: boolean;
  whisparrProfile: string;
}

export function saveBackfillSettings(
  values: BackfillPushValues,
): Promise<{ ok?: boolean; settings?: BackfillPushSettings }> {
  return runPluginOp({ mode: "backfill_settings_update", values });
}

export function fetchBackfillQbTags(): Promise<{
  supported?: boolean;
  tags?: string[];
  error?: string;
}> {
  return runPluginOp({ mode: "backfill_qb_tags" });
}

export function createBackfillQbTag(name: string): Promise<{ ok?: boolean; tags?: string[] }> {
  return runPluginOp({ mode: "backfill_qb_tag_create", name });
}

export function saveBackfillControl(
  patch: Partial<BackfillControl>,
): Promise<Record<string, unknown>> {
  return runPluginOp({ mode: "backfill_control", save: "1", ...patch });
}

export interface BackfillSelfTestResult {
  checks?: CheckItem[] | null;
  ok?: boolean;
  version?: string;
  pipeline?: string;
  downloader?: string;
  hasPassword?: boolean;
  disk?: { free?: number; total?: number } | null;
}

/** SB（SceneBackfill）后端自检：与连接测试分开，只读探测补档配置与依赖。 */
export function runBackfillSelfTest(): Promise<BackfillSelfTestResult> {
  return runPluginOp<BackfillSelfTestResult>({ mode: "backfill_selftest" });
}

export type { BackfillScene };

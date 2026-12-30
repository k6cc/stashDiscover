/**
 * 补档总开关的前端缓存与事件。
 *
 * 权威值在服务端 backfill control（`enabled`，默认 true）；这里只保存最近一次
 * 读/写到的值，让首帧能直接隐藏补档 tab 与胶囊，并通过事件即时同步同一页面里的
 * 设置页开关、shell 轮询和手工操作。
 */
import { readRaw, writeRaw } from "./prefs-local";

export const BACKFILL_ENABLED_KEY = "SSD:backfillEnabled";
export const BACKFILL_ENABLED_EVENT = "ssd:backfill-enabled";
export const BACKFILL_PIPELINE_KEY = "SSD:backfillPipeline";

/** 默认开启：只有明确缓存过 "0" 才视为关闭 */
export function readBackfillEnabled(): boolean {
  return readRaw(BACKFILL_ENABLED_KEY) !== "0";
}

/** 补档模式缓存：默认普通下载器，读到权威值或切换模式时更新 */
export function readBackfillPipeline(): string {
  return readRaw(BACKFILL_PIPELINE_KEY) === "whisparr" ? "whisparr" : "self";
}

export function cacheBackfillPipeline(pipeline: string): void {
  writeRaw(BACKFILL_PIPELINE_KEY, pipeline === "whisparr" ? "whisparr" : "self");
}

export function cacheBackfillEnabled(on: boolean): void {
  writeRaw(BACKFILL_ENABLED_KEY, on ? "1" : "0");
}

export function broadcastBackfillEnabled(on: boolean): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(BACKFILL_ENABLED_EVENT, { detail: { enabled: on } }));
}

/** 写入本地缓存并广播；调用方负责先确认服务端已保存成功（或已读到权威值） */
export function applyBackfillEnabled(on: boolean): void {
  cacheBackfillEnabled(on);
  broadcastBackfillEnabled(on);
}

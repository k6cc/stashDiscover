/**
 * 回看窗口（纯逻辑）。
 *
 * 三套口径分开，不许互相顶替：
 *   · 镜像窗口（windowDays）：服务端按它决定镜像覆盖多少天；**只有调大才回源**，
 *     调小只是显示层按 since 过滤（覆盖即够）。
 *   · 详情页 tab 的 recentDays：0 = 不限，空 = 默认 180。
 *   · 详情页 tab 的 previewDays：-1 = 隐藏预告，0 = 全部未来条目，N = N 天内。
 */
import { DEFAULT_SETTINGS } from "../core/settings";

export const DEFAULT_MIRROR_WINDOW_DAYS = 30;
export const DEFAULT_TAB_RECENT_DAYS = 180;
export const DEFAULT_TAB_PREVIEW_DAYS = 7;
export const MAX_WINDOW_DAYS = 3650;

const DAY_MS = 24 * 3600 * 1000;

function parseDay(value: string): number | null {
  const text = String(value ?? "").slice(0, 10);
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!matched) return null;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const stamp = Date.UTC(year, month - 1, day);
  return Number.isNaN(stamp) ? null : stamp;
}

export function addDays(day: string, delta: number): string {
  const stamp = parseDay(day);
  if (stamp === null) return day;
  return new Date(stamp + delta * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = 不限；空/非法 → 默认值；夹在 1..3650（0 单独放行） */
export function normalizeWindowDays(value: unknown, fallback = DEFAULT_MIRROR_WINDOW_DAYS): number {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed <= 0) return 0;
  return Math.min(MAX_WINDOW_DAYS, Math.max(1, Math.trunc(parsed)));
}

/** 窗口起点（ISO 日期）；0 = 不限 → null */
export function windowStart(windowDays: number, today: string): string | null {
  const days = normalizeWindowDays(windowDays, DEFAULT_MIRROR_WINDOW_DAYS);
  if (days === 0) return null;
  return addDays(today, -days);
}

/** 「覆盖即够」：已有镜像的天数 >= 需要的天数 */
export function windowCovers(cachedDays: number, wantedDays: number): boolean {
  const cached = normalizeWindowDays(cachedDays, 0);
  const wanted = normalizeWindowDays(wantedDays);
  // 0 = 不限：已缓存不限才够；想要不限而缓存有限，永远不够
  if (cached === 0) return true;
  if (wanted === 0) return false;
  return wanted <= cached;
}

/** 只有调大窗口才需要整份重取（服务端 sync_fetch full） */
export function needsFullRefetch(cachedDays: number, wantedDays: number): boolean {
  return !windowCovers(cachedDays, wantedDays);
}

/** 未来日期即预告；空日期不算 */
export function isPreviewDate(date: string, today: string): boolean {
  const stamp = parseDay(date);
  const base = parseDay(today);
  if (stamp === null || base === null) return false;
  return stamp > base;
}

/** tab 的预告窗口：-1 隐藏；0 全部；N 天内 */
export function previewUntil(previewDays: number, today: string): string | null {
  const days = Number.isFinite(previewDays) ? Math.trunc(previewDays) : DEFAULT_TAB_PREVIEW_DAYS;
  if (days < 0) return null;
  if (days === 0) return null; // 全部未来条目，不设上界
  return addDays(today, days);
}

export interface TabWindow {
  /** 已发布场景的下界（null = 不限） */
  since: string | null;
  /** 预告的上界（null = 不设上界，或预告被隐藏） */
  previewUntilDate: string | null;
  /** previewDays = -1：预告完全不显示 */
  hidePreview: boolean;
}

export function tabWindow(recentDays: number, previewDays: number, today: string): TabWindow {
  const recent = normalizeWindowDays(recentDays, DEFAULT_TAB_RECENT_DAYS);
  const preview = Number.isFinite(previewDays) ? Math.trunc(previewDays) : DEFAULT_TAB_PREVIEW_DAYS;
  return {
    since: recent === 0 ? null : addDays(today, -recent),
    previewUntilDate: preview > 0 ? addDays(today, preview) : null,
    hidePreview: preview < 0,
  };
}

/** 空字符串用默认值（yml 里 recentDays/previewDays 都是"留空 = 默认"） */
export function tabWindowFromSettings(
  settings: { recentDays?: string; previewDays?: string },
  today: string,
): TabWindow {
  const recent =
    settings.recentDays === undefined || settings.recentDays === ""
      ? DEFAULT_TAB_RECENT_DAYS
      : Number(settings.recentDays);
  const preview =
    settings.previewDays === undefined || settings.previewDays === ""
      ? Number(DEFAULT_SETTINGS.previewDays || DEFAULT_TAB_PREVIEW_DAYS)
      : Number(settings.previewDays);
  return tabWindow(
    Number.isFinite(recent) ? recent : DEFAULT_TAB_RECENT_DAYS,
    Number.isFinite(preview) ? preview : DEFAULT_TAB_PREVIEW_DAYS,
    today,
  );
}

/**
 * 详情页 tab 的窗口口径（纯逻辑）。
 *
 * 与发现页的回看窗口**分开**：tab 只读 yml 的 recentDays / previewDays，
 * 发现页调窗口不影响 tab，反之亦然。
 */
import type { Settings } from "../core/settings";
import {
  DEFAULT_TAB_PREVIEW_DAYS,
  DEFAULT_TAB_RECENT_DAYS,
  tabWindowFromSettings,
  type TabWindow,
} from "./window";

export interface PanelWindow extends TabWindow {
  today: string;
  /** 0 = 不限 */
  recentDays: number;
  /** -1 = 隐藏预告，0 = 全部未来条目 */
  previewDays: number;
}

function normalizeDays(value: string, fallback: number): number {
  if (value === "" || value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

export function panelWindowFromSettings(
  settings: Pick<Settings, "recentDays" | "previewDays">,
  today: string,
): PanelWindow {
  const recentDays = normalizeDays(settings.recentDays, DEFAULT_TAB_RECENT_DAYS);
  const previewDays = normalizeDays(settings.previewDays, DEFAULT_TAB_PREVIEW_DAYS);
  return {
    ...tabWindowFromSettings(settings, today),
    today,
    recentDays,
    previewDays,
  };
}

/** 场景是否落在 tab 窗口内：无日期的保留；未来按 preview 口径；过去按 since 口径 */
export function withinPanelWindow(item: { releaseDate: string }, window: PanelWindow): boolean {
  const date = String(item.releaseDate ?? "").slice(0, 10);
  if (date === "") return true;

  if (date > window.today) {
    if (window.hidePreview) return false;
    if (window.previewUntilDate !== null && date > window.previewUntilDate) return false;
    return true;
  }

  if (window.since !== null && date < window.since) return false;
  return true;
}

/** 窗口说明（状态行下方那行小字） */
export function panelWindowLabel(window: PanelWindow): { zh: string; en: string } {
  const recent =
    window.recentDays === 0
      ? { zh: "全部时间", en: "all time" }
      : { zh: "近 " + window.recentDays + " 天", en: "last " + window.recentDays + "d" };
  const preview =
    window.previewDays < 0
      ? { zh: "预告隐藏", en: "previews hidden" }
      : window.previewDays === 0
        ? { zh: "全部预告", en: "all previews" }
        : { zh: "预告 " + window.previewDays + " 天", en: "previews " + window.previewDays + "d" };
  return { zh: recent.zh + " · " + preview.zh, en: recent.en + " · " + preview.en };
}

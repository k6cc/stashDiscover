/** 回看窗口：12 个边界（相等 / ±1 / 0 / 未来 / 跨月 / 闰年） */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIRROR_WINDOW_DAYS,
  addDays,
  isPreviewDate,
  needsFullRefetch,
  normalizeWindowDays,
  previewUntil,
  tabWindow,
  tabWindowFromSettings,
  windowCovers,
  windowStart,
} from "../../../src/domain/window";

const TODAY = "2026-12-13";

describe("窗口天数归一化", () => {
  it("空值回落默认 30；0 = 不限；负数按 0；超上限夹到 3650", () => {
    expect(normalizeWindowDays("")).toBe(DEFAULT_MIRROR_WINDOW_DAYS);
    expect(normalizeWindowDays(undefined)).toBe(DEFAULT_MIRROR_WINDOW_DAYS);
    expect(normalizeWindowDays("abc")).toBe(DEFAULT_MIRROR_WINDOW_DAYS);
    expect(normalizeWindowDays(0)).toBe(0);
    expect(normalizeWindowDays(-5)).toBe(0);
    expect(normalizeWindowDays(7)).toBe(7);
    expect(normalizeWindowDays(99999)).toBe(3650);
  });
});

describe("窗口起点", () => {
  it("30 天窗口：跨月往前推", () => {
    expect(windowStart(30, TODAY)).toBe("2026-11-13");
    expect(windowStart(30, "2026-03-01")).toBe("2026-01-30");
  });

  it("0 = 不限 → 没有下界", () => {
    expect(windowStart(0, TODAY)).toBeNull();
  });

  it("跨闰年二月", () => {
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
  });
});

describe("覆盖即够", () => {
  it("相等够、少一天也够、多一天要重取", () => {
    expect(windowCovers(30, 30)).toBe(true);
    expect(windowCovers(30, 29)).toBe(true);
    expect(windowCovers(30, 31)).toBe(false);
  });

  it("镜像不限天数时永远够；调大才 full", () => {
    expect(windowCovers(0, 3650)).toBe(true);
    expect(windowCovers(30, 0)).toBe(false);
    expect(windowCovers(0, 0)).toBe(true);
    expect(needsFullRefetch(30, 90)).toBe(true);
    expect(needsFullRefetch(90, 30)).toBe(false);
    expect(needsFullRefetch(30, 0)).toBe(true);
  });
});

describe("预告窗口（tab 口径）", () => {
  it("晚于今天才是预告，当天不算", () => {
    expect(isPreviewDate("2026-12-14", TODAY)).toBe(true);
    expect(isPreviewDate(TODAY, TODAY)).toBe(false);
    expect(isPreviewDate("", TODAY)).toBe(false);
  });

  it("previewDays：N 天给上界，0 全天，-1 隐藏", () => {
    expect(previewUntil(7, TODAY)).toBe("2026-12-20");
    expect(previewUntil(0, TODAY)).toBeNull();
    expect(previewUntil(-1, TODAY)).toBeNull();
  });

  it("tabWindow 两套口径分开", () => {
    expect(tabWindow(180, 7, TODAY)).toEqual({
      since: "2026-06-16",
      previewUntilDate: "2026-12-20",
      hidePreview: false,
    });
    expect(tabWindow(0, -1, TODAY)).toEqual({
      since: null,
      previewUntilDate: null,
      hidePreview: true,
    });
  });

  it("设置里留空用默认（recent 180 / preview 7）", () => {
    expect(tabWindowFromSettings({}, TODAY)).toEqual(tabWindow(180, 7, TODAY));
    expect(tabWindowFromSettings({ recentDays: "30", previewDays: "0" }, TODAY)).toEqual(
      tabWindow(30, 0, TODAY),
    );
  });
});

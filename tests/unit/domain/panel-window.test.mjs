/** tab 窗口：与发现页分开的 recentDays / previewDays 口径 */
import { describe, expect, it } from "vitest";
import { panelWindowFromSettings, withinPanelWindow } from "../../../src/domain/panel-window";

const TODAY = "2026-12-13";

describe("tab 窗口", () => {
  it("留空用默认：近 180 天、预告 7 天", () => {
    const window = panelWindowFromSettings({}, TODAY);
    expect(window.recentDays).toBe(180);
    expect(window.previewDays).toBe(7);
    expect(window.since).toBe("2026-06-16");
    expect(window.previewUntilDate).toBe("2026-12-20");
  });

  it("recentDays = 0 不限；previewDays = -1 隐藏", () => {
    const window = panelWindowFromSettings({ recentDays: "0", previewDays: "-1" }, TODAY);
    expect(window.since).toBeNull();
    expect(window.hidePreview).toBe(true);
    expect(withinPanelWindow({ releaseDate: "2020-01-01" }, window)).toBe(true);
    expect(withinPanelWindow({ releaseDate: "2027-01-01" }, window)).toBe(false);
  });

  it("已发布：早于 since 的被剔除，无日期保留", () => {
    const window = panelWindowFromSettings({ recentDays: "30", previewDays: "7" }, TODAY);
    expect(withinPanelWindow({ releaseDate: "2026-11-13" }, window)).toBe(true);
    expect(withinPanelWindow({ releaseDate: "2026-11-12" }, window)).toBe(false);
    expect(withinPanelWindow({ releaseDate: "" }, window)).toBe(true);
  });

  it("预告：未来且在上界内保留，超出上界剔除", () => {
    const window = panelWindowFromSettings({ recentDays: "30", previewDays: "7" }, TODAY);
    expect(withinPanelWindow({ releaseDate: "2026-12-14" }, window)).toBe(true);
    expect(withinPanelWindow({ releaseDate: "2026-12-20" }, window)).toBe(true);
    expect(withinPanelWindow({ releaseDate: "2026-12-21" }, window)).toBe(false);
  });

  it("previewDays = 0 时全部未来条目保留", () => {
    const window = panelWindowFromSettings({ recentDays: "30", previewDays: "0" }, TODAY);
    expect(window.previewUntilDate).toBeNull();
    expect(withinPanelWindow({ releaseDate: "2030-01-01" }, window)).toBe(true);
  });
});

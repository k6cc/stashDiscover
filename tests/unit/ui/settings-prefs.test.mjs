/** 设置页偏好：窗口归一化、五项上限、角标位置、总览模块顺序 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CAPS,
  capsFromPrefs,
  enabledOverviewModules,
  lookbackStart,
  moveOverviewModule,
  moveOverviewPair,
  normalizeBadgePos,
  normalizeDurationBadge,
  normalizeLookbackDays,
  normalizeStudioBadge,
  overviewLayoutFromPrefs,
  setOverviewMerge,
  setOverviewRows,
  toggleOverviewModule,
} from "../../../src/domain/settings-prefs";

const TODAY = "2026-12-13";

describe("回看窗口", () => {
  it("留空 / 非法回落 30；0 不限；负数按 0；超上限夹住", () => {
    expect(normalizeLookbackDays("")).toBe(30);
    expect(normalizeLookbackDays("abc")).toBe(30);
    expect(normalizeLookbackDays(0)).toBe(0);
    expect(normalizeLookbackDays(-3)).toBe(0);
    expect(normalizeLookbackDays("45")).toBe(45);
    expect(normalizeLookbackDays(99999)).toBe(3650);
  });

  it("最远查询到的日期", () => {
    expect(lookbackStart(45, TODAY)).toBe("2026-10-29");
    expect(lookbackStart(30, TODAY)).toBe("2026-11-13");
    expect(lookbackStart(0, TODAY)).toBeNull();
  });
});

describe("五项上限", () => {
  it("默认 2/2/2/6/6，并支持旧键兜底", () => {
    expect(capsFromPrefs({})).toEqual(DEFAULT_CAPS);
    expect(capsFromPrefs({ capPerActor: 3, capPerStudio: 4 })).toMatchObject({
      overviewCapPerActor: 3,
      overviewCapPerStudio: 4,
      latestCapPerActor: 6,
      studioListCapPerStudio: 6,
    });
  });

  it("各自独立，且夹在 1–10", () => {
    const caps = capsFromPrefs({
      overviewCapPerActor: 1,
      overviewCoStarPerSource: 9,
      overviewCapPerStudio: 0,
      latestCapPerActor: 99,
      studioListCapPerStudio: "abc",
    });
    expect(caps).toEqual({
      overviewCapPerActor: 1,
      overviewCoStarPerSource: 9,
      overviewCapPerStudio: 2,
      latestCapPerActor: 10,
      studioListCapPerStudio: 6,
    });
  });
});

describe("角标位置", () => {
  it("只认左下，其余一律左上", () => {
    expect(normalizeBadgePos("bl")).toBe("bl");
    expect(normalizeBadgePos("tl")).toBe("tl");
    expect(normalizeBadgePos("nope")).toBe("tl");
    expect(normalizeBadgePos(undefined)).toBe("tl");
  });

  it("工作室角标：none / tl / bl，其余回右上", () => {
    expect(normalizeStudioBadge("none")).toBe("none");
    expect(normalizeStudioBadge("tl")).toBe("tl");
    expect(normalizeStudioBadge("bl")).toBe("bl");
    expect(normalizeStudioBadge("tr")).toBe("tr");
    expect(normalizeStudioBadge("nope")).toBe("tr");
    expect(normalizeStudioBadge(undefined)).toBe("tr");
  });

  it("时长角标：none / badge，其余回文字", () => {
    expect(normalizeDurationBadge("none")).toBe("none");
    expect(normalizeDurationBadge("badge")).toBe("badge");
    expect(normalizeDurationBadge("text")).toBe("text");
    expect(normalizeDurationBadge("nope")).toBe("text");
    expect(normalizeDurationBadge(undefined)).toBe("text");
  });
});

describe("总览模块布局", () => {
  it("默认顺序 = 原版六个模块（有新发布的演员排第一），全部启用", () => {
    const layout = overviewLayoutFromPrefs({});
    expect(layout.order).toEqual([
      "actors",
      "latest",
      "trending",
      "preview",
      "studios",
      "performers",
    ]);
    expect(enabledOverviewModules(layout)).toHaveLength(6);
  });

  it("旧默认顺序（没有 actors）迁到新默认，不把发现演员留在工作室前面", () => {
    const layout = overviewLayoutFromPrefs({
      overviewOrder: ["latest", "trending", "preview", "performers", "studios"],
    });
    expect(layout.order).toEqual([
      "actors",
      "latest",
      "trending",
      "preview",
      "studios",
      "performers",
    ]);
  });

  it("自定义顺序去重、补缺（缺失模块按默认相对位置插入）、剔除非法值", () => {
    const layout = overviewLayoutFromPrefs({
      overviewOrder: ["studios", "latest", "studios", "nope", "preview"],
    });
    expect(layout.order).toEqual([
      "studios",
      "actors",
      "latest",
      "trending",
      "preview",
      "performers",
    ]);
  });

  it("关闭的模块不参与渲染；上移下移越界不变", () => {
    let layout = overviewLayoutFromPrefs({});
    layout = toggleOverviewModule(layout, "trending", false);
    expect(enabledOverviewModules(layout)).toEqual([
      "actors",
      "latest",
      "preview",
      "studios",
      "performers",
    ]);

    const moved = moveOverviewModule(layout, "performers", -1);
    expect(moved.order).toEqual([
      "actors",
      "latest",
      "trending",
      "preview",
      "performers",
      "studios",
    ]);
    expect(moveOverviewModule(layout, "actors", -1)).toBe(layout);
    expect(moveOverviewModule(layout, "performers", 1)).toBe(layout);
  });

  it("并排默认开；打开时热门与即将发布挪成相邻", () => {
    expect(overviewLayoutFromPrefs({}).merge).toBe(true);
    expect(overviewLayoutFromPrefs({ mergeTrendPreview: false }).merge).toBe(false);

    const split = overviewLayoutFromPrefs({
      overviewOrder: ["actors", "latest", "studios", "trending", "performers", "preview"],
    });
    const merged = setOverviewMerge(split, true);
    expect(merged.order).toEqual([
      "actors",
      "latest",
      "studios",
      "trending",
      "preview",
      "performers",
    ]);
    expect(merged.merge).toBe(true);
    expect(setOverviewMerge(merged, false).merge).toBe(false);
  });

  it("并排时整对上下移，越界原样返回", () => {
    const layout = overviewLayoutFromPrefs({});
    expect(moveOverviewPair(layout, "trending", "preview", 1).order).toEqual([
      "actors",
      "latest",
      "studios",
      "trending",
      "preview",
      "performers",
    ]);
    expect(moveOverviewPair(layout, "trending", "preview", -1).order).toEqual([
      "actors",
      "trending",
      "preview",
      "latest",
      "studios",
      "performers",
    ]);
    const top = moveOverviewPair(
      overviewLayoutFromPrefs({
        overviewOrder: ["trending", "preview", "actors", "latest", "studios", "performers"],
      }),
      "trending",
      "preview",
      -1,
    );
    expect(top.order).toEqual(["trending", "preview", "actors", "latest", "studios", "performers"]);
  });

  it("行数默认按原版 DEFAULT_ROWS，非法值回落，并排时两块对齐", () => {
    const layout = overviewLayoutFromPrefs({});
    expect(layout.rows).toEqual({
      actors: 1,
      latest: 2,
      trending: 1,
      preview: 1,
      studios: 1,
      performers: 1,
    });
    const parsed = overviewLayoutFromPrefs({
      overviewRows: { latest: 3, actors: 9, trending: "2", nope: 2 },
    });
    expect(parsed.rows.latest).toBe(3);
    expect(parsed.rows.actors).toBe(1);
    expect(parsed.rows.trending).toBe(2);

    const changed = setOverviewRows(parsed, { trending: 3, preview: 3 });
    expect(changed.rows.trending).toBe(3);
    expect(changed.rows.preview).toBe(3);

    const merged = setOverviewMerge(changed, true);
    expect(merged.rows.preview).toBe(merged.rows.trending);
    expect(setOverviewRows(parsed, { latest: 0 }).rows.latest).toBe(1);
    expect(setOverviewRows(parsed, { latest: 99 }).rows.latest).toBe(3);
  });
});

/** 搜索：六字段命中、中文 / 日文 / 带连字符番号、高亮片段 */
import { describe, expect, it } from "vitest";
import {
  fieldTexts,
  filterByQuery,
  firstHit,
  highlight,
  itemHaystack,
  matchesQuery,
} from "../../../src/domain/search";

function scene(overrides = {}) {
  return {
    id: "s1",
    host: "stashdb.org",
    title: "Night Shift",
    code: "ABP-123",
    details: "深夜の当直 护士",
    releaseDate: "2026-12-10",
    studio: "S1 No.1 Style",
    performers: [
      { id: "p1", name: "三上悠亜", gender: "FEMALE" },
      { id: "p2", name: "Yua Mikami", gender: "FEMALE" },
    ],
    tags: ["巨乳", "单体作品"],
    images: [],
    ...overrides,
  };
}

describe("多字段匹配", () => {
  it("标题 / 番号 / 简介 / 工作室 / 演员 / 标签六处各命中一次", () => {
    const item = scene();
    expect(matchesQuery(item, "night")).toBe(true);
    expect(matchesQuery(item, "abp-123")).toBe(true);
    expect(matchesQuery(item, "深夜")).toBe(true);
    expect(matchesQuery(item, "no.1 style")).toBe(true);
    expect(matchesQuery(item, "三上")).toBe(true);
    expect(matchesQuery(item, "单体")).toBe(true);
  });

  it("大小写与空白无关；空查询全部通过", () => {
    const item = scene();
    expect(matchesQuery(item, "  NIGHT  ")).toBe(true);
    expect(filterByQuery([item], "   ")).toHaveLength(1);
    expect(matchesQuery(item, "KMPVR")).toBe(false);
  });

  it("日文假名与全角字符按原样子串匹配（不分词）", () => {
    const item = scene({ title: "【独占】ゆあちゃんと過ごす休日" });
    expect(matchesQuery(item, "ゆあ")).toBe(true);
    expect(matchesQuery(item, "過ごす")).toBe(true);
    expect(matchesQuery(item, "休日")).toBe(true);
  });

  it("番号带连字符：整体命中，也能只搜前半段", () => {
    const item = scene({ code: "SSIS-001" });
    expect(matchesQuery(item, "ssis-001")).toBe(true);
    expect(matchesQuery(item, "ssis")).toBe(true);
    // 去掉连字符就不是子串：与旧实现一致（不做番号归一化）
    expect(matchesQuery(item, "ssis001")).toBe(false);
  });

  it("haystack 与逐字段文本同一口径", () => {
    const item = scene();
    const parts = fieldTexts(item).map((hit) => hit.text.toLowerCase());
    expect(itemHaystack(item)).toBe(parts.filter(Boolean).join(" "));
  });

  it("firstHit 返回第一个命中的字段", () => {
    const item = scene({ title: "ABP-123 the movie" });
    expect(firstHit(item, "abp-123")?.field).toBe("title");
    expect(firstHit(scene(), "三上")?.field).toBe("performers");
    expect(firstHit(scene(), "不存在")).toBeNull();
  });
});

describe("高亮片段", () => {
  it("命中处切开，大小写保留原文", () => {
    expect(highlight("Night Shift night", "NIGHT")).toEqual([
      { text: "Night", hit: true },
      { text: " Shift ", hit: false },
      { text: "night", hit: true },
    ]);
  });

  it("中文与日文按字符切；未命中返回整段", () => {
    expect(highlight("深夜の当直", "当直")).toEqual([
      { text: "深夜の", hit: false },
      { text: "当直", hit: true },
    ]);
    expect(highlight("深夜の当直", "朝")).toEqual([{ text: "深夜の当直", hit: false }]);
  });

  it("空查询 / 空文本", () => {
    expect(highlight("abc", "")).toEqual([{ text: "abc", hit: false }]);
    expect(highlight("", "abc")).toEqual([]);
  });
});

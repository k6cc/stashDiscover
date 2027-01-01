/** 搜索历史纯逻辑：最短长度、去重、置顶、删除、下拉过滤 */
import { describe, expect, it } from "vitest";
import {
  addSearchHistoryTerm,
  filterSearchHistory,
  normalizeSearchHistory,
  removeSearchHistoryTerm,
  SEARCH_HISTORY_MAX,
} from "../../../src/domain/search-history.ts";

describe("搜索历史规范化", () => {
  it("丢弃非字符串、过短词与忽略大小写的重复项", () => {
    expect(normalizeSearchHistory(["Abc", 1, null, " a ", "abc", "有效词", "x"])).toEqual([
      "Abc",
      "有效词",
    ]);
  });

  it("非数组兜底为空数组，并截断到上限", () => {
    expect(normalizeSearchHistory("bad")).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => "term" + i);
    expect(normalizeSearchHistory(many)).toHaveLength(SEARCH_HISTORY_MAX);
  });
});

describe("搜索历史写入与删除", () => {
  it("新词置顶并忽略大小写去旧", () => {
    expect(addSearchHistoryTerm(["Old", "keep"], "old")).toEqual(["old", "keep"]);
  });

  it("太短或空白不写入", () => {
    expect(addSearchHistoryTerm(["keep"], " ")).toEqual(["keep"]);
    expect(addSearchHistoryTerm(["keep"], "a")).toEqual(["keep"]);
  });

  it("超过上限时裁掉最旧的一条", () => {
    const list = Array.from({ length: SEARCH_HISTORY_MAX }, (_, i) => "term" + i);
    const next = addSearchHistoryTerm(list, "new-term");
    expect(next).toHaveLength(SEARCH_HISTORY_MAX);
    expect(next[0]).toBe("new-term");
    expect(next).not.toContain("term" + (SEARCH_HISTORY_MAX - 1));
  });

  it("删除单条忽略大小写", () => {
    expect(removeSearchHistoryTerm(["Alpha", "Beta"], "alpha")).toEqual(["Beta"]);
  });
});

describe("搜索历史下拉过滤", () => {
  it("空查询返回全部，有词按子串忽略大小写过滤", () => {
    expect(filterSearchHistory(["Alpha", "Beta"], "  ")).toEqual(["Alpha", "Beta"]);
    expect(filterSearchHistory(["Alpha", "Beta"], "ph")).toEqual(["Alpha"]);
  });
});

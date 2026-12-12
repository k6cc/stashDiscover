/** 搜索结果重排：整串命中满分、词命中比例、日期加权、低匹配折叠、无命中不筛 */
import { describe, expect, it } from "vitest";
import {
  normSearchText,
  rankSearchResults,
  sceneDateForms,
  searchQueryTokens,
  titleMatchScore,
} from "../../../src/domain/match";

function result(title) {
  return { title };
}

describe("标题匹配度", () => {
  it("整串命中直接满分（番号搜索）", () => {
    expect(titleMatchScore("ssis 001", ["ssis", "001"], "SSIS-001 4K")).toBe(1);
  });

  it("按命中的词比例打分；停用词不算", () => {
    const tokens = searchQueryTokens("The Jane Doe Story");
    expect(tokens).toEqual(["jane", "doe", "story"]);
    expect(titleMatchScore("jane doe story", tokens, "Jane Doe")).toBeCloseTo(2 / 3, 5);
  });

  it("空标题 0 分；非拉丁文本也能归一化", () => {
    expect(titleMatchScore("jane", ["jane"], "")).toBe(0);
    expect(normSearchText("北岡果林 - Vol.2")).toBe("北岡果林 vol 2");
  });
});

describe("日期加权", () => {
  it("场景日期生成前后一天的四种写法", () => {
    const forms = sceneDateForms("2026-11-04");
    expect(forms).toContain("26 11 04");
    expect(forms).toContain("2026 11 04");
    expect(forms).toContain("04 11 2026");
    expect(forms).toContain("03 11 26");
    expect(forms).toContain("05 11 26");
    expect(sceneDateForms("")).toEqual([]);
  });

  it("查询词里的日期相邻出现才加权；名对日期错的排后面", () => {
    const ranked = rankSearchResults(
      [result("26 11 04 Jane Doe"), result("26 04 11 Jane Doe")],
      "26 11 04 Jane",
    );
    expect(ranked.primary.map((row) => row.title)).toEqual([
      "26 11 04 Jane Doe",
      "26 04 11 Jane Doe",
    ]);
    expect(ranked.low).toEqual([]);
  });

  it("查询词没有日期时，标题里是场景发行日也加分", () => {
    const ranked = rankSearchResults(
      [result("Some Scene 2026-11-04 Jane Doe"), result("Other Jane Doe 2026-03-01")],
      "Jane Doe",
      "2026-11-04",
    );
    expect(ranked.primary[0].title).toContain("2026-11-04");
  });
});

describe("折叠", () => {
  it("结果少（<8）不折叠", () => {
    const ranked = rankSearchResults(
      [result("Jane Doe"), result("Unrelated"), result("Jane Something")],
      "Jane Doe",
    );
    expect(ranked.low).toEqual([]);
    expect(ranked.primary).toHaveLength(3);
  });

  it("结果多时低匹配折叠，但主列表至少 3 条", () => {
    const list = [result("Jane Doe exact")];
    for (let i = 0; i < 10; i++) list.push(result("Nothing " + i));
    const ranked = rankSearchResults(list, "Jane Doe");
    expect(ranked.primary.length).toBeGreaterThanOrEqual(3);
    expect(ranked.primary[0].title).toBe("Jane Doe exact");
    expect(ranked.low.length).toBe(10 - (ranked.primary.length - 1));
  });

  it("一条都没命中 → 原样返回，不做折叠", () => {
    const list = [result("A"), result("B"), result("C")];
    const ranked = rankSearchResults(list, "完全对不上");
    expect(ranked.primary).toEqual(list);
    expect(ranked.low).toEqual([]);
  });

  it("同分保持原顺序（稳定排序）", () => {
    const list = Array.from({ length: 9 }, (_, i) => result("Jane " + i));
    const ranked = rankSearchResults(list, "Jane");
    expect(ranked.primary.map((row) => row.title)).toEqual(list.map((row) => row.title));
  });
});

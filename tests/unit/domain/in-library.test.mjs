/** 按标题认领本地场景：标题归一化、去演员名、exact / near / weak 与时长日期约束 */
import { describe, expect, it } from "vitest";
import { matchLocalSceneByTitle, titleMatchHow } from "../../../src/domain/in-library";

function scene(title, overrides = {}) {
  return {
    title,
    releaseDate: "2026-01-10",
    duration: 3600,
    performers: [{ name: "Jane Doe" }],
    ...overrides,
  };
}

function row(id, title, overrides = {}) {
  return { id, title, date: "2026-01-10", duration: 3600, ...overrides };
}

describe("titleMatchHow", () => {
  it("归一化后完全相同命中 exact（去掉演员名）", () => {
    expect(titleMatchHow("Jane Doe - Summer & Sun!", "Summer and Sun", ["Jane Doe"])).toBe("exact");
  });

  it("整词包含且较短长度 ≥8 命中 near", () => {
    expect(titleMatchHow("A Very Long Summer Story", "Long Summer", [])).toBe("near");
    expect(titleMatchHow("Summer", "Summer Two", [])).toBe("");
  });

  it("词重合 ≥60% 且至少 3 个词命中 near", () => {
    expect(titleMatchHow("one two three four", "one two three five", [])).toBe("near");
    expect(titleMatchHow("one two", "one three", [])).toBe("");
  });

  it("含数字的词不同直接拒绝", () => {
    expect(titleMatchHow("Party Part 2", "Party Part 3", [])).toBe("");
    expect(titleMatchHow("Episode 10 Extra", "Episode 11 Extra", [])).toBe("");
  });

  it("去掉演员名后皆空：原文相同才 weak", () => {
    expect(titleMatchHow("Jane Doe", "Jane Doe", ["Jane Doe"])).toBe("weak");
    expect(titleMatchHow("Jane Doe", "Jane Doe!", ["Jane Doe"])).toBe("weak");
    expect(titleMatchHow("Jane Doe", "Other", ["Jane Doe"])).toBe("");
  });

  it("空标题不匹配", () => {
    expect(titleMatchHow("", "Title", [])).toBe("");
    expect(titleMatchHow("Title", "", [])).toBe("");
  });
});

describe("matchLocalSceneByTitle", () => {
  it("exact 直接返回，不要求时长和日期", () => {
    const hit = matchLocalSceneByTitle(scene("Summer Sun"), [
      row("1", "Summer Sun", { date: "2020-01-01", duration: 10 }),
    ]);
    expect(hit).toEqual({ id: "1", how: "exact" });
  });

  it("near 需要时长差 ≤90s 或日期差 ≤14 天", () => {
    const local = [row("1", "A Very Long Summer Story", { duration: 3690, date: "2020-01-01" })];
    expect(matchLocalSceneByTitle(scene("A Very Long Summer", { duration: 3600 }), local)).toEqual({
      id: "1",
      how: "near",
    });
    const far = [row("1", "A Very Long Summer Story", { duration: 3700, date: "2026-03-01" })];
    expect(matchLocalSceneByTitle(scene("A Very Long Summer", { duration: 3600 }), far)).toBeNull();
  });

  it("weak 需要时长与日期都接近", () => {
    const local = [row("1", "Jane Doe", { duration: 3600, date: "2026-01-15" })];
    expect(matchLocalSceneByTitle(scene("Jane Doe", { duration: 3600 }), local)).toEqual({
      id: "1",
      how: "weak",
    });
    const dateOff = [row("1", "Jane Doe", { duration: 3600, date: "2026-02-15" })];
    expect(matchLocalSceneByTitle(scene("Jane Doe", { duration: 3600 }), dateOff)).toBeNull();
  });

  it("优先 exact，其次保留第一个 near 候选", () => {
    const local = [
      row("1", "A Very Long Summer Story"),
      row("2", "A Very Long Summer Story"),
      row("3", "Summer"),
    ];
    expect(matchLocalSceneByTitle(scene("Summer"), local)).toEqual({ id: "3", how: "exact" });
    expect(matchLocalSceneByTitle(scene("A Very Long Summer"), local)).toEqual({
      id: "1",
      how: "near",
    });
  });

  it("无演员名与空本地列表不匹配", () => {
    expect(matchLocalSceneByTitle(scene("", {}), [row("1", "X")])).toBeNull();
    expect(matchLocalSceneByTitle(scene("Summer"), [])).toBeNull();
  });
});

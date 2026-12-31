/** 名次：取源站原始位次（过滤/去重之前），被剔掉的条目让编号跳号，排序不重编 */
import { describe, expect, it } from "vitest";
import { rankScenePreferences, rankScenes } from "../../../src/domain/rank";

const rows = [
  { id: "a", code: "A-1" },
  { id: "b", code: "B-1" },
  { id: "c", code: "C-1" },
  { id: "d", code: "D-1" },
  { id: "e", code: "E-1" },
];

describe("名次", () => {
  it("全部保留时 1..N", () => {
    expect(rankScenes(rows).map((row) => row.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it("第 2 条被性别剔除 → #1 #3 #4（跳号，不重编）", () => {
    const kept = rankScenes(rows, { keep: (row) => row.id !== "b" });
    expect(kept.map((row) => row.rank)).toEqual([1, 3, 4, 5]);
    expect(kept.map((row) => row.item.id)).toEqual(["a", "c", "d", "e"]);
  });

  it("同番号只留先出现的那条，后面的也消耗名次", () => {
    const dup = [
      { id: "a", code: "X" },
      { id: "b", code: "x" },
      { id: "c", code: "Y" },
    ];
    const kept = rankScenes(dup, { keyOf: (row) => row.code.toLowerCase() });
    expect(kept.map((row) => row.item.id)).toEqual(["a", "c"]);
    expect(kept.map((row) => row.rank)).toEqual([1, 3]);
  });

  it("空番号不参与去重（不能把所有无番号的片并成一条）", () => {
    const noCode = [
      { id: "a", code: "" },
      { id: "b", code: "" },
    ];
    expect(rankScenes(noCode, { keyOf: (row) => row.code })).toHaveLength(2);
  });

  it("过滤与去重同时生效时，名次仍按原始下标", () => {
    const kept = rankScenes(rows, {
      keep: (row) => row.id !== "c",
      keyOf: (row) => (row.id === "e" ? "A-1" : row.code),
    });
    expect(kept.map((row) => [row.item.id, row.rank])).toEqual([
      ["a", 1],
      ["b", 2],
      ["d", 4],
    ]);
  });

  it("同一份原榜按不同性别偏好本地裁出新列表，名次仍按原榜跳号", () => {
    const scenes = [
      { id: "a", code: "X-1", performers: [{ gender: "FEMALE" }] },
      { id: "b", code: "X-2", performers: [{ gender: "MALE" }] },
      { id: "c", code: "X-3", performers: [{ gender: "FEMALE" }, { gender: "MALE" }] },
    ];
    const female = rankScenePreferences(scenes, { genders: ["FEMALE"], codeDedupe: false });
    expect(female.map((row) => [row.item.id, row.rank])).toEqual([
      ["a", 1],
      ["c", 3],
    ]);
    const male = rankScenePreferences(scenes, { genders: ["MALE"], codeDedupe: false });
    expect(male.map((row) => [row.item.id, row.rank])).toEqual([
      ["b", 2],
      ["c", 3],
    ]);
  });

  it("番号去重按本地开关生效", () => {
    const scenes = [
      { id: "a", code: "X-1", performers: [{ gender: "FEMALE" }] },
      { id: "b", code: "x-1", performers: [{ gender: "FEMALE" }] },
      { id: "c", code: "X-2", performers: [{ gender: "FEMALE" }] },
    ];
    const off = rankScenePreferences(scenes, { genders: ["FEMALE"], codeDedupe: false });
    expect(off.map((row) => row.item.id)).toEqual(["a", "b", "c"]);
    const on = rankScenePreferences(scenes, { genders: ["FEMALE"], codeDedupe: true });
    expect(on.map((row) => [row.item.id, row.rank])).toEqual([
      ["a", 1],
      ["c", 3],
    ]);
  });

  it("热门演员榜按性别过滤时保留源站顺序与原始名次", () => {
    const performers = [
      { id: "p1", gender: "MALE" },
      { id: "p2", gender: "FEMALE" },
      { id: "p3", gender: "FEMALE" },
      { id: "p4", gender: "MALE" },
      { id: "p5", gender: "FEMALE" },
    ];
    const kept = rankScenes(performers, {
      keep: (row) => row.gender === "FEMALE",
      keyOf: (row) => row.id,
    });
    expect(kept.map((row) => [row.item.id, row.rank])).toEqual([
      ["p2", 2],
      ["p3", 3],
      ["p5", 5],
    ]);
  });
});

/** 名次：取源站原始位次（过滤/去重之前），被剔掉的条目让编号跳号，排序不重编 */
import { describe, expect, it } from "vitest";
import { rankScenes } from "../../../src/domain/rank";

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
});

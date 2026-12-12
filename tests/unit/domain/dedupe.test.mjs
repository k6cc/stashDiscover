/** 去重与合并：番号开关、多源按 id 合并、在库过滤 */
import { describe, expect, it } from "vitest";
import { dedupeByCode, filterOwned, mergeById } from "../../../src/domain/dedupe";

describe("同番号合并", () => {
  const rows = [
    { id: "a", code: "ABC-001" },
    { id: "b", code: "abc-001 " },
    { id: "c", code: "X-9" },
    { id: "d", code: "" },
    { id: "e", code: "" },
  ];

  it("开关打开：同番号（忽略大小写/空白）只留先出现的", () => {
    expect(dedupeByCode(rows, (row) => row.code, true).map((row) => row.id)).toEqual([
      "a",
      "c",
      "d",
      "e",
    ]);
  });

  it("开关关闭：原样返回（欧美站 code 不可靠，默认关）", () => {
    expect(dedupeByCode(rows, (row) => row.code, false).map((row) => row.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("空番号不合并", () => {
    const kept = dedupeByCode(rows, (row) => row.code, true);
    expect(kept.filter((row) => row.code === "")).toHaveLength(2);
  });
});

describe("多源合并", () => {
  it("按 id 去重，先出现的源优先", () => {
    const merged = mergeById(
      [
        [
          { id: "1", host: "a" },
          { id: "2", host: "a" },
        ],
        [
          { id: "2", host: "b" },
          { id: "3", host: "b" },
        ],
      ],
      (row) => row.id,
    );
    expect(merged).toEqual([
      { id: "1", host: "a" },
      { id: "2", host: "a" },
      { id: "3", host: "b" },
    ]);
  });

  it("空 id 跳过（坏条目不能顶掉别人）", () => {
    expect(mergeById([[{ id: "" }, { id: "1" }]], (row) => row.id)).toEqual([{ id: "1" }]);
  });
});

describe("在库过滤", () => {
  it("只留未入库的", () => {
    const rows = [
      { id: "1", owned: true },
      { id: "2", owned: false },
    ];
    expect(filterOwned(rows, (row) => row.owned).map((row) => row.id)).toEqual(["2"]);
  });
});

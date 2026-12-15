/** 去重：番号开关 */
import { describe, expect, it } from "vitest";
import { dedupeByCode } from "../../../src/domain/dedupe";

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

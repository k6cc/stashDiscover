/** 展示格式：时长 / 名次 / 本地日期 */
import { describe, expect, it } from "vitest";
import { formatDuration, formatRank, localDate } from "../../../src/domain/format";

describe("时长", () => {
  it("不足 1 小时写 M:SS，够 1 小时写 H:MM:SS", () => {
    expect(formatDuration(95)).toBe("1:35");
    expect(formatDuration(600)).toBe("10:00");
    expect(formatDuration(3_725)).toBe("1:02:05");
  });

  it("0 / 负数 / 非数字返回空串（不画 0:00）", () => {
    expect(formatDuration(0)).toBe("");
    expect(formatDuration(-5)).toBe("");
    expect(formatDuration(Number.NaN)).toBe("");
  });
});

describe("名次", () => {
  it("正数写 #N；缺失或非正数不画", () => {
    expect(formatRank(1)).toBe("#1");
    expect(formatRank(42)).toBe("#42");
    expect(formatRank(0)).toBe("");
    expect(formatRank(undefined)).toBe("");
  });
});

describe("本地日期", () => {
  it("按本地时区写 YYYY-MM-DD（不能用 UTC，跨时区会差一天）", () => {
    expect(localDate(new Date(2026, 11, 13, 23, 30))).toBe("2026-12-13");
    expect(localDate(new Date(2026, 0, 2, 0, 5))).toBe("2026-01-02");
  });
});

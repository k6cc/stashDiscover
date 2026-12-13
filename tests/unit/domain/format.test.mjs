/** 展示格式：时长 / 名次 / 本地日期 / 年龄 / 国籍 */
import { describe, expect, it } from "vitest";
import {
  ageFromBirth,
  countryIso,
  formatDuration,
  formatRank,
  localDate,
} from "../../../src/domain/format";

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

describe("年龄", () => {
  const now = new Date(2026, 11, 13);

  it("生日未到不算这一年", () => {
    expect(ageFromBirth("2000-12-14", now)).toBe(25);
    expect(ageFromBirth("2000-12-13", now)).toBe(26);
  });

  it("字段残缺 / 未来的生日 / 超过 130 岁都不画", () => {
    expect(ageFromBirth("", now)).toBeNull();
    expect(ageFromBirth("2000-12", now)).toBeNull();
    expect(ageFromBirth("2030-01-01", now)).toBeNull();
    expect(ageFromBirth("1800-01-01", now)).toBeNull();
  });
});

describe("国籍", () => {
  it("ISO 码原样返回，全名查兜底表", () => {
    expect(countryIso("jp")).toBe("JP");
    expect(countryIso("Japan")).toBe("JP");
    expect(countryIso("UNITED STATES")).toBe("US");
  });

  it("空值 / 认不出的写法返回空串（不画国旗）", () => {
    expect(countryIso("")).toBe("");
    expect(countryIso("Atlantis")).toBe("");
  });
});

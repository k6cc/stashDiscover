/** 性别偏好：默认女+跨女、坏值回默认、场景层至少一人、演员榜未知剔除、TPDB 放行 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GENDERS,
  normalizeGenders,
  performerPassesGender,
  scenePassesGender,
} from "../../../src/domain/gender";

describe("偏好归一化", () => {
  it("缺省 / 空数组 / 全脏值 → 默认「女 + 跨女」", () => {
    expect(DEFAULT_GENDERS).toEqual(["FEMALE", "TRANSGENDER_FEMALE"]);
    expect(normalizeGenders(undefined)).toEqual([...DEFAULT_GENDERS]);
    expect(normalizeGenders([])).toEqual([...DEFAULT_GENDERS]);
    expect(normalizeGenders(["nope", "", 42])).toEqual([...DEFAULT_GENDERS]);
  });

  it("大小写与去重", () => {
    expect(normalizeGenders(["male", "MALE", " NON_BINARY "])).toEqual(["MALE", "NON_BINARY"]);
  });
});

describe("场景层", () => {
  const allowed = ["FEMALE"];

  it("至少一位演员符合就收（多人场景不因为混了男性被整条丢掉）", () => {
    expect(scenePassesGender([{ gender: "MALE" }, { gender: "FEMALE" }], allowed)).toBe(true);
  });

  it("全都不符合才丢", () => {
    expect(scenePassesGender([{ gender: "MALE" }], allowed)).toBe(false);
  });

  it("没有演员的条目放行；未知性别不算符合", () => {
    expect(scenePassesGender([], allowed)).toBe(true);
    expect(scenePassesGender([{ gender: "" }], allowed)).toBe(false);
  });

  it("allowUnknown（TPDB 不返性别）时未知放行", () => {
    expect(scenePassesGender([{ gender: "" }], allowed, true)).toBe(true);
    expect(scenePassesGender([{ gender: null }], allowed, true)).toBe(true);
  });

  it("偏好为空 = 不过滤", () => {
    expect(scenePassesGender([{ gender: "MALE" }], [])).toBe(true);
  });
});

describe("热门演员榜", () => {
  const allowed = ["FEMALE"];

  it("未知性别剔除（未知档没法判断，放进去等于无视偏好）", () => {
    expect(performerPassesGender(null, allowed)).toBe(false);
    expect(performerPassesGender("", allowed)).toBe(false);
  });

  it("符合的留下，不符合的剔除", () => {
    expect(performerPassesGender("FEMALE", allowed)).toBe(true);
    expect(performerPassesGender("male", allowed)).toBe(false);
  });

  it("TPDB 这种不返性别的源放行未知", () => {
    expect(performerPassesGender(null, allowed, true)).toBe(true);
  });
});

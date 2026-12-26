/** 封面候选与失败负缓存纯规则（V2 同口径） */
import { describe, expect, it } from "vitest";
import {
  COVER_FAIL_RETRY_MS,
  COVER_FAIL_TTL_MS,
  coverCandidates,
  coverFailAt,
  isAnimatedCover,
  normalizeCoverFailMap,
  planCover,
  recentlyCoverFailed,
  riskyCoverFirst,
  withCoverFailure,
  withoutCoverFailure,
} from "../../../src/domain/cover";

const NOW = 1_800_000_000_000;
const A = "https://img.a.test/1.jpg";
const B = "https://img.b.test/2.jpg";
const C = "https://img.a.test/3.jpg";

describe("封面候选", () => {
  it("去空、去重并保留顺序", () => {
    expect(coverCandidates([" " + A, A, "", null, B])).toEqual([A, B]);
    expect(coverCandidates(undefined)).toEqual([]);
  });

  it("动图识别 gif / webp（带查询串也算）", () => {
    expect(isAnimatedCover("https://x/1.gif?w=1")).toBe(true);
    expect(isAnimatedCover("https://x/1.WEBP#a")).toBe(true);
    expect(isAnimatedCover("https://x/1.jpg")).toBe(false);
  });

  it("风险首图：首图动图或与第二张不同域；单图不算", () => {
    expect(riskyCoverFirst([A, B])).toBe(true); // 跨域
    expect(riskyCoverFirst([A, C])).toBe(false); // 同域静态
    expect(riskyCoverFirst(["https://img.a.test/1.gif", A])).toBe(true);
    expect(riskyCoverFirst([A])).toBe(false);
  });
});

describe("失败负缓存", () => {
  it("TTL 12 小时；过期返回 0", () => {
    const map = { [A]: NOW };
    expect(coverFailAt(map, A, NOW + 1000)).toBe(NOW);
    expect(coverFailAt(map, A, NOW + COVER_FAIL_TTL_MS + 1)).toBe(0);
    expect(coverFailAt(map, B, NOW)).toBe(0);
  });

  it("10 分钟重试窗口", () => {
    const map = { [A]: NOW };
    expect(recentlyCoverFailed(A, map, NOW + COVER_FAIL_RETRY_MS - 1)).toBe(true);
    expect(recentlyCoverFailed(A, map, NOW + COVER_FAIL_RETRY_MS)).toBe(false);
  });

  it("写入清理与旧失败项归一", () => {
    const next = withCoverFailure({ old: NOW - COVER_FAIL_TTL_MS - 1 }, A, NOW);
    expect(next).toEqual({ [A]: NOW });
    expect(withoutCoverFailure(next, A, NOW)).toEqual({});
    expect(normalizeCoverFailMap(null, NOW)).toEqual({});
    expect(normalizeCoverFailMap({ [A]: "x", [B]: NOW }, NOW)).toEqual({ [B]: NOW });
  });
});

describe("planCover", () => {
  it("风险首图：首帧用后备图，风险首图留给后台探测", () => {
    const plan = planCover([A, B, C], {}, NOW);
    expect(plan.risky).toBe(A);
    expect(plan.rest).toEqual([B, C]);
    expect(plan.initial).toBe(B);
  });

  it("同域静态首图：直接用它，不探测", () => {
    const plan = planCover([A, C], {}, NOW);
    expect(plan.risky).toBe("");
    expect(plan.rest).toEqual([A, C]);
    expect(plan.initial).toBe(A);
  });

  it("10 分钟内失败过的首图不再探测，首帧跳到下一张可用图", () => {
    const plan = planCover([A, B], { [A]: NOW - 1000, [B]: NOW - 1000 }, NOW);
    expect(plan.risky).toBe("");
    expect(plan.rest).toEqual([B]);
    expect(plan.initial).toBe(B);
  });

  it("所有候选失败时仍返回后备候选，交给 UI 显示占位", () => {
    const plan = planCover([A, B], { [A]: NOW, [B]: NOW }, NOW);
    expect(plan.rest).toEqual([B]);
    expect(plan.initial).toBe(B);
  });
});

/** 关注轮询节流：首次必拉、6 小时内不拉、到点再拉、force 绕过、状态归一化 */
import { describe, expect, it } from "vitest";
import { nextPollState, normalizePollState, pollDue, POLL_MIN_MS } from "../../../src/core/poll";

const NOW = 1_800_000_000_000;

describe("轮询节流", () => {
  it("从未拉过 → 到点", () => {
    expect(pollDue(normalizePollState(null), NOW)).toBe(true);
    expect(pollDue({ lastAt: 0, genAt: 0, host: "" }, NOW)).toBe(true);
  });

  it("6 小时内 → 不拉；到 6 小时 → 再拉", () => {
    expect(pollDue({ lastAt: NOW - 1000, genAt: 0, host: "h" }, NOW)).toBe(false);
    expect(pollDue({ lastAt: NOW - POLL_MIN_MS, genAt: 0, host: "h" }, NOW)).toBe(true);
  });

  it("force 绕过 6 小时节流（刚导入关注）", () => {
    expect(pollDue({ lastAt: NOW - 1, genAt: 0, host: "h" }, NOW, true)).toBe(true);
  });

  it("状态归一化：脏值回 0，host 回空串", () => {
    expect(normalizePollState({ lastAt: "x", genAt: -5, host: 7 })).toEqual({
      lastAt: 0,
      genAt: 0,
      host: "",
    });
  });

  it("新状态：成功时写 genAt，没有新时间时保留旧值", () => {
    const previous = { lastAt: 1, genAt: 111, host: "old" };
    expect(nextPollState(previous, "h", 222, NOW)).toEqual({ lastAt: NOW, genAt: 222, host: "h" });
    expect(nextPollState(previous, "h", 0, NOW)).toEqual({ lastAt: NOW, genAt: 111, host: "h" });
  });
});

/** 后端关注角标：状态归一化、共享快照字段归一化（6h 计时由后端负责） */
import { describe, expect, it } from "vitest";
import { normalizeBackendBadge, normalizePollState, POLL_MIN_MS } from "../../../src/core/poll";

describe("关注角标状态", () => {
  it("状态归一化：脏值回 0，host 回空串", () => {
    expect(normalizePollState({ lastAt: "x", genAt: -5, host: 7 })).toEqual({
      lastAt: 0,
      genAt: 0,
      host: "",
    });
    expect(normalizePollState(null)).toEqual({ lastAt: 0, genAt: 0, host: "" });
  });

  it("后端快照归一化：非法/负数归零，保留 host 与 endpoint", () => {
    expect(
      normalizeBackendBadge({
        unread: "3",
        lastAt: -1,
        nextAt: "1800",
        genAt: "x",
        host: "stashdb.org",
        endpoint: "https://stashdb.org/graphql",
        updatedAt: 99,
        lastMs: "1234.6",
        lastOk: true,
        lastPollAt: 1700000000000,
        ok: true,
      }),
    ).toEqual({
      unread: 3,
      lastAt: 0,
      nextAt: 1800,
      genAt: 0,
      host: "stashdb.org",
      endpoint: "https://stashdb.org/graphql",
      updatedAt: 99,
      lastMs: 1235,
      lastOk: true,
      lastPollAt: 1700000000000,
    });
    expect(normalizeBackendBadge(null)).toEqual({
      unread: 0,
      lastAt: 0,
      nextAt: 0,
      genAt: 0,
      host: "",
      endpoint: "",
      updatedAt: 0,
      lastMs: 0,
      lastOk: false,
      lastPollAt: 0,
    });
  });

  it("6 小时轮询常量保持不变", () => {
    expect(POLL_MIN_MS).toBe(6 * 3600 * 1000);
  });
});

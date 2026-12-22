/** 网络状态统计：归一化、7 轮裁剪、占比与抖动/失败率指标 */
import { describe, expect, it } from "vitest";
import {
  appendNetworkRound,
  beginNetworkRound,
  cancelNetworkRound,
  claimNetworkRoundTask,
  finishBackgroundRound,
  finishNetworkRoundMirror,
  NETWORK_ROUND_LIMIT,
  NETWORK_SHARE_KEYS,
  networkModuleShares,
  normalizeNetworkStats,
  readNetworkStats,
  recordNetworkModule,
  recordNetworkSide,
  recordServerOperation,
  summarizeNetworkStats,
} from "../../../src/store/network-stats";

function round(totalMs, extra = {}) {
  return {
    at: 1000,
    totalMs,
    ok: true,
    requests: 2,
    failures: 0,
    modules: {},
    ...extra,
  };
}

describe("网络状态归一化", () => {
  it("丢弃坏轮次 / 未知模块 / 负数，只保留最近 7 轮", () => {
    const raw = {
      modules: {
        latest: { ms: 12.4, ok: true, at: 100 },
        trending: { ms: -5, ok: true, at: 100 },
        nope: { ms: 9, ok: true, at: 100 },
      },
      rounds: [
        { totalMs: "bad" },
        ...Array.from({ length: 9 }, (_, i) => ({
          at: i + 1,
          totalMs: (i + 1) * 100,
          ok: true,
          requests: 2,
          failures: 0,
        })),
      ],
    };
    const stats = normalizeNetworkStats(raw);
    expect(stats.modules.latest).toEqual({ ms: 12, ok: true, at: 100 });
    expect(stats.modules.trending).toBeUndefined();
    expect(stats.modules.nope).toBeUndefined();
    expect(stats.rounds).toHaveLength(NETWORK_ROUND_LIMIT);
    expect(stats.rounds[0].totalMs).toBe(300);
    expect(stats.rounds[6].totalMs).toBe(900);
  });

  it("缺失 requests/failures 时按模块统计补齐，失败轮标记 not ok", () => {
    const stats = normalizeNetworkStats({
      rounds: [
        {
          totalMs: 200,
          modules: { latest: { ms: 80, ok: false }, trending: { ms: 120, ok: true } },
        },
      ],
    });
    expect(stats.rounds[0].requests).toBe(2);
    expect(stats.rounds[0].failures).toBe(1);
    expect(stats.rounds[0].ok).toBe(false);
  });
});

describe("刷新轮次采样", () => {
  function withMemoryStorage(fn) {
    const map = new Map();
    const previous = globalThis.window;
    globalThis.window = {
      localStorage: {
        getItem: (key) => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => map.set(key, String(value)),
        removeItem: (key) => map.delete(key),
      },
    };
    try {
      return fn();
    } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
  }

  it("镜像 + 所有任务完成后写入一轮；失败任务计入失败率", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound();
      const finishA = claimNetworkRoundTask(token);
      const finishB = claimNetworkRoundTask(token);
      finishA("trending", 120, true);
      finishNetworkRoundMirror(token, 50, true);
      expect(readNetworkStats().rounds).toHaveLength(0);
      recordNetworkModule("trending", 120, true);
      finishB("studios", 80, false);
      const stats = readNetworkStats();
      expect(stats.rounds).toHaveLength(1);
      expect(stats.rounds[0].requests).toBe(3);
      expect(stats.rounds[0].failures).toBe(1);
      expect(stats.rounds[0].ok).toBe(false);
      expect(stats.rounds[0].modules.latest).toEqual({ ms: 50, ok: true });
      expect(stats.modules.latest).toMatchObject({ ms: 50, ok: true });
      expect(stats.modules.trending).toMatchObject({ ms: 120, ok: true });
    });
  });

  it("镜像失败立即收尾并记一次失败请求", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound();
      finishNetworkRoundMirror(token, 400, false);
      const round = readNetworkStats().rounds[0];
      expect(round).toMatchObject({ ok: false, requests: 1, failures: 1 });
      expect(round.modules.latest).toEqual({ ms: 400, ok: false });
    });
  });

  it("取消的轮次不写入历史，后续任务完成也不会补写", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound();
      const finishTask = claimNetworkRoundTask(token);
      cancelNetworkRound(token);
      finishNetworkRoundMirror(token, 100, true);
      finishTask("trending", 100, true);
      expect(readNetworkStats().rounds).toHaveLength(0);
    });
  });

  it("后台更新轮次：任务完成后落盘并带 background 标记；无真实请求不记", () => {
    withMemoryStorage(() => {
      const empty = beginNetworkRound({ background: true });
      finishBackgroundRound(empty);
      expect(readNetworkStats().rounds).toHaveLength(0);

      const token = beginNetworkRound({ background: true });
      const finishTask = claimNetworkRoundTask(token);
      finishBackgroundRound(token);
      expect(readNetworkStats().rounds).toHaveLength(0);
      finishTask("trending", 120, true);
      const rounds = readNetworkStats().rounds;
      expect(rounds).toHaveLength(1);
      expect(rounds[0]).toMatchObject({
        background: true,
        requests: 1,
        modules: { trending: { ms: 120, ok: true } },
      });
    });
  });

  it("服务端操作耗时累加到当前轮并同步到 side.server；侧项不计入模块占比", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound();
      recordServerOperation(40, true);
      recordServerOperation(30, false);
      const finishTask = claimNetworkRoundTask(token);
      finishNetworkRoundMirror(token, 100, true);
      recordNetworkModule("trending", 90, true);
      finishTask("trending", 90, true);
      const stats = readNetworkStats();
      expect(stats.rounds[0].serverMs).toBe(70);
      expect(stats.side.server).toMatchObject({ ms: 70, ok: false });
      const shares = networkModuleShares(stats);
      expect(shares.map((item) => item.key)).toEqual(["latest", "trending"]);
      expect(shares[0].pct).toBeCloseTo((100 / 190) * 100, 5);
    });
  });

  it("track:false 的首屏轮次不计刷新耗时，但服务端耗时仍单独更新", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound({ background: true, track: false });
      const finishTask = claimNetworkRoundTask(token);
      recordServerOperation(55, true);
      finishBackgroundRound(token);
      finishTask("latest", 80, true);
      const stats = readNetworkStats();
      expect(stats.rounds).toHaveLength(0);
      expect(stats.side.server).toMatchObject({ ms: 55, ok: true });
    });
  });

  it("关注轮询耗时单独记录，可归一化读回", () => {
    withMemoryStorage(() => {
      recordNetworkSide("followPoll", 321.6, true, 1700000000000);
      const stats = readNetworkStats();
      expect(stats.side.followPoll).toEqual({ ms: 322, ok: true, at: 1700000000000 });
      const normalized = normalizeNetworkStats({
        side: { followPoll: { ms: 99, ok: false, at: 5 }, nope: { ms: 1 } },
      });
      expect(normalized.side.followPoll).toEqual({ ms: 99, ok: false, at: 5 });
      expect(normalized.side.nope).toBeUndefined();
    });
  });
});

describe("网络状态指标", () => {
  it("追加只保留最近 7 轮且不修改原对象", () => {
    let stats = { modules: {}, rounds: [] };
    for (let i = 1; i <= 8; i += 1) stats = appendNetworkRound(stats, round(i * 100));
    expect(stats.rounds).toHaveLength(7);
    expect(stats.rounds[0].totalMs).toBe(200);
    expect(stats.rounds[6].totalMs).toBe(800);
  });

  it("抖动 = 相邻总耗时差均值；失败率 = 失败请求 / 总请求（近 7 轮）", () => {
    const stats = normalizeNetworkStats({
      modules: { latest: { ms: 40, ok: true, at: 1 }, trending: { ms: 360, ok: true, at: 1 } },
      rounds: [
        round(100, { requests: 2, failures: 0 }),
        round(300, { requests: 4, failures: 2 }),
        round(500, { requests: 4, failures: 0 }),
      ],
    });
    const summary = summarizeNetworkStats(stats);
    expect(summary.latestMs).toBe(500);
    expect(summary.avgMs).toBe(300);
    expect(summary.jitterMs).toBe(200);
    expect(summary.requests).toBe(10);
    expect(summary.failures).toBe(2);
    expect(summary.failPct).toBe(20);
    expect(summary.slowest).toEqual({ key: "trending", ms: 360 });
  });

  it("单轮没有抖动；无请求时失败率为 null", () => {
    const summary = summarizeNetworkStats(
      normalizeNetworkStats({ rounds: [round(120, { requests: 0, failures: 0 })] }),
    );
    expect(summary.jitterMs).toBeNull();
    expect(summary.failPct).toBeNull();
  });

  it("模块占比按耗时归一；全 0 耗时等份显示", () => {
    const shares = networkModuleShares(
      normalizeNetworkStats({
        modules: { latest: { ms: 100, ok: true, at: 1 }, studios: { ms: 300, ok: false, at: 1 } },
      }),
    );
    expect(shares.map((item) => item.key)).toEqual(["latest", "studios"]);
    expect(shares[0].pct).toBe(25);
    expect(shares[1].pct).toBe(75);
    expect(shares[0].weight + shares[1].weight).toBeCloseTo(1, 6);
    expect(shares[1].ok).toBe(false);

    const zero = networkModuleShares(
      normalizeNetworkStats({
        modules: { latest: { ms: 0, ok: true, at: 1 }, studios: { ms: 0, ok: true, at: 1 } },
      }),
    );
    expect(zero[0].pct).toBe(0);
    expect(zero[0].weight).toBeCloseTo(0.5, 6);
  });

  it("累计热门按需加载：不计入模块占比、最慢模块与占比键集合", () => {
    expect(NETWORK_SHARE_KEYS).not.toContain("popular");
    const stats = normalizeNetworkStats({
      modules: {
        latest: { ms: 100, ok: true, at: 1 },
        popular: { ms: 5000, ok: true, at: 1 },
        studios: { ms: 300, ok: true, at: 1 },
      },
    });
    const shares = networkModuleShares(stats);
    expect(shares.map((item) => item.key)).toEqual(["latest", "studios"]);
    expect(shares[0].pct).toBe(25);
    expect(shares[1].pct).toBe(75);
    expect(summarizeNetworkStats(stats).slowest).toEqual({ key: "studios", ms: 300 });
  });
});

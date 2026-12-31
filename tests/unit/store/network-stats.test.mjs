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
  networkStatsEpoch,
  normalizeNetworkStats,
  readNetworkStats,
  recordCoStarLookup,
  recordFollowPoll,
  recordNetworkModule,
  recordNetworkSide,
  recordSyncFetchModule,
  resetNetworkStats,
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

  it("保留共同出演已记录标记，缺失时视为未记录", () => {
    expect(normalizeNetworkStats({ costarsSeen: true }).costarsSeen).toBe(true);
    expect(normalizeNetworkStats({ costarsSeen: "yes" }).costarsSeen).toBeUndefined();
    expect(normalizeNetworkStats({}).costarsSeen).toBeUndefined();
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

  it("旧版遗留的后台轮次读取时丢弃，新口径自动更新轮次保留", () => {
    const legacy = normalizeNetworkStats({
      rounds: [
        round(120, { background: true, requests: 1 }),
        round(240, { background: true, autoUpdate: true, requests: 4 }),
      ],
    });
    expect(legacy.rounds).toHaveLength(1);
    expect(legacy.rounds[0]).toMatchObject({
      totalMs: 240,
      background: true,
      autoUpdate: true,
    });
  });

  it("轮次 id 只保留非空字符串，旧轮次无 id 仍可读", () => {
    const stats = normalizeNetworkStats({
      rounds: [round(100), round(200, { id: "  round-1  " }), round(300, { id: "   " })],
    });
    expect(stats.rounds[0].id).toBeUndefined();
    expect(stats.rounds[1].id).toBe("round-1");
    expect(stats.rounds[2].id).toBeUndefined();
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
      expect(token.id).not.toBe("");
      const finishA = claimNetworkRoundTask(token);
      const finishB = claimNetworkRoundTask(token);
      finishA("trending", 120, true);
      finishNetworkRoundMirror(token, 50, true);
      expect(readNetworkStats().rounds).toHaveLength(0);
      recordNetworkModule("trending", 120, true);
      finishB("studios", 80, false);
      const stats = readNetworkStats();
      expect(stats.rounds).toHaveLength(1);
      expect(stats.rounds[0].id).toBe(token.id);
      expect(stats.rounds[0].requests).toBe(3);
      expect(stats.rounds[0].failures).toBe(1);
      expect(stats.rounds[0].ok).toBe(false);
      expect(stats.rounds[0].modules.latest).toEqual({ ms: 50, ok: true });
      // 整轮刷新的 latest 只进 rounds；模块采样必须来自真正的 sync_fetch fetchMs
      expect(stats.modules.latest).toBeUndefined();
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

  it("后台自动更新轮次：任务完成后落盘并带 background/autoUpdate 标记；无真实请求不记", () => {
    withMemoryStorage(() => {
      const empty = beginNetworkRound({ background: true, autoUpdate: true });
      finishBackgroundRound(empty);
      expect(readNetworkStats().rounds).toHaveLength(0);

      const token = beginNetworkRound({ background: true, autoUpdate: true });
      const finishTask = claimNetworkRoundTask(token);
      finishBackgroundRound(token);
      expect(readNetworkStats().rounds).toHaveLength(0);
      finishTask("trending", 120, true);
      const rounds = readNetworkStats().rounds;
      expect(rounds).toHaveLength(1);
      expect(rounds[0]).toMatchObject({
        background: true,
        autoUpdate: true,
        requests: 1,
        modules: { trending: { ms: 120, ok: true } },
      });
    });
  });

  it("自动更新轮次可先挂镜像、hold 不关闸，再由后台数据集任务收尾成同一轮", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound({ background: true, autoUpdate: true });
      finishNetworkRoundMirror(token, 150, true, true);
      expect(readNetworkStats().rounds).toHaveLength(0);
      const finishTask = claimNetworkRoundTask(token);
      finishBackgroundRound(token);
      expect(readNetworkStats().rounds).toHaveLength(0);
      finishTask("studios", 80, true);
      const rounds = readNetworkStats().rounds;
      expect(rounds).toHaveLength(1);
      expect(rounds[0]).toMatchObject({ background: true, autoUpdate: true, requests: 2 });
      expect(Object.keys(rounds[0].modules).sort()).toEqual(["latest", "studios"]);
    });
  });

  it("侧项服务端通信延迟与关注轮询不计入模块占比", () => {
    withMemoryStorage(() => {
      recordNetworkSide("server", 18.4, true, 1700000000100);
      recordFollowPoll(321.6, true, 1700000000200);
      recordCoStarLookup(456.7, true);
      const stats = readNetworkStats();
      expect(stats.side.server).toEqual({ ms: 18, ok: true, at: 1700000000100 });
      expect(stats.side.followPoll).toEqual({ ms: 322, ok: true, at: 1700000000200 });
      expect(stats.side.costars).toMatchObject({ ms: 457, ok: true });
      expect(stats.side.costars.at).toBeGreaterThan(0);
      recordNetworkModule("latest", 100, true);
      recordNetworkModule("trending", 90, true);
      const shares = networkModuleShares(readNetworkStats());
      expect(shares.map((item) => item.key)).toEqual(["latest", "trending"]);
      expect(shares[0].pct).toBeCloseTo((100 / 190) * 100, 5);
    });
  });

  it("共同出演未补查时清掉旧耗时，重置后在途结果不回填", () => {
    withMemoryStorage(() => {
      recordCoStarLookup(900, true);
      expect(readNetworkStats().costarsSeen).toBe(true);
      const epoch = networkStatsEpoch();
      recordCoStarLookup(null, true, epoch);
      expect(readNetworkStats().side.costars).toBeUndefined();
      expect(readNetworkStats().costarsSeen).toBe(true);
      recordCoStarLookup(500, true, epoch);
      expect(readNetworkStats().side.costars).toMatchObject({ ms: 500, ok: true });
      resetNetworkStats();
      expect(readNetworkStats().costarsSeen).toBeUndefined();
      recordCoStarLookup(300, true, epoch);
      expect(readNetworkStats().side.costars).toBeUndefined();
      expect(readNetworkStats().costarsSeen).toBeUndefined();
      recordCoStarLookup(null, true);
      expect(readNetworkStats().costarsSeen).toBe(true);
    });
  });

  it("track:false 的首屏轮次不写刷新耗时", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound({ background: true, track: false });
      const finishTask = claimNetworkRoundTask(token);
      finishBackgroundRound(token);
      finishTask("latest", 80, true);
      const stats = readNetworkStats();
      expect(stats.rounds).toHaveLength(0);
    });
  });

  it("关注轮询耗时单独记录，可归一化读回", () => {
    withMemoryStorage(() => {
      expect(recordFollowPoll(321.6, true, 1700000000000)).toBe(true);
      const stats = readNetworkStats();
      expect(stats.side.followPoll).toEqual({ ms: 322, ok: true, at: 1700000000000 });
      const normalized = normalizeNetworkStats({
        side: { followPoll: { ms: 99, ok: false, at: 5 }, nope: { ms: 1 } },
      });
      expect(normalized.side.followPoll).toEqual({ ms: 99, ok: false, at: 5 });
      expect(normalized.side.nope).toBeUndefined();
    });
  });

  it("重置后旧关注轮询快照不复活，只有更新的真实轮询才写入", () => {
    withMemoryStorage(() => {
      recordFollowPoll(200, true, 1000);
      resetNetworkStats();
      expect(readNetworkStats().side.followPoll).toBeUndefined();
      expect(recordFollowPoll(200, true, 1000)).toBe(false);
      expect(readNetworkStats().side.followPoll).toBeUndefined();
      expect(recordFollowPoll(260, true, 2000)).toBe(true);
      expect(readNetworkStats().side.followPoll).toEqual({ ms: 260, ok: true, at: 2000 });
    });
  });

  it("重置时未知旧轮询时间则把首个快照当基线忽略，随后新轮询才记录", () => {
    withMemoryStorage(() => {
      resetNetworkStats();
      expect(readNetworkStats().followPollBaselinePending).toBe(true);
      expect(recordFollowPoll(500, true, 5000)).toBe(false);
      expect(readNetworkStats().side.followPoll).toBeUndefined();
      expect(readNetworkStats().followPollBaselinePending).toBeUndefined();
      expect(recordFollowPoll(500, true, 5000)).toBe(false);
      expect(recordFollowPoll(180, true, 6000)).toBe(true);
      expect(readNetworkStats().side.followPoll).toEqual({ ms: 180, ok: true, at: 6000 });
    });
  });

  it("sync_fetch 回源耗时按 fetchMs 记录，reset 后在途采样被丢弃", () => {
    withMemoryStorage(() => {
      const epoch = networkStatsEpoch();
      recordSyncFetchModule("latest", { fetchMs: 123.6, waitMs: 50.4, ok: true }, epoch);
      expect(readNetworkStats().modules.latest).toMatchObject({
        ms: 124,
        waitMs: 50,
        ok: true,
      });
      recordSyncFetchModule("studios", { ok: false }, epoch);
      expect(readNetworkStats().modules.studios).toBeUndefined();
      resetNetworkStats();
      recordSyncFetchModule("latest", { fetchMs: 300, ok: true }, epoch);
      expect(readNetworkStats().modules.latest).toBeUndefined();
    });
  });

  it("waitMs 与源站耗时分开保存、归一化并随占比返回；0 不写入", () => {
    const stats = normalizeNetworkStats({
      modules: {
        latest: { ms: 100, waitMs: 60.4, ok: true, at: 1 },
        trending: { ms: 80, waitMs: 0, ok: true, at: 1 },
      },
    });
    expect(stats.modules.latest.waitMs).toBe(60);
    expect(stats.modules.trending.waitMs).toBeUndefined();
    const shares = networkModuleShares(stats);
    expect(shares.find((item) => item.key === "latest")?.waitMs).toBe(60);
    expect(shares.find((item) => item.key === "trending")?.waitMs).toBeUndefined();
    withMemoryStorage(() => {
      recordNetworkModule("latest", 100, true, 75);
      expect(readNetworkStats().modules.latest).toMatchObject({ ms: 100, waitMs: 75 });
    });
  });

  it("重置清空已存记录，并作废进行中的轮次", () => {
    withMemoryStorage(() => {
      const token = beginNetworkRound({ background: true, autoUpdate: true });
      const finishTask = claimNetworkRoundTask(token);
      recordNetworkModule("trending", 120, true);
      recordNetworkSide("server", 20, true, 1700000000000);
      recordFollowPoll(321, true, 1700000000000);
      resetNetworkStats();
      finishNetworkRoundMirror(token, 100, true, true);
      finishBackgroundRound(token);
      finishTask("trending", 120, true);
      const stats = readNetworkStats();
      expect(stats.modules).toEqual({});
      expect(stats.rounds).toHaveLength(0);
      expect(stats.side).toEqual({});
      expect(stats.followPollAfter).toBe(1700000000000);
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

  it("抖动 = 相邻且模块集合相同的轮次总耗时差均值；最慢模块取最近一次采样", () => {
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
    expect(summary.slowest).toEqual({ key: "trending", ms: 360 });
  });

  it("相邻轮次模块集合不同时不计入抖动", () => {
    const stats = normalizeNetworkStats({
      rounds: [
        round(100, {
          modules: { latest: { ms: 50, ok: true }, trending: { ms: 50, ok: true } },
        }),
        round(400, {
          modules: { latest: { ms: 100, ok: true }, studios: { ms: 100, ok: true } },
        }),
        round(600, {
          modules: { latest: { ms: 100, ok: true }, studios: { ms: 100, ok: true } },
        }),
      ],
    });
    const summary = summarizeNetworkStats(stats);
    expect(summary.jitterMs).toBe(200);
    expect(summary.latestMs).toBe(600);
  });

  it("单轮没有抖动", () => {
    const summary = summarizeNetworkStats(
      normalizeNetworkStats({ rounds: [round(120, { requests: 0, failures: 0 })] }),
    );
    expect(summary.jitterMs).toBeNull();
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

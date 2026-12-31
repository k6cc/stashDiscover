/**
 * 源接入层：假插件后端 + 真实响应夹具。浏览器只负责参数与错误分类映射，
 * 限速、429 重试与 UA 都在后端（由 Python 单测覆盖）。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  findPerformer,
  performerDetail,
  performerPortraits,
  sceneList,
  trendingPerformers,
  trendingScenes,
} from "../../../src/api/box";
import { createSourceContext } from "../../../src/api/context";
import { normalizeTpdbGender } from "../../../src/api/tpdb";
import { createRequestMeter } from "../../../src/api/transport";
import { discoveryTimeout, tabPageTimeout } from "../../../src/core/timeouts";

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

function ok(body, extra = {}) {
  return { ok: true, body, fetchMs: 10, requests: 1, ...extra };
}

function fail(failure) {
  return { ok: false, failure };
}

function fakeBackend(handler) {
  const calls = [];
  const invoke = async (args) => {
    calls.push(args);
    return handler(args, calls.length - 1);
  };
  return { calls, invoke };
}

function contextFor(handler, extra = {}) {
  const sleeps = [];
  const { calls, invoke } = fakeBackend(handler);
  const ctx = createSourceContext({
    invoke,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { ctx, calls, sleeps };
}

const BOX = { name: "stashdb", endpoint: "https://stashdb.test/graphql", apiKey: "key" };
const TPDB = { name: "theporndb", endpoint: "https://theporndb.net/graphql", apiKey: "key" };

const PERF = "33333333-3333-4333-8333-333333333333";
const INPUT = {
  performers: { value: [PERF], modifier: "INCLUDES" },
  sort: "DATE",
  direction: "DESC",
  page: 1,
  per_page: 10,
};

describe("场景列表", () => {
  it("成功：按 source 查询、字段归一（null 变空串）", async () => {
    const page = fixture("box-scene-page.json");
    const { ctx, calls } = contextFor(() => ok({ data: { queryScenes: page } }));

    const result = await sceneList(BOX, INPUT, { ctx });

    expect(result.count).toBe(2);
    expect(result.scenes).toHaveLength(2);
    expect(result.scenes[0].performer).toBeUndefined();
    expect(result.scenes[0].performers[0].performer.gender).toBe("FEMALE");
    expect(result.scenes[1].details).toBe("");
    expect(result.scenes[1].studio).toBeNull();
    expect(result.hasMore).toBe(false);

    expect(calls).toHaveLength(1);
    expect(calls[0].mode).toBe("box_gql");
    expect(calls[0].endpoint).toBe(BOX.endpoint);
    expect(calls[0].sourceEndpoint).toBe(BOX.endpoint);
    expect(calls[0].apiKey).toBe("key");
    expect(calls[0].variables.input.performers.value).toEqual([PERF]);
    expect(calls[0].variables.input.date).toBeUndefined();
  });

  it("空结果：queryScenes 为 null 时给 0 条，不报错", async () => {
    const { ctx } = contextFor(() => ok({ data: { queryScenes: null } }));
    const result = await sceneList(BOX, INPUT, { ctx });
    expect(result.count).toBe(0);
    expect(result.scenes).toEqual([]);
  });

  it("GraphQL 报错 → graphql 分类（不重试）", async () => {
    const { ctx, calls } = contextFor(() => ok({ errors: [{ message: "boom" }] }));
    await expect(sceneList(BOX, INPUT, { ctx })).rejects.toMatchObject({ kind: "graphql" });
    expect(calls).toHaveLength(1);
  });

  it("后端返回解析失败 → parse 分类", async () => {
    const { ctx, calls } = contextFor(() =>
      fail({ kind: "parse", message: "non-JSON response", status: 200, body: "<html>" }),
    );
    await expect(sceneList(BOX, INPUT, { ctx })).rejects.toMatchObject({ kind: "parse" });
    expect(calls).toHaveLength(1);
  });

  it("后端限流失败：保留状态与 retryAfterMs", async () => {
    const { ctx } = contextFor(() =>
      fail({ kind: "rate-limit", message: "HTTP 429", status: 429, retryAfterMs: 2000 }),
    );
    await expect(sceneList(BOX, INPUT, { ctx })).rejects.toMatchObject({
      kind: "rate-limit",
      status: 429,
      retryAfterMs: 2000,
    });
  });

  it("meter 按后端回报的 fetchMs、waitMs 与请求次数累计", async () => {
    const page = fixture("box-scene-page.json");
    const { ctx } = contextFor(() =>
      ok({ data: { queryScenes: page } }, { fetchMs: 65, waitMs: 25, requests: 2 }),
    );
    const meter = createRequestMeter();
    const result = await sceneList(BOX, INPUT, { ctx, meter });
    expect(result.count).toBe(2);
    expect(meter.requests).toBe(2);
    expect(meter.ms).toBe(65);
    expect(meter.waitMs).toBe(25);
  });

  it("带轮次 id 的 meter 把 statsRound 透传给后端，无轮次不带", async () => {
    const page = fixture("box-scene-page.json");
    const { ctx, calls } = contextFor(() => ok({ data: { queryScenes: page } }));
    await sceneList(BOX, INPUT, { ctx, meter: createRequestMeter("round-1") });
    await sceneList(BOX, INPUT, { ctx });
    expect(calls[0].statsRound).toBe("round-1");
    expect(calls[1].statsRound).toBeUndefined();
  });

  it("后端失败也按 fetchMs、waitMs 与请求次数记账，供模块失败采样", async () => {
    const { ctx } = contextFor(() => ({
      ok: false,
      failure: { kind: "timeout", message: "timed out" },
      fetchMs: 80,
      waitMs: 120,
      requests: 2,
    }));
    const meter = createRequestMeter();
    await expect(sceneList(BOX, INPUT, { ctx, meter })).rejects.toMatchObject({
      kind: "timeout",
    });
    expect(meter.requests).toBe(2);
    expect(meter.ms).toBe(80);
    expect(meter.waitMs).toBe(120);
  });

  it("无计时字段的失败不记账，避免把预检错误当成一次网络请求", async () => {
    const { ctx } = contextFor(() => ({
      ok: false,
      failure: { kind: "blocked", message: "endpoint/query required" },
    }));
    const meter = createRequestMeter();
    await expect(sceneList(BOX, INPUT, { ctx, meter })).rejects.toMatchObject({
      kind: "blocked",
    });
    expect(meter.requests).toBe(0);
    expect(meter.ms).toBe(0);
    expect(meter.waitMs).toBe(0);
  });

  it("超时：后端归类为 timeout 并原样透传", async () => {
    const { ctx } = contextFor(() => fail({ kind: "timeout", message: "timed out" }));
    await expect(sceneList(BOX, INPUT, { ctx, timeoutMs: 30 })).rejects.toMatchObject({
      kind: "timeout",
    });
  });

  it("端点写成 http：等价端点重试一次并成功，改写被记住", async () => {
    const page = fixture("box-scene-page.json");
    const bad = { ...BOX, endpoint: "http://stashdb.test" };
    const { ctx, calls } = contextFor((args) => {
      if (String(args.endpoint).startsWith("http://")) {
        return fail({ kind: "unreachable", message: "Failed to fetch" });
      }
      return ok({ data: { queryScenes: page } });
    });

    const result = await sceneList(bad, INPUT, { ctx });

    expect(result.count).toBe(2);
    expect(ctx.rewrites.get(bad.endpoint)).toBe("https://stashdb.test/graphql");
    expect(calls.map((call) => call.endpoint)).toEqual([
      "http://stashdb.test",
      "https://stashdb.test/graphql",
    ]);
  });
});

describe("热门榜", () => {
  it("热门场景按源站位次原样返回（不重排）", async () => {
    const page = fixture("box-scene-page.json");
    const { ctx, calls } = contextFor(() => ok({ data: { queryScenes: page } }));

    const result = await trendingScenes(BOX, { ctx, perPage: 5 });

    expect(result.degraded).toBe(false);
    expect(result.scenes.map((scene) => scene.id)).toEqual(page.scenes.map((scene) => scene.id));
    expect(calls[0].variables.input.sort).toBe("TRENDING");
    expect(calls[0].variables.input.per_page).toBe(5);
  });

  it("热门演员：按性别偏好过滤并交错", async () => {
    const page = fixture("box-trending-performers.json");
    const { ctx, calls } = contextFor(() => ok({ data: { queryPerformers: page } }));

    const result = await trendingPerformers(BOX, { ctx, perPage: 2, genders: ["FEMALE"] });

    expect(result.degraded).toBe(false);
    expect(result.performers).toHaveLength(2);
    expect(result.performers.every((row) => row.gender === "FEMALE")).toBe(true);
    expect(result.performers[0].aliases).toEqual(["F1 Alias A", "F1 Alias B"]);
    expect(calls[0].query).toContain("aliases");
    expect(calls).toHaveLength(1);
  });

  it("热门演员：性别未知一律剔除，不够也不拿未知补位（原版口径）", async () => {
    const page = fixture("box-trending-performers.json");
    const { ctx } = contextFor((args) => {
      if (args.variables.input.gender) {
        return ok({ data: { queryPerformers: { performers: [] } } });
      }
      return ok({ data: { queryPerformers: page } });
    });

    const result = await trendingPerformers(BOX, { ctx, perPage: 24, genders: ["FEMALE"] });

    expect(result.degraded).toBe(true);
    expect(result.performers.every((row) => row.gender === "FEMALE")).toBe(true);
    expect(result.performers.some((row) => row.name === "Performer U1")).toBe(false);
  });

  it("热门演员：没给性别偏好时按默认「女 + 跨女」过滤", async () => {
    const page = fixture("box-trending-performers.json");
    const { ctx } = contextFor((args) => {
      const gender = args.variables.input.gender;
      const rows = gender
        ? page.performers.filter((row) => row.gender === gender)
        : page.performers;
      return ok({ data: { queryPerformers: { ...page, performers: rows } } });
    });

    const result = await trendingPerformers(BOX, { ctx, perPage: 24 });

    expect(result.performers.every((row) => row.gender === "FEMALE")).toBe(true);
    expect(result.performers.some((row) => row.name === "Performer M1")).toBe(false);
  });

  it("TPDB 没有热度榜：空 + degraded，一次请求都不发", async () => {
    const { ctx, calls } = contextFor(() => {
      throw new Error("不该发请求");
    });

    await expect(trendingScenes(TPDB, { ctx })).resolves.toEqual({ scenes: [], degraded: true });
    await expect(trendingPerformers(TPDB, { ctx })).resolves.toEqual({
      performers: [],
      degraded: true,
    });
    expect(calls).toHaveLength(0);
  });
});

describe("批量补演员头像与别名", () => {
  it("同一条 findPerformer 批查同时取 images 与 aliases，只发一次请求", async () => {
    const second = "70000000-0000-4000-8000-000000000002";
    const { ctx, calls } = contextFor(() =>
      ok({
        data: {
          p0: { images: [{ url: "https://img.example.test/p0.jpg" }], aliases: ["A1", " ", "A2"] },
          p1: { images: [], aliases: ["B1"] },
        },
      }),
    );

    const result = await performerPortraits(BOX, [PERF, second], { ctx });

    expect(calls).toHaveLength(1);
    expect(calls[0].query).toContain("aliases");
    expect(calls[0].query).toContain("images{url}");
    expect(result.failed).toEqual([]);
    expect(result.info[PERF]).toEqual({
      image: "https://img.example.test/p0.jpg",
      aliases: ["A1", "A2"],
    });
    expect(result.info[second]).toEqual({ image: "", aliases: ["B1"] });
  });

  it("失败的分块标记为 failed，不冒充「源站无头像」", async () => {
    const { ctx } = contextFor(() => ok({ errors: [{ message: "boom" }] }));

    const result = await performerPortraits(BOX, [PERF], { ctx });

    expect(result).toEqual({ info: {}, failed: [PERF] });
  });

  it("TPDB 没有 findPerformer：空表，一次请求都不发", async () => {
    const { ctx, calls } = contextFor(() => {
      throw new Error("不该发请求");
    });

    await expect(performerPortraits(TPDB, [PERF], { ctx })).resolves.toEqual({
      info: {},
      failed: [],
    });
    expect(calls).toHaveLength(0);
  });
});

describe("演员详情三围解析", () => {
  it("band_size / waist_size / hip_size 为数字时也保留文本（cup_size 为字符串）", async () => {
    const { ctx } = contextFor(() =>
      ok({
        data: {
          findPerformer: {
            id: PERF,
            name: "Test Performer",
            aliases: [],
            band_size: 87,
            cup_size: "F",
            waist_size: 65,
            hip_size: 90,
          },
        },
      }),
    );

    const detail = await performerDetail(BOX, PERF, { ctx });

    expect(detail).not.toBeNull();
    expect(detail.band_size).toBe("87");
    expect(detail.cup_size).toBe("F");
    expect(detail.waist_size).toBe("65");
    expect(detail.hip_size).toBe("90");
  });
});

describe("TPDB REST", () => {
  it("场景列表：per_page 上限自学习（422 → 学 25 → 重发）", async () => {
    const page = fixture("tpdb-scene-page.json");
    const { ctx, calls } = contextFor((args) => {
      if (args.path.includes("per_page=100")) {
        return fail({
          kind: "source",
          status: 422,
          body: JSON.stringify({ message: "The per page field must not be greater than 25" }),
        });
      }
      return ok(page);
    });

    const result = await sceneList(TPDB, { page: 1, per_page: 100, sort: "DATE" }, { ctx });

    expect(ctx.perPage.get()).toBe(25);
    expect(calls).toHaveLength(2);
    expect(calls[0].mode).toBe("tpdb_get");
    expect(calls[0].path).toContain("per_page=100");
    expect(calls[1].path).toContain("per_page=25");
    expect(result.count).toBe(1);
    expect(result.scenes[0].studio).toEqual({
      id: "99999999-9999-4999-8999-999999999999",
      name: "TPDB Site",
    });
    expect(result.scenes[0].performers[0].performer.gender).toBe("FEMALE");
    expect(result.scenes[0].urls).toHaveLength(2);
  });

  it("演员按名字查找（TPDB 走 REST）", async () => {
    const { ctx } = contextFor(() =>
      ok({
        data: [
          {
            id: "abc",
            name: "TPDB Performer",
            extras: { gender: "Female", birthday: "1990-01-01" },
          },
        ],
        meta: { total: 1 },
      }),
    );
    const found = await findPerformer(TPDB, "TPDB Performer", { ctx });
    expect(found).toMatchObject({ id: "abc", name: "TPDB Performer", gender: "FEMALE" });
  });

  it("性别归一：混语言的写法都归到 stash-box 枚举", () => {
    expect(normalizeTpdbGender("Female")).toBe("FEMALE");
    expect(normalizeTpdbGender("trans female")).toBe("TRANSGENDER_FEMALE");
    expect(normalizeTpdbGender("Non Binary")).toBe("NON_BINARY");
    expect(normalizeTpdbGender("")).toBeNull();
    expect(normalizeTpdbGender("神秘")).toBeNull();
  });
});

describe("超时分档", () => {
  it("发现页 20s / 35s，tab 单页 15s —— 两套不许互相顶替", () => {
    expect(discoveryTimeout()).toBe(20000);
    expect(discoveryTimeout(true)).toBe(35000);
    expect(tabPageTimeout()).toBe(15000);
  });
});

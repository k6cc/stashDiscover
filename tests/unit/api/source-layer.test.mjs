/**
 * 源接入层：假 fetch + 真实响应夹具。覆盖成功、空结果、429 退避、超时、坏端点自愈、
 * TPDB 的 per_page 自学习与「无热度榜」能力缺口。全程无网络、无真实等待。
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

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length - 1);
  };
  return { calls, fetchImpl };
}

function contextFor(fetchImpl, extra = {}) {
  const sleeps = [];
  const ctx = createSourceContext({
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { ctx, sleeps };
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
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse({ data: { queryScenes: page } }));
    const { ctx } = contextFor(fetchImpl);

    const result = await sceneList(BOX, INPUT, { ctx });

    expect(result.count).toBe(2);
    expect(result.scenes).toHaveLength(2);
    expect(result.scenes[0].performer).toBeUndefined(); // 演员在 performers 里，不额外开字段
    expect(result.scenes[0].performers[0].performer.gender).toBe("FEMALE");
    expect(result.scenes[1].details).toBe("");
    expect(result.scenes[1].studio).toBeNull();
    expect(result.hasMore).toBe(false);

    const body = JSON.parse(calls[0].init.body);
    expect(body.variables.input.performers.value).toEqual([PERF]);
    expect(body.variables.input.date).toBeUndefined();
    expect(calls[0].url).toBe(BOX.endpoint);
  });

  it("空结果：queryScenes 为 null 时给 0 条，不报错", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ data: { queryScenes: null } }));
    const { ctx } = contextFor(fetchImpl);
    const result = await sceneList(BOX, INPUT, { ctx });
    expect(result.count).toBe(0);
    expect(result.scenes).toEqual([]);
  });

  it("GraphQL 报错 → graphql 分类（不重试）", async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse({ errors: [{ message: "boom" }] }));
    const { ctx } = contextFor(fetchImpl);
    await expect(sceneList(BOX, INPUT, { ctx })).rejects.toMatchObject({ kind: "graphql" });
    expect(calls).toHaveLength(1);
  });

  it("返 HTML（非 JSON）→ parse 分类，不重试", async () => {
    const { calls, fetchImpl } = fakeFetch(
      () => new Response("<html>proxy error</html>", { status: 200 }),
    );
    const { ctx } = contextFor(fetchImpl);
    await expect(sceneList(BOX, INPUT, { ctx })).rejects.toMatchObject({ kind: "parse" });
    expect(calls).toHaveLength(1);
  });

  it("429 + Retry-After：退避后重试，成功不报错", async () => {
    const page = fixture("box-scene-page.json");
    const { calls, fetchImpl } = fakeFetch((_url, _init, index) =>
      index === 0
        ? jsonResponse({ message: "slow down" }, 429, { "Retry-After": "2" })
        : jsonResponse({ data: { queryScenes: page } }),
    );
    const { ctx, sleeps } = contextFor(fetchImpl);

    const result = await sceneList(BOX, INPUT, { ctx });

    expect(result.count).toBe(2);
    expect(calls).toHaveLength(2);
    expect(sleeps).toContain(2000); // 源要求的 2s
    expect(sleeps.some((ms) => ms > 900 && ms <= 1000)).toBe(true); // 惩罚期内的 1s 排队间隔
  });

  it("meter 只累计实际 fetch 耗时，不含 429 退避与重试之间的等待", async () => {
    const page = fixture("box-scene-page.json");
    const { calls, fetchImpl } = fakeFetch((_url, _init, index) =>
      index === 0
        ? jsonResponse({ message: "slow down" }, 429, { "Retry-After": "2" })
        : jsonResponse({ data: { queryScenes: page } }),
    );
    const ticks = [0, 25, 100, 140];
    const perfNow = () => ticks.shift() ?? 140;
    const { ctx, sleeps } = contextFor(fetchImpl, { perfNow });
    const meter = createRequestMeter();
    const result = await sceneList(BOX, INPUT, { ctx, meter });
    expect(result.count).toBe(2);
    expect(calls).toHaveLength(2);
    expect(sleeps.length).toBeGreaterThan(0);
    expect(meter.requests).toBe(2);
    expect(meter.ms).toBe(65);
  });

  it("连续 429：重试两次后抛「被限流」，该源进入 5 分钟惩罚期", async () => {
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse({}, 429, { "Retry-After": "1" }));
    const { ctx } = contextFor(fetchImpl);

    await expect(sceneList(BOX, INPUT, { ctx })).rejects.toMatchObject({ kind: "rate-limit" });
    expect(calls).toHaveLength(3);
    expect(ctx.gate.penalizedUntil(BOX.endpoint)).toBeGreaterThan(Date.now());

    // 惩罚期内两次请求之间至少 1s（第 2 次 take 的等待）
    const first = ctx.gate.take(BOX.endpoint);
    const at = Date.now() + first;
    expect(ctx.gate.take(BOX.endpoint)).toBeGreaterThan(0);
    expect(at).toBeGreaterThan(0);
  });

  it("超时：按 timeoutMs 中止并归类为 timeout", async () => {
    const fetchImpl = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    const { ctx } = contextFor(fetchImpl);
    await expect(sceneList(BOX, INPUT, { ctx, timeoutMs: 30 })).rejects.toMatchObject({
      kind: "timeout",
    });
  });

  it("端点写成 http：等价端点重试一次并成功，改写被记住", async () => {
    const page = fixture("box-scene-page.json");
    const bad = { ...BOX, endpoint: "http://stashdb.test" };
    const { calls, fetchImpl } = fakeFetch((url) => {
      if (url.startsWith("http://")) throw new TypeError("Failed to fetch");
      return jsonResponse({ data: { queryScenes: page } });
    });
    const { ctx } = contextFor(fetchImpl);

    const result = await sceneList(bad, INPUT, { ctx });

    expect(result.count).toBe(2);
    expect(ctx.rewrites.get(bad.endpoint)).toBe("https://stashdb.test/graphql");
    expect(calls.some((call) => call.url === "https://stashdb.test/graphql")).toBe(true);
  });
});

describe("热门榜", () => {
  it("热门场景按源站位次原样返回（不重排）", async () => {
    const page = fixture("box-scene-page.json");
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse({ data: { queryScenes: page } }));
    const { ctx } = contextFor(fetchImpl);

    const result = await trendingScenes(BOX, { ctx, perPage: 5 });

    expect(result.degraded).toBe(false);
    expect(result.scenes.map((scene) => scene.id)).toEqual(page.scenes.map((scene) => scene.id));
    const body = JSON.parse(calls[0].init.body);
    expect(body.variables.input.sort).toBe("TRENDING");
    expect(body.variables.input.per_page).toBe(5);
  });

  it("热门演员：按性别偏好过滤并交错", async () => {
    const page = fixture("box-trending-performers.json");
    const { calls, fetchImpl } = fakeFetch(() => jsonResponse({ data: { queryPerformers: page } }));
    const { ctx } = contextFor(fetchImpl);

    const result = await trendingPerformers(BOX, { ctx, perPage: 2, genders: ["FEMALE"] });

    expect(result.degraded).toBe(false);
    expect(result.performers).toHaveLength(2);
    expect(result.performers.every((row) => row.gender === "FEMALE")).toBe(true);
    expect(result.performers[0].aliases).toEqual(["F1 Alias A", "F1 Alias B"]);
    const body = JSON.parse(calls[0].init.body);
    expect(body.query).toContain("aliases");
    expect(calls).toHaveLength(1);
  });

  it("热门演员：性别未知一律剔除，不够也不拿未知补位（原版口径）", async () => {
    const page = fixture("box-trending-performers.json");
    const { fetchImpl } = fakeFetch((_url, init) => {
      // 第二次起是降级路径（按性别逐个再查），回空表即可
      const body = JSON.parse(init.body);
      if (body.variables.input.gender)
        return jsonResponse({ data: { queryPerformers: { performers: [] } } });
      return jsonResponse({ data: { queryPerformers: page } });
    });
    const { ctx } = contextFor(fetchImpl);

    const result = await trendingPerformers(BOX, { ctx, perPage: 24, genders: ["FEMALE"] });

    // 只有 2 位女性 < 12 → 走降级，但未知性别仍不得出现
    expect(result.degraded).toBe(true);
    expect(result.performers.every((row) => row.gender === "FEMALE")).toBe(true);
    expect(result.performers.some((row) => row.name === "Performer U1")).toBe(false);
  });

  it("热门演员：没给性别偏好时按默认「女 + 跨女」过滤", async () => {
    const page = fixture("box-trending-performers.json");
    const { fetchImpl } = fakeFetch((_url, init) => {
      const body = JSON.parse(init.body);
      const gender = body.variables.input.gender;
      const rows = gender
        ? page.performers.filter((row) => row.gender === gender)
        : page.performers;
      return jsonResponse({ data: { queryPerformers: { ...page, performers: rows } } });
    });
    const { ctx } = contextFor(fetchImpl);

    const result = await trendingPerformers(BOX, { ctx, perPage: 24 });

    expect(result.performers.every((row) => row.gender === "FEMALE")).toBe(true);
    expect(result.performers.some((row) => row.name === "Performer M1")).toBe(false);
  });

  it("TPDB 没有热度榜：空 + degraded，一次请求都不发", async () => {
    const { calls, fetchImpl } = fakeFetch(() => {
      throw new Error("不该发请求");
    });
    const { ctx } = contextFor(fetchImpl);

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
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({
        data: {
          p0: { images: [{ url: "https://img.example.test/p0.jpg" }], aliases: ["A1", " ", "A2"] },
          p1: { images: [], aliases: ["B1"] },
        },
      }),
    );
    const { ctx } = contextFor(fetchImpl);

    const result = await performerPortraits(BOX, [PERF, second], { ctx });

    expect(calls).toHaveLength(1);
    const body = JSON.parse(calls[0].init.body);
    expect(body.query).toContain("aliases");
    expect(body.query).toContain("images{url}");
    expect(result.failed).toEqual([]);
    expect(result.info[PERF]).toEqual({
      image: "https://img.example.test/p0.jpg",
      aliases: ["A1", "A2"],
    });
    expect(result.info[second]).toEqual({ image: "", aliases: ["B1"] });
  });

  it("失败的分块标记为 failed，不冒充「源站无头像」", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ errors: [{ message: "boom" }] }));
    const { ctx } = contextFor(fetchImpl);

    const result = await performerPortraits(BOX, [PERF], { ctx });

    expect(result).toEqual({ info: {}, failed: [PERF] });
  });

  it("TPDB 没有 findPerformer：空表，一次请求都不发", async () => {
    const { calls, fetchImpl } = fakeFetch(() => {
      throw new Error("不该发请求");
    });
    const { ctx } = contextFor(fetchImpl);

    await expect(performerPortraits(TPDB, [PERF], { ctx })).resolves.toEqual({
      info: {},
      failed: [],
    });
    expect(calls).toHaveLength(0);
  });
});

describe("演员详情三围解析", () => {
  it("band_size / waist_size / hip_size 为数字时也保留文本（cup_size 为字符串）", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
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
    const { ctx } = contextFor(fetchImpl);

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
    const { calls, fetchImpl } = fakeFetch((url) => {
      if (url.includes("per_page=100")) {
        return jsonResponse({ message: "The per page field must not be greater than 25" }, 422);
      }
      return jsonResponse(page);
    });
    const { ctx } = contextFor(fetchImpl);

    const result = await sceneList(TPDB, { page: 1, per_page: 100, sort: "DATE" }, { ctx });

    expect(ctx.perPage.get()).toBe(25);
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toContain("per_page=25");
    expect(result.count).toBe(1);
    expect(result.scenes[0].studio).toEqual({
      id: "99999999-9999-4999-8999-999999999999",
      name: "TPDB Site",
    });
    expect(result.scenes[0].performers[0].performer.gender).toBe("FEMALE");
    expect(result.scenes[0].urls).toHaveLength(2);
  });

  it("演员按名字查找（TPDB 走 REST）", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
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
    const { ctx } = contextFor(fetchImpl);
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

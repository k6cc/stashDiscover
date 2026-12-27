import { describe, expect, it } from "vitest";
import {
  backfillBadgeText,
  bestCandidate,
  downloadBucketOf,
  pendingCapsule,
  pickBackfillBadge,
  filterPushScenes,
  filterHistory,
  filterProgressByQuery,
  filterScenesByQuery,
  formatSize,
  formatSpeed,
  groupHistoryByDate,
  groupSubscriptions,
  historyCounts,
  historyDateBucket,
  historySelectId,
  isAlreadySubscribed,
  linkGalleryAllowed,
  linkMediaBadge,
  normalizeLinkShotDir,
  normalizeLinkShotLimit,
  subGroupOf,
  subsCandidateFilterOptions,
  verdictCounts,
} from "../../../src/domain/backfill";

describe("补档 · 订阅分组", () => {
  it("引擎状态映射到三组", () => {
    expect(subGroupOf("matched")).toBe("push");
    expect(subGroupOf("low_confidence")).toBe("judge");
    expect(subGroupOf("captured")).toBe("seek");
    expect(subGroupOf("no_result")).toBe("seek");
    expect(subGroupOf("pushed")).toBeNull();
    expect(subGroupOf("downloaded")).toBeNull();
    expect(subGroupOf("imported")).toBeNull();
  });

  it("groupSubscriptions 按三组归类且不混入下载态", () => {
    const scenes = [
      { id: "1", status: "matched" },
      { id: "2", status: "low_confidence" },
      { id: "3", status: "captured" },
      { id: "4", status: "no_result" },
      { id: "5", status: "pushed" },
      { id: "src:tpdb:x", status: "matched" },
    ];
    const out = groupSubscriptions(scenes);
    expect(out.push.map((s) => s.id)).toEqual(["1", "src:tpdb:x"]);
    expect(out.judge.map((s) => s.id)).toEqual(["2"]);
    expect(out.seek.map((s) => s.id)).toEqual(["3", "4"]);
  });

  it("筛选选项只取待推送组最佳候选的索引器与分辨率并排序", () => {
    const scenes = [
      {
        id: "1",
        status: "matched",
        candidates: [
          { title: "a", verdict: "pass", score: 90, indexer: "B", resolution: "2160p" },
          { title: "b", verdict: "pass", score: 20, indexer: "A", resolution: "720p" },
        ],
      },
      {
        id: "2",
        status: "matched",
        candidates: [{ title: "c", verdict: "pass", score: 50, indexer: "A", resolution: "1080p" }],
      },
      {
        id: "3",
        status: "low_confidence",
        candidates: [
          { title: "d", verdict: "pending", score: 10, indexer: "C", resolution: "480p" },
        ],
      },
    ];
    expect(subsCandidateFilterOptions(scenes)).toEqual({
      indexers: ["A", "B"],
      resolutions: ["1080p", "2160p"],
    });
  });

  it("filterPushScenes 只按最佳候选的索引器/分辨率过滤", () => {
    const scenes = [
      {
        id: "1",
        status: "matched",
        candidates: [
          { title: "a", verdict: "pass", score: 90, indexer: "B", resolution: "2160p" },
          { title: "b", verdict: "pass", score: 20, indexer: "A", resolution: "720p" },
        ],
      },
      {
        id: "2",
        status: "matched",
        candidates: [
          { title: "c", verdict: "pending", score: 50, indexer: "A", resolution: "1080p" },
        ],
      },
      { id: "3", status: "matched", candidates: [{ title: "d", verdict: "fail", indexer: "A" }] },
    ];
    expect(filterPushScenes(scenes, "", "").map((s) => s.id)).toEqual(["1", "2", "3"]);
    expect(filterPushScenes(scenes, "B", "").map((s) => s.id)).toEqual(["1"]);
    expect(filterPushScenes(scenes, "A", "720p").map((s) => s.id)).toEqual([]);
    expect(filterPushScenes(scenes, "", "1080p").map((s) => s.id)).toEqual(["2"]);
  });
});

describe("补档 · 记录", () => {
  const items = [
    { kind: "linked", at: 100, title: "Alpha", code: "A-1" },
    { kind: "deleted", at: 200, title: "Beta", code: "B-2", studio: "Studio X" },
    { kind: "linked", at: 300, title: "Gamma", performers: ["Alice"] },
  ];

  it("计数与筛选", () => {
    expect(historyCounts(items)).toEqual({ all: 3, linked: 2, deleted: 1 });
    expect(filterHistory(items, "deleted", "").map((x) => x.title)).toEqual(["Beta"]);
    expect(filterHistory(items, "all", "studio x").map((x) => x.title)).toEqual(["Beta"]);
    expect(filterHistory(items, "all", "alice").map((x) => x.title)).toEqual(["Gamma"]);
    expect(filterHistory(items, "linked", "beta")).toEqual([]);
  });

  it("日期分组：今天 / 昨天 / 近 7 天 / 月份", () => {
    const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const day = 86400000;
    expect(historyDateBucket(now, now)).toBe("今天");
    expect(historyDateBucket(now - day, now)).toBe("昨天");
    expect(historyDateBucket(now - 3 * day, now)).toBe("近 7 天");
    expect(historyDateBucket(new Date(2026, 9, 5).getTime(), now)).toBe("2026-10");
    const grouped = groupHistoryByDate(
      [
        { kind: "linked", at: now },
        { kind: "deleted", at: now - day },
        { kind: "linked", at: now - 2 * day },
      ],
      now,
    );
    expect(grouped.map((g) => [g.label, g.items.length])).toEqual([
      ["今天", 1],
      ["昨天", 1],
      ["近 7 天", 1],
    ]);
  });

  it("重新订阅防重：B 型按 host+remoteId，A 型按 sceneId", () => {
    const scenes = [{ id: "src:tpdb:abc" }, { id: "12" }];
    expect(
      isAlreadySubscribed({ kind: "deleted", at: 1, host: "tpdb", remoteId: "abc" }, scenes),
    ).toBe(true);
    expect(
      isAlreadySubscribed({ kind: "deleted", at: 1, host: "tpdb", remoteId: "zzz" }, scenes),
    ).toBe(false);
    expect(isAlreadySubscribed({ kind: "deleted", at: 1, sceneId: "12" }, scenes)).toBe(true);
    expect(isAlreadySubscribed({ kind: "deleted", at: 1, sceneId: "99" }, scenes)).toBe(false);
  });
});

describe("补档 · 下载与胶囊", () => {
  it("下载分组", () => {
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", state: "downloading" })).toBe(
      "downloading",
    );
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", state: "pausedDL" })).toBe("paused");
    expect(downloadBucketOf({ sceneId: "1", status: "downloaded", ready: true })).toBe("awaiting");
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", state: "missing" })).toBe("failed");
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", importError: "boom" })).toBe(
      "failed",
    );
  });

  it("速度与大小格式", () => {
    expect(formatSpeed(0)).toBe("0 B/s");
    expect(formatSpeed(512)).toBe("512 B/s");
    expect(formatSpeed(1024 * 1024 * 12.3)).toBe("12.3 MB/s");
    expect(formatSpeed(1024 * 1024 * 150)).toBe("150 MB/s");
    expect(formatSize(0)).toBe("—");
    expect(formatSize(1024 ** 3 * 2.5)).toBe("2.5 GB");
  });
});

describe("补档 · 卡片与列表派生", () => {
  const scene = {
    id: "src:tpdb:abc",
    code: "ABC-123",
    title: "Sunset Drive",
    studio: "Studio X",
    performers: ["Alice", "Bob"],
    date: "2026-01-02",
    query: "ABC-123",
    candidates: [
      { title: "fail one", verdict: "fail", score: 9 },
      { title: "pending low", verdict: "pending", score: 4, seeders: 2 },
      { title: "pass low seed", verdict: "pass", score: 8, seeders: 1 },
      { title: "pass high seed", verdict: "pass", score: 8, seeders: 5 },
      { title: "unknown one", verdict: "" },
    ],
  };

  it("verdictCounts 四档计数", () => {
    expect(verdictCounts(scene)).toEqual({ pass: 2, pending: 1, unknown: 1, fail: 1 });
    expect(verdictCounts({ id: "empty" })).toEqual({ pass: 0, pending: 0, unknown: 0, fail: 0 });
  });

  it("bestCandidate 在 pass/pending 中按分数、做种倒序", () => {
    const best = bestCandidate(scene);
    expect(best?.index).toBe(3);
    expect(best?.candidate.title).toBe("pass high seed");
    expect(bestCandidate({ id: "none", candidates: [{ title: "x", verdict: "fail" }] })).toBeNull();
  });

  it("filterScenesByQuery 覆盖番号、演员、候选标题与错误", () => {
    expect(filterScenesByQuery([scene], "").length).toBe(1);
    expect(filterScenesByQuery([scene], "abc-123").length).toBe(1);
    expect(filterScenesByQuery([scene], "bob").length).toBe(1);
    expect(filterScenesByQuery([scene], "pass low").length).toBe(1);
    expect(filterScenesByQuery([scene], "nope")).toEqual([]);
  });

  it("filterProgressByQuery 同时匹配任务字段与关联场景元数据", () => {
    const rows = [
      {
        sceneId: "src:tpdb:abc",
        name: "Some.Release.1080p",
        release: "Release Title",
        state: "downloading",
      },
      { sceneId: "other", name: "Other.Release", state: "pausedDL" },
    ];
    const byId = { "src:tpdb:abc": scene };
    expect(filterProgressByQuery(rows, byId, "")).toHaveLength(2);
    expect(filterProgressByQuery(rows, byId, "1080p").map((r) => r.sceneId)).toEqual([
      "src:tpdb:abc",
    ]);
    expect(filterProgressByQuery(rows, byId, "alice").map((r) => r.sceneId)).toEqual([
      "src:tpdb:abc",
    ]);
    expect(filterProgressByQuery(rows, byId, "other").map((r) => r.sceneId)).toEqual(["other"]);
    expect(filterProgressByQuery(rows, byId, "zzz")).toEqual([]);
  });
});

describe("补档 · 胶囊与导航角标", () => {
  it("pendingCapsule 沿用原版统计栏动态标签，全 0 默认待搜索", () => {
    expect(pendingCapsule({ push: 2, judge: 3, seek: 4 })).toEqual({
      n: 2,
      zh: "待推送",
      en: "To push",
    });
    expect(pendingCapsule({ push: 0, judge: 3, seek: 4 }).zh).toBe("待判断");
    expect(pendingCapsule({ push: 0, judge: 0, seek: 4 }).zh).toBe("待搜索");
    expect(pendingCapsule({})).toEqual({ n: 0, zh: "待搜索", en: "To search" });
  });

  it("pickBackfillBadge 按 found > ready > active > doneInc(+) > pending", () => {
    expect(pickBackfillBadge({ found: 5, ready: 2, active: 3, pending: 4 }, 7)).toEqual({
      n: 5,
      tone: "gr",
    });
    expect(pickBackfillBadge({ found: 0, ready: 2, active: 3, pending: 4 }, 7)).toEqual({
      n: 2,
      tone: "bl",
    });
    expect(pickBackfillBadge({ found: 0, ready: 0, active: 3, pending: 4 }, 7)).toEqual({
      n: 3,
      tone: "cy",
    });
    expect(pickBackfillBadge({ found: 0, ready: 0, active: 0, pending: 4 }, 7)).toEqual({
      n: 7,
      tone: "bl",
      plus: true,
    });
    expect(pickBackfillBadge({ found: 0, ready: 0, active: 0, pending: 4 }, 0)).toEqual({
      n: 4,
      tone: "ye",
    });
    expect(pickBackfillBadge({}, 0)).toBeNull();
  });

  it("backfillBadgeText 与原版一样截断 99，已关联增量带 +", () => {
    expect(backfillBadgeText({ n: 7, tone: "gr" })).toBe("7");
    expect(backfillBadgeText({ n: 100, tone: "gr" })).toBe("99+");
    expect(backfillBadgeText({ n: 7, tone: "bl", plus: true })).toBe("+7");
    expect(backfillBadgeText({ n: 100, tone: "bl", plus: true })).toBe("+99");
  });

  it("historySelectId 按记录身份字段生成稳定键，字段含分隔符也不串键", () => {
    const a = { kind: "deleted", at: 100, sceneId: "s1", code: "ABC-001" };
    expect(historySelectId(a)).toBe(historySelectId({ ...a }));
    expect(historySelectId(a)).not.toBe(historySelectId({ ...a, at: 101 }));
    expect(historySelectId(a)).not.toBe(historySelectId({ ...a, kind: "linked" }));
    expect(historySelectId({ kind: "deleted", at: 1, host: "a|b", remoteId: "c" })).not.toBe(
      historySelectId({ kind: "deleted", at: 1, host: "a", remoteId: "b|c" }),
    );
  });

  it("linkMediaBadge 映射五种媒体任务状态，未知/缺省不显示徽章", () => {
    expect(linkMediaBadge("queued")).toMatchObject({ hue: "cy", zh: "媒体排队" });
    expect(linkMediaBadge("running")).toMatchObject({ hue: "cy", zh: "媒体保存中" });
    expect(linkMediaBadge("done")).toMatchObject({ hue: "gr", zh: "媒体已保存" });
    expect(linkMediaBadge("skipped")).toMatchObject({ hue: "tx3", zh: "无可保存媒体" });
    expect(linkMediaBadge("failed")).toMatchObject({ hue: "re", zh: "媒体保存失败" });
    expect(linkMediaBadge("")).toBeNull();
    expect(linkMediaBadge(undefined)).toBeNull();
  });

  it("关联后保存参数：剧照文件夹与最大剧照数按后端同口径归一", () => {
    expect(normalizeLinkShotDir(" shots ")).toBe("shots");
    expect(normalizeLinkShotDir("")).toBe("extrafanart");
    expect(normalizeLinkShotDir("../x")).toBe("extrafanart");
    expect(normalizeLinkShotDir("a/b")).toBe("extrafanart");
    expect(normalizeLinkShotDir("a\\b")).toBe("extrafanart");
    expect(normalizeLinkShotDir("C:shots")).toBe("extrafanart");
    expect(normalizeLinkShotDir("中文目录")).toBe("中文目录");
    expect(normalizeLinkShotLimit("30")).toBe(30);
    expect(normalizeLinkShotLimit("")).toBe(30);
    expect(normalizeLinkShotLimit("0")).toBe(30);
    expect(normalizeLinkShotLimit("abc")).toBe(30);
    expect(normalizeLinkShotLimit("150")).toBe(100);
    expect(normalizeLinkShotLimit(12.9)).toBe(12);
    expect(linkGalleryAllowed({ linkCover: true })).toBe(true);
    expect(linkGalleryAllowed({ linkShots: true })).toBe(true);
    expect(linkGalleryAllowed({ linkCover: false, linkShots: false })).toBe(false);
  });
});

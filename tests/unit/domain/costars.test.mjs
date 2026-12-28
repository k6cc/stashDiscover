/** 共演服务端缓存：96 位上限、变化块合并、名单 hash 对齐后端 */
import { describe, expect, it } from "vitest";
import {
  COSTAR_CACHE_FM,
  COSTAR_SHOW_CAP,
  coStarKnown,
  coStarRanksHash,
  coStarSetFingerprint,
  coStarStatusOf,
  filterCoStarGroups,
  mergeCoStarResult,
  normalizeCoStarCache,
} from "../../../src/domain/costars";

function entry(id, ver = "v1") {
  return {
    id,
    name: id,
    gender: "FEMALE",
    count: 1,
    newest: "2026-12-01",
    coWith: [],
    followScenes: 0,
    strongScenes: 0,
    weakScenes: 1,
    weakSmallScenes: 1,
    multiScenes: 0,
    fallback: true,
    image: "",
    images: [],
    aliases: [],
    birthdate: "",
    country: "",
    ver,
  };
}

function cacheWith(ids) {
  const entries = {};
  for (const id of ids) entries[id] = entry(id);
  return {
    fm: COSTAR_CACHE_FM,
    host: "javstash.org",
    at: 1,
    degraded: false,
    sig: "s",
    ranks: ids,
    entries,
  };
}

describe("共演缓存合并", () => {
  it("首次合并应用 ranks 并裁剪旧条目", () => {
    const base = cacheWith(["old"]);
    const { cache, changed } = mergeCoStarResult(
      base,
      {
        host: "javstash.org",
        rev: 1,
        at: 100,
        changed: [entry("a"), entry("b")],
        removed: [],
        ranks: ["b", "a"],
      },
      "javstash.org",
      "sig",
    );
    expect(changed).toBe(true);
    expect(cache.ranks).toEqual(["b", "a"]);
    expect(Object.keys(cache.entries).sort()).toEqual(["a", "b"]);
    expect(cache.at).toBe(100);
  });

  it("增量只拼变化块并移除淘汰演员，名单不变时省略 ranks", () => {
    const base = cacheWith(["a", "b"]);
    const next = entry("a", "v2");
    next.image = "https://img.test/a.jpg";
    const { cache } = mergeCoStarResult(
      base,
      { host: "javstash.org", rev: 2, at: 200, changed: [next], removed: ["b"], ranksHash: "h" },
      "javstash.org",
      "sig2",
    );
    expect(cache.ranks).toEqual(["a"]);
    expect(cache.entries.a.ver).toBe("v2");
    expect(cache.entries.a.image).toBe("https://img.test/a.jpg");
    expect(cache.entries.b).toBeUndefined();
  });

  it("最多保留 96 位", () => {
    const ids = Array.from({ length: 120 }, (_, i) => "p" + i);
    const base = cacheWith([]);
    const { cache } = mergeCoStarResult(
      base,
      { host: "javstash.org", rev: 1, at: 1, changed: ids.map((id) => entry(id)), ranks: ids },
      "javstash.org",
      "s",
    );
    expect(cache.ranks).toHaveLength(COSTAR_SHOW_CAP);
    expect(Object.keys(cache.entries)).toHaveLength(COSTAR_SHOW_CAP);
  });

  it("已知缓存只携带当前 96 位的版本", () => {
    const cache = cacheWith(["a", "b"]);
    expect(coStarKnown(cache)).toEqual({ a: "v1", b: "v1" });
  });

  it("降级结果合并数据但不推进新鲜时间，并标记 degraded", () => {
    const base = cacheWith(["a"]);
    const changed = entry("a", "v2");
    const { cache } = mergeCoStarResult(
      base,
      {
        host: "javstash.org",
        rev: 2,
        at: 999,
        changed: [changed],
        removed: [],
        ranksHash: "h",
        degraded: ["owned"],
      },
      "javstash.org",
      "sig",
    );
    expect(cache.at).toBe(1);
    expect(cache.degraded).toBe(true);
    expect(cache.entries.a.ver).toBe("v2");
    expect(cache.sig).toBe("sig");
  });

  it("降级恢复正常后推进新鲜时间", () => {
    const base = { ...cacheWith(["a"]), degraded: true, at: 1 };
    const { cache, changed } = mergeCoStarResult(
      base,
      { host: "javstash.org", rev: 3, at: 999, changed: [], removed: [], ranksHash: "h" },
      "javstash.org",
      "sig",
    );
    expect(changed).toBe(true);
    expect(cache.at).toBe(999);
    expect(cache.degraded).toBe(false);
  });
});

describe("规范化与 hash", () => {
  it("坏数据归空缓存，名单里缺资料的 id 被忽略", () => {
    expect(normalizeCoStarCache(null, "h").ranks).toEqual([]);
    const out = normalizeCoStarCache(
      {
        fm: COSTAR_CACHE_FM,
        host: "h",
        at: 5,
        sig: "s",
        ranks: ["a", "missing"],
        entries: { a: entry("a") },
      },
      "h",
    );
    expect(out.fm).toBe(COSTAR_CACHE_FM);
    expect(out.ranks).toEqual(["a"]);
    expect(out.at).toBe(5);
    expect(out.entries.a.images).toEqual([]);
  });

  it("旧版 fm1 缓存保留名单但标成待核对，补上 images 数组", () => {
    const out = normalizeCoStarCache(
      {
        fm: 1,
        host: "h",
        at: 5,
        sig: "s",
        ranks: ["a"],
        entries: { a: entry("a") },
      },
      "h",
    );
    expect(out.fm).toBe(COSTAR_CACHE_FM);
    expect(out.ranks).toEqual(["a"]);
    expect(out.at).toBe(0);
    expect(out.entries.a.images).toEqual([]);
  });

  it("merge 保留服务端下发的多图，缺字段时按空数组兜底", () => {
    const base = cacheWith(["a"]);
    const next = {
      ...entry("a", "v2"),
      images: ["https://img.test/1.jpg", "https://img.test/2.jpg"],
    };
    const { cache } = mergeCoStarResult(
      base,
      { host: "javstash.org", rev: 2, at: 300, changed: [next], removed: [], ranksHash: "h" },
      "javstash.org",
      "sig",
    );
    expect(cache.entries.a.images).toEqual(["https://img.test/1.jpg", "https://img.test/2.jpg"]);
  });

  it("ranks hash 与后端 FNV-1a 示例对齐", () => {
    expect(coStarRanksHash([])).toBe("811c9dc5");
    expect(coStarRanksHash(["a", "b"])).toBe("294c7dd6");
  });

  it("集合指纹顺序无关、大小写归一、同数量换成员会变化", () => {
    const a = coStarSetFingerprint(["X", "y", "", "x"]);
    expect(a).toBe(coStarSetFingerprint(["Y", "X"]));
    expect(a).not.toBe(coStarSetFingerprint(["X", "z"]));
    expect(coStarSetFingerprint(["a", "b"])).toBe(coStarSetFingerprint(["b", "a"]));
  });

  it("旧版 fm2 缓存直接作废，需重新同步", () => {
    const out = normalizeCoStarCache({ ...cacheWith(["a"]), fm: 2 }, "javstash.org");
    expect(out.ranks).toEqual([]);
    expect(out.at).toBe(0);
  });

  it("兜底过滤库内 / 关注锚点，不区分大小写", () => {
    const groups = [{ id: "A1" }, { id: "b1" }, { id: "C1" }];
    const out = filterCoStarGroups(groups, new Set(["a1", "c1"]));
    expect(out).toEqual([{ id: "b1" }]);
  });
  it("同步状态区分未缓存、同步中、就绪、失败", () => {
    const base = { hasCache: false, inFlight: false, failed: false, degraded: false };
    expect(coStarStatusOf(base)).toBe("uncached");
    expect(coStarStatusOf({ ...base, inFlight: true })).toBe("syncing");
    expect(coStarStatusOf({ ...base, hasCache: true })).toBe("ready");
    expect(coStarStatusOf({ ...base, failed: true })).toBe("failed");
    expect(coStarStatusOf({ ...base, hasCache: true, failed: true })).toBe("failed");
    expect(coStarStatusOf({ ...base, hasCache: true, degraded: true })).toBe("failed");
    expect(coStarStatusOf({ hasCache: true, inFlight: true, failed: true, degraded: true })).toBe(
      "syncing",
    );
  });
});

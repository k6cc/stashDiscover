/** 发现页源站数据集缓存：新鲜命中 / 陈旧回源提示 / 过期与坏数据按未命中处理 */
import { describe, expect, it } from "vitest";
import { memoryDb } from "../../../src/store/idb";
import {
  BOOT_HINT_KEY,
  createViewCache,
  readBootHint,
  VIEW_CACHE_FRESH_MS,
  VIEW_CACHE_MAX_MS,
  writeBootHint,
} from "../../../src/store/view-cache";

function setup(start = 1_000_000) {
  let now = start;
  const db = memoryDb();
  const cache = createViewCache(db, () => now);
  return {
    db,
    cache,
    setNow: (value) => {
      now = value;
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

describe("view-cache", () => {
  it("写入后新鲜期内直接命中", async () => {
    const { cache, advance } = setup();
    const value = { host: "javstash", items: [{ id: "s1" }], degraded: false };
    expect(await cache.write("ssd3:javstash:trending", "javstash", "trending", value)).toBe(true);
    advance(1000);
    const hit = await cache.read("ssd3:javstash:trending");
    expect(hit).not.toBeNull();
    expect(hit?.fresh).toBe(true);
    expect(hit?.value).toEqual(value);
    expect(hit?.age).toBe(1000);
  });

  it("超过新鲜期但未超过 7d：返回 stale 数据供先渲染", async () => {
    const { cache, advance } = setup();
    await cache.write("k", "host", "performers", { items: [] });
    advance(VIEW_CACHE_FRESH_MS + 5);
    const hit = await cache.read("k");
    expect(hit).not.toBeNull();
    expect(hit?.fresh).toBe(false);
    expect(hit?.age).toBe(VIEW_CACHE_FRESH_MS + 5);
  });

  it("超过 7d 按未命中处理并物理删除记录", async () => {
    const { db, cache, advance } = setup();
    await cache.write("k", "host", "trending", { items: [] });
    advance(VIEW_CACHE_MAX_MS + 1);
    expect(await cache.read("k")).toBeNull();
    expect(await db.get("cache", "k")).toBeNull();
  });

  it("sweep 只删除过期与坏记录，保留新鲜 / 陈旧未过期记录", async () => {
    const now = 10 * 24 * 60 * 60 * 1000;
    const { db, cache } = setup(now);
    await db.put("cache", {
      key: "fresh",
      host: "h",
      fetchedAt: now - 1,
      at: now - 1,
      value: { items: [] },
    });
    await db.put("cache", {
      key: "stale",
      host: "h",
      fetchedAt: now - VIEW_CACHE_FRESH_MS - 1,
      at: now - VIEW_CACHE_FRESH_MS - 1,
      value: { items: [] },
    });
    await db.put("cache", {
      key: "expired",
      host: "h",
      fetchedAt: now - VIEW_CACHE_MAX_MS - 1,
      at: now - VIEW_CACHE_MAX_MS - 1,
      value: { items: [] },
    });
    await db.put("cache", { key: "bad-missing", host: "h", fetchedAt: now, at: now });
    await db.put("cache", { key: "bad-time", host: "h", fetchedAt: 0, value: { items: [] } });
    expect(await cache.sweep()).toBe(3);
    const remaining = (await db.getAll("cache")).map((row) => row.key).sort();
    expect(remaining).toEqual(["fresh", "stale"]);
  });

  it("缺失 value / 时间戳异常 / 未来时间戳按未命中处理", async () => {
    const { db, cache } = setup();
    await db.put("cache", { key: "missing", host: "h", at: 1_000_000, fetchedAt: 1_000_000 });
    expect(await cache.read("missing")).toBeNull();
    expect(await db.get("cache", "missing")).toBeNull();
    await db.put("cache", {
      key: "zero",
      host: "h",
      at: 0,
      fetchedAt: 0,
      value: { items: [] },
    });
    expect(await cache.read("zero")).toBeNull();
    expect(await db.get("cache", "zero")).toBeNull();
    await db.put("cache", {
      key: "future",
      host: "h",
      at: 2_000_000,
      fetchedAt: 2_000_000,
      value: { items: [] },
    });
    expect(await cache.read("future")).toBeNull();
    expect(await db.get("cache", "future")).toBeNull();
  });

  it("删除键：删除后按未命中处理", async () => {
    const { cache } = setup();
    await cache.write("ssd3:javstash:javstash:coAvatar", "javstash", "coAvatar", { p1: "u" });
    await cache.delete("ssd3:javstash:javstash:coAvatar");
    expect(await cache.read("ssd3:javstash:javstash:coAvatar")).toBeNull();
  });

  it("同键重写覆盖旧值并使用新时间戳", async () => {
    const { cache, advance } = setup();
    await cache.write("k", "host", "trending", { items: [1] });
    advance(5000);
    await cache.write("k", "host", "trending", { items: [2] });
    const hit = await cache.read("k");
    expect(hit?.value).toEqual({ items: [2] });
    expect(hit?.age).toBe(0);
  });

  it("启动提示可往返读写，坏数据 / 缺字段按无提示处理", () => {
    const store = new Map();
    const previous = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
      clear: () => store.clear(),
      key: () => null,
      get length() {
        return store.size;
      },
    };
    try {
      const hint = {
        host: "javstash.org",
        endpoint: "https://javstash.org/graphql",
        codeDedupe: true,
      };
      writeBootHint(hint);
      expect(readBootHint()).toEqual(hint);
      store.set(BOOT_HINT_KEY, "{bad json");
      expect(readBootHint()).toBeNull();
      store.set(BOOT_HINT_KEY, JSON.stringify({ host: "" }));
      expect(readBootHint()).toBeNull();
    } finally {
      globalThis.localStorage = previous;
    }
  });
});

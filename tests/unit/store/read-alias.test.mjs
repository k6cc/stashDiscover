/** 已读本机键：端点别名等价匹配，保留旧键可读性 */
import { beforeEach, describe, expect, it, vi } from "vitest";

function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

beforeEach(() => {
  vi.resetModules();
  globalThis.window = { localStorage: makeStorage() };
});

describe("已读键别名", () => {
  it("旧别名键读取命中规范端点，且写回已有键不重复", async () => {
    const mod = await import("../../../src/store/read");
    mod.markRead("javstash", "S1");
    expect(mod.isRead("https://javstash.org/graphql", "s1")).toBe(true);
    expect(mod.isRead("javstash", "S1")).toBe(true);
    expect(mod.isRead("https://stashdb.org/graphql", "s1")).toBe(false);

    mod.markRead("https://javstash.org/graphql", "s1");
    const marks = mod.readMarksStore().marks;
    expect(Object.keys(marks).filter((key) => key.endsWith(":s1"))).toHaveLength(1);
    expect(Object.keys(marks)).toContain("javstash:s1");
  });

  it("旧数据里已经存了规范端点键，用别名查询也能命中", async () => {
    globalThis.window = {
      localStorage: makeStorage({
        "SSD:dp:read.v1": JSON.stringify({
          marks: { "https://javstash.org/graphql:s2": 123 },
        }),
      }),
    };
    const mod = await import("../../../src/store/read");
    expect(mod.isRead("javstash", "s2")).toBe(true);
    expect(mod.isRead("https://javstash.org/graphql", "s2")).toBe(true);
  });

  it("markReadAll 别名去重，不写两条同 id 键", async () => {
    const mod = await import("../../../src/store/read");
    mod.markReadAll([
      ["https://javstash.org/graphql", "s3"],
      ["javstash", "S3"],
    ]);
    const keys = Object.keys(mod.readMarksStore().marks).filter((key) => key.endsWith(":s3"));
    expect(keys).toEqual(["https://javstash.org/graphql:s3"]);
  });
});

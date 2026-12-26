/** 忽略 / 已读本机键：端点别名等价匹配，旧键仍可读可删 */
import { beforeEach, describe, expect, it, vi } from "vitest";

function makeStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (index) => Array.from(map.keys())[index] ?? null,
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
  const fake = makeStorage();
  globalThis.window = {
    localStorage: fake,
    sessionStorage: makeStorage(),
    dispatchEvent: () => true,
  };
  globalThis.localStorage = fake;
});

describe("忽略键别名", () => {
  it("用旧别名写入，用规范端点查询仍命中", async () => {
    const mod = await import("../../../src/store/ignore");
    mod.ignoreScene("javstash", "s1", { title: "T", at: 1 });
    expect(mod.isSceneIgnored("https://javstash.org/graphql", "s1")).toBe(true);
    expect(mod.isSceneIgnored("javstash", "s1")).toBe(true);
    expect(mod.isSceneIgnored("https://stashdb.org/graphql", "s1")).toBe(false);
  });

  it("已有等价旧键时复用旧键，不写重复条目", async () => {
    const mod = await import("../../../src/store/ignore");
    mod.ignoreScene("javstash", "s1", { title: "T", at: 1 });
    const before = mod.ignoreCount();
    mod.ignoreScene("https://javstash.org/graphql", "s1", { title: "T2", at: 2 });
    expect(mod.ignoreCount()).toBe(before);
    const sceneKeys = mod.exportIgnoreKeys().scenes;
    expect(sceneKeys.filter((key) => key.endsWith(":s1"))).toHaveLength(1);
    expect(sceneKeys.find((key) => key.endsWith(":s1"))).toBe("javstash:s1");
  });

  it("按规范端点取消忽略也能删掉旧别名键", async () => {
    const mod = await import("../../../src/store/ignore");
    mod.unignore("scenes", "https://javstash.org/graphql:s1");
    expect(mod.isSceneIgnored("javstash", "s1")).toBe(false);
    expect(mod.isSceneIgnored("https://javstash.org/graphql", "s1")).toBe(false);
  });

  it("演员忽略同样支持别名", async () => {
    const mod = await import("../../../src/store/ignore");
    mod.ignorePerformer("javstash", "p1", { name: "P", at: 1 });
    expect(mod.isPerformerIgnored("https://javstash.org/graphql", "p1")).toBe(true);
    mod.unignore("performers", "https://javstash.org/graphql:p1");
    expect(mod.isPerformerIgnored("javstash", "p1")).toBe(false);
  });
});

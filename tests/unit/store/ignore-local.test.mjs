/** 忽略本地集：导入只补缺失键、导出只带键、恢复后消失 */
import { beforeAll, describe, expect, it } from "vitest";

const store = new Map();

beforeAll(async () => {
  const fake = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  globalThis.window = { localStorage: fake, dispatchEvent: () => true };
  globalThis.localStorage = fake;
});

describe("忽略本机 id 集", () => {
  it("导入只补缺失键，重复导入 0 条；导出只带键", async () => {
    const mod = await import("../../../src/store/ignore");
    const k1 = "https://stashdb.org/graphql:s1";
    const k2 = "https://stashdb.org/graphql:s2";
    const p1 = "https://stashdb.org/graphql:p1";

    expect(mod.importIgnoreKeys({ scenes: [k1, k2], performers: [p1] })).toBe(3);
    expect(mod.importIgnoreKeys({ scenes: [k1], performers: [] })).toBe(0);
    expect(mod.isSceneIgnored("https://stashdb.org/graphql", "s1")).toBe(true);
    expect(mod.isPerformerIgnored("https://stashdb.org/graphql", "p1")).toBe(true);
    expect(mod.ignoreCount()).toBe(3);

    const exported = mod.exportIgnoreKeys();
    expect(exported.scenes.sort()).toEqual([k1, k2]);
    expect(exported.performers).toEqual([p1]);
  });

  it("恢复后从本地集消失", async () => {
    const mod = await import("../../../src/store/ignore");
    mod.unignore("scenes", "https://stashdb.org/graphql:s1");
    expect(mod.isSceneIgnored("https://stashdb.org/graphql", "s1")).toBe(false);
    expect(mod.ignoreCount()).toBe(2);
    await mod.flushIgnore();
  });
});

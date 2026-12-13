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

  it("分类计数与「还原全部」一次清空某一类", async () => {
    const mod = await import("../../../src/store/ignore");
    expect(mod.ignoreCountByKind()).toEqual({ scenes: 1, performers: 1 });
    expect(mod.unignoreAll("scenes")).toBe(1);
    expect(mod.ignoreCountByKind()).toEqual({ scenes: 0, performers: 1 });
    expect(mod.unignoreAll("scenes")).toBe(0);
    expect(mod.ignoreCount()).toBe(1);
    await mod.flushIgnore();
  });

  it("快照记录带上封面 / 演员总数 / 头像与身份字段", async () => {
    const mod = await import("../../../src/store/ignore");
    const scene = mod.sceneIgnoreRecord({
      title: "T",
      code: "C-1",
      studio: "S",
      releaseDate: "2026-01-02",
      performers: [{ name: "a" }, { name: "b" }, { name: "c" }, { name: "d" }, { name: "e" }],
      images: ["https://img/1.jpg", "https://img/2.jpg"],
    });
    expect(scene.cover).toBe("https://img/1.jpg");
    expect(scene.pn).toBe(5);
    expect(scene.p).toHaveLength(4);

    const aliases = Array.from({ length: 14 }, (_, index) => "alias" + index);
    const performer = mod.performerIgnoreRecord({
      name: "P",
      aliases,
      image: "https://img/p.jpg",
      birthdate: "1995-01-19",
      country: "JP",
      gender: "FEMALE",
    });
    expect(performer.alias_list).toHaveLength(12);
    expect(performer.an).toBe(14);
    expect(performer).toMatchObject({
      image: "https://img/p.jpg",
      birthdate: "1995-01-19",
      country: "JP",
      gender: "FEMALE",
    });
  });
});

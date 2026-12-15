/** 入库默认字段：场景勾选与演员三态分别保存，互不覆盖 */
import { beforeAll, describe, expect, it } from "vitest";

const store = new Map();

beforeAll(() => {
  const fake = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  globalThis.window = { localStorage: fake, dispatchEvent: () => true };
  globalThis.localStorage = fake;
});

describe("入库默认字段", () => {
  it("改场景字段不影响演员三态，改演员三态也不回写场景字段", async () => {
    const mod = await import("../../../src/store/import-prefs");
    mod.writeSceneImportPrefs({ code: false, cover: false });
    expect(mod.readSceneImportPrefs()).toMatchObject({
      code: false,
      cover: false,
      performers: "all",
    });

    mod.writeSceneImportPrefs({ performers: "existing" });
    expect(mod.readSceneImportPrefs()).toMatchObject({
      code: false,
      cover: false,
      performers: "existing",
    });

    mod.writeSceneImportPrefs({ performers: "none" });
    expect(mod.readSceneImportPrefs()).toMatchObject({
      code: false,
      cover: false,
      performers: "none",
    });
  });

  it("演员默认字段独立保存，场景写入不会把它冲掉", async () => {
    const mod = await import("../../../src/store/import-prefs");
    mod.writePerformerImportPrefs({ aliases: false, image: false });
    expect(mod.readPerformerImportPrefs()).toMatchObject({
      aliases: false,
      image: false,
      gender: true,
    });

    mod.writeSceneImportPrefs({ title: false });
    expect(mod.readPerformerImportPrefs()).toMatchObject({ aliases: false, image: false });
    expect(mod.readSceneImportPrefs().title).toBe(false);

    mod.writePerformerImportPrefs({ aliases: true });
    expect(mod.readSceneImportPrefs().title).toBe(false);
    expect(mod.readPerformerImportPrefs().aliases).toBe(true);
  });
});

describe("文档结构对齐原版（{scene, performer}）", () => {
  it("写出的 localStorage 是嵌套结构，与原版 importStore 同形", async () => {
    const mod = await import("../../../src/store/import-prefs");
    mod.writeSceneImportPrefs({ date: false });
    const raw = JSON.parse(store.get(mod.IMPORT_PREF_KEY));
    expect(Object.keys(raw).sort()).toEqual(["performer", "scene"]);
    expect(raw.scene).toMatchObject({ date: false, performers: "none" });
    expect(typeof raw.scene.code).toBe("boolean");
    expect(raw.performer).toMatchObject({ gender: true });
    // 平铺的旧字段一个都不该残留
    expect(raw.code).toBeUndefined();
    expect(raw.title).toBeUndefined();
  });

  it("读到 3.0 开发版的平铺数据时折叠进 scene，下一次写入收敛成嵌套", async () => {
    const mod = await import("../../../src/store/import-prefs");
    store.set(
      mod.IMPORT_PREF_KEY,
      JSON.stringify({ code: false, studio: "none", performer: { urls: false } }),
    );
    expect(mod.readSceneImportPrefs()).toMatchObject({ code: false, studio: "none" });
    expect(mod.readPerformerImportPrefs().urls).toBe(false);
    mod.writeSceneImportPrefs({ title: false });
    const raw = JSON.parse(store.get(mod.IMPORT_PREF_KEY));
    expect(Object.keys(raw).sort()).toEqual(["performer", "scene"]);
    expect(raw.scene).toMatchObject({ code: false, studio: "none", title: false });
    expect(raw.performer).toMatchObject({ urls: false });
  });
});

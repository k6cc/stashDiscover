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

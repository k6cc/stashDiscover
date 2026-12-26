/** 初始化插件：只清理三个 V2 无前缀旧键，不误删其他 localStorage */
import { afterEach, describe, expect, it, vi } from "vitest";

function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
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

afterEach(() => {
  delete globalThis.window;
});

describe("旧键清理", () => {
  it("clearLegacyStorage 只删三个旧键", async () => {
    vi.resetModules();
    const local = makeStorage({
      "ssd.tpdb.intIds": "1",
      "ssd.box.epAlt": "2",
      ssdDisplayMode: "grid",
      "stash.other": "keep",
      "SSD:dp:prefs": "{}",
    });
    const session = makeStorage({ ssdDisplayMode: "session-keep" });
    globalThis.window = { localStorage: local, sessionStorage: session };
    const mod = await import("../../../src/store/reset");
    expect(mod.clearLegacyStorage()).toBe(3);
    expect(local.getItem("ssd.tpdb.intIds")).toBeNull();
    expect(local.getItem("ssd.box.epAlt")).toBeNull();
    expect(local.getItem("ssdDisplayMode")).toBeNull();
    expect(local.getItem("stash.other")).toBe("keep");
    expect(local.getItem("SSD:dp:prefs")).toBe("{}");
    expect(session.getItem("ssdDisplayMode")).toBe("session-keep");
    expect(mod.clearLegacyStorage()).toBe(0);
  });

  it("clearPluginLocal 同时清 SSD: 前缀与三个旧键", async () => {
    vi.resetModules();
    const local = makeStorage({
      "SSD:dp:prefs": "{}",
      "SSD:dp:read.v1": "{}",
      ssdDisplayMode: "grid",
      keep: "1",
    });
    const session = makeStorage({ "SSD:imgfail.v1": "{}", "ssd.box.epAlt": "x" });
    globalThis.window = { localStorage: local, sessionStorage: session };
    const mod = await import("../../../src/store/reset");
    await mod.clearPluginLocal();
    expect(local.getItem("SSD:dp:prefs")).toBeNull();
    expect(local.getItem("SSD:dp:read.v1")).toBeNull();
    expect(local.getItem("ssdDisplayMode")).toBeNull();
    expect(local.getItem("keep")).toBe("1");
    expect(session.getItem("SSD:imgfail.v1")).toBeNull();
    expect(session.getItem("ssd.box.epAlt")).toBe("x");
  });
});

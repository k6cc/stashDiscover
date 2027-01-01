/** 搜索历史本地存储：发现页与补档页两份独立，键名走 SSD: 前缀 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

let storage;

beforeEach(() => {
  vi.resetModules();
  storage = makeStorage();
  globalThis.window = { localStorage: storage };
});

afterEach(() => {
  delete globalThis.window;
});

async function load() {
  return import("../../../src/store/search-history.ts");
}

describe("搜索历史本地存储", () => {
  it("发现页与补档页分开存储", async () => {
    const { saveSearchHistoryTerm, readSearchHistory } = await load();
    saveSearchHistoryTerm("discover", "发现历史");
    saveSearchHistoryTerm("backfill", "补档历史");
    expect(readSearchHistory("discover")).toEqual(["发现历史"]);
    expect(readSearchHistory("backfill")).toEqual(["补档历史"]);
    expect(storage.getItem("SSD:dp:searchHistory:discover")).not.toBeNull();
    expect(storage.getItem("SSD:dp:searchHistory:backfill")).not.toBeNull();
  });

  it("同一作用域重复保存置顶去重，删除只影响当前作用域", async () => {
    const { saveSearchHistoryTerm, deleteSearchHistoryTerm, readSearchHistory } = await load();
    saveSearchHistoryTerm("discover", "Alpha");
    saveSearchHistoryTerm("discover", "Beta");
    saveSearchHistoryTerm("discover", "alpha");
    expect(readSearchHistory("discover")).toEqual(["alpha", "Beta"]);
    deleteSearchHistoryTerm("discover", "BETA");
    expect(readSearchHistory("discover")).toEqual(["alpha"]);
    expect(readSearchHistory("backfill")).toEqual([]);
  });

  it("损坏 JSON 与过短词静默兜底", async () => {
    const { readSearchHistory } = await load();
    storage.setItem("SSD:dp:searchHistory:discover", "{bad json");
    expect(readSearchHistory("discover")).toEqual([]);
    storage.setItem("SSD:dp:searchHistory:discover", JSON.stringify(["a", 1, "ok"]));
    expect(readSearchHistory("discover")).toEqual(["ok"]);
  });
});

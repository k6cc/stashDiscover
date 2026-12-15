/**
 * 已读落盘时机：内存与 localStorage 同时生效，不留合并写窗口。
 *
 * 崩溃/关标签会丢掉「只活在内存里」的那几条，所以 markRead 返回时盘上必须已经有它。
 * 服务器侧仍是 1.5s 合并提交，这里用假定时器，只验本机镜像。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READ_KEY } from "../../../src/store/read.ts";

function makeStorage() {
  const map = new Map();
  const api = {
    writes: 0,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      api.writes += 1;
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
  return api;
}

let storage;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  storage = makeStorage();
  globalThis.window = { localStorage: storage };
});

afterEach(() => {
  vi.useRealTimers();
  delete globalThis.window;
});

async function readStore() {
  return import("../../../src/store/read.ts");
}

describe("已读立即落盘", () => {
  it("markRead 返回时 localStorage 里已经有这条（不等 300ms）", async () => {
    const { markRead, isRead } = await readStore();
    markRead("https://stashdb.org/graphql", "ABC-123");
    expect(storage.writes).toBeGreaterThan(0);
    const raw = JSON.parse(storage.getItem(READ_KEY));
    expect(Object.keys(raw.marks)).toEqual(["https://stashdb.org/graphql:abc-123"]);
    expect(isRead("https://stashdb.org/graphql", "ABC-123")).toBe(true);
  });

  it("连续记三条：最后一条也在盘上", async () => {
    const { markRead } = await readStore();
    markRead("e", "s1");
    markRead("e", "s2");
    markRead("e", "s3");
    const raw = JSON.parse(storage.getItem(READ_KEY));
    expect(Object.keys(raw.marks).sort()).toEqual(["e:s1", "e:s2", "e:s3"]);
  });

  it("markReadAll：五十条只落一次盘", async () => {
    const { markReadAll } = await readStore();
    const pairs = Array.from({ length: 50 }, (_, i) => ["e", `s${i}`]);
    markReadAll(pairs);
    expect(storage.writes).toBe(1);
    expect(Object.keys(JSON.parse(storage.getItem(READ_KEY)).marks)).toHaveLength(50);
  });

  it("空列表不写盘", async () => {
    const { markReadAll } = await readStore();
    markReadAll([]);
    expect(storage.writes).toBe(0);
  });
});

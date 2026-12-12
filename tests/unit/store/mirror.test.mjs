/**
 * 浏览器镜像与页面缓存：假 runPluginOp + 内存 Db，跑通首建 / 增量 / 裁剪 / 过期 / 兜底。
 * 不碰真 IndexedDB，也不发网络。
 */
import { describe, expect, it } from "vitest";
import { memoryDb } from "../../../src/store/idb";
import {
  SYNC_FMT,
  assemble,
  chunkKey,
  clearAll,
  localInfo,
  nsKey,
  pull,
  stats,
} from "../../../src/store/mirror";
import {
  CACHE_FMT,
  CACHE_FRESH_MS,
  CACHE_STALE_MS,
  cacheGet,
  cachePut,
  cacheStats,
} from "../../../src/store/cache";
import { loadMirrorWithFallback } from "../../../src/store/stale";

const HOST = "stashdb.test";

function scene(id, date, tags = [0]) {
  return {
    id,
    release_date: date,
    performers: ["p1"],
    tags, // 块里存的是"块内标签下标"，不是标签名
    urls: [{ url: `https://x.test/${id}`, sn: "Site" }],
  };
}

function chunkOf(key, scenes, tagDict = ["A"]) {
  return {
    key,
    fm: SYNC_FMT,
    rows: scenes.length,
    hash: `hash-${key}`,
    perfIndex: { p1: { n: "Perf", g: "FEMALE" } },
    tagDict,
    scenes,
  };
}

/** 假后端：catalog + 指定块的 payload，并记录 chunk_get 调用 */
function fakeBackend() {
  const state = {
    catalog: {
      fm: SYNC_FMT,
      host: HOST,
      scope: "perf",
      rev: 1,
      windowDays: 30,
      generatedAt: 1_700_000_000,
      chunks: [],
    },
    chunks: {},
    calls: [],
    fail: false,
  };
  const runOp = async (args) => {
    state.calls.push(args);
    if (state.fail) throw new Error("runPluginOperation 失败");
    if (args.mode === "chunk_get") {
      if (!args.keys) return { catalog: state.catalog };
      const out = {};
      for (const key of args.keys) if (state.chunks[key]) out[key] = state.chunks[key];
      return { chunks: out, missing: args.keys.filter((key) => !state.chunks[key]) };
    }
    return {};
  };
  return { state, runOp };
}

function seed(state, entries) {
  state.catalog.chunks = entries.map(({ key, chunk }) => ({
    key,
    hash: chunk.hash,
    rows: chunk.rows,
    bytes: JSON.stringify(chunk).length,
  }));
  for (const { key, chunk } of entries) state.chunks[key] = chunk;
}

describe("镜像首建与拼装", () => {
  it("首建：全部块都拉、写 meta、拼装时重映射标签并按日期倒序", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [
      { key: "2026-W49", chunk: chunkOf("2026-W49", [scene("b1", "2026-12-03", [0])], ["B"]) },
      {
        key: "2026-W50",
        chunk: chunkOf("2026-W50", [scene("a2", "2026-12-11"), scene("a1", "2026-12-10")]),
      },
    ]);

    const info = await pull({ db, runOp }, HOST);
    expect(info.reused).toBe(false);
    expect(info.changed.sort()).toEqual(["2026-W49", "2026-W50"]);
    expect(info.rows).toBe(3);
    expect(info.generatedAt).toBe(1_700_000_000_000); // 秒 → 毫秒

    const data = await assemble({ db, runOp }, HOST);
    expect(data.scenes.map((s) => s.id)).toEqual(["a2", "a1", "b1"]);
    expect(data.tagDict).toEqual(["B", "A"]);
    // W49 的标签 0（B）映射到全局 0；W50 的标签 0（A）映射到全局 1
    expect(data.scenes[2].tags).toEqual([0]);
    expect(data.scenes[0].tags).toEqual([1]);
    expect(data.perfIndex.p1.n).toBe("Perf");
    expect(await localInfo({ db, runOp }, HOST)).toMatchObject({ generatedAt: 1_700_000_000_000 });
  });

  it("没有变化：reused，且不再请求块", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [{ key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) }]);
    await pull({ db, runOp }, HOST);
    state.calls.length = 0;

    const info = await pull({ db, runOp }, HOST);
    expect(info.reused).toBe(true);
    expect(state.calls.filter((call) => Array.isArray(call.keys))).toHaveLength(0);
  });

  it("增量：只拉哈希变了的块，源站删掉的块从本机删掉", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [
      { key: "2026-W49", chunk: chunkOf("2026-W49", [scene("b1", "2026-12-03")]) },
      { key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) },
    ]);
    await pull({ db, runOp }, HOST);
    state.calls.length = 0;

    // W50 内容变了，W49 从源站消失
    state.catalog.chunks = [{ key: "2026-W50", hash: "hash-2026-W50-v2", rows: 2, bytes: 100 }];
    state.chunks["2026-W50"] = {
      ...chunkOf("2026-W50", [scene("a1", "2026-12-10"), scene("a2", "2026-12-11")]),
      hash: "hash-2026-W50-v2",
    };

    const info = await pull({ db, runOp }, HOST);
    expect(info.changed).toEqual(["2026-W50"]);
    expect(info.removed).toEqual(["2026-W49"]);
    const requested = state.calls
      .filter((call) => Array.isArray(call.keys))
      .flatMap((call) => call.keys);
    expect(requested).toEqual(["2026-W50"]);
    expect(await db.get("chunks", chunkKey(nsKey(HOST), "2026-W49"))).toBeNull();
    expect((await assemble({ db, runOp }, HOST)).scenes.map((s) => s.id)).toEqual(["a2", "a1"]);
  });

  it("工作室口径单独一份命名空间", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [{ key: "2026-W50", chunk: chunkOf("2026-W50", [scene("s1", "2026-12-10")]) }]);
    await pull({ db, runOp }, HOST, { scope: "studios" });
    const row = await db.get("chunks", chunkKey(nsKey(HOST, "studios"), "2026-W50"));
    expect(row).not.toBeNull();
    expect((await assemble({ db, runOp }, HOST, "studios")).scenes).toHaveLength(1);
  });

  it("catalog 格式不一致直接报错（不会把老镜像当新格式读）", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    state.catalog.fm = 99;
    await expect(pull({ db, runOp }, HOST)).rejects.toThrow(/格式/);
  });
});

describe("容量", () => {
  it("超上限时从最旧的块开始淘汰，stats 回报剩余", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [
      { key: "2026-W48", chunk: chunkOf("2026-W48", [scene("c1", "2026-11-26")]) },
      { key: "2026-W49", chunk: chunkOf("2026-W49", [scene("b1", "2026-12-03")]) },
      { key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) },
    ]);
    // 把三块的 at 错开，确保淘汰顺序可断言
    let tick = 1000;
    for (const key of ["2026-W48", "2026-W49", "2026-W50"]) {
      const row = await db.get("chunks", chunkKey(nsKey(HOST), key));
      tick += 1000;
      if (row) {
        // 先按"最旧→最新"写 at
        await db.put("chunks", { ...row, at: tick });
      }
    }

    await pull({ db, runOp, limitBytes: async () => 1 }, HOST); // 限额 1 字节，必然淘汰
    const after = await stats({ db, runOp, limitBytes: async () => 1 });
    expect(after.total).toBeLessThan(3);
    expect(await db.get("chunks", chunkKey(nsKey(HOST), "2026-W48"))).toBeNull();
  });

  it("clearAll 清空两块 store", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [{ key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) }]);
    await pull({ db, runOp }, HOST);
    await clearAll({ db, runOp });
    expect(await db.getAll("chunks")).toHaveLength(0);
    expect(await db.getAll("meta")).toHaveLength(0);
  });
});

describe("服务端不可达兜底", () => {
  it("runPluginOperation 必失败时仍拿到本机块，generatedAt 不是「刚刚」", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [{ key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) }]);
    await pull({ db, runOp }, HOST);

    state.fail = true;
    const load = await loadMirrorWithFallback({ db, runOp }, HOST);
    expect(load.stale).toBe(true);
    expect(load.data.scenes.map((s) => s.id)).toEqual(["a1"]);
    expect(load.generatedAt).toBe(1_700_000_000_000);
    expect(Date.now() - load.generatedAt).toBeGreaterThan(60_000);
  });

  it("本机一条块都没有时把原始错误抛出去", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    state.fail = true;
    await expect(loadMirrorWithFallback({ db, runOp }, HOST)).rejects.toThrow(/失败/);
  });
});

describe("页面缓存", () => {
  it("新鲜 / 旧值 / 过期三档", async () => {
    const db = memoryDb();
    let clock = 1_000_000;
    const deps = { db, now: () => clock, storage: null };

    await cachePut(deps, "key", { a: 1 });
    expect(await cacheGet(deps, "key")).toMatchObject({ stale: false, value: { a: 1 } });

    clock += CACHE_FRESH_MS + 1;
    expect(await cacheGet(deps, "key")).toMatchObject({ stale: true, value: { a: 1 } });

    clock += CACHE_STALE_MS;
    expect(await cacheGet(deps, "key")).toBeNull();
    expect((await cacheStats(deps)).entries).toBe(0);
  });

  it("IDB 不可用时退回 localStorage", async () => {
    const map = new Map();
    const storage = {
      get length() {
        return map.size;
      },
      key: (i) => [...map.keys()][i] ?? null,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => map.set(k, v),
      removeItem: (k) => map.delete(k),
      clear: () => map.clear(),
    };
    const deps = { db: null, storage, now: () => 5_000_000 };
    await cachePut(deps, "k", { b: 2 });
    expect(map.size).toBe(1);
    expect(await cacheGet(deps, "k")).toMatchObject({ value: { b: 2 }, stale: false });
  });

  it("格式版本不一致当未命中", async () => {
    const db = memoryDb();
    const deps = { db, now: () => 1_000_000, storage: null };
    await db.put("cache", {
      key: "k",
      at: 1_000_000,
      fmt: CACHE_FMT + 1,
      gz: false,
      payload: '{"x":1}',
      bytes: 7,
    });
    expect(await cacheGet(deps, "k")).toBeNull();
  });
});

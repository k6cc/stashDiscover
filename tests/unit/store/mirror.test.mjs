/**
 * 浏览器镜像：假 runPluginOp + 内存 Db，跑通首建 / 增量 / 裁剪 / 过期 / 容量淘汰。
 * 不碰真 IndexedDB，也不发网络。
 */
import { describe, expect, it } from "vitest";
import { memoryDb } from "../../../src/store/idb";
import {
  SYNC_FMT,
  ST_CHUNK,
  ST_META,
  MIRROR_FRESH_MS,
  assemble,
  chunkKey,
  enforceCapacity,
  localInfo,
  nsKey,
  pull,
  pullScopes,
  stats,
} from "../../../src/store/mirror";

const HOST = "stashdb.test";

describe("镜像新鲜期", () => {
  it("perf / studios 共用同一个 12 小时阈值", () => {
    expect(MIRROR_FRESH_MS).toBe(12 * 60 * 60 * 1000);
  });
});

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
    if (args.mode === "mirror_get") {
      const scopes = {};
      const limit = Number(args.maxChunkBytes ?? 0) || 0;
      let used = 0;
      let included = 0;
      for (const [scope, have] of Object.entries(args.scopes ?? {})) {
        const catalog = { ...state.catalog, scope };
        const chunks = {};
        let more = false;
        for (const item of catalog.chunks) {
          if (String(have?.[item.key] ?? "") === item.hash || !state.chunks[item.key]) continue;
          const size = Number(item.bytes ?? 0) || 0;
          if (limit > 0 && included > 0 && used + size > limit) {
            more = true;
            break;
          }
          chunks[item.key] = state.chunks[item.key];
          included++;
          used += size;
        }
        scopes[scope] = { catalog, chunks, more };
      }
      return { scopes };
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
    expect(await localInfo({ db, runOp }, HOST)).toMatchObject({
      generatedAt: 1_700_000_000_000,
      favSig: "",
      windowDays: 30,
      chunks: 2,
    });
  });

  it("localInfo 带回 catalog 的收藏指纹、窗口与本地块数", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    state.catalog.favSig = "61a4703b";
    state.catalog.windowDays = 30;
    seed(state, [{ key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) }]);
    await pull({ db, runOp }, HOST);
    expect(await localInfo({ db, runOp }, HOST)).toMatchObject({
      favSig: "61a4703b",
      windowDays: 30,
      chunks: 1,
    });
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

  it("pullScopes：一次 mirror_get 拉多口径，按本端哈希跳过未变块", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [{ key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) }]);
    const first = await pullScopes({ db, runOp }, HOST, { scopes: ["perf", "studios"] });
    expect(first.hasCatalog).toMatchObject({ perf: true, studios: true });
    expect(state.calls.map((call) => call.mode)).toEqual(["mirror_get"]);
    expect(first.info.perf.changed).toEqual(["2026-W50"]);
    expect((await assemble({ db, runOp }, HOST)).scenes.map((s) => s.id)).toEqual(["a1"]);

    state.calls.length = 0;
    const second = await pullScopes({ db, runOp }, HOST, { scopes: ["perf"] });
    expect(second.info.perf.reused).toBe(true);
    expect(second.info.perf.changed).toEqual([]);
    expect(state.calls).toHaveLength(1);
  });

  it("pullScopes：mirror_get 超出 4MB 预算时，剩余块按批走 chunk_get 补齐", async () => {
    const db = memoryDb();
    const { state, runOp } = fakeBackend();
    seed(state, [
      { key: "2026-W49", chunk: chunkOf("2026-W49", [scene("b1", "2026-12-03")]) },
      { key: "2026-W50", chunk: chunkOf("2026-W50", [scene("a1", "2026-12-10")]) },
    ]);
    // 两块各 3MB：mirror_get 预算 4MB 只会先回一块
    for (const item of state.catalog.chunks) item.bytes = 3 * 1024 * 1024;
    const result = await pullScopes({ db, runOp }, HOST, { scopes: ["perf"] });
    expect(state.calls.map((call) => call.mode)).toEqual(["mirror_get", "chunk_get"]);
    expect(state.calls[1].keys).toEqual(["2026-W50"]);
    expect(result.info.perf.changed.sort()).toEqual(["2026-W49", "2026-W50"]);
    const assembled = await assemble({ db, runOp }, HOST);
    expect(assembled.scenes.map((row) => row.id).sort()).toEqual(["a1", "b1"]);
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
});

describe("容量淘汰", () => {
  it("块被淘汰后 meta 的指纹表同步删掉，不会假装还在", async () => {
    const db = memoryDb();
    const ns = nsKey(HOST);
    await db.put(ST_CHUNK, {
      key: chunkKey(ns, "2026-W50"),
      host: ns,
      ck: "2026-W50",
      hash: "h1",
      rows: 1,
      fm: SYNC_FMT,
      at: 1,
      bytes: 4096,
      gz: false,
      payload: "{}",
    });
    await db.put(ST_META, {
      key: ns,
      fm: SYNC_FMT,
      host: ns,
      chunks: { "2026-W50": "h1" },
      at: 1,
    });

    const result = await enforceCapacity({ db, limitBytes: async () => 0 });
    expect(result.evicted).toBe(1);
    expect(await db.get(ST_CHUNK, chunkKey(ns, "2026-W50"))).toBeNull();
    const meta = await db.get(ST_META, ns);
    expect(meta.chunks).toEqual({});
  });
});

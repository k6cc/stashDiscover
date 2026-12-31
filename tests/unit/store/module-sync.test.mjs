/**
 * 模块快照镜像：首次拉取、无变化复用、变化块增量、演员榜重排清理与累计热度旧日清理。
 */
import { describe, expect, it } from "vitest";
import { memoryDb } from "../../../src/store/idb";
import { ST_CHUNK, ST_META, chunkKey } from "../../../src/store/mirror";
import { moduleDim, moduleNs, syncModule } from "../../../src/store/module-sync";

const HOST = "stashdb.test";

function sceneChunk(key, scenes) {
  return {
    key,
    fm: 1,
    module: "trending",
    rows: scenes.length,
    hash: `h-${key}-${scenes.map((scene) => scene.title).join(",")}`,
    scenes,
  };
}

function performerChunk(id, name) {
  return {
    key: `p-${id}`,
    fm: 1,
    module: "performers",
    rows: 1,
    hash: `h-${id}-${name}`,
    entry: {
      id,
      name,
      aliases: [],
      gender: "FEMALE",
      birth_date: null,
      country: null,
      images: [],
      scene_count: 1,
    },
  };
}

function catalogOf(module, dim, chunks, extra = {}) {
  return {
    fm: 1,
    host: HOST,
    module,
    dim,
    rev: 1,
    generatedAt: Date.now(),
    ttlMs: 6 * 3600 * 1000,
    degraded: false,
    chunks: chunks.map((chunk) => ({
      key: chunk.key,
      hash: chunk.hash,
      rows: chunk.rows,
      bytes: JSON.stringify(chunk).length,
    })),
    ...extra,
  };
}

describe("模块快照镜像", () => {
  it("近期热门：首次拉全部块，二次无变化不传块但仍能拼出快照", async () => {
    const db = memoryDb();
    const deps = { db };
    const chunks = {
      "s-000": sceneChunk("s-000", [{ id: "a", title: "A" }]),
      "s-001": sceneChunk("s-001", [{ id: "b", title: "B" }]),
    };
    const calls = [];
    const invoke = async (args) => {
      calls.push(args);
      const changed = {};
      for (const [key, chunk] of Object.entries(chunks)) {
        if (args.known[key] !== chunk.hash) changed[key] = chunk;
      }
      return {
        catalog: catalogOf("trending", "base", Object.values(chunks)),
        chunks: changed,
        refreshed: calls.length === 1,
      };
    };
    const req = {
      host: HOST,
      endpoint: "https://stashdb.test/graphql",
      apiKey: "k",
      module: "trending",
      dim: moduleDim("trending"),
    };
    const first = await syncModule(deps, req, invoke);
    expect(first.scenes.map((scene) => scene.id)).toEqual(["a", "b"]);
    expect(calls[0].mode).toBe("module_sync");

    const second = await syncModule(deps, req, invoke);
    expect(second.scenes.map((scene) => scene.id)).toEqual(["a", "b"]);
    expect(calls[1].known).toEqual({
      "s-000": chunks["s-000"].hash,
      "s-001": chunks["s-001"].hash,
    });
    const third = await syncModule(deps, req, invoke);
    expect(third.scenes.map((scene) => scene.id)).toEqual(["a", "b"]);
    expect(calls[2].known["s-000"]).toBe(chunks["s-000"].hash);
  });

  it("只更新变化块并删除旧块，拼装按 catalog 块顺序", async () => {
    const db = memoryDb();
    const deps = { db };
    let active = {
      "s-000": sceneChunk("s-000", [{ id: "a", title: "A" }]),
      "s-001": sceneChunk("s-001", [{ id: "b", title: "B" }]),
    };
    const invoke = async (args) => {
      const changed = {};
      for (const [key, chunk] of Object.entries(active)) {
        if (args.known[key] !== chunk.hash) changed[key] = chunk;
      }
      return {
        catalog: catalogOf("trending", "base", Object.values(active)),
        chunks: changed,
      };
    };
    const req = {
      host: HOST,
      endpoint: "https://stashdb.test/graphql",
      apiKey: "k",
      module: "trending",
      dim: "base",
    };
    await syncModule(deps, req, invoke);
    active = {
      "s-000": sceneChunk("s-000", [{ id: "a", title: "A2" }]),
      "s-002": sceneChunk("s-002", [{ id: "c", title: "C" }]),
    };
    let transferred = [];
    const snap = await syncModule(deps, req, async (args) => {
      const result = await invoke(args);
      transferred = Object.keys(result.chunks);
      return result;
    });
    expect(transferred).toEqual(["s-000", "s-002"]);
    expect(snap.scenes.map((scene) => scene.id)).toEqual(["a", "c"]);
    const ns = moduleNs(HOST, "trending", "base");
    expect(await db.get(ST_CHUNK, chunkKey(ns, "s-001"))).toBeNull();
  });

  it("演员榜按 ranks 重排，只把新入选条目替换进旧快照", async () => {
    const db = memoryDb();
    const deps = { db };
    let entries = ["a", "b", "c"].map((id) => ({
      key: `p-${id}`,
      hash: `h-${id}`,
      rows: 1,
      entry: {
        id,
        name: id.toUpperCase(),
        gender: "FEMALE",
        aliases: [],
        images: [],
        scene_count: 1,
      },
    }));
    let ranks = ["a", "b", "c"];
    const invoke = async (args) => {
      const chunks = {};
      for (const chunk of entries) {
        if (args.known[chunk.key] !== chunk.hash) chunks[chunk.key] = chunk;
      }
      return {
        catalog: catalogOf("performers", "top100", entries, { ranks }),
        chunks,
      };
    };
    const req = {
      host: HOST,
      endpoint: "https://stashdb.test/graphql",
      apiKey: "k",
      module: "performers",
      dim: "top100",
    };
    const first = await syncModule(deps, req, invoke);
    expect(first.performers.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    // b 掉榜，d 新入选且排第一，c/a 顺序变化
    entries = [
      ...entries.filter((chunk) => chunk.key !== "p-b"),
      {
        key: "p-d",
        hash: "h-d",
        rows: 1,
        entry: { id: "d", name: "D", gender: "FEMALE", aliases: [], images: [], scene_count: 1 },
      },
    ];
    ranks = ["d", "c", "a"];
    const second = await syncModule(deps, req, invoke);
    expect(second.performers.map((entry) => entry.id)).toEqual(["d", "c", "a"]);
  });

  it("累计热度按维度分命名空间，其它天的旧维度会被清理", async () => {
    const db = memoryDb();
    const deps = { db };
    const oldNs = moduleNs(HOST, "popular", "after:2026-12-01");
    const yesterday = Date.now() - 48 * 3600 * 1000;
    await db.put(ST_META, {
      key: oldNs,
      kind: "module",
      module: "popular",
      dim: "after:2026-12-01",
      generatedAt: yesterday,
      chunks: { "s-000": "h-old" },
    });
    await db.put(ST_CHUNK, {
      key: chunkKey(oldNs, "s-000"),
      host: oldNs,
      ck: "s-000",
      hash: "h-old",
      bytes: 1,
      payload: "{}",
    });
    const chunk = sceneChunk("s-000", [{ id: "x", title: "X" }]);
    const req = {
      host: HOST,
      endpoint: "https://stashdb.test/graphql",
      apiKey: "k",
      module: "popular",
      dim: moduleDim("popular", "2026-12-30"),
      dateAfter: "2026-12-30",
    };
    const snap = await syncModule(deps, req, async () => ({
      catalog: catalogOf("popular", req.dim, [chunk], { itemCount: 1 }),
      chunks: { "s-000": chunk },
    }));
    expect(snap.scenes.map((scene) => scene.id)).toEqual(["x"]);
    expect(await db.get(ST_META, oldNs)).toBeNull();
    expect(await db.get(ST_CHUNK, chunkKey(oldNs, "s-000"))).toBeNull();
  });
});

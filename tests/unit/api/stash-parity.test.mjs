/** 本地场景全量翻页 / 入库判重与已拥有索引的端点别名 */
import { afterEach, describe, expect, it } from "vitest";
import { isOwnedScene } from "../../../src/domain/dedupe";

function jsonResponse(data) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ data }),
  };
}

afterEach(() => {
  delete globalThis.fetch;
});

describe("localSceneTitleRows 全量翻页", () => {
  it("超过 1000 条（5 页）也继续翻到 count 结束", async () => {
    const calls = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.variables);
      const page = body.variables.page;
      const start = (page - 1) * 200;
      const take = Math.max(0, Math.min(200, 1100 - start));
      return jsonResponse({
        findScenes: {
          count: 1100,
          scenes: Array.from({ length: take }, (_, index) => ({
            id: `s${start + index}`,
            title: `T${start + index}`,
            date: "2026-01-01",
            files: [{ duration: 60 }],
          })),
        },
      });
    };
    const { localSceneTitleRows } = await import("../../../src/api/stash");
    const rows = await localSceneTitleRows("performer", "p1");
    expect(rows).toHaveLength(1100);
    expect(calls.map((vars) => vars.page)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(calls.every((vars) => vars.pp === 200 && vars.id === "p1")).toBe(true);
    expect(rows[1099]).toMatchObject({ id: "s1099", title: "T1099", duration: 60 });
  });

  it("实体 id 变量声明为 ID!（scene_filter 需要 ID!）", async () => {
    let query = "";
    globalThis.fetch = async (_url, init) => {
      query = JSON.parse(init.body).query;
      return jsonResponse({
        findScenes: {
          count: 1,
          scenes: [{ id: "s1", title: "T1", date: "", files: [] }],
        },
      });
    };
    const { localSceneTitleRows } = await import("../../../src/api/stash");
    await localSceneTitleRows("performer", "136");
    expect(query).toContain("$id:ID!");
    expect(query).not.toContain("$id:String!");
  });

  it("count 缺失时按不足一页退出", async () => {
    const calls = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body.variables.page);
      return jsonResponse({
        findScenes: {
          scenes: [{ id: "only", title: "Only", date: "", files: [] }],
        },
      });
    };
    const { localSceneTitleRows } = await import("../../../src/api/stash");
    const rows = await localSceneTitleRows("studio", "st1");
    expect(rows).toHaveLength(1);
    expect(calls).toEqual([1]);
  });
});

describe("findExistingScene 端点别名", () => {
  it("精确端点未命中时，按 stash_id 再查并按别名命中", async () => {
    let call = 0;
    globalThis.fetch = async () => {
      call += 1;
      if (call === 1) return jsonResponse({ bySid: { scenes: [] } });
      return jsonResponse({
        findScenes: {
          scenes: [
            {
              id: "local-other",
              stash_ids: [{ endpoint: "https://stashdb.org/graphql", stash_id: "S1" }],
            },
            {
              id: "local-hit",
              stash_ids: [{ endpoint: "https://javstash.org/graphql", stash_id: "S1" }],
            },
          ],
        },
      });
    };
    const { findExistingScene } = await import("../../../src/api/stash");
    const hit = await findExistingScene("javstash", "S1", "", false);
    expect(hit).toBe("local-hit");
    expect(call).toBe(2);
  });

  it("旧版 Stash 拒绝别名过滤时回退原结果", async () => {
    let call = 0;
    globalThis.fetch = async () => {
      call += 1;
      if (call === 1) return jsonResponse({ bySid: { scenes: [] } });
      return { ok: false, status: 400, headers: { get: () => null }, json: async () => ({}) };
    };
    const { findExistingScene } = await import("../../../src/api/stash");
    await expect(findExistingScene("javstash", "S1", "", false)).resolves.toBeNull();
    expect(call).toBe(2);
  });
});

describe("ownedSceneIndex 端点别名", () => {
  it("记录 sourceEndpoints / sceneIds，别名端点在库判定命中", async () => {
    globalThis.fetch = async () =>
      jsonResponse({
        findScenes: {
          scenes: [
            {
              id: "local-1",
              code: "ABC-001",
              stash_ids: [{ endpoint: "javstash", stash_id: "S1" }],
            },
          ],
        },
      });
    const { ownedSceneIndex } = await import("../../../src/api/stash");
    const owned = await ownedSceneIndex();
    expect(owned.ids.has("javstash:s1")).toBe(true);
    expect(owned.sceneIds.get("javstash:s1")).toBe("local-1");
    expect(owned.sourceEndpoints.get("s1")).toEqual(["javstash"]);
    expect(isOwnedScene(owned, "https://javstash.org/graphql", "s1", "", false)).toBe(true);
  });
});

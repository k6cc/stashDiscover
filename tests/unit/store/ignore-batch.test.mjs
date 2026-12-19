/** 忽略批量写：按 300KB 切批、删除先发、键不丢不重 */
import { describe, expect, it } from "vitest";
import { batchIgnoreOps, IGNORE_BATCH_BYTES } from "../../../src/store/ignore";

function ops(
  count,
  make = (i) => ({
    at: 1000 + i,
    title: "Title " + i,
    code: "C-" + i,
    studio: "Studio",
    p: ["A", "B"],
  }),
) {
  const scenes = {};
  for (let i = 0; i < count; i++) {
    scenes["https://stashdb.org/graphql:s" + i] = make(i);
  }
  return { scenes, performers: {}, del: {} };
}

describe("忽略批量切分", () => {
  it("简单记录按实际序列化长度合批（不再按固定 400 虚高）", () => {
    const batches = batchIgnoreOps(ops(800));
    expect(batches).toHaveLength(1);
    expect(Buffer.byteLength(JSON.stringify(batches[0]), "utf8")).toBeLessThanOrEqual(
      IGNORE_BATCH_BYTES,
    );
  });

  it("超长中文记录按实际 UTF-8 字节切成多批，键完整不重", () => {
    const big = (i) => ({
      at: 1000 + i,
      title: "标".repeat(200),
      code: "C-" + i,
      studio: "工作室",
      p: ["演".repeat(120), "员".repeat(120), "甲".repeat(120), "乙".repeat(120)],
      cover: "封".repeat(300),
    });
    const batches = batchIgnoreOps(ops(300, big));
    expect(batches.length).toBeGreaterThan(1);
    const keys = [];
    for (const batch of batches) {
      for (const key of Object.keys(batch.add.scenes)) keys.push(key);
      expect(Buffer.byteLength(JSON.stringify(batch), "utf8")).toBeLessThanOrEqual(
        IGNORE_BATCH_BYTES + 1024,
      );
    }
    expect(keys).toHaveLength(300);
    expect(new Set(keys).size).toBe(300);
  });

  it("删除先发（恢复先落地）", () => {
    const input = ops(1);
    input.del["scenes\u0000https://stashdb.org/graphql:old"] = 1;
    const batches = batchIgnoreOps(input);
    expect(batches[0].del).toEqual(["scenes:https://stashdb.org/graphql:old"]);
    expect(Object.keys(batches[0].add.scenes)).toHaveLength(1);
  });

  it("空操作 → 0 批", () => {
    expect(batchIgnoreOps({ scenes: {}, performers: {}, del: {} })).toEqual([]);
  });
});

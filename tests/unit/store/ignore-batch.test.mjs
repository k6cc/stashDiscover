/** 忽略批量写：按 300KB 切批、删除先发、键不丢不重 */
import { describe, expect, it } from "vitest";
import { batchIgnoreOps, IGNORE_BATCH_BYTES } from "../../../src/store/ignore";

function ops(count) {
  const scenes = {};
  for (let i = 0; i < count; i++) {
    scenes["https://stashdb.org/graphql:s" + i] = {
      at: 1000 + i,
      title: "Title " + i,
      code: "C-" + i,
      studio: "Studio",
      p: ["A", "B"],
    };
  }
  return { scenes, performers: {}, del: {} };
}

describe("忽略批量切分", () => {
  it("800 条 → 至少两批，键集合完整且不重复", () => {
    const batches = batchIgnoreOps(ops(800));
    expect(batches.length).toBeGreaterThan(1);
    const keys = [];
    for (const batch of batches) {
      for (const key of Object.keys(batch.add.scenes)) keys.push(key);
      expect(Buffer.byteLength(JSON.stringify(batch), "utf8")).toBeLessThanOrEqual(
        IGNORE_BATCH_BYTES + 1024,
      );
    }
    expect(keys).toHaveLength(800);
    expect(new Set(keys).size).toBe(800);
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

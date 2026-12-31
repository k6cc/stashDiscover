/** 查询频率（最近一轮刷新）后端快照读取 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const runPluginOp = vi.fn();
vi.mock("../../../src/api/plugin-op", () => ({
  runPluginOp: (...args) => runPluginOp(...args),
}));

import { fetchSourceStats } from "../../../src/api/source-stats";

describe("最近一轮刷新查询统计", () => {
  beforeEach(() => {
    runPluginOp.mockReset();
  });

  it("透传当前源与最新轮次 id，并归一化轮次字段", async () => {
    runPluginOp.mockResolvedValue({
      sources: [
        {
          key: "stashdb.org",
          name: "StashDB",
          rpm: 60,
          roundTracked: true,
          roundRequests: 5,
          roundPeakRpm: 4,
          recent: 99,
        },
      ],
    });
    const rows = await fetchSourceStats(false, "https://stashdb.org/graphql", "round-1");
    expect(runPluginOp).toHaveBeenCalledWith({
      mode: "box_stats",
      endpoint: "https://stashdb.org/graphql",
      roundId: "round-1",
    });
    expect(rows[0]).toMatchObject({
      key: "stashdb.org",
      name: "StashDB",
      rpm: 60,
      roundTracked: true,
      roundRequests: 5,
      roundPeakRpm: 4,
    });
    expect("recent" in rows[0]).toBe(false);
  });

  it("无轮次或坏字段回落为未记录与 0", async () => {
    runPluginOp.mockResolvedValue({
      sources: [{ key: "stashdb.org", roundTracked: "yes", roundRequests: -1, roundPeakRpm: "x" }],
    });
    const rows = await fetchSourceStats(false, "https://stashdb.org/graphql", "");
    expect(runPluginOp).toHaveBeenCalledWith({
      mode: "box_stats",
      endpoint: "https://stashdb.org/graphql",
    });
    expect(rows[0]).toMatchObject({
      roundTracked: false,
      roundRequests: 0,
      roundPeakRpm: 0,
    });
  });
});

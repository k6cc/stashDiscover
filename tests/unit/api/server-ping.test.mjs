/** 浏览器 ↔ Stash 服务端轻量 ping：成功/失败都返回真实往返耗时 */
import { describe, expect, it } from "vitest";
import { probeServerLatency } from "../../../src/api/server-ping";

describe("服务端通信延迟探测", () => {
  it("成功时记录实际往返耗时与时间戳", async () => {
    const ticks = [10, 34.6];
    let sent = 0;
    const result = await probeServerLatency(
      async () => {
        sent += 1;
        return { __typename: "Query" };
      },
      () => ticks.shift() ?? 34.6,
      () => 1700000000000,
    );
    expect(sent).toBe(1);
    expect(result).toEqual({ ms: 25, ok: true, at: 1700000000000 });
  });

  it("请求失败仍记为失败并保留耗时", async () => {
    const ticks = [100, 180];
    const result = await probeServerLatency(
      async () => {
        throw new Error("offline");
      },
      () => ticks.shift() ?? 180,
      () => 1700000000123,
    );
    expect(result).toEqual({ ms: 80, ok: false, at: 1700000000123 });
  });
});

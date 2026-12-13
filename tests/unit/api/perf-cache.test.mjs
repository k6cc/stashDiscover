/** 演员详情缓存：TTL、并发共用、失败/空不缓存、条数上限 */
import { describe, expect, it, vi } from "vitest";
import { createPerfDetailCache, PERF_DETAIL_MAX } from "../../../src/api/perf-cache";

describe("演员详情缓存", () => {
  it("10 分钟内命中缓存，过期后重查", async () => {
    let clock = 0;
    const load = vi.fn(async (key) => ({ key }));
    const get = createPerfDetailCache(load, { now: () => clock });
    expect(await get("ep|p1")).toEqual({ key: "ep|p1" });
    clock = 9 * 60 * 1000;
    expect(await get("ep|p1")).toEqual({ key: "ep|p1" });
    expect(load).toHaveBeenCalledTimes(1);
    clock = 10 * 60 * 1000;
    await get("ep|p1");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("并发的第二次调用共用同一条在途请求", async () => {
    let release;
    const load = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true });
        }),
    );
    const get = createPerfDetailCache(load, { now: () => 0 });
    const first = get("ep|p1");
    const second = get("ep|p1");
    expect(load).toHaveBeenCalledTimes(1);
    release();
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
  });

  it("失败不缓存：下一次会重试", async () => {
    const load = vi.fn();
    load.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ ok: true });
    const get = createPerfDetailCache(load, { now: () => 0 });
    await expect(get("ep|p1")).rejects.toThrow("boom");
    expect(await get("ep|p1")).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("空结果不缓存（源上没这条记录时下次还问）", async () => {
    const load = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ ok: true });
    const get = createPerfDetailCache(load, { now: () => 0 });
    expect(await get("ep|p1")).toBeNull();
    expect(await get("ep|p1")).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("最多留 64 条；超出淘汰最旧", async () => {
    let clock = 0;
    const load = vi.fn(async (key) => ({ key }));
    const get = createPerfDetailCache(load, { now: () => clock });
    for (let i = 0; i < PERF_DETAIL_MAX; i += 1) {
      clock += 1;
      await get("ep|p" + i);
    }
    expect(load).toHaveBeenCalledTimes(PERF_DETAIL_MAX);
    clock += 1;
    await get("ep|new");
    expect(load).toHaveBeenCalledTimes(PERF_DETAIL_MAX + 1);
    // 最旧的一条被淘汰：再问会重新加载
    await get("ep|p0");
    expect(load).toHaveBeenCalledTimes(PERF_DETAIL_MAX + 2);
    // 最新写进来的还在
    await get("ep|new");
    expect(load).toHaveBeenCalledTimes(PERF_DETAIL_MAX + 2);
  });
});

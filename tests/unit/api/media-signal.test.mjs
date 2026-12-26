/**
 * 媒体 op 的 AbortSignal 透传：关闭场景弹窗时中止未完成的 media_probe 请求。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mediaProbe } from "../../../src/api/media.ts";

afterEach(() => {
  vi.restoreAllMocks();
  delete globalThis.fetch;
});

describe("mediaProbe AbortSignal", () => {
  it("传递 signal 给 fetch，abort 后请求 reject", async () => {
    const controller = new AbortController();
    let seenSignal = null;
    globalThis.fetch = (_url, init) => {
      seenSignal = init?.signal ?? null;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    };
    const pending = mediaProbe(
      {
        source: "r18",
        scene_id: "s1",
        links: [],
        enable_trailer: false,
        enable_shots: true,
        persist: true,
      },
      { signal: controller.signal },
    );
    controller.abort();
    await expect(pending).rejects.toBeTruthy();
    expect(seenSignal).toBe(controller.signal);
  });
});

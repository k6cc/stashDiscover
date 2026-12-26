/** 设备偏好写入失败回调：非 silent 才通知，silent 回写不打扰 */
import { beforeEach, describe, expect, it, vi } from "vitest";

function makeFailingStorage() {
  return {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {},
  };
}

beforeEach(() => {
  vi.resetModules();
  globalThis.window = { localStorage: makeFailingStorage() };
});

describe("writePagePrefs 失败回调", () => {
  it("写失败时非 silent 触发一次失败回调，不触发写入监听", async () => {
    const mod = await import("../../../src/store/page-prefs");
    const failed = vi.fn();
    const written = vi.fn();
    mod.onPagePrefsWriteFailed(failed);
    mod.onPagePrefsWritten(written);
    expect(mod.writePagePrefs({ sort: "unread" })).toBe(false);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(written).not.toHaveBeenCalled();
  });

  it("silent 写失败不触发失败回调", async () => {
    const mod = await import("../../../src/store/page-prefs");
    const failed = vi.fn();
    mod.onPagePrefsWriteFailed(failed);
    expect(mod.writePagePrefs({ sort: "unread" }, { silent: true })).toBe(false);
    expect(failed).not.toHaveBeenCalled();
  });

  it("注销回调后不再触发", async () => {
    const mod = await import("../../../src/store/page-prefs");
    const failed = vi.fn();
    mod.onPagePrefsWriteFailed(failed);
    mod.onPagePrefsWriteFailed(null);
    expect(mod.writePagePrefs({ sort: "unread" })).toBe(false);
    expect(failed).not.toHaveBeenCalled();
  });
});

/** 看门狗：到点回调、落地后拆表、重复 arm 重新计时、disarmAll */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWatchdog } from "../../../src/ui/page/watchdog";

afterEach(() => {
  vi.useRealTimers();
});

describe("看门狗", () => {
  it("到点回调一次；回调里能拿到等待时长", () => {
    vi.useFakeTimers();
    const fired = [];
    const watchdog = createWatchdog();
    watchdog.arm("latest", 60_000, (waited) => fired.push(waited));

    expect(watchdog.armed("latest")).toBe(true);
    vi.advanceTimersByTime(59_999);
    expect(fired).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(fired).toEqual([60_000]);
    expect(watchdog.armed("latest")).toBe(false);
  });

  it("数据落地后 disarm：不会再回调", () => {
    vi.useFakeTimers();
    const fired = [];
    const watchdog = createWatchdog();
    watchdog.arm("latest", 5_000, () => fired.push("hit"));
    watchdog.disarm("latest");
    vi.advanceTimersByTime(10_000);
    expect(fired).toEqual([]);
  });

  it("重复 arm 同一个键 = 重新计时，旧计时作废", () => {
    vi.useFakeTimers();
    const fired = [];
    const watchdog = createWatchdog();
    watchdog.arm("refresh", 5_000, () => fired.push("first"));
    vi.advanceTimersByTime(4_000);
    watchdog.arm("refresh", 5_000, () => fired.push("second"));
    vi.advanceTimersByTime(4_000);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1_000);
    expect(fired).toEqual(["second"]);
  });

  it("不同键互不影响；disarmAll 全清（页面卸载用）", () => {
    vi.useFakeTimers();
    const fired = [];
    const watchdog = createWatchdog();
    watchdog.arm("a", 1_000, () => fired.push("a"));
    watchdog.arm("b", 2_000, () => fired.push("b"));
    vi.advanceTimersByTime(1_000);
    expect(fired).toEqual(["a"]);

    watchdog.disarmAll();
    vi.advanceTimersByTime(5_000);
    expect(fired).toEqual(["a"]);
    expect(watchdog.armed("b")).toBe(false);
  });

  it("可注入计时器（测试不依赖全局时钟）", () => {
    const timers = new Map();
    let seq = 0;
    const fired = [];
    const watchdog = createWatchdog({
      setTimer: (fire, ms) => {
        const id = ++seq;
        timers.set(id, { fire, ms });
        return id;
      },
      clearTimer: (id) => timers.delete(id),
    });
    watchdog.arm("x", 1234, () => fired.push("x"));
    const [entry] = [...timers.values()];
    expect(entry.ms).toBe(1234);
    entry.fire();
    expect(fired).toEqual(["x"]);
    expect(watchdog.armed("x")).toBe(false);
  });
});

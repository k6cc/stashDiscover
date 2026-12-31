/** 弹窗返回栈：关闭消费哨兵后还原当前滚动位置，主动按返回不强行还原 */
import { afterEach, describe, expect, it, vi } from "vitest";

function makeWindow() {
  const listeners = new Map();
  const scrollCalls = [];
  const win = {
    scrollX: 0,
    scrollY: 0,
    history: {
      state: null,
      pushState(s) {
        win.history.state = JSON.parse(JSON.stringify(s));
      },
      back() {
        win.history.backCalls += 1;
        win.history.state = null;
        win.dispatch("popstate");
      },
      backCalls: 0,
    },
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame(cb) {
      cb();
      return 1;
    },
    scrollTo(x, y) {
      scrollCalls.push([x, y]);
    },
    scrollCalls,
  };
  return win;
}

describe("弹窗返回栈", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete globalThis.window;
  });

  it("关闭弹窗消费哨兵时还原当前滚动位置", async () => {
    vi.useFakeTimers();
    const win = makeWindow();
    globalThis.window = win;
    const { bindBackClose } = await import("../../../src/ui/dialogs/back-stack.ts");

    const release = bindBackClose(() => {});
    expect(win.history.state).toEqual({ __ssdBack: "ssd-dialog" });
    win.scrollX = 12;
    win.scrollY = 1780;

    release();
    await vi.advanceTimersByTimeAsync(1);

    expect(win.history.backCalls).toBe(1);
    expect(win.scrollCalls).toEqual([[12, 1780]]);
  });

  it("浏览器返回键关闭弹窗时不强行还原滚动位置", async () => {
    vi.useFakeTimers();
    const win = makeWindow();
    globalThis.window = win;
    const { bindBackClose } = await import("../../../src/ui/dialogs/back-stack.ts");

    let closed = 0;
    bindBackClose(() => {
      closed += 1;
    });
    win.scrollY = 1780;
    win.history.state = null;
    win.dispatch("popstate");

    expect(closed).toBe(1);
    expect(win.history.backCalls).toBe(0);
    expect(win.scrollCalls).toEqual([]);
  });
});

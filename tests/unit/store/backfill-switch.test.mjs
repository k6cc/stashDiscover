/** 补档总开关本地缓存与事件广播 */
import { describe, expect, it } from "vitest";
import {
  applyBackfillEnabled,
  BACKFILL_ENABLED_EVENT,
  BACKFILL_ENABLED_KEY,
  cacheBackfillEnabled,
  readBackfillEnabled,
} from "../../../src/store/backfill-switch";

function withMemoryWindow(fn) {
  const map = new Map();
  const events = [];
  const previous = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
    },
    dispatchEvent: (event) => {
      events.push(event);
      return true;
    },
  };
  try {
    return fn(events, map);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

describe("补档总开关缓存", () => {
  it("没有缓存时默认开启；关闭后缓存为 0，重开写回 1", () => {
    withMemoryWindow((_events, map) => {
      expect(readBackfillEnabled()).toBe(true);
      cacheBackfillEnabled(false);
      expect(map.get(BACKFILL_ENABLED_KEY)).toBe("0");
      expect(readBackfillEnabled()).toBe(false);
      cacheBackfillEnabled(true);
      expect(map.get(BACKFILL_ENABLED_KEY)).toBe("1");
      expect(readBackfillEnabled()).toBe(true);
    });
  });

  it("apply 同时写缓存并广播开关事件", () => {
    withMemoryWindow((events) => {
      applyBackfillEnabled(false);
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe(BACKFILL_ENABLED_EVENT);
      expect(events[0].detail).toEqual({ enabled: false });
      expect(readBackfillEnabled()).toBe(false);
    });
  });
});

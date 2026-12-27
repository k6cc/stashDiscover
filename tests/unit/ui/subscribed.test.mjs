import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearSubscribedKeys,
  isSubscribedItem,
  markSubscribedId,
  markSubscribedItem,
  onSubscribedChange,
} from "../../../src/ui/subscribed.ts";

const scene = (host, id, localId) => ({
  host,
  id,
  ...(localId === undefined ? {} : { inLib: { id: localId, how: "id" } }),
});

afterEach(() => {
  clearSubscribedKeys();
  vi.restoreAllMocks();
});

describe("已订阅索引", () => {
  it("命中源站键或本地场景 id 才算已订阅", () => {
    expect(isSubscribedItem(scene("stashdb", "s1"))).toBe(false);
    markSubscribedItem(scene("stashdb", "s1"));
    expect(isSubscribedItem(scene("stashdb", "s1"))).toBe(true);
    expect(isSubscribedItem(scene("stashdb", "s2"))).toBe(false);
    markSubscribedId("local-9");
    expect(isSubscribedItem(scene("stashdb", "s2", "local-9"))).toBe(true);
  });

  it("变更会通知监听者，重复写入不重复通知", () => {
    const listener = vi.fn();
    const off = onSubscribedChange(listener);
    markSubscribedId("src:h:s1");
    expect(listener).toHaveBeenCalledTimes(1);
    markSubscribedId("src:h:s1");
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    markSubscribedId("src:h:s2");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

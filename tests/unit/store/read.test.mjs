/** 已读 TTL 与清理：窗口 + 7 天、窗口不限给 10 年、清理挂在读路径 */
import { describe, expect, it } from "vitest";
import { pruneReadMarks, readSceneKey, readTtlMs } from "../../../src/store/read";

const DAY = 24 * 3600 * 1000;

describe("已读 TTL", () => {
  it("窗口 30 天 → 37 天", () => {
    expect(readTtlMs(30)).toBe(37 * DAY);
  });

  it("窗口 1 天 → 8 天（窗口 + 7，且不低于 7 天）", () => {
    expect(readTtlMs(1)).toBe(8 * DAY);
  });

  it("窗口不限（0）→ 10 年", () => {
    expect(readTtlMs(0)).toBe(3650 * DAY);
  });
});

describe("过期清理", () => {
  it("超过 TTL 的删掉，未超的保留", () => {
    const now = 1_800_000_000_000;
    const store = {
      marks: {
        fresh: now - DAY,
        old: now - 40 * DAY,
        edge: now - 37 * DAY - 1,
      },
    };
    expect(pruneReadMarks(store, 30, now)).toBe(true);
    expect(Object.keys(store.marks).sort()).toEqual(["fresh"]);
  });

  it("没有过期项时不动", () => {
    const store = { marks: { fresh: Date.now() } };
    expect(pruneReadMarks(store, 30)).toBe(false);
  });
});

describe("已读键", () => {
  it("endpoint 与场景 id 都转小写（与旧实现同键）", () => {
    expect(readSceneKey("HTTPS://StashDB.org/graphql", "ABC-123")).toBe(
      "https://stashdb.org/graphql:abc-123",
    );
  });
});

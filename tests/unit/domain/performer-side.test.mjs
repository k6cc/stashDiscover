/** 外部演员侧信息（头像 + 别名）统一缓存纯逻辑 */
import { describe, expect, it } from "vitest";
import {
  mergeLegacyPerformerSide,
  mergePerformerSideEntry,
  oldestPerformerSideKeys,
  PERFORMER_SIDE_CAP,
  PERFORMER_SIDE_FRESH_MS,
  parsePerformerSideEntry,
  performerSideNeedsRefresh,
} from "../../../src/domain/performer-side";

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

describe("新鲜度与上限", () => {
  it("统一口径：单源 200 条、12h 新鲜期", () => {
    expect(PERFORMER_SIDE_CAP).toBe(200);
    expect(PERFORMER_SIDE_FRESH_MS).toBe(12 * HOUR);
  });

  it("缺失 / 坏时间戳 / 超过 12h 需要复核，12h 内直接命中", () => {
    expect(performerSideNeedsRefresh(undefined, NOW)).toBe(true);
    expect(performerSideNeedsRefresh({ image: "", aliases: [], at: 0 }, NOW)).toBe(true);
    expect(performerSideNeedsRefresh({ image: "", aliases: [], at: NOW - 12 * HOUR }, NOW)).toBe(
      false,
    );
    expect(
      performerSideNeedsRefresh({ image: "", aliases: [], at: NOW - 12 * HOUR - 1 }, NOW),
    ).toBe(true);
  });
});

describe("单条合并", () => {
  const prev = { image: "old.jpg", aliases: ["A", "B"], at: NOW - 13 * HOUR };

  it("空结果不覆盖旧值，只推进校验时间", () => {
    const merged = mergePerformerSideEntry(prev, { image: "", aliases: [] }, NOW);
    expect(merged.entry).toEqual({ image: "old.jpg", aliases: ["A", "B"], at: NOW });
    expect(merged.changed).toBe(false);
  });

  it("头像 / 别名变化才替换内容", () => {
    const image = mergePerformerSideEntry(prev, { image: "new.jpg", aliases: [] }, NOW);
    expect(image.entry.image).toBe("new.jpg");
    expect(image.entry.aliases).toEqual(["A", "B"]);
    expect(image.changed).toBe(true);

    const alias = mergePerformerSideEntry(prev, { image: "", aliases: ["C"] }, NOW);
    expect(alias.entry.image).toBe("old.jpg");
    expect(alias.entry.aliases).toEqual(["C"]);
    expect(alias.changed).toBe(true);
  });

  it("首次无数据也落负缓存（12h 内不重复问）", () => {
    const merged = mergePerformerSideEntry(undefined, { image: "", aliases: [] }, NOW);
    expect(merged.entry).toEqual({ image: "", aliases: [], at: NOW });
    expect(merged.changed).toBe(true);
  });
});

describe("旧缓存迁移与解析", () => {
  it("头像与别名合并，校验时间取较早者", () => {
    const migrated = mergeLegacyPerformerSide(
      { a: "a.jpg", b: "b.jpg" },
      NOW - 2 * HOUR,
      { a: ["A1"], c: [] },
      NOW - 10 * HOUR,
    );
    expect(migrated.a).toEqual({ image: "a.jpg", aliases: ["A1"], at: NOW - 10 * HOUR });
    expect(migrated.b).toEqual({ image: "b.jpg", aliases: [], at: NOW - 2 * HOUR });
    expect(migrated.c).toEqual({ image: "", aliases: [], at: NOW - 10 * HOUR });
  });

  it("解析坏数据返回 null，合法条目会清洗别名", () => {
    expect(parsePerformerSideEntry(null)).toBeNull();
    expect(parsePerformerSideEntry({ image: "x", aliases: [], at: 0 })).toBeNull();
    expect(parsePerformerSideEntry({ image: "x.jpg", aliases: ["A", "", 42], at: NOW })).toEqual({
      image: "x.jpg",
      aliases: ["A"],
      at: NOW,
    });
  });
});

describe("淘汰顺序", () => {
  it("超过上限按校验时间淘汰最旧条目", () => {
    const rows = [
      ["a", { image: "", aliases: [], at: 3 }],
      ["b", { image: "", aliases: [], at: 1 }],
      ["c", { image: "", aliases: [], at: 2 }],
    ];
    expect(oldestPerformerSideKeys(rows, 2)).toEqual(["b"]);
    expect(oldestPerformerSideKeys(rows, 3)).toEqual([]);
  });
});

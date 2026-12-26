/** 去重：番号开关（在库判定 / 列表去重 / 多源合并） */
import { describe, expect, it } from "vitest";
import {
  dedupeByCode,
  dedupeMergedScenes,
  isOwnedCode,
  isOwnedScene,
  isOwnedSceneId,
  mergeSceneKey,
  normalizeCodeKey,
  ownedSceneLocalId,
} from "../../../src/domain/dedupe";

describe("同番号合并", () => {
  const rows = [
    { id: "a", code: "ABC-001" },
    { id: "b", code: "abc-001 " },
    { id: "c", code: "X-9" },
    { id: "d", code: "" },
    { id: "e", code: "" },
  ];

  it("开关打开：同番号（忽略大小写/空白）只留先出现的", () => {
    expect(dedupeByCode(rows, (row) => row.code, true).map((row) => row.id)).toEqual([
      "a",
      "c",
      "d",
      "e",
    ]);
  });

  it("开关关闭：原样返回（欧美站 code 不可靠，默认关）", () => {
    expect(dedupeByCode(rows, (row) => row.code, false).map((row) => row.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("空番号不合并", () => {
    const kept = dedupeByCode(rows, (row) => row.code, true);
    expect(kept.filter((row) => row.code === "")).toHaveLength(2);
  });
});

describe("在库判定", () => {
  const owned = {
    ids: new Set(["https://javstash.org/graphql:s1"]),
    codes: new Set(["abc-001"]),
  };

  it("源站 id 命中始终算在库，不受开关影响", () => {
    expect(isOwnedScene(owned, "https://javstash.org/graphql", "S1", "", false)).toBe(true);
    expect(isOwnedScene(owned, "https://javstash.org/graphql", "S1", "", true)).toBe(true);
  });

  it("关闭时只看源站 id，番号命中不算在库", () => {
    expect(isOwnedScene(owned, "https://stashdb.org/graphql", "other-id", "ABC-001", false)).toBe(
      false,
    );
  });

  it("打开时番号命中算在库（忽略大小写/空白）", () => {
    expect(isOwnedScene(owned, "https://stashdb.org/graphql", "other-id", " abc-001 ", true)).toBe(
      true,
    );
    expect(isOwnedCode(owned.codes, "ABC-001", true)).toBe(true);
    expect(isOwnedCode(owned.codes, "ABC-001", false)).toBe(false);
  });

  it("端点别名命中已拥有，能回查本地场景 id", () => {
    const index = {
      ids: new Set(["https://javstash.org/graphql:s1"]),
      codes: new Set(),
      sourceEndpoints: new Map([["s1", ["https://javstash.org/graphql"]]]),
      sceneIds: new Map([["https://javstash.org/graphql:s1", "local-1"]]),
    };
    expect(isOwnedSceneId(index, "javstash", "s1")).toBe(true);
    expect(isOwnedScene(index, "javstash", "S1", "", false)).toBe(true);
    expect(ownedSceneLocalId(index, "javstash", "S1")).toBe("local-1");
    expect(ownedSceneLocalId(index, "https://stashdb.org/graphql", "s1")).toBeUndefined();
    expect(isOwnedSceneId(index, "https://stashdb.org/graphql", "s1")).toBe(false);
  });
});

describe("多源合并", () => {
  const sources = [
    { host: "javstash.org", id: "j1", code: "ABC-001" },
    { host: "stashdb.org", id: "s1", code: "abc-001 " },
    { host: "stashdb.org", id: "s2", code: "XYZ-9" },
    { host: "javstash.org", id: "j2", code: "" },
  ];

  it("关闭时按 host:id 去重：同番号不同源各自保留", () => {
    expect(dedupeMergedScenes(sources, false).map((item) => item.id)).toEqual([
      "j1",
      "s1",
      "s2",
      "j2",
    ]);
  });

  it("打开时按番号合并：同番号只留先到的，空番号退回 host:id", () => {
    expect(dedupeMergedScenes(sources, true).map((item) => item.id)).toEqual(["j1", "s2", "j2"]);
  });
});

describe("番号归一", () => {
  it("去首尾空白并小写；空串用于表示无番号", () => {
    expect(normalizeCodeKey("  Abc-001 ")).toBe("abc-001");
    expect(normalizeCodeKey("   ")).toBe("");
    expect(mergeSceneKey({ host: "H", id: "1", code: "  " }, true)).toBe("src:h:1");
    expect(mergeSceneKey({ host: "H", id: "1", code: "A-1" }, true)).toBe("code:a-1");
  });
});

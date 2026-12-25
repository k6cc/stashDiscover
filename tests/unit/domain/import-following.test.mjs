/** 收藏导入：只导入已关联当前源的、已关注的跳过、未关联计入 noId */
import { describe, expect, it } from "vitest";
import { planImport } from "../../../src/domain/import-following";

const ENDPOINT = "https://stashdb.org/graphql";

function favorite(id, name, links) {
  return {
    id,
    name,
    image: null,
    stashIds: links.map(([endpoint, stashId]) => ({ endpoint, stashId })),
  };
}

describe("从收藏导入关注", () => {
  it("3 位已关联 + 2 位未关联 → 只导入 3 位", () => {
    const favorites = [
      favorite("l1", "A", [[ENDPOINT, "s1"]]),
      favorite("l2", "B", [[ENDPOINT, "s2"]]),
      favorite("l3", "C", [[ENDPOINT, "s3"]]),
      favorite("l4", "D", []),
      favorite("l5", "E", [["https://javstash.org/graphql", "s5"]]),
    ];
    const plan = planImport(favorites, {}, ENDPOINT, 1000);
    expect(plan.imported).toBe(3);
    expect(plan.noId).toBe(2);
    expect(plan.skipped).toBe(0);
    expect(Object.keys(plan.performers).sort()).toEqual(["s1", "s2", "s3"]);
    expect(plan.performers.s1).toEqual({
      stashId: "s1",
      endpoint: ENDPOINT,
      name: "A",
      image: null,
      localId: "l1",
      addedAt: 1000,
    });
  });

  it("已关注跳过并保留原 addedAt", () => {
    const current = {
      s1: {
        stashId: "s1",
        endpoint: ENDPOINT,
        name: "Old",
        image: null,
        localId: "old",
        addedAt: 42,
      },
    };
    const plan = planImport(
      [favorite("l1", "A", [[ENDPOINT, "s1"]]), favorite("l2", "B", [[ENDPOINT, "s2"]])],
      current,
      ENDPOINT,
      999,
    );
    expect(plan.imported).toBe(1);
    expect(plan.skipped).toBe(1);
    expect(plan.performers.s1.addedAt).toBe(42);
    expect(plan.performers.s2.addedAt).toBe(999);
  });

  it("endpoint 大小写 / 短写不敏感，且写入规范 endpoint；空 stashId 不算已关联", () => {
    const plan = planImport(
      [
        favorite("l1", "A", [["HTTPS://STASHDB.ORG/graphql", "s1"]]),
        favorite("l2", "B", [["stashdb", "s2"]]),
        favorite("l3", "C", [[ENDPOINT, ""]]),
      ],
      {},
      ENDPOINT,
      1,
    );
    expect(plan.imported).toBe(2);
    expect(plan.performers.s1.endpoint).toBe(ENDPOINT);
    expect(plan.performers.s2.endpoint).toBe(ENDPOINT);
    expect(plan.noId).toBe(1);
  });

  it("没有可导入的返回 0（调用方展示「均已关注」）", () => {
    const plan = planImport(
      [favorite("l1", "A", [[ENDPOINT, "s1"]])],
      {
        s1: {
          stashId: "s1",
          endpoint: ENDPOINT,
          name: "A",
          image: null,
          localId: null,
          addedAt: 1,
        },
      },
      ENDPOINT,
    );
    expect(plan.imported).toBe(0);
    expect(plan.skipped).toBe(1);
  });
});

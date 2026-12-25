/** 演员三态：按 stash_id 认人、同名保护（同位重名）、三态写入范围 */
import { describe, expect, it } from "vitest";
import { planPerformers, summarizePerformerPlan } from "../../../src/domain/import-actor-policy";

const EP = "https://stashdb.org/graphql";

function local(id, name, stashIds = [], aliases = []) {
  return { id, name, aliases, stashIds };
}

function source(id, name, aliases = []) {
  return { id, name, aliases };
}

describe("演员认人", () => {
  it("同源 stash_id → 直接关联（不管名字）", () => {
    const plan = planPerformers(
      EP,
      [source("p1", "New Name")],
      [local("l1", "Old Name", [{ endpoint: EP, stashId: "p1" }])],
      "all",
    );
    expect(plan[0].how).toBe("id");
    expect(plan[0].localId).toBe("l1");
    expect(plan[0].create).toBe(false);
  });

  it("唯一同名且没有冲突 id → 按名字关联", () => {
    const plan = planPerformers(EP, [source("p1", "Moe")], [local("l1", "Moe")], "all");
    expect(plan[0].how).toBe("name");
    expect(plan[0].localId).toBe("l1");
  });

  it("同名但库里挂了另一源的 id → 仍可按名字关联", () => {
    const plan = planPerformers(
      EP,
      [source("p1", "Moe")],
      [local("l1", "Moe", [{ endpoint: "https://javstash.org/graphql", stashId: "x9" }])],
      "all",
    );
    expect(plan[0].how).toBe("name");
  });

  it("同源 stash_id 用短写 / 完整 endpoint 也能认成同一个人", () => {
    const plan = planPerformers(
      "https://javstash.org/graphql",
      [source("p1", "AIKA")],
      [local("l1", "AIKA", [{ endpoint: "javstash", stashId: "p1" }])],
      "all",
    );
    expect(plan[0].how).toBe("id");
    expect(plan[0].localId).toBe("l1");
    expect(plan[0].create).toBe(false);
  });

  it("同源同名但 stash_id 是另一个人 → 视为不同人（新建）", () => {
    const plan = planPerformers(
      EP,
      [source("p1", "Moe")],
      [local("l1", "Moe", [{ endpoint: EP, stashId: "other" }])],
      "all",
    );
    expect(plan[0].how).toBe("new");
    expect(plan[0].create).toBe(true);
    expect(plan[0].write).toBe(true);
  });

  it("名字对不上时按本地别名认人（唯一命中）", () => {
    const plan = planPerformers(
      EP,
      [source("p1", "Source Name", ["An Mitsumi"])],
      [local("l1", "Local Name", [], ["An Mitsumi"])],
      "all",
    );
    expect(plan[0].how).toBe("alias");
    expect(plan[0].localId).toBe("l1");
    expect(plan[0].create).toBe(false);
  });

  it("本地别名是整串逗号拼接时拆开也认", () => {
    const plan = planPerformers(
      EP,
      [source("p1", "蜜美杏")],
      [local("l1", "Local Name", [], ["An Mitsumi, 蜜美杏"])],
      "all",
    );
    expect(plan[0].how).toBe("alias");
  });

  it("别名命中多个或带同源冲突 → 新建", () => {
    const two = planPerformers(
      EP,
      [source("p1", "Source Name", ["Alias"])],
      [local("l1", "L1", [], ["Alias"]), local("l2", "L2", [], ["Alias"])],
      "all",
    );
    expect(two[0].how).toBe("new");

    const conflict = planPerformers(
      EP,
      [source("p1", "Source Name", ["Alias"])],
      [local("l1", "L1", [{ endpoint: EP, stashId: "other" }], ["Alias"])],
      "all",
    );
    expect(conflict[0].how).toBe("new");
  });

  it("同源冲突按等价 endpoint 判断（短写 / 完整 URL）", () => {
    const plan = planPerformers(
      "https://javstash.org/graphql",
      [source("p1", "AIKA", ["Alias"])],
      [local("l1", "L1", [{ endpoint: "javstash", stashId: "other" }], ["Alias"])],
      "all",
    );
    expect(plan[0].how).toBe("new");
  });

  it("同名不止一份 → ambiguous", () => {
    const plan = planPerformers(
      EP,
      [source("p1", "Moe")],
      [local("l1", "Moe"), local("l2", "moe")],
      "all",
    );
    expect(plan[0].how).toBe("ambiguous");
  });

  it("库里没有 → new", () => {
    const plan = planPerformers(EP, [source("p1", "Fresh")], [], "all");
    expect(plan[0].how).toBe("new");
    expect(plan[0].write).toBe(true);
  });
});

describe("三态", () => {
  const sourceList = [source("p1", "Linked"), source("p2", "Fresh")];
  const locals = [local("l1", "Linked", [{ endpoint: EP, stashId: "p1" }])];

  it("existing：只关联已有，不新建", () => {
    const plan = planPerformers(EP, sourceList, locals, "existing");
    expect(plan.find((entry) => entry.name === "Linked")?.write).toBe(true);
    expect(plan.find((entry) => entry.name === "Fresh")?.write).toBe(false);
    expect(summarizePerformerPlan(plan)).toEqual({
      linked: 1,
      create: 0,
      ambiguous: 0,
      skipped: 1,
    });
  });

  it("none：全部不写", () => {
    const plan = planPerformers(EP, sourceList, locals, "none");
    expect(plan.every((entry) => entry.write === false)).toBe(true);
    expect(summarizePerformerPlan(plan)).toEqual({
      linked: 0,
      create: 0,
      ambiguous: 0,
      skipped: 2,
    });
  });

  it("all：关联 + 新建分别计数", () => {
    expect(summarizePerformerPlan(planPerformers(EP, sourceList, locals, "all"))).toEqual({
      linked: 1,
      create: 1,
      ambiguous: 0,
      skipped: 0,
    });
  });
});

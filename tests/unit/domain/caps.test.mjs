/** 显示上限：同一演员 / 同一工作室最多 N 条，limit 截断；旧键兜底 */
import { describe, expect, it } from "vitest";
import {
  capPerLinkedPerformer,
  capPerPerformer,
  capPerStudio,
  capPerKeys,
  capPref,
  LATEST_CAP_PER_ACTOR,
  OVERVIEW_CAP_PER_ACTOR,
  OVERVIEW_CAP_PER_STUDIO,
  STUDIO_LIST_CAP,
} from "../../../src/domain/caps";

function scene(id, performerIds = [], studio = "S") {
  return {
    id,
    host: "box.test",
    title: id,
    code: id,
    details: "",
    releaseDate: "2026-12-10",
    productionDate: "",
    duration: 0,
    director: "",
    studio,
    performers: performerIds.map((pid) => ({ id: pid, name: pid, gender: "FEMALE" })),
    tags: [],
    images: [],
    urls: [],
  };
}

describe("总览上限", () => {
  it("某演员 10 条 → 截到 2 条", () => {
    const items = Array.from({ length: 10 }, (_, i) => scene("s" + i, ["p1"]));
    const kept = capPerPerformer(items, OVERVIEW_CAP_PER_ACTOR);
    expect(kept.map((item) => item.id)).toEqual(["s0", "s1"]);
  });

  it("多人共演时每个演员各自计数：任一超额就跳过", () => {
    const items = [
      scene("a", ["p1"]),
      scene("b", ["p1", "p2"]),
      scene("c", ["p2"]),
      scene("d", ["p2"]),
      scene("e", ["p3"]),
    ];
    // p1: a,b 满 2；p2: b,c 满 2 → d 跳过；p3 空 → e 收
    expect(capPerPerformer(items, 2).map((item) => item.id)).toEqual(["a", "b", "c", "e"]);
  });

  it("工作室上限：同名（忽略大小写/空白）合并计数", () => {
    const items = [
      scene("a", [], "S1"),
      scene("b", [], " s1 "),
      scene("c", [], "S1"),
      scene("d", [], "S2"),
    ];
    expect(capPerStudio(items, OVERVIEW_CAP_PER_STUDIO).map((item) => item.id)).toEqual([
      "a",
      "b",
      "d",
    ]);
  });

  it("limit 先生效：够数就停", () => {
    const items = Array.from({ length: 20 }, (_, i) => scene("s" + i, ["p" + i]));
    expect(capPerPerformer(items, LATEST_CAP_PER_ACTOR, 5)).toHaveLength(5);
  });

  it("没有键的条目原样保留（源没给演员/工作室）", () => {
    expect(capPerKeys([scene("a"), scene("b")], () => [], 1)).toHaveLength(2);
  });
});

describe("上限默认值", () => {
  it("与旧实现一致", () => {
    expect(OVERVIEW_CAP_PER_ACTOR).toBe(2);
    expect(OVERVIEW_CAP_PER_STUDIO).toBe(2);
    expect(LATEST_CAP_PER_ACTOR).toBe(6);
    expect(STUDIO_LIST_CAP).toBe(6);
  });

  it("新键优先，旧键兜底，都没有用默认值", () => {
    expect(
      capPref(
        { overviewCapPerActor: "3", capPerActor: 5 },
        "overviewCapPerActor",
        "capPerActor",
        2,
      ),
    ).toBe(3);
    expect(capPref({ capPerActor: 5 }, "overviewCapPerActor", "capPerActor", 2)).toBe(5);
    expect(capPref({}, "overviewCapPerActor", "capPerActor", 2)).toBe(2);
    expect(capPref({ overviewCapPerActor: 0 }, "overviewCapPerActor", "capPerActor", 2)).toBe(2);
  });
});

describe("库内关联演员上限（原版 capByActor）", () => {
  it("库外演员不占名额：同一库外演员 10 条全留", () => {
    const items = Array.from({ length: 10 }, (_, i) => scene("s" + i, ["out1"]));
    const kept = capPerLinkedPerformer(items, 2, new Set(["in1"]));
    expect(kept.length).toBe(10);
  });

  it("库内演员按名额裁：p1 十条只留两条，库外演员照留", () => {
    const items = [
      ...Array.from({ length: 10 }, (_, i) => scene("s" + i, ["p1"])),
      scene("x1", ["out1"]),
    ];
    const kept = capPerLinkedPerformer(items, 2, new Set(["p1"]));
    expect(kept.map((item) => item.id)).toEqual(["s0", "s1", "x1"]);
  });

  it("共演里既有库内又有库外：只按库内的那个计名额", () => {
    const items = Array.from({ length: 5 }, (_, i) => scene("s" + i, ["p1", "out1"]));
    const kept = capPerLinkedPerformer(items, 2, new Set(["p1"]));
    expect(kept.length).toBe(2);
  });

  it("库内列表还没读到（null）时退回所有演员都算", () => {
    const items = Array.from({ length: 5 }, (_, i) => scene("s" + i, ["p1"]));
    expect(capPerLinkedPerformer(items, 2, null).length).toBe(2);
  });
});


describe("软上限（原版 capByActor：任一演员还有名额就整条保留）", () => {
  it("p1 满额但 p2 还有名额 → 共演条保留，p1 实际超过 N", () => {
    const items = [
      scene("a", ["p1"]),
      scene("b", ["p1"]),
      scene("c", ["p1", "p2"]),
      scene("d", ["p1", "p2"]),
      scene("e", ["p1", "p2"]),
    ];
    expect(capPerPerformer(items, 2).map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("两人都满额才跳过", () => {
    const items = [
      scene("a", ["p1", "p2"]),
      scene("b", ["p1", "p2"]),
      scene("c", ["p1", "p2"]),
    ];
    expect(capPerPerformer(items, 2).map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("工作室仍是硬上限（单个键，两条口径等价）", () => {
    const items = [scene("a", [], "S1"), scene("b", [], "S1"), scene("c", [], "S1")];
    expect(capPerStudio(items, 2).map((item) => item.id)).toEqual(["a", "b"]);
  });
});

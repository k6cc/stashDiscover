/** 发现演员派生：本地有更新分组、共同出演排序、预览口径 */
import { describe, expect, it } from "vitest";
import {
  buildCoStars,
  buildLocalPerformers,
  normalizePerformerSort,
  normalizePerformerTab,
} from "../../../src/domain/performers";
import { perfListColumnsStorageKey } from "../../../src/ui/views/performers";

function scene(id, date, performers) {
  return {
    id,
    host: "javstash",
    title: "",
    code: "",
    details: "",
    releaseDate: date,
    productionDate: "",
    duration: 0,
    director: "",
    studio: "",
    performers,
    tags: [],
    images: [],
    urls: [],
  };
}

const p = (id, name, gender = "FEMALE") => ({ id, name, gender });
const TODAY = "2026-12-13";

function options(overrides = {}) {
  return {
    today: TODAY,
    previewCounted: false,
    genders: ["FEMALE", "TRANSGENDER_FEMALE"],
    followedIds: new Set(),
    ...overrides,
  };
}

describe("子源规范化", () => {
  it("缺省 / 脏值回到共同出演", () => {
    expect(normalizePerformerTab(undefined)).toBe("co");
    expect(normalizePerformerTab("weird")).toBe("co");
    expect(normalizePerformerTab("local")).toBe("local");
    expect(normalizePerformerTab("hot")).toBe("hot");
  });

  it("本地有更新缺省 / 旧默认值回到新作数降序", () => {
    expect(normalizePerformerSort(undefined, "local")).toBe("new-desc");
    expect(normalizePerformerSort("default", "local")).toBe("new-desc");
    expect(normalizePerformerSort("new-desc", "local")).toBe("new-desc");
    expect(normalizePerformerSort("weird", "local")).toBe("new-desc");
  });

  it("其他子tab缺省 / 脏值仍回到默认", () => {
    expect(normalizePerformerSort(undefined, "co")).toBe("default");
    expect(normalizePerformerSort("weird", "hot")).toBe("default");
  });

  it("发现演员列表字段开关按子tab使用独立存储键", () => {
    const keys = ["local", "co", "hot"].map((tab) => perfListColumnsStorageKey(tab));
    expect(new Set(keys).size).toBe(3);
    expect(keys).toEqual([
      "ssd3:perfListColumns:local",
      "ssd3:perfListColumns:co",
      "ssd3:perfListColumns:hot",
    ]);
  });
});

describe("本地有更新", () => {
  it("只收库内演员，按最新日期倒序、同场计数", () => {
    const items = [
      scene("s1", "2026-12-01", [p("a", "A"), p("b", "B")]),
      scene("s2", "2026-12-10", [p("a", "A")]),
      scene("s3", "2026-12-05", [p("b", "B")]),
    ];
    const result = buildLocalPerformers(items, new Set(["a"]), options());
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ id: "a", count: 2, newest: "2026-12-10" });
    expect(result.previewOnly).toBe(false);
  });

  it("预告不计入统计时分组为空，并标记只有预告", () => {
    const items = [scene("s1", "2027-01-01", [p("a", "A")])];
    const result = buildLocalPerformers(items, new Set(["a"]), options());
    expect(result.groups).toHaveLength(0);
    expect(result.previewOnly).toBe(true);
  });

  it("预告不计入统计时，已有已发布场景的演员钻取集仍带预告，计数与最新日期只算已发布", () => {
    const items = [
      scene("s-future", "2027-01-01", [p("a", "A")]),
      scene("s-now", "2026-12-10", [p("a", "A")]),
    ];
    const result = buildLocalPerformers(items, new Set(["a"]), options());
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ id: "a", count: 1, newest: "2026-12-10" });
    expect(result.groups[0].scenes.map((s) => s.id)).toEqual(["s-future", "s-now"]);
  });

  it("同日期场景保持输入顺序，不按 id 重排", () => {
    const items = [
      scene("z-first", "2026-12-10", [p("a", "A")]),
      scene("a-second", "2026-12-10", [p("a", "A")]),
    ];
    const result = buildLocalPerformers(items, new Set(["a"]), options());
    expect(result.groups[0].scenes.map((s) => s.id)).toEqual(["z-first", "a-second"]);
  });

  it("开启统计后预告照常计入", () => {
    const items = [scene("s1", "2027-01-01", [p("a", "A")])];
    const result = buildLocalPerformers(items, new Set(["a"]), options({ previewCounted: true }));
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].count).toBe(1);
  });
});

describe("共同出演", () => {
  it("同场非库内演员按同场次数入榜，库内演员不重复推荐", () => {
    const items = [
      scene("s1", "2026-12-10", [p("a", "A"), p("b", "B"), p("x", "X")]),
      scene("s2", "2026-12-09", [p("a", "A"), p("x", "X")]),
    ];
    const list = buildCoStars(items, new Set(["a", "b"]), options());
    expect(list.map((row) => row.id)).toEqual(["x"]);
    expect(list[0].count).toBe(2);
    expect(list[0].coWith[0]).toMatchObject({ id: "a", name: "A", count: 2 });
    expect(list[0].coWith[1]).toMatchObject({ id: "b", name: "B", count: 1 });
    expect(list[0].fallback).toBe(false);
  });

  it("已知性别不符剔除，未知保留", () => {
    const items = [scene("s1", "2026-12-10", [p("a", "A"), p("m", "M", "MALE"), p("u", "U", "")])];
    const list = buildCoStars(items, new Set(["a"]), options());
    expect(list.map((row) => row.id).sort()).toEqual(["u"]);
  });

  it("没有关注源头、也没有多位库内演员的候选标记为补位", () => {
    const items = [scene("s1", "2026-12-10", [p("a", "A"), p("x", "X")])];
    const list = buildCoStars(items, new Set(["a"]), options());
    expect(list[0].fallback).toBe(true);
    // 主候选不足 12 位时补位卡也要出场，否则列表是空的
    expect(list.map((row) => row.id)).toEqual(["x"]);
  });

  it("关注演员作为强锚点：关注场次参与排序", () => {
    const items = [
      scene("s1", "2026-12-10", [p("a", "A"), p("x", "X")]),
      scene("s2", "2026-12-09", [p("a", "A"), p("y", "Y")]),
    ];
    const list = buildCoStars(items, new Set(["a"]), options({ followedIds: new Set(["a"]) }));
    const x = list.find((row) => row.id === "x");
    expect(x?.followScenes).toBe(1);
    expect(x?.fallback).toBe(false);
    expect(list[0].id).toBe("x");
  });
});

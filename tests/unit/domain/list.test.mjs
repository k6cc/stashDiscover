/** 列表口径：排序、源过滤、分页夹取、搜索→标签两段计数 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PER_PAGE,
  DEFAULT_SORT,
  clampPage,
  normalizeCardSize,
  normalizeMode,
  normalizePerPage,
  normalizeSort,
  pageCount,
  selectItems,
  sortItems,
  sortOverviewItems,
} from "../../../src/domain/list";
import { cycleTag, newTagRules } from "../../../src/domain/tags";

function scene(id, date, overrides = {}) {
  return {
    id,
    host: "stashdb.org",
    title: "T-" + id,
    code: "C-" + id,
    details: "",
    releaseDate: date,
    studio: "Studio",
    performers: [],
    tags: [],
    images: [],
    ...overrides,
  };
}

const perf = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, gender: "FEMALE" }));

describe("排序", () => {
  const items = [
    scene("a", "2026-12-01"),
    scene("b", "2026-12-11"),
    scene("c", ""),
    scene("d", "2026-12-05"),
  ];

  it("默认按发布日期倒序；空日期沉底", () => {
    expect(sortItems(items, "date-desc").map((s) => s.id)).toEqual(["b", "d", "a", "c"]);
    expect(sortItems(items, "date-asc").map((s) => s.id)).toEqual(["c", "a", "d", "b"]);
  });

  it("标题用标题、没有标题用番号", () => {
    const list = [scene("x", "", { title: "beta" }), scene("y", "", { title: "", code: "alpha" })];
    expect(sortItems(list, "title").map((s) => s.id)).toEqual(["y", "x"]);
  });

  it("演员数：没有演员的恒沉底，与方向无关", () => {
    const list = [
      scene("none", "2026-12-01", { performers: [] }),
      scene("one", "2026-12-01", { performers: perf(1) }),
      scene("three", "2026-12-01", { performers: perf(3) }),
    ];
    expect(sortItems(list, "perf-asc").map((s) => s.id)).toEqual(["one", "three", "none"]);
    expect(sortItems(list, "perf-desc").map((s) => s.id)).toEqual(["three", "one", "none"]);
  });

  it("原榜顺序保持传入顺序", () => {
    expect(sortItems(items, "hot").map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("未读：未读组在前，组内日期倒序；没注入判据时等同日期倒序", () => {
    const isUnread = (s) => s.id === "a" || s.id === "c";
    expect(sortItems(items, "unread", isUnread).map((s) => s.id)).toEqual(["a", "c", "b", "d"]);
    expect(sortItems(items, "unread").map((s) => s.id)).toEqual(["b", "d", "a", "c"]);
  });
});

describe("总览模块排序", () => {
  const items = [
    scene("a", "2026-12-01"),
    scene("b", "2026-12-11"),
    scene("c", ""),
    scene("d", "2026-12-05"),
  ];
  const isUnread = (s) => s.id === "a" || s.id === "c";

  it("最新发布 / 工作室跟随所选排序", () => {
    expect(sortOverviewItems("latest", items, "date-asc").map((s) => s.id)).toEqual([
      "c",
      "a",
      "d",
      "b",
    ]);
    expect(sortOverviewItems("studios", items, "date-desc").map((s) => s.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);
  });

  it("即将发布：日期档恒升序；「未读」未读优先且档内仍升序", () => {
    expect(sortOverviewItems("preview", items, "date-desc").map((s) => s.id)).toEqual([
      "c",
      "a",
      "d",
      "b",
    ]);
    expect(sortOverviewItems("preview", items, "date-asc").map((s) => s.id)).toEqual([
      "c",
      "a",
      "d",
      "b",
    ]);
    expect(sortOverviewItems("preview", items, "unread", isUnread).map((s) => s.id)).toEqual([
      "c",
      "a",
      "d",
      "b",
    ]);
  });

  it("热门 / 演员维度不跟随：保持传入顺序", () => {
    for (const module of ["trending", "actors", "performers"]) {
      expect(sortOverviewItems(module, items, "date-asc").map((s) => s.id)).toEqual([
        "a",
        "b",
        "c",
        "d",
      ]);
      expect(sortOverviewItems(module, items, "hot").map((s) => s.id)).toEqual([
        "a",
        "b",
        "c",
        "d",
      ]);
    }
  });

  it("原榜顺序（hot）对最新发布同样保持传入顺序", () => {
    expect(sortOverviewItems("latest", items, "hot").map((s) => s.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
});

describe("分页", () => {
  it("页数至少 1；页码夹到有效范围", () => {
    expect(pageCount(0, 24)).toBe(1);
    expect(pageCount(25, 24)).toBe(2);
    expect(clampPage(0, 3)).toBe(1);
    expect(clampPage(9, 3)).toBe(3);
    expect(clampPage(Number.NaN, 3)).toBe(1);
  });

  it("selectItems 返回页内切片与总数", () => {
    const items = Array.from({ length: 30 }, (_, i) => scene(String(i), "2026-12-01"));
    const out = selectItems(items, {
      search: "",
      tags: newTagRules(),
      host: null,
      sort: "date-desc",
      perPage: 24,
      page: 2,
    });
    expect(out.pages).toBe(2);
    expect(out.page).toBe(2);
    expect(out.pageItems).toHaveLength(6);
    expect(out.total).toBe(30);
  });

  it("页码越界被夹住，不是空白页", () => {
    const items = [scene("a", "2026-12-01")];
    const out = selectItems(items, {
      search: "",
      tags: newTagRules(),
      host: null,
      sort: "date-desc",
      perPage: 24,
      page: 7,
    });
    expect(out.page).toBe(1);
    expect(out.pageItems).toHaveLength(1);
  });
});

describe("过滤三段与计数口径", () => {
  const items = [
    scene("a", "2026-12-10", { host: "stashdb.org", title: "Alpha", tags: ["X", "Y"] }),
    scene("b", "2026-12-09", { host: "javstash.org", title: "Beta", tags: ["X"] }),
    scene("c", "2026-12-08", { host: "stashdb.org", title: "Gamma", tags: ["Y"] }),
  ];
  const base = {
    search: "",
    tags: newTagRules(),
    host: null,
    sort: "date-desc",
    perPage: 24,
    page: 1,
  };

  it("源过滤先于搜索，标签计数用搜索后的那一批", () => {
    const out = selectItems(items, { ...base, host: "stashdb.org", search: "a" });
    expect(out.all.map((s) => s.id)).toEqual(["a", "c"]);
    expect(out.searched.map((s) => s.id)).toEqual(["a", "c"]);
    expect(out.filtered.map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("标签 any：命中任一个必须有", () => {
    let tags = cycleTag(newTagRules(), "X");
    tags = cycleTag(tags, "Y");
    let out = selectItems(items, { ...base, tags });
    expect(out.filtered.map((s) => s.id)).toEqual(["a", "b", "c"]);

    out = selectItems(items, { ...base, tags: cycleTag(newTagRules(), "X") });
    expect(out.filtered.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("标签排除：同时含被排除标签的条目消失", () => {
    let tags = cycleTag(newTagRules(), "X");
    tags = cycleTag(tags, "Y");
    tags = cycleTag(tags, "Y"); // Y → 排除
    const out = selectItems(items, { ...base, tags });
    expect(out.filtered.map((s) => s.id)).toEqual(["b"]);
  });
});

describe("偏好归一化", () => {
  it("非法值回落默认", () => {
    expect(normalizeSort("nope")).toBe(DEFAULT_SORT);
    expect(normalizeSort("HOT")).toBe("hot");
    expect(normalizePerPage("50")).toBe(DEFAULT_PER_PAGE);
    expect(normalizePerPage("48")).toBe(48);
    expect(normalizeMode("list")).toBe("list");
    expect(normalizeMode("table")).toBe("grid");
    expect(normalizeCardSize("2")).toBe(2);
    expect(normalizeCardSize("9")).toBe(1);
  });
});

/** 列表口径：排序、分页夹取 */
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
  SORT_KEYS,
  sortItems,
  sortOverviewItems,
} from "../../../src/domain/list";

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

  it("已发布：已发布日期倒序在前、预告沉底且档期近的在前；开启预告统计后纯日期倒序", () => {
    const mixed = [
      scene("future-late", "2026-12-25"),
      scene("released-old", "2026-12-05"),
      scene("future-near", "2026-12-20"),
      scene("released-new", "2026-12-08"),
      scene("no-date", ""),
    ];
    const opts = { today: "2026-12-10", previewCounted: false };
    expect(sortItems(mixed, "published", undefined, opts).map((s) => s.id)).toEqual([
      "released-new",
      "released-old",
      "no-date",
      "future-near",
      "future-late",
    ]);
    expect(sortItems(mixed, "date-desc", undefined, opts).map((s) => s.id)).toEqual([
      "future-late",
      "future-near",
      "released-new",
      "released-old",
      "no-date",
    ]);
    expect(
      sortItems(mixed, "published", undefined, { ...opts, previewCounted: true }).map((s) => s.id),
    ).toEqual(["future-late", "future-near", "released-new", "released-old", "no-date"]);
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
    const unread = { mode: "all", isUnread };
    expect(sortItems(items, "unread", unread).map((s) => s.id)).toEqual(["a", "c", "b", "d"]);
    expect(sortItems(items, "unread").map((s) => s.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("未读三档（原版 follow3）：关注未读 → 未关注未读 → 已读", () => {
    const isUnread = (s) => s.id !== "d";
    // a、c 未读且关注；b 未读但没关注；d 已读
    const isFollowUnread = (s) => s.id === "a" || s.id === "c";
    const follow3 = { mode: "follow3", isUnread, isFollowUnread };
    expect(sortItems(items, "unread", follow3).map((s) => s.id)).toEqual(["a", "c", "b", "d"]);
  });

  it("未读两档 follow：只有「关注且未读」在最前，其余保持一档", () => {
    const isUnread = () => true;
    const isFollowUnread = (s) => s.id === "b";
    const follow = { mode: "follow", isUnread, isFollowUnread };
    expect(sortItems(items, "unread", follow).map((s) => s.id)).toEqual(["b", "d", "a", "c"]);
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

  it("即将发布：发布日期倒序纯日期倒序；已发布 / 发布日期升序为档期近的在前；未读仍档内升序", () => {
    expect(sortOverviewItems("preview", items, "date-desc").map((s) => s.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);
    expect(sortOverviewItems("preview", items, "published").map((s) => s.id)).toEqual([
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
    expect(
      sortOverviewItems("preview", items, "unread", { mode: "follow", isUnread }).map((s) => s.id),
    ).toEqual(["c", "a", "d", "b"]);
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
});

describe("偏好归一化", () => {
  it("非法值回落默认（发布日期倒序）；下拉前两项固定为已发布、发布日期倒序", () => {
    expect(DEFAULT_SORT).toBe("date-desc");
    expect(SORT_KEYS.slice(0, 2)).toEqual(["published", "date-desc"]);
    expect(normalizeSort("nope")).toBe(DEFAULT_SORT);
    expect(normalizeSort(undefined)).toBe("date-desc");
    expect(normalizeSort("HOT")).toBe("hot");
    expect(normalizePerPage("50")).toBe(DEFAULT_PER_PAGE);
    expect(normalizePerPage("48")).toBe(48);
    expect(normalizeMode("list")).toBe("list");
    expect(normalizeMode("table")).toBe("grid");
    expect(normalizeCardSize("2")).toBe(2);
    expect(normalizeCardSize("9")).toBe(1);
  });
});

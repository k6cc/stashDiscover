import { describe, expect, it } from "vitest";
import { setLocale } from "../../../src/core/i18n";
import {
  orderedStudioGroups,
  studioChipView,
  studioEmptyState,
} from "../../../src/ui/views/studios";

const TODAY = "2026-12-27";

function scene(id, releaseDate) {
  return {
    id,
    host: "javstash",
    title: id,
    code: id,
    releaseDate,
    details: "",
    productionDate: releaseDate,
    duration: 0,
    director: "",
    studio: "Prestige",
    performers: [],
    tags: [],
    images: [],
    urls: [],
  };
}

function context(previewCounted, readIds) {
  return {
    today: TODAY,
    previewCounted,
    settings: { codeDedupe: false },
    search: "",
    tags: { inc: {}, exc: {}, all: false },
    isOwnedScene: () => false,
    isIgnoredScene: () => false,
    isReadScene: (item) => (item.releaseDate > TODAY && !previewCounted) || readIds.has(item.id),
  };
}

describe("工作室筛选 chip", () => {
  it("预告计入统计关闭时，未读圆点排除仅未读的预告", () => {
    const group = {
      id: "st-1",
      name: "Prestige",
      image: "",
      localId: "",
      items: [scene("published", "2026-12-20"), scene("preview", "2027-01-10")],
    };
    const off = studioChipView(group, context(false, new Set(["published"])));
    expect(off).toEqual({
      name: "Prestige",
      count: 1,
      hasUnread: false,
      label: "Prestige · 1",
    });
    const on = studioChipView(group, context(true, new Set(["published"])));
    expect(on.count).toBe(2);
    expect(on.hasUnread).toBe(true);
    expect(on.label).toBe("Prestige · 2");
  });

  it("工作室组顺序按可见条数降序、同条数按最新日期降序", () => {
    const groups = [
      { id: "a", name: "A", image: "", localId: "", items: [scene("a1", "2026-12-20")] },
      {
        id: "b",
        name: "B",
        image: "",
        localId: "",
        items: [scene("b1", "2026-12-10"), scene("b2", "2026-12-09")],
      },
      {
        id: "c",
        name: "C",
        image: "",
        localId: "",
        items: [scene("c1", "2026-12-15"), scene("c2", "2026-12-14")],
      },
    ];
    expect(orderedStudioGroups(groups, context(false, new Set())).map((group) => group.id)).toEqual(
      ["c", "b", "a"],
    );
  });
});

describe("工作室空态", () => {
  it("没有收藏时沿用 V2 文案并提供去 Stash 查看按钮", () => {
    setLocale("zh");
    expect(studioEmptyState("no-favorites")).toEqual({
      text: "还没有收藏工作室：在 Stash 里点 ♥ 收藏后，新作品会出现在这里。",
      goStudios: true,
    });
  });

  it("有收藏但当前源无关联、以及当前源无场景分别提示", () => {
    setLocale("zh");
    expect(studioEmptyState("no-linked-favorites")).toEqual({
      text: "当前源没有关联的收藏工作室",
      goStudios: false,
    });
    expect(studioEmptyState("no-scenes")).toEqual({
      text: "没有符合条件的工作室场景",
      goStudios: false,
    });
    expect(studioEmptyState(null)).toEqual({
      text: "没有符合条件的工作室场景",
      goStudios: false,
    });
  });
});

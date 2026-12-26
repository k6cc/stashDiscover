import { describe, expect, it } from "vitest";
import { studioChipView } from "../../../src/ui/views/studios";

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
});

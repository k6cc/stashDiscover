/** 未读判定：预告 / 已发布 / 超窗口 / 关注过滤 / 组排序 / 去重红框 / 角标累加 */
import { describe, expect, it } from "vitest";
import {
  followUnreadKeys,
  groupFollowedScenes,
  sceneInWindow,
  sceneIsPreview,
  sceneIsUnread,
  totalUnread,
} from "../../../src/domain/unread";

const TODAY = "2026-12-13";
const WINDOW_START = "2026-11-13";

function scene(id, releaseDate, performerIds, host = "stashdb.org") {
  return {
    id,
    host,
    title: "T " + id,
    code: "",
    details: "",
    releaseDate,
    productionDate: "",
    duration: 0,
    director: "",
    studio: "",
    performers: performerIds.map((pid) => ({ id: pid, name: pid.toUpperCase(), gender: "" })),
    tags: [],
    images: [],
    urls: [],
  };
}

function performer(stashId, name = stashId) {
  return { stashId, endpoint: "https://stashdb.org/graphql", name };
}

function options({ read = [], previewCounted = false } = {}) {
  const seen = new Set(read);
  return {
    today: TODAY,
    windowStart: WINDOW_START,
    previewCounted,
    isRead: (id) => seen.has(id),
  };
}

describe("窗口与预告", () => {
  it("未来档期 = 预告；空日期不算", () => {
    expect(sceneIsPreview(scene("a", "2026-12-14", ["p1"]), TODAY)).toBe(true);
    expect(sceneIsPreview(scene("b", "", ["p1"]), TODAY)).toBe(false);
  });

  it("窗口内：日期 >= 起点；空日期与不限窗口放行", () => {
    expect(sceneInWindow(scene("a", "2026-11-13", ["p1"]), WINDOW_START)).toBe(true);
    expect(sceneInWindow(scene("b", "2026-11-12", ["p1"]), WINDOW_START)).toBe(false);
    expect(sceneInWindow(scene("c", "", ["p1"]), WINDOW_START)).toBe(true);
    expect(sceneInWindow(scene("d", "2000-01-01", ["p1"]), null)).toBe(true);
  });

  it("已发布 + 未读 → 未读；已读 → 不是；预告默认不算未读", () => {
    expect(sceneIsUnread(scene("a", "2026-12-01", ["p1"]), options())).toBe(true);
    expect(sceneIsUnread(scene("a", "2026-12-01", ["p1"]), options({ read: ["a"] }))).toBe(false);
    expect(sceneIsUnread(scene("b", "2026-12-20", ["p1"]), options())).toBe(false);
  });

  it("打开「预告计入统计」后，预告也算未读", () => {
    const scenePreview = scene("b", "2026-12-20", ["p1"]);
    expect(sceneIsUnread(scenePreview, options({ previewCounted: true }))).toBe(true);
  });
});

describe("按关注演员分组", () => {
  const items = [
    scene("a", "2026-12-10", ["p1"]),
    scene("b", "2026-12-05", ["p1", "p2"]),
    scene("c", "2026-12-20", ["p1"]),
    scene("d", "2026-11-30", ["p2"]),
    scene("e", "2026-10-01", ["p1"]), // 超窗口
    scene("f", "2026-10-01", ["p3"]), // 未关注且超窗口
  ];

  it("只出关注演员、只算窗口内；未读与预告分别计数", () => {
    const groups = groupFollowedScenes(items, [performer("p1")], options());
    expect(groups).toHaveLength(1);
    const group = groups[0];
    expect(group.items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(group.published).toBe(2);
    expect(group.preview).toBe(1);
    expect(group.unread).toBe(2);
  });

  it("组内已发布排序：已发布倒序在前、预告沉底且档期升序；未读排序仍按未读优先", () => {
    const plain = groupFollowedScenes(items, [performer("p1")], options({ read: ["a"] }));
    expect(plain[0].items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    const byUnread = groupFollowedScenes(
      items,
      [performer("p1")],
      options({ read: ["a"] }),
      "unread",
    );
    expect(byUnread[0].items.map((item) => item.id)).toEqual(["b", "a", "c"]);
    expect(byUnread[0].unread).toBe(1);
  });

  it("已发布排序预告沉底；发布日期排序纯按日期倒序（预告不再沉底）", () => {
    const published = groupFollowedScenes(items, [performer("p1")], options());
    expect(published[0].items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    const pureDate = groupFollowedScenes(items, [performer("p1")], options(), "date-desc");
    expect(pureDate[0].items.map((item) => item.id)).toEqual(["c", "a", "b"]);
  });

  it("组排序：有未读 → 只有已读 → 无新作；同档按名字", () => {
    const read = ["b", "d"];
    const groups = groupFollowedScenes(
      items,
      [performer("p1", "A 演员"), performer("p2", "B 演员"), performer("p3", "C 演员")],
      options({ read }),
    );
    // p1 还有 a 未读 → 第一；p2 全读过 → 第二；p3 没有窗口内场景 → 第三
    expect(groups.map((group) => group.performer.stashId)).toEqual(["p1", "p2", "p3"]);
  });

  it("预告计入统计时：统计与未读计入预告，已发布排序仍沉底预告（不受开关影响）", () => {
    const plain = groupFollowedScenes(items, [performer("p1")], options({ previewCounted: true }));
    expect(plain[0].published).toBe(3);
    expect(plain[0].unread).toBe(3);
    expect(plain[0].items.map((item) => item.id)).toEqual(["a", "b", "c"]);
    const twoPreviews = [
      scene("a", "2026-12-10", ["p1"]),
      scene("b", "2026-12-05", ["p1"]),
      scene("c", "2026-12-25", ["p1"]),
      scene("d", "2026-12-20", ["p1"]),
    ];
    const ordered = groupFollowedScenes(
      twoPreviews,
      [performer("p1")],
      options({ previewCounted: true }),
    );
    expect(ordered[0].items.map((item) => item.id)).toEqual(["a", "b", "d", "c"]);
    const byUnread = groupFollowedScenes(
      items,
      [performer("p1")],
      options({ previewCounted: true }),
      "unread",
    );
    expect(byUnread[0].items.map((item) => item.id)).toEqual(["c", "a", "b"]);
  });
});

describe("角标与红框", () => {
  const items = [scene("a", "2026-12-10", ["p1", "p2"]), scene("b", "2026-12-09", ["p2"])];

  it("角标按组累加（同一部片两位关注演员算两次）", () => {
    const groups = groupFollowedScenes(items, [performer("p1"), performer("p2")], options());
    expect(totalUnread(groups)).toBe(3);
  });

  it("红框是去重集合（同一部片只算一个键）", () => {
    const opts = options();
    const groups = groupFollowedScenes(items, [performer("p1"), performer("p2")], opts);
    const keys = followUnreadKeys(groups, opts);
    expect([...keys].sort()).toEqual(["stashdb.org:a", "stashdb.org:b"]);
  });

  it("读过的不进红框；预告默认也不进", () => {
    const opts = options({ read: ["b"] });
    const groups = groupFollowedScenes(
      [scene("a", "2026-12-10", ["p1"]), scene("b", "2026-12-20", ["p1"])],
      [performer("p1")],
      opts,
    );
    expect([...followUnreadKeys(groups, opts)]).toEqual(["stashdb.org:a"]);
  });
});

/** 入库计划：判重（同番号不同 id）、字段映射、标签/工作室匹配 */
import { describe, expect, it } from "vitest";
import {
  buildSceneImportDraft,
  findDuplicateScene,
  planStudio,
  planTags,
  sourceSceneUrl,
} from "../../../src/domain/import-scene";

const EP = "https://stashdb.org/graphql";

function sceneItem(overrides = {}) {
  return {
    id: "s1",
    host: "stashdb.org",
    title: "Title",
    code: "ABC-123",
    details: "Details",
    releaseDate: "2026-12-01",
    productionDate: "",
    duration: 0,
    director: "Dir",
    studio: "Studio A",
    performers: [{ id: "p1", name: "Perf A", gender: "FEMALE" }],
    tags: ["Tag A", "Tag B"],
    images: ["https://img.test/1.jpg", "https://img.test/2.jpg"],
    urls: [{ url: "https://src.test/1", site: "Src" }],
    ...overrides,
  };
}

describe("草稿字段", () => {
  it("源站地址按 endpoint 去掉 /graphql", () => {
    expect(sourceSceneUrl(EP, "s1")).toBe("https://stashdb.org/scenes/s1");
    expect(sourceSceneUrl("https://javstash.org/graphql/", "s2")).toBe(
      "https://javstash.org/scenes/s2",
    );
    expect(sourceSceneUrl("", "s1")).toBe("");
  });

  it("字段映射与封面候选（最多 3 张）", () => {
    const draft = buildSceneImportDraft(sceneItem(), EP);
    expect(draft.code).toBe("ABC-123");
    expect(draft.date).toBe("2026-12-01");
    expect(draft.webUrl).toBe("https://stashdb.org/scenes/s1");
    expect(draft.covers).toEqual(["https://img.test/1.jpg", "https://img.test/2.jpg"]);
    expect(draft.performers).toEqual([{ id: "p1", name: "Perf A" }]);
    expect(draft.tags).toEqual(["Tag A", "Tag B"]);
  });
});

describe("场景判重", () => {
  const local = [
    {
      id: "local-1",
      code: "ABC-123",
      stashIds: [{ endpoint: EP, stashId: "other-id" }],
    },
    {
      id: "local-2",
      code: "OLD-1",
      stashIds: [{ endpoint: "https://javstash.org/graphql", stashId: "s9" }],
    },
  ];

  it("同番号不同 id：开关关闭不判重、打开才判重", () => {
    const draft = { endpoint: EP, sceneId: "s1", code: "ABC-123" };
    expect(findDuplicateScene(local, draft, { codeDedupe: false })).toBeNull();
    expect(findDuplicateScene(local, draft, { codeDedupe: true })).toBe("local-1");
  });

  it("同源同 stash_id 永远判重（大小写不敏感）", () => {
    const draft = { endpoint: "HTTPS://STASHDB.ORG/graphql", sceneId: "OTHER-ID", code: "" };
    expect(findDuplicateScene(local, draft, { codeDedupe: false })).toBe("local-1");
  });

  it("空番号不参与判重", () => {
    const draft = { endpoint: EP, sceneId: "s3", code: "  " };
    expect(findDuplicateScene(local, draft, { codeDedupe: true })).toBeNull();
  });
});

describe("标签与工作室", () => {
  it("3 个标签、库里有 1 个 → 复用 1 个、新建 2 个；空名不建", () => {
    const plan = planTags(["Tag A", "Tag B", "Tag C", "  "], { byName: { "tag a": "t1" } });
    expect(plan.hit).toEqual([{ name: "Tag A", id: "t1" }]);
    expect(plan.create).toEqual(["Tag B", "Tag C"]);
  });

  it("同名去重（大小写）", () => {
    const plan = planTags(["Tag A", "tag a"], { byName: {} });
    expect(plan.create).toEqual(["Tag A"]);
  });

  it("工作室：先按 stash_id、再按名字，都没有则新建", () => {
    const index = {
      byStashId: { "https://stashdb.org/graphql:st1": "studio-1" },
      byName: { "studio b": "studio-2" },
    };
    expect(planStudio({ name: "X", stashId: "st1" }, index, EP)?.id).toBe("studio-1");
    expect(planStudio({ name: "Studio B", stashId: "" }, index, EP)?.id).toBe("studio-2");
    expect(planStudio({ name: "New", stashId: "" }, index, EP)).toEqual({
      id: null,
      name: "New",
      stashId: "",
      create: true,
    });
    expect(planStudio({ name: "", stashId: "" }, index, EP)).toBeNull();
  });
});

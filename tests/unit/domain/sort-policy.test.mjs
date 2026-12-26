/** 排序政策：总览 / 最新→已发布共享，最新→预告会话独立 */
import { describe, expect, it } from "vitest";
import {
  initialSceneSortFor,
  isPreviewSceneSortView,
  isSharedSceneSortView,
  normalizeSharedSort,
  PREVIEW_SORT_DEFAULT,
  publishedSortDefault,
  sceneSortDefault,
} from "../../../src/domain/sort-policy";

describe("视图排序默认值", () => {
  it("热门固定按热门；关注 / 演员钻取随预告统计切换；工作室关闭时已发布、开启时跟随共享；总览默认日期倒序；其余跟随持久化", () => {
    expect(sceneSortDefault("trending", "date-asc")).toBe("hot");
    expect(sceneSortDefault("follow", "date-asc")).toBe("published");
    expect(sceneSortDefault("follow", "date-asc", true)).toBe("date-desc");
    expect(sceneSortDefault("studios", "unread")).toBe("published");
    expect(sceneSortDefault("studios", "published", true)).toBe("date-desc");
    expect(sceneSortDefault("studios", "unread", true)).toBe("unread");
    expect(sceneSortDefault("overview", "unread")).toBe("unread");
    expect(sceneSortDefault("overview", "published")).toBe("date-desc");
    expect(sceneSortDefault("latest", "date-asc")).toBe("date-asc");
    expect(publishedSortDefault(false)).toBe("published");
    expect(publishedSortDefault(true)).toBe("date-desc");
    expect(normalizeSharedSort(undefined)).toBe("date-desc");
    expect(normalizeSharedSort("published")).toBe("date-desc");
    expect(normalizeSharedSort("unread")).toBe("unread");
  });
});

describe("共享与预告视图判定", () => {
  it("总览（非钻取）与 最新→已发布 共享持久化排序", () => {
    expect(isSharedSceneSortView("overview", false, "preview")).toBe(true);
    expect(isSharedSceneSortView("latest", false, "published")).toBe(true);
    expect(isSharedSceneSortView("latest", false, "preview")).toBe(false);
    expect(isSharedSceneSortView("overview", true, "published")).toBe(false);
  });

  it("最新→预告（非钻取）使用会话排序", () => {
    expect(isPreviewSceneSortView("latest", false, "preview")).toBe(true);
    expect(isPreviewSceneSortView("latest", false, "published")).toBe(false);
    expect(isPreviewSceneSortView("latest", true, "preview")).toBe(false);
  });

  it("首次进入视图的初始排序", () => {
    expect(initialSceneSortFor("latest", "unread", "preview", PREVIEW_SORT_DEFAULT)).toBe(
      "date-asc",
    );
    expect(initialSceneSortFor("latest", "unread", "published", "date-desc")).toBe("unread");
    expect(initialSceneSortFor("overview", "unread", "preview", "date-desc")).toBe("unread");
    expect(initialSceneSortFor("overview", "published", "published", "date-desc")).toBe(
      "date-desc",
    );
    expect(initialSceneSortFor("latest", "published", "published", "date-desc")).toBe("date-desc");
    expect(initialSceneSortFor("follow", "unread", "published", "date-desc")).toBe("published");
    expect(initialSceneSortFor("follow", "unread", "published", "date-desc", true)).toBe(
      "date-desc",
    );
    expect(initialSceneSortFor("studios", "unread", "published", "date-desc", false)).toBe(
      "published",
    );
    expect(initialSceneSortFor("studios", "unread", "published", "date-desc", true)).toBe("unread");
  });
});

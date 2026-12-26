/**
 * 发现页排序规则（V2 同口径）：
 * - 总览（非钻取）与 最新→已发布 共用持久化排序 `prefs.sort`，任一改动立即联动；
 * - 最新→预告 使用独立会话排序，初始 `date-asc`，可切换但刷新/重开页面回到 `date-asc`；
 * - 关注页 / 演员钻取：默认随「预告计入统计」切 `published` 或 `date-desc`，会话内可改；
 * - 工作室 tab：关闭预告统计用独立会话排序（默认 `published`），开启后跟随共享排序；
 *   工作室钻取进入时继承工作室 tab 当前排序。
 */
import { normalizeSort, type SortKey } from "./list";

export type LatestSortTab = "published" | "preview";

export const PREVIEW_SORT_DEFAULT: SortKey = "date-asc";

/** 预告不计入时默认「已发布 ↓」，开启后默认「发布日期 ↓」 */
export function publishedSortDefault(previewCounted: boolean): SortKey {
  return previewCounted ? "date-desc" : "published";
}

/** 关注页默认同演员钻取：开启预告统计后按纯日期倒序，否则「已发布 ↓」 */
export function followSortDefault(previewCounted: boolean): SortKey {
  return publishedSortDefault(previewCounted);
}

export function sceneSortDefault(
  view: string,
  persisted: SortKey,
  previewCounted = false,
): SortKey {
  if (view === "trending") return "hot";
  if (view === "follow") return followSortDefault(previewCounted);
  if (view === "studios") return previewCounted ? normalizeSort(persisted) : "published";
  return normalizeSort(persisted);
}

/** 总览（非钻取）与最新→已发布：共用 `prefs.sort` */
export function isSharedSceneSortView(
  view: string,
  drilling: boolean,
  latestTab: LatestSortTab,
): boolean {
  if (drilling) return false;
  return view === "overview" || (view === "latest" && latestTab === "published");
}

/** 最新→预告（非钻取）：使用独立会话排序，不写 `prefs.sort` */
export function isPreviewSceneSortView(
  view: string,
  drilling: boolean,
  latestTab: LatestSortTab,
): boolean {
  return !drilling && view === "latest" && latestTab === "preview";
}

/** 当前视图第一次出现时的排序初始值；`persistedSort` 来自当前 `prefs.sort` */
export function initialSceneSortFor(
  view: string,
  persistedSort: SortKey,
  latestTab: LatestSortTab,
  previewSort: SortKey,
  previewCounted = false,
): SortKey {
  if (isPreviewSceneSortView(view, false, latestTab)) return previewSort;
  if (isSharedSceneSortView(view, false, latestTab)) return normalizeSort(persistedSort);
  return sceneSortDefault(view, persistedSort, previewCounted);
}

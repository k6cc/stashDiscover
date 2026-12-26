/**
 * 列表口径：排序与分页（纯逻辑）。
 *
 * 顺序规则固定；「未读」这一档由调用方注入已读判据，
 * 没注入时全部视为已读 —— 此时「同档内按发布日期倒序」。
 * 搜索 / 标签 / 在库 / 忽略这几层过滤在视图层拼（`ui/views/shared.ts`）。
 */
import type { OverviewModule } from "./datasets";
import { performerCount, type SceneItem } from "./scene";

export type SortKey =
  | "date-desc"
  | "date-asc"
  | "title"
  | "perf-asc"
  | "perf-desc"
  | "hot"
  | "unread"
  | "published";

/** 通用下拉选项顺序：「已发布 ↓」第一、「发布日期 ↓」第二，其余顺延 */
export const SORT_KEYS: readonly SortKey[] = [
  "published",
  "date-desc",
  "date-asc",
  "title",
  "perf-asc",
  "perf-desc",
  "hot",
  "unread",
];

export const PER_PAGE_OPTIONS = [24, 48, 96] as const;
export const DEFAULT_PER_PAGE = 24;
export const DEFAULT_SORT: SortKey = "date-desc";
export const DEFAULT_MODE: ViewMode = "grid";
export type ViewMode = "grid" | "list";
export type CardSize = 0 | 1 | 2;
export const DEFAULT_CARD_SIZE: CardSize = 1;

export function normalizeSort(value: unknown): SortKey {
  const key = String(value ?? "")
    .trim()
    .toLowerCase();
  return (SORT_KEYS as readonly string[]).includes(key) ? (key as SortKey) : DEFAULT_SORT;
}

export function normalizePerPage(value: unknown): number {
  const n = Number.parseInt(String(value ?? ""), 10);
  return (PER_PAGE_OPTIONS as readonly number[]).includes(n) ? n : DEFAULT_PER_PAGE;
}

export function normalizeMode(value: unknown): ViewMode {
  return String(value ?? "").toLowerCase() === "list" ? "list" : "grid";
}

export function normalizeCardSize(value: unknown): CardSize {
  const n = Number.parseInt(String(value ?? ""), 10);
  return n === 0 || n === 2 ? n : DEFAULT_CARD_SIZE;
}

function byDate(a: SceneItem, b: SceneItem): number {
  if (a.releaseDate === b.releaseDate) return 0;
  return a.releaseDate < b.releaseDate ? -1 : 1;
}

/**
 * 「未读」排序的三档口径（原版 `sortItems(list, sort, unreadMode)`）：
 *   · `all`     —— 只分未读 / 已读两档（工作室列表、总览「工作室新发布」）；
 *   · `follow`  —— 只分「关注演员的未读」/ 其它（关注页、预告、演员下钻等）；
 *   · `follow3` —— 三档：关注未读 → 未关注未读 → 已读（总览「最新发布」、
 *                  最新视图「已发布」子 tab）。
 * `isFollowUnread` 必须是「关注 **且** 未读」（原版 followUnreadKeys 同口径）。
 */
export type UnreadMode = "all" | "follow" | "follow3";

export interface UnreadSort {
  mode: UnreadMode;
  isUnread: (item: SceneItem) => boolean;
  isFollowUnread?: (item: SceneItem) => boolean;
}

const ALL_READ: UnreadSort = { mode: "all", isUnread: () => false };

export interface SortOptions {
  /** 今日 ISO 日期；不传时「已发布」不区分预告 */
  today?: string;
  /** 预告计入统计：预告等同已发布 */
  previewCounted?: boolean;
}

function isPreviewDate(item: SceneItem, today: string | undefined): boolean {
  return today !== undefined && today !== "" && item.releaseDate !== "" && item.releaseDate > today;
}

function unreadTier(item: SceneItem, unread: UnreadSort): number {
  const followed = unread.isFollowUnread?.(item) === true;
  if (unread.mode === "all") return unread.isUnread(item) ? 0 : 1;
  if (unread.mode === "follow") return followed ? 0 : 1;
  // follow3：已读恒最后一档，未读再按关注与否分两档
  if (!unread.isUnread(item)) return 2;
  return followed ? 0 : 1;
}

export function sortItems(
  items: readonly SceneItem[],
  sort: SortKey,
  unread: UnreadSort = ALL_READ,
  options: SortOptions = {},
): SceneItem[] {
  const out = items.slice();
  switch (sort) {
    case "published": {
      if (options.previewCounted === true || options.today === undefined || options.today === "") {
        out.sort((a, b) => -byDate(a, b));
        return out;
      }
      const released: SceneItem[] = [];
      const previews: SceneItem[] = [];
      for (const item of out) {
        (isPreviewDate(item, options.today) ? previews : released).push(item);
      }
      released.sort((a, b) => -byDate(a, b));
      previews.sort(byDate);
      return [...released, ...previews];
    }
    case "date-asc":
      out.sort(byDate);
      return out;
    case "title":
      // 原版用 localeCompare 默认（大小写敏感）：`sensitivity: "base"` 会让
      // 「abc / ABC」的先后与原版不一致（D9）
      out.sort((a, b) => (a.title || a.code).localeCompare(b.title || b.code));
      return out;
    case "perf-asc":
    case "perf-desc": {
      const sign = sort === "perf-asc" ? 1 : -1;
      out.sort((a, b) => {
        const na = performerCount(a);
        const nb = performerCount(b);
        // 没有演员的场景恒沉底，与方向无关
        if (na === 0 && nb === 0) return 0;
        if (na === 0) return 1;
        if (nb === 0) return -1;
        return (na - nb) * sign;
      });
      return out;
    }
    case "unread":
      out.sort((a, b) => {
        const ua = unreadTier(a, unread);
        const ub = unreadTier(b, unread);
        if (ua !== ub) return ua - ub;
        return -byDate(a, b);
      });
      return out;
    case "hot":
      // 原榜顺序：保持传入顺序
      return out;
    case "date-desc":
    default:
      out.sort((a, b) => -byDate(a, b));
      return out;
  }
}

/**
 * 全局排序对总览模块的生效规则（原版 orderModuleItems 同口径）：
 *   最新发布 / 工作室新发布 —— 跟随所选排序；
 *   即将发布 —— 日期方向恒为「档期近的在前」，标题 / 演员数照选；选「未读」时
 *              未读优先，档内仍按档期升序；
 *   热门 / 有新发布的演员 / 发现演员 —— 不跟随（榜单序与演员维度没有场景字段可排）。
 *
 * 未读档位按模块取（原版 `orderModuleItems`）：最新发布 `follow3`、
 * 工作室新发布 `all`、即将发布 `follow`。
 */
export function sortOverviewItems(
  module: OverviewModule,
  items: readonly SceneItem[],
  sort: SortKey,
  unread: UnreadSort = ALL_READ,
  options: SortOptions = {},
): SceneItem[] {
  if (sort === "hot") return items.slice();
  if (module === "latest") return sortItems(items, sort, { ...unread, mode: "follow3" }, options);
  if (module === "studios") return sortItems(items, sort, { ...unread, mode: "all" }, options);
  if (module === "preview") {
    const scoped: UnreadSort = { ...unread, mode: "follow" };
    if (sort === "unread") {
      return items.slice().sort((a, b) => {
        const ua = unreadTier(a, scoped);
        const ub = unreadTier(b, scoped);
        if (ua !== ub) return ua - ub;
        return a.releaseDate < b.releaseDate ? -1 : a.releaseDate > b.releaseDate ? 1 : 0;
      });
    }
    // 「已发布」在未开启预告统计时沿用即将发布的档期近的在前；开启后预告等同已发布走日期倒序
    if (sort === "published" && options.previewCounted !== true) {
      return sortItems(items, "date-asc", scoped, options);
    }
    return sortItems(items, sort, scoped, options);
  }
  return items.slice();
}

export function pageCount(total: number, perPage: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, perPage)));
}

export function clampPage(page: number, pages: number): number {
  const n = Number.isFinite(page) ? Math.trunc(page) : 1;
  return Math.min(Math.max(1, n), Math.max(1, pages));
}

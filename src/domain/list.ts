/**
 * 列表口径：排序、按源过滤、标签过滤、分页（纯逻辑）。
 *
 * 顺序规则与旧实现逐条一致；「未读」这一档需要已读记录，P4 里由调用方注入判据
 * （P7 接上真实记录后传同一份），没注入时全部视为已读 —— 这时它的行为就是
 * 「同档内按发布日期倒序」，与旧实现在没有未读时的表现一致。
 */
import type { OverviewModule } from "./datasets";
import { filterByQuery } from "./search";
import { performerCount, type SceneItem } from "./scene";
import { isTagActive, tagMatches, type TagRules } from "./tags";

export type SortKey =
  | "date-desc"
  | "date-asc"
  | "title"
  | "perf-asc"
  | "perf-desc"
  | "hot"
  | "unread";

export const SORT_KEYS: readonly SortKey[] = [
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

export function sortItems(
  items: readonly SceneItem[],
  sort: SortKey,
  isUnread: (item: SceneItem) => boolean = () => false,
): SceneItem[] {
  const out = items.slice();
  switch (sort) {
    case "date-asc":
      out.sort(byDate);
      return out;
    case "title":
      out.sort((a, b) =>
        (a.title || a.code).localeCompare(b.title || b.code, undefined, { sensitivity: "base" }),
      );
      return out;
    case "perf-asc":
    case "perf-desc": {
      const sign = sort === "perf-asc" ? 1 : -1;
      out.sort((a, b) => {
        const na = performerCount(a);
        const nb = performerCount(b);
        // 没有演员的场景恒沉底，与方向无关（与旧实现一致）
        if (na === 0 && nb === 0) return 0;
        if (na === 0) return 1;
        if (nb === 0) return -1;
        return (na - nb) * sign;
      });
      return out;
    }
    case "unread":
      out.sort((a, b) => {
        const ua = isUnread(a) ? 0 : 1;
        const ub = isUnread(b) ? 0 : 1;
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
 */
export function sortOverviewItems(
  module: OverviewModule,
  items: readonly SceneItem[],
  sort: SortKey,
  isUnread: (item: SceneItem) => boolean = () => false,
): SceneItem[] {
  if (sort === "hot") return items.slice();
  if (module === "latest" || module === "studios") return sortItems(items, sort, isUnread);
  if (module === "preview") {
    if (sort === "unread") {
      return items.slice().sort((a, b) => {
        const ua = isUnread(a) ? 0 : 1;
        const ub = isUnread(b) ? 0 : 1;
        if (ua !== ub) return ua - ub;
        return a.releaseDate < b.releaseDate ? -1 : a.releaseDate > b.releaseDate ? 1 : 0;
      });
    }
    const key: SortKey = sort === "date-desc" || sort === "date-asc" ? "date-asc" : sort;
    return sortItems(items, key, isUnread);
  }
  return items.slice();
}

export function filterBySource(items: readonly SceneItem[], host: string | null): SceneItem[] {
  if (host === null || host === "") return items.slice();
  return items.filter((item) => item.host === host);
}

export interface ListQuery {
  search: string;
  tags: TagRules;
  /** 源 host；null = 全部 */
  host: string | null;
  sort: SortKey;
  perPage: number;
  /** 1 起；越界会被夹到有效范围 */
  page: number;
  isUnread?: (item: SceneItem) => boolean;
}

export interface ListResult {
  /** 按源过滤后（页头计数用它） */
  all: SceneItem[];
  /** 再按搜索过滤后（标签面板的计数基础） */
  searched: SceneItem[];
  /** 再按标签过滤、排序后（整份结果） */
  filtered: SceneItem[];
  /** 当前页 */
  pageItems: SceneItem[];
  page: number;
  pages: number;
  total: number;
}

export function pageCount(total: number, perPage: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, perPage)));
}

export function clampPage(page: number, pages: number): number {
  const n = Number.isFinite(page) ? Math.trunc(page) : 1;
  return Math.min(Math.max(1, n), Math.max(1, pages));
}

export function selectItems(items: readonly SceneItem[], query: ListQuery): ListResult {
  const all = filterBySource(items, query.host);
  const searched = filterByQuery(all, query.search);
  const tagFiltered = isTagActive(query.tags)
    ? searched.filter((item) => tagMatches(item.tags, query.tags))
    : searched;
  const filtered = sortItems(tagFiltered, query.sort, query.isUnread);
  const pages = pageCount(filtered.length, query.perPage);
  const page = clampPage(query.page, pages);
  const start = (page - 1) * query.perPage;
  return {
    all,
    searched,
    filtered,
    pageItems: filtered.slice(start, start + query.perPage),
    page,
    pages,
    total: filtered.length,
  };
}

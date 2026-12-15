/**
 * 视图共用件：卡片网格 / 行式列表 / 筛选 / 分页 / 空态与错误框。
 * 视图只组合这些函数，不再各写一份 DOM。
 */
import { tc } from "../../core/i18n";
import type { DatasetKey } from "../../domain/datasets";
import { clampPage, pageCount, sortItems, type UnreadSort } from "../../domain/list";
import { isPreview, type SceneItem } from "../../domain/scene";
import { matchesQuery } from "../../domain/search";
import { isTagActive, tagMatches } from "../../domain/tags";
import { buildSceneCard } from "../cards/scene-card";
import { sceneKey } from "../cards/selection";
import { buildPager } from "../components/pager";
import { el } from "../dom";
import type { ViewContext } from "./context";

/** 搜索 + 标签（顺序与旧实现一致：先搜索、标签计数以搜索后为准） */
export function filterScenes(items: readonly SceneItem[], ctx: ViewContext): SceneItem[] {
  const visible = items.filter((item) => !ctx.isOwnedScene(item) && !ctx.isIgnoredScene(item));
  const searched = visible.filter((item) => matchesQuery(item, ctx.search));
  if (!isTagActive(ctx.tags)) return searched;
  return searched.filter((item) => tagMatches(item.tags, ctx.tags));
}

export interface GridOptions {
  showRank?: boolean;
  csize?: number;
}

/**
 * 卡片 / 列表行上挂的原始条目（原版 `__ssdItem` 同款）：
 * 多选「全选本页」与「本页 N 项」直接回读眼前这批，避开各视图自己的过滤差异。
 */
export interface ItemNode extends HTMLElement {
  __ssdItem?: SceneItem;
}

export function cardGrid(
  items: readonly SceneItem[],
  ctx: ViewContext,
  options: GridOptions = {},
): HTMLElement {
  const grid = el("div", "ssd-card-grid");
  grid.dataset.csize = String(options.csize ?? ctx.csize);
  grid.dataset.badgePos = ctx.badgePos;
  grid.dataset.studioBadge = ctx.studioBadge;
  grid.dataset.durBadge = ctx.durationBadge;
  for (const item of items) {
    const card = buildSceneCard({
      item,
      selecting: ctx.selecting,
      selected: ctx.isSelected(item),
      onOpen: ctx.onOpen,
      onToggleSelect: ctx.onToggleSelect,
      onPerformer: (sceneItem, performerId) => ctx.onPerformer(sceneItem, performerId),
      unread: ctx.isFollowUnread(item),
      isFollowed: (performer) => ctx.isFollowed(performer),
      onToggleFollow: (sceneItem, performer) => ctx.onToggleFollow(sceneItem, performer),
      ...(options.showRank === true ? { showRank: true } : {}),
      today: ctx.today,
    }) as ItemNode;
    card.__ssdItem = item;
    grid.appendChild(card);
  }
  return grid;
}

export function sceneRows(
  items: readonly SceneItem[],
  ctx: ViewContext,
  showRank = false,
): HTMLElement {
  const rows = el("div", "ssd-dp-rows is-list");
  rows.dataset.csize = String(ctx.csize);
  for (const item of items) {
    const row = el("article", "ssd-dp-row") as ItemNode;
    row.dataset.key = `${item.host}:${item.id}`;
    row.__ssdItem = item;
    const selected = ctx.isSelected(item);
    row.classList.toggle("is-selecting", ctx.selecting);
    row.classList.toggle("is-selected", selected);
    row.classList.toggle("is-unread", ctx.isFollowUnread(item));
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", item.title || item.code || tc("场景", "Scene"));

    const check = el("span", "ssd-scene-card-check");
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", selected ? "true" : "false");
    check.addEventListener("click", (event) => {
      event.stopPropagation();
      ctx.onToggleSelect(item);
    });
    row.appendChild(check);

    if (showRank && item.rank !== undefined) {
      const rank = el("span", "ssd-dp-row-rank");
      rank.textContent = "#" + item.rank;
      row.appendChild(rank);
    }

    const date = el("span", "ssd-dp-row-date");
    date.textContent = item.releaseDate || "—";
    const main = el("div", "ssd-dp-row-main");
    const title = el("div", "ssd-dp-row-title");
    title.textContent = item.title || item.code || tc("无标题", "Untitled");
    const meta = el("div", "ssd-dp-row-meta");
    meta.textContent = [
      item.code,
      item.studio,
      item.performers
        .map((performer) => performer.name)
        .filter(Boolean)
        .join(" / "),
    ]
      .filter((text) => text !== "")
      .join(" · ");
    const tags = el("div", "ssd-dp-row-tags");
    tags.textContent = item.tags.slice(0, 8).join(" · ");
    main.append(title, meta, tags);
    row.append(date, main);

    if (item.releaseDate !== "" && isPreview(item, ctx.today)) {
      const badge = el("span", "ssd-dp-row-badge");
      badge.textContent = tc("预告", "Preview");
      row.appendChild(badge);
    }

    row.addEventListener("click", () => {
      if (ctx.selecting) ctx.onToggleSelect(item);
      else ctx.onOpen(item);
    });
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (ctx.selecting) ctx.onToggleSelect(item);
      else ctx.onOpen(item);
    });
    rows.appendChild(row);
  }
  return rows;
}

export interface PagedOptions {
  sort?: (items: SceneItem[]) => SceneItem[];
  showRank?: boolean;
  /** 分页前的显示上限（如最新列表「同一演员最多 6 条」） */
  cap?: (items: SceneItem[]) => SceneItem[];
  /** 子 tab 等标题行内容：与原版一样和分页条同一行（左 tab、右计数 + 页码） */
  head?: HTMLElement;
}

/**
 * 未读排序档位（原版 `unreadMode` 的选择逻辑，`discover.js:6271-6277`）：
 *   工作室列表 → `all`；最新视图「已发布」→ `follow3`；其余（预告、热门、
 *   演员下钻、关注页）→ `follow`。
 */
export function unreadSortFor(ctx: ViewContext): UnreadSort {
  const isUnread = (item: SceneItem): boolean => !ctx.isReadScene(item);
  const base = { isUnread, isFollowUnread: (item: SceneItem) => ctx.isFollowUnread(item) };
  if (ctx.view === "studios") return { mode: "all", ...base };
  if (ctx.view === "latest" && ctx.latestTab === "published") return { mode: "follow3", ...base };
  return { mode: "follow", ...base };
}

function pageOf(
  items: readonly SceneItem[],
  ctx: ViewContext,
  options: PagedOptions,
): { pageItems: SceneItem[]; page: number; pages: number; total: number } {
  const filtered = filterScenes(items, ctx);
  const sorted =
    options.sort === undefined
      ? sortItems(filtered, ctx.sort, unreadSortFor(ctx))
      : options.sort(filtered.slice());
  const capped = options.cap === undefined ? sorted : options.cap(sorted);
  const pages = pageCount(capped.length, ctx.perPage);
  const page = clampPage(ctx.page, pages);
  const start = (page - 1) * ctx.perPage;
  return { pageItems: capped.slice(start, start + ctx.perPage), page, pages, total: capped.length };
}

/** 过滤 + 排序 + 上限之后的条数（子 tab 计数与「共 N 部」都走它，保证和网格同一口径） */
export function countScenes(
  items: readonly SceneItem[],
  ctx: ViewContext,
  options: PagedOptions = {},
): number {
  return pageOf(items, ctx, options).total;
}

export function pagedScenes(
  items: readonly SceneItem[],
  ctx: ViewContext,
  options: PagedOptions = {},
): HTMLElement {
  const { pageItems, page, pages, total } = pageOf(items, ctx, options);
  const wrap = el("div", "ssd-view-list");
  const pager =
    pages > 1 ? buildPager({ page, pages, total, onGo: ctx.onPage }) : null;
  if (options.head !== undefined || pager !== null) {
    const row = el("div", "ssd-dp-headrow");
    if (options.head !== undefined) row.appendChild(options.head);
    if (pager !== null) row.appendChild(pager);
    wrap.appendChild(row);
  }
  if (pageItems.length === 0) {
    wrap.appendChild(stateBox(tc("没有匹配的场景", "No matching scenes")));
    return wrap;
  }
  wrap.appendChild(
    ctx.mode === "list"
      ? sceneRows(pageItems, ctx, options.showRank === true)
      : cardGrid(pageItems, ctx, options.showRank === true ? { showRank: true } : {}),
  );
  // 原版网格下方还有一条不带计数的分页
  if (pages > 1) {
    wrap.appendChild(buildPager({ page, pages, count: false, onGo: ctx.onPage }));
  }
  return wrap;
}

/** 当前页要显示的条目（与 pagedScenes 同一套过滤/排序/上限/分页） */
export function computePaged(
  items: readonly SceneItem[],
  ctx: ViewContext,
  options: PagedOptions = {},
): SceneItem[] {
  return pageOf(items, ctx, options).pageItems;
}

export function stateBox(text: string): HTMLElement {
  const box = el("div", "ssd-dp-state");
  box.textContent = text;
  return box;
}

export function loadingBox(text = tc("正在取数…", "Loading…")): HTMLElement {
  const box = el("div", "ssd-dp-state is-loading");
  box.textContent = text;
  return box;
}

export function errorBox(message: string, onRetry: () => void): HTMLElement {
  const box = el("div", "ssd-view-error");
  const text = el("span", "ssd-view-error-text");
  text.textContent = message;
  const retry = el("button", "ssd-view-retry");
  retry.type = "button";
  retry.textContent = tc("重试", "Retry");
  retry.addEventListener("click", onRetry);
  box.append(text, retry);
  return box;
}

export interface DatasetState {
  loading: boolean;
  error: string | undefined;
}

export function datasetState(ctx: ViewContext, key: DatasetKey): DatasetState {
  return { loading: ctx.loading.has(key), error: ctx.errors[key] };
}

/** 数据集不可用时的统一处理：先错误、再加载，最后 null 交给调用方 */
export function blockedBy(ctx: ViewContext, key: DatasetKey): HTMLElement | null {
  const state = datasetState(ctx, key);
  if (state.error !== undefined) return errorBox(state.error, () => ctx.onRetry(key));
  if (state.loading) return loadingBox();
  return null;
}

export function sectionHead(
  title: string,
  count: number | null,
  options: {
    onMore?: () => void;
    moreLabel?: string;
    icon?: string;
    note?: string | Node;
    /** 窄屏整条隐藏（原版参数 x：英文标题长，副标会挤爆一行） */
    noteX?: boolean;
  } = {},
): HTMLElement {
  const head = el("div", "ssd-sec-head");
  const name = el("h3", "ssd-sec-title");
  if (options.icon === undefined) name.textContent = title;
  else {
    const icon = el("span", "ssd-sec-ico", options.icon);
    const text = el("span");
    text.textContent = title;
    name.append(icon, text);
  }
  head.appendChild(name);
  if (count !== null) {
    const badge = el("span", "ssd-sec-count");
    badge.textContent = String(count);
    head.appendChild(badge);
  }
  if (options.note !== undefined) {
    const note = el("span", "ssd-sec-count" + (options.noteX === true ? " ssd-dp-sec-x" : ""));
    if (typeof options.note === "string") note.textContent = options.note;
    else note.appendChild(options.note);
    head.appendChild(note);
  }
  if (options.onMore !== undefined) {
    const more = el("button", "ssd-sec-more");
    more.type = "button";
    more.textContent = options.moreLabel ?? tc("查看更多 →", "More →");
    more.addEventListener("click", options.onMore);
    head.appendChild(more);
  }
  return head;
}

export function subtabs<T extends string>(
  tabs: readonly { id: T; label: string }[],
  active: T,
  onPick: (id: T) => void,
): HTMLElement {
  const row = el("div", "ssd-dp-tabs ssd-dp-subtabs");
  for (const tab of tabs) {
    const button = el("button", "ssd-dp-tab" + (tab.id === active ? " on" : ""));
    button.type = "button";
    button.textContent = tab.label;
    button.setAttribute("aria-pressed", tab.id === active ? "true" : "false");
    button.addEventListener("click", () => onPick(tab.id));
    row.appendChild(button);
  }
  return row;
}

/** 卡片在选中集里的键（视图与外壳同一口径） */
export function keyOf(item: SceneItem): string {
  return sceneKey(item);
}

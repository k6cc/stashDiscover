/**
 * 视图共用件：卡片网格 / 行式列表 / 筛选 / 分页 / 空态与错误框。
 * 视图只组合这些函数，共用同一份 DOM 构建。
 */
import { tc } from "../../core/i18n";
import type { DatasetKey } from "../../domain/datasets";
import { dedupeByCode } from "../../domain/dedupe";
import { formatDuration } from "../../domain/format";
import { clampPage, pageCount, sortItems, type UnreadSort } from "../../domain/list";
import type { SceneItem } from "../../domain/scene";
import { matchesQuery } from "../../domain/search";
import { isTagActive, tagMatches } from "../../domain/tags";
import { BF_ICONS } from "../backfill-icons";
import { buildBadges, buildSceneCard } from "../cards/scene-card";
import { sceneKey } from "../cards/selection";
import { mountCover } from "../components/cover";
import { buildPager } from "../components/pager";
import { el } from "../dom";
import { ICONS } from "../icons";
import type { ViewContext } from "./context";

/** 搜索 + 标签（先搜索，标签计数以搜索后为准）；codeDedupe 打开时先按番号去重 */
export function filterScenes(
  items: readonly SceneItem[],
  ctx: ViewContext,
  options: { keepOwned?: boolean; showInLib?: boolean; codeDedupe?: boolean } = {},
): SceneItem[] {
  const marked = items.map((item) => {
    if (options.keepOwned !== true || item.inLib !== undefined || !ctx.isOwnedScene(item)) {
      return item;
    }
    const owned = ctx.ownedInLib(item);
    return owned === null ? item : { ...item, inLib: owned };
  });
  const visible = dedupeByCode(
    marked.filter((item) => {
      if (ctx.isIgnoredScene(item)) return false;
      if (item.inLib?.how === "title") {
        // 按标题认领的场景默认隐藏；「显示」或榜单保留已拥有（keepOwned）时仍可查看
        return (
          options.keepOwned === true || (options.showInLib === true && !ctx.isOwnedScene(item))
        );
      }
      return options.keepOwned === true || !ctx.isOwnedScene(item);
    }),
    (item) => item.code,
    options.codeDedupe ?? ctx.settings.codeDedupe,
  );
  const searched = visible.filter((item) => matchesQuery(item, ctx.search));
  if (!isTagActive(ctx.tags)) return searched;
  return searched.filter((item) => tagMatches(item.tags, ctx.tags));
}

/** 按标题认领、且当前可见的已入库数量（“N 个已在库中 · 已隐藏 [显示]”） */
export function titleMatchedCount(
  items: readonly SceneItem[],
  ctx: Pick<ViewContext, "isIgnoredScene" | "isOwnedScene">,
  options: { showIgnored?: boolean } = {},
): number {
  let count = 0;
  for (const item of items) {
    if (item.inLib?.how !== "title" || ctx.isOwnedScene(item)) continue;
    if (options.showIgnored !== true && ctx.isIgnoredScene(item)) continue;
    count += 1;
  }
  return count;
}

/** 发现页钻取 / 发现 tab 的「已在库中」提示行 */
export function inLibraryRow(
  count: number,
  shown: boolean,
  onToggle: () => void,
): HTMLElement | null {
  if (count <= 0) return null;
  const group = el("div", "ssd-window-group ssd-inlib-row");
  const chip = el(
    "span",
    "ssd-chip ssd-chip--muted",
    shown
      ? tc("已在库中：临时显示 " + count + " 个", "In library: showing " + count)
      : tc(count + " 个已在库中 · 已隐藏", count + " already in library · hidden"),
  );
  if (!shown) {
    chip.title = tc(
      "库里有这些场景的副本，但没有这个源的编号（按标题认出来的）。点「显示」可以核对。",
      "Your library already has a copy of these without this source's ID (matched by title). Show them to check.",
    );
  }
  const button = el(
    "button",
    "ssd-btn ssd-btn-sm ssd-btn-secondary",
    shown ? tc("隐藏", "Hide") : tc("显示", "Show"),
  );
  button.type = "button";
  button.addEventListener("click", onToggle);
  group.append(chip, button);
  return group;
}

export type UnreadMark = boolean | ((item: SceneItem) => boolean);

export interface GridOptions {
  showRank?: boolean;
  csize?: number;
  /** 红框：true = 所有未读；false = 不标；函数 = 逐条判；默认关注演员未读 */
  unread?: UnreadMark;
  /** 预告角标显示「N 天后」而非「预告」（仅总览预告模块 / 最新-预告） */
  previewDays?: boolean;
  /** false = 点开不记已读（总览热门模块等只读入口）；默认 true */
  readable?: boolean;
}

function unreadMarker(
  ctx: Pick<ViewContext, "isReadScene" | "isFollowUnread">,
  mark: UnreadMark | undefined,
): (item: SceneItem) => boolean {
  if (typeof mark === "function") return mark;
  if (mark === false) return () => false;
  if (mark === true) return (item) => !ctx.isReadScene(item);
  return (item) => ctx.isFollowUnread(item);
}

function openHandler(
  ctx: Pick<ViewContext, "onOpen">,
  readable: boolean | undefined,
): (item: SceneItem, anchor?: HTMLElement) => void {
  if (readable === false)
    return (item, anchor) =>
      ctx.onOpen(item, { readable: false, ...(anchor === undefined ? {} : { anchor }) });
  return (item, anchor) => ctx.onOpen(item, anchor === undefined ? undefined : { anchor });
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
  const markUnread = unreadMarker(ctx, options.unread);
  const onOpen = openHandler(ctx, options.readable);
  for (const item of items) {
    const card = buildSceneCard({
      item,
      selecting: ctx.selecting,
      selected: ctx.isSelected(item),
      onOpen,
      onToggleSelect: ctx.onToggleSelect,
      onPerformer: (sceneItem, performerId) => ctx.onPerformer(sceneItem, performerId),
      onOpenLocal: (sceneItem) => ctx.onOpenLocal(sceneItem),
      onAddSourceId: (sceneItem) => ctx.onAddSourceId(sceneItem),
      canAddSourceId: (sceneItem) => ctx.canAddSourceId(sceneItem),
      ...(ctx.libLocalIds === null ? {} : { localIds: ctx.libLocalIds }),
      unread: markUnread(item),
      subscribed: ctx.isSubscribedScene(item),
      ...(options.showRank === true ? { showRank: true } : {}),
      ...(options.previewDays === true ? { previewDays: true } : {}),
      today: ctx.today,
    }) as ItemNode;
    card.__ssdItem = item;
    grid.appendChild(card);
  }
  return grid;
}

/** 原版表头（`stashDiscover.js` 列表模式 8 列，顺序即 DOM 顺序） */
const LIST_COLUMNS: readonly ListColumnDef[] = [
  { name: "cover_image", zh: "封面图片", en: "Cover image" },
  { name: "title", zh: "标题", en: "Title", locked: true },
  { name: "date", zh: "日期", en: "Date" },
  { name: "scene_code", zh: "工作室代码", en: "Studio code" },
  { name: "duration", zh: "时长", en: "Duration" },
  { name: "studio", zh: "工作室", en: "Studio" },
  { name: "performers", zh: "演员", en: "Performers" },
  { name: "tags", zh: "标签", en: "Tags" },
];

const LIST_COLUMNS_KEY = "ssd3:listColumns";
let colsOutsideBound = false;

export interface ListColumnDef {
  name: string;
  zh: string;
  en: string;
  /** 始终显示且不可取消（如标题 / 名称列） */
  locked?: boolean;
}

export interface ListColumnsHandle {
  visible: ReadonlySet<string>;
  details: HTMLDetailsElement;
}

function bindColsOutsideClose(): void {
  if (colsOutsideBound) return;
  colsOutsideBound = true;
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      for (const node of document.querySelectorAll<HTMLDetailsElement>(".ssd-list-cols[open]")) {
        if (target === null || !node.contains(target)) node.open = false;
      }
    },
    true,
  );
}

/** 读浏览器持久化的字段开关；未设置/损坏时全部显示；锁定列始终补回 */
function readStoredColumns(key: string, columns: readonly ListColumnDef[]): Set<string> {
  const all = columns.map((col) => col.name);
  const locked = columns.find((col) => col.locked === true)?.name;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return new Set(all);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set(all);
    const picked = parsed.filter(
      (name): name is string => typeof name === "string" && all.includes(name),
    );
    const visible = new Set(picked.length > 0 ? picked : all);
    if (locked !== undefined) visible.add(locked);
    return visible;
  } catch {
    return new Set(all);
  }
}

function writeStoredColumns(
  key: string,
  columns: ReadonlySet<string>,
  locked: string | undefined,
): void {
  try {
    const saved = new Set(columns);
    if (locked !== undefined) saved.add(locked);
    localStorage.setItem(key, JSON.stringify([...saved]));
  } catch {
    // 隐私模式等写失败：本次仍生效
  }
}

/**
 * 列表字段开关（表头最左列 `details`，沿用场景列表的 `.ssd-list-cols` 样式与持久化口径）。
 * 返回的 `details` 需由调用方放进 `th.select-col`；切换时同步给 `wrap` 内 `name-*` 单元格加隐藏类。
 */
export function createListColumnsMenu(options: {
  storageKey: string;
  columns: readonly ListColumnDef[];
  wrap: HTMLElement;
}): ListColumnsHandle {
  const { storageKey, columns, wrap } = options;
  bindColsOutsideClose();
  const visible = readStoredColumns(storageKey, columns);
  const locked = columns.find((col) => col.locked === true)?.name;
  const details = document.createElement("details");
  details.className = "ssd-list-cols";
  const summary = document.createElement("summary");
  summary.className = "ssd-dp-btn ghost sm ssd-list-cols-btn";
  summary.title = tc("字段", "Columns");
  summary.setAttribute("aria-label", tc("字段", "Columns"));
  const icon = el("span", "ssd-list-cols-ico");
  icon.innerHTML = ICONS.columns;
  summary.appendChild(icon);
  const menu = el("div", "ssd-list-cols-menu");
  for (const col of columns) {
    const isLocked = col.name === locked;
    const row = el("label", "ssd-list-cols-item" + (isLocked ? " is-locked" : ""));
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = isLocked || visible.has(col.name);
    input.disabled = isLocked;
    input.dataset.column = col.name;
    const text = el("span");
    text.textContent = tc(col.zh, col.en);
    input.addEventListener("change", () => {
      if (isLocked) {
        input.checked = true;
        return;
      }
      if (input.checked) visible.add(col.name);
      else visible.delete(col.name);
      if (visible.size === 0) {
        if (locked !== undefined) visible.add(locked);
        input.checked = true;
      }
      writeStoredColumns(storageKey, visible, locked);
      for (const cell of wrap.querySelectorAll<HTMLElement>(`[class*="${col.name}-"]`)) {
        cell.classList.toggle("ssd-col-hidden", !visible.has(col.name));
      }
    });
    row.append(input, text);
    menu.appendChild(row);
  }
  details.append(summary, menu);
  return { visible, details };
}

function listCell(name: string, text: string): HTMLElement {
  const cell = el("td", `${name}-data`);
  cell.textContent = text;
  return cell;
}

function textSpan(text: string, className = ""): HTMLElement {
  const node = el("span", className);
  node.textContent = text;
  return node;
}

/** 演员 / 标签格：`ul.comma-list.overflowable > li > span`（原版同一结构） */
function commaCell(name: string, values: readonly string[]): HTMLElement {
  const cell = el("td", `${name}-data`);
  const list = el("ul", "comma-list overflowable");
  for (const value of values) {
    const li = el("li");
    li.appendChild(textSpan(value));
    list.appendChild(li);
  }
  cell.appendChild(list);
  return cell;
}

/** 源站场景页：标题列跳源站（原版 `target=_blank`），没有源页时退化成不可点 */
function sourceSceneUrl(item: SceneItem): string {
  return item.urls.find((entry) => entry.url !== "")?.url ?? "";
}

/**
 * 列表视图：原版是 Stash 原生表格（`table.table.table-striped.table-bordered`），
 * 8 列 = 封面 / 标题 / 日期 / 番号 / 时长 / 工作室 / 演员 / 标签。
 * 未读行加 `ssd-row-new`（淡红底 + 封面描边），与原版 `.ssd-scene-table` 同一套标记。
 */
export type SceneRowsContext = Pick<
  ViewContext,
  | "csize"
  | "selecting"
  | "isSelected"
  | "onToggleSelect"
  | "today"
  | "isReadScene"
  | "isFollowUnread"
  | "onOpen"
  | "onOpenLocal"
  | "onAddSourceId"
  | "canAddSourceId"
> & {
  isSubscribedScene?: (item: SceneItem) => boolean;
};

export function sceneRows(
  items: readonly SceneItem[],
  ctx: SceneRowsContext,
  showRank = false,
  options: Pick<GridOptions, "unread" | "readable" | "previewDays"> = {},
): HTMLElement {
  const rows = el("div", "ssd-dp-rows is-list");
  rows.dataset.csize = String(ctx.csize);
  const wrap = el("div", "table-list scene-table ssd-scene-table");
  // 列表字段开关（表头最左列，对齐 Stash 原生 `th.select-col`，浏览器持久化）：
  // 只开关列，不改当前排序/分页
  const colHandle = createListColumnsMenu({
    storageKey: LIST_COLUMNS_KEY,
    columns: LIST_COLUMNS,
    wrap,
  });
  const visibleCols = colHandle.visible;
  const table = el("table", "table table-striped table-bordered");
  const markUnread = unreadMarker(ctx, options.unread);
  const onOpen = openHandler(ctx, options.readable);

  const thead = el("thead");
  const headRow = el("tr");
  // 原生列表首列：select-col（字段开关 / 行多选框所在列），紧贴封面图片左侧
  const selectTh = el("th", "select-col ssd-list-cols-head");
  selectTh.appendChild(colHandle.details);
  headRow.appendChild(selectTh);
  for (const col of LIST_COLUMNS) {
    const th = el("th", `${col.name}-head`);
    th.textContent = tc(col.zh, col.en);
    if (!visibleCols.has(col.name)) th.classList.add("ssd-col-hidden");
    headRow.appendChild(th);
  }
  const borderRow = el("tr");
  const borderCell = el("th", "border-row");
  borderCell.colSpan = 100;
  borderRow.appendChild(borderCell);
  thead.append(headRow, borderRow);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const item of items) {
    const row = el("tr", "ssd-dp-row") as ItemNode;
    row.dataset.key = `${item.host}:${item.id}`;
    row.__ssdItem = item;
    const selected = ctx.isSelected(item);
    const unread = markUnread(item);
    row.classList.toggle("is-selecting", ctx.selecting);
    row.classList.toggle("is-selected", selected);
    row.classList.toggle("is-unread", unread);
    row.classList.toggle("ssd-row-new", unread);
    row.setAttribute("aria-label", item.title || item.code || tc("场景", "Scene"));

    // 原生列表首列：多选框独立成列，不再叠在封面上
    const selectCell = el("td", "select-col");
    const check = el("span", "ssd-scene-card-check");
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", selected ? "true" : "false");
    check.addEventListener("click", (event) => {
      event.stopPropagation();
      ctx.onToggleSelect(item);
    });
    selectCell.appendChild(check);
    row.appendChild(selectCell);

    const cover = el("td", "cover_image-data");
    const coverLink = el("a");
    coverLink.href = "javascript:void(0)";
    mountCover(coverLink, item.images, {
      className: "image-thumbnail",
      alt: item.title || item.code,
    });
    cover.appendChild(coverLink);
    cover.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (row.classList.contains("is-selecting")) ctx.onToggleSelect(item);
      else onOpen(item, row);
    });
    row.appendChild(cover);

    const titleCell = el("td", "title-data");
    const title = item.title || item.code || tc("无标题", "Untitled");
    const href = sourceSceneUrl(item);
    let titleNode: HTMLElement;
    if (href !== "") {
      const link = el("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.title = title;
      // 多选模式下点标题仍按「列表任意位置」切换选中，不跳源站
      link.addEventListener("click", (event) => {
        if (!row.classList.contains("is-selecting")) return;
        event.preventDefault();
        event.stopPropagation();
        ctx.onToggleSelect(item);
      });
      titleNode = link;
    } else {
      titleNode = el("span");
    }
    titleNode.appendChild(textSpan(title, "ellips-data"));
    titleCell.appendChild(titleNode);
    // 列表模式没有封面角标位：默认角标统一挂标题下方，水平一行（原版 .ssd-row-badges）
    const badges = buildBadges({
      item,
      today: ctx.today,
      onOpenLocal: (sceneItem) => ctx.onOpenLocal(sceneItem),
      addSourceIdInBadges: true,
      onAddSourceId: (sceneItem) => ctx.onAddSourceId(sceneItem),
      canAddSourceId: (sceneItem) => ctx.canAddSourceId(sceneItem),
      subscribed: ctx.isSubscribedScene?.(item) === true,
      ...(showRank ? { showRank: true } : {}),
      ...(options.previewDays === true ? { previewDays: true } : {}),
    });
    if (badges.childElementCount > 0) {
      badges.classList.add("ssd-list-badges");
      titleCell.appendChild(badges);
    }
    row.appendChild(titleCell);

    row.appendChild(listCell("date", item.releaseDate));
    row.appendChild(listCell("scene_code", item.code));
    row.appendChild(listCell("duration", formatDuration(item.duration)));

    const studioCell = el("td", "studio-data");
    studioCell.appendChild(textSpan(item.studio, "ellips-data"));
    row.appendChild(studioCell);

    row.appendChild(
      commaCell(
        "performers",
        item.performers.map((performer) => performer.name).filter((name) => name !== ""),
      ),
    );
    row.appendChild(commaCell("tags", item.tags));
    for (const col of LIST_COLUMNS) {
      if (visibleCols.has(col.name)) continue;
      row.querySelector<HTMLElement>(`.${col.name}-data`)?.classList.add("ssd-col-hidden");
    }

    // 原版点击热区：非多选时只有封面打开详情弹窗；标题只新标签打开源站；
    // 多选时整行任意位置切换选中（标题/复选框各自拦住默认行为）。
    row.addEventListener("click", () => {
      if (row.classList.contains("is-selecting")) ctx.onToggleSelect(item);
    });
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  rows.appendChild(wrap);
  return rows;
}

export interface PagedOptions {
  sort?: (items: SceneItem[]) => SceneItem[];
  showRank?: boolean;
  /** 分页前的显示上限（如最新列表「同一演员最多 6 条」） */
  cap?: (items: SceneItem[]) => SceneItem[];
  /** 子 tab 等标题行内容：与原版一样和分页条同一行（左 tab、右计数 + 页码） */
  head?: HTMLElement;
  unread?: UnreadMark;
  previewDays?: boolean;
  readable?: boolean;
  /** 热门 / 累计热度保留已入库（仍过滤已忽略） */
  keepOwned?: boolean;
  /** 覆盖全局 Scene Code Dedupe（近期热门明确不按番号去重） */
  codeDedupe?: boolean;
  /** 展开按标题认领的已入库场景 */
  showInLib?: boolean;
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

export interface ScenePageResult {
  pageItems: SceneItem[];
  page: number;
  pages: number;
  total: number;
  /** 搜索命中超过 192 时的原始命中数（>0 表示被截断） */
  searchCapped: number;
}

/** 发现页搜索一次铺完、上限与多选一致（192） */
export const SEARCH_LIMIT = 192;

export function scenePage(
  items: readonly SceneItem[],
  ctx: ViewContext,
  options: PagedOptions = {},
): ScenePageResult {
  const filtered = filterScenes(items, ctx, {
    ...(options.keepOwned === true ? { keepOwned: true } : {}),
    ...(options.showInLib === true ? { showInLib: true } : {}),
    ...(options.codeDedupe === undefined ? {} : { codeDedupe: options.codeDedupe }),
  });
  const sorted =
    options.sort === undefined
      ? sortItems(filtered, ctx.sort, unreadSortFor(ctx), { today: ctx.today })
      : options.sort(filtered.slice());
  const capped = options.cap === undefined ? sorted : options.cap(sorted);
  if (ctx.search.trim() !== "") {
    const pageItems = capped.slice(0, SEARCH_LIMIT);
    return {
      pageItems,
      page: 1,
      pages: 1,
      total: pageItems.length,
      searchCapped: capped.length > SEARCH_LIMIT ? capped.length : 0,
    };
  }
  const pages = pageCount(capped.length, ctx.perPage);
  const page = clampPage(ctx.page, pages);
  const start = (page - 1) * ctx.perPage;
  return {
    pageItems: capped.slice(start, start + ctx.perPage),
    page,
    pages,
    total: capped.length,
    searchCapped: 0,
  };
}

const pageOf = scenePage;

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
  const { pageItems, page, pages, total, searchCapped } = pageOf(items, ctx, options);
  const wrap = el("div", "ssd-view-list");
  const pager = pages > 1 ? buildPager({ page, pages, total, onGo: ctx.onPage }) : null;
  if (options.head !== undefined || pager !== null) {
    const row = el("div", "ssd-dp-headrow");
    if (options.head !== undefined) row.appendChild(options.head);
    if (pager !== null) row.appendChild(pager);
    wrap.appendChild(row);
  }
  if (pageItems.length === 0) {
    wrap.appendChild(
      ctx.noLinkedPerformers ? noLinkedBox() : stateBox(tc("没有匹配的场景", "No matching scenes")),
    );
    return wrap;
  }
  const gridOptions: GridOptions = {
    ...(options.showRank === true ? { showRank: true } : {}),
    ...(options.unread === undefined ? {} : { unread: options.unread }),
    ...(options.previewDays === true ? { previewDays: true } : {}),
    ...(options.readable === undefined ? {} : { readable: options.readable }),
  };
  wrap.appendChild(
    ctx.mode === "list"
      ? sceneRows(pageItems, ctx, options.showRank === true, {
          ...(options.unread === undefined ? {} : { unread: options.unread }),
          ...(options.readable === undefined ? {} : { readable: options.readable }),
          ...(options.previewDays === true ? { previewDays: true } : {}),
        })
      : cardGrid(pageItems, ctx, gridOptions),
  );
  if (searchCapped > 0) {
    const hint = el("div", "ssd-dp-genderhint");
    hint.textContent = tc(
      "命中 " + searchCapped + " 部，此处只列前 " + SEARCH_LIMIT + " 部，请细化关键词",
      searchCapped + " matches — showing the first " + SEARCH_LIMIT + "; narrow the keyword",
    );
    wrap.appendChild(hint);
  }
  // 原版网格下方还有一条不带计数的分页；底部翻页吸底居中
  if (pages > 1) {
    wrap.appendChild(buildPager({ page, pages, count: false, dock: true, onGo: ctx.onPage }));
  }
  return wrap;
}

export function stateBox(text: string): HTMLElement {
  const box = el("div", "ssd-dp-state");
  box.textContent = text;
  return box;
}

function coStarBadgeRow(text: string, onRetry?: () => void): HTMLElement {
  const row = el("div", "ssd-window-row");
  const group = el("div", "ssd-window-group");
  group.appendChild(el("span", "ssd-chip ssd-chip--muted", text));
  if (onRetry !== undefined) {
    const button = el("button", "ssd-btn ssd-btn-sm ssd-btn-secondary", tc("重试", "Retry"));
    button.type = "button";
    button.addEventListener("click", onRetry);
    group.appendChild(button);
  }
  row.appendChild(group);
  return row;
}

/** 共演榜单未就绪 / 同步中 / 失败：有内容时显示徽章提示行，没有内容时显示占位框 */
export function coStarStatusBox(ctx: ViewContext, hasContent: boolean): HTMLElement | null {
  if (ctx.coStarStatus === "ready") return null;
  if (ctx.coStarStatus === "failed") {
    const hasCached = ctx.coStars !== null && ctx.coStars.length > 0;
    const text = hasCached
      ? tc("共演同步失败 · 显示上次结果", "Co-star sync failed · showing cached results")
      : tc("共演名单同步失败", "Co-star sync failed");
    if (hasContent) return coStarBadgeRow(text, () => ctx.onRetryCoStars());
    return errorBox(tc("共演名单同步失败", "Co-star sync failed"), () => ctx.onRetryCoStars());
  }
  const syncing = ctx.coStarStatus === "syncing";
  const text = syncing
    ? tc("正在同步共演名单…", "Syncing co-stars…")
    : tc("共演名单尚未同步", "Co-stars have not synced yet");
  if (hasContent) return coStarBadgeRow(text);
  return syncing ? loadingBox(text) : stateBox(text);
}

export function noLinkedBox(): HTMLElement {
  return stateBox(
    tc(
      "当前没有已关联的演员：先在演员库给演员添加这个源的 stash-box 关联，再刷新发现页",
      "No linked performers on this source: link performers to this source in your library, then refresh the discover page",
    ),
  );
}

export function loadingBox(text = tc("加载中…", "Loading…")): HTMLElement {
  const box = el("div", "ssd-dp-state is-loading");
  const dots = el("span", "ssd-dp-loading-dots");
  dots.append(el("i"), el("i"), el("i"));
  const label = el("div");
  label.textContent = text;
  box.append(dots, label);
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

export interface SubtabExtra {
  /** 数字徽章被红色三角覆盖（失败/任务丢失告警） */
  warn?: boolean;
  /** 标签文字右上角蓝点（存在未计入数字的待关联结果） */
  dot?: boolean;
}

export function subtabs<T extends string>(
  tabs: readonly { id: T; label: string }[],
  active: T,
  onPick: (id: T) => void,
  counts?: Partial<Record<T, number>>,
  extras?: Partial<Record<T, SubtabExtra>>,
): HTMLElement {
  const row = el("div", "ssd-dp-tabs ssd-dp-subtabs");
  for (const tab of tabs) {
    const button = el("button", "ssd-dp-tab" + (tab.id === active ? " on" : ""));
    button.type = "button";
    const extra = extras?.[tab.id];
    const label = el("span", "ssd-dp-subtab-label" + (extra?.dot === true ? " has-dot" : ""));
    label.textContent = tab.label;
    button.appendChild(label);
    const n = counts?.[tab.id] ?? 0;
    if (n > 0) {
      const badge = el("span", "ssd-dp-subtab-n" + (extra?.warn === true ? " is-warn" : ""));
      if (extra?.warn === true) {
        // 失败 / 任务丢失：复用补档的「红三角 + 感叹号」图标覆盖数字（数字仍在 aria-label 中）
        badge.innerHTML = BF_ICONS.alert;
      } else {
        badge.textContent = n > 99 ? "99+" : String(n);
      }
      button.appendChild(badge);
    }
    const aria = n > 0 ? `${tab.label} ${n}` : tab.label;
    button.setAttribute("aria-label", extra?.warn === true ? `${aria}（有失败/任务丢失）` : aria);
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

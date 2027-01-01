/**
 * 筛选行（工具栏）：搜索、标签、排序、每页、视图切换、卡片大小、源下拉、窄屏「更多」。
 *
 * 常驻不重建：数据变化只走 `update()`，否则输入框会在打字中途被换掉。
 * 宽度判定：先量控件组的自然宽度，装不下就收成「搜索 + 标签 + 更多」，
 * 点「更多」把控件组落到第二行；点面板外或按 Esc 收回。
 */
import { boxBrandName } from "../../core/endpoints";
import { tc } from "../../core/i18n";
import {
  type CardSize,
  DEFAULT_CARD_SIZE,
  DEFAULT_MODE,
  DEFAULT_PER_PAGE,
  DEFAULT_SORT,
  PER_PAGE_OPTIONS,
  SORT_KEYS,
  type SortKey,
  type ViewMode,
} from "../../domain/list";
import { filterSearchHistory } from "../../domain/search-history";
import type { TagOption, TagRules } from "../../domain/tags";
import {
  deleteSearchHistoryTerm,
  readSearchHistory,
  saveSearchHistoryTerm,
  type SearchHistoryScope,
} from "../../store/search-history";
import { el } from "../dom";
import { ICONS } from "../icons";
import { mountTagFilter, type TagFilterHandle } from "./tag-filter";

export interface SourceOption {
  host: string;
  endpoint: string;
  name: string;
}

export interface ToolbarSortOption {
  value: string;
  label: string;
}

export interface ToolbarState {
  search: string;
  sort: string;
  /** 视图自定义排序项（发现演员按演员字段排）；省略 = 场景排序 */
  sortOptions?: readonly ToolbarSortOption[];
  perPage: number;
  mode: ViewMode;
  csize: CardSize;
  sources: SourceOption[];
  /** 当前源 host；null = 全部 */
  host: string | null;
  tags: TagRules;
  tagOptions: TagOption[];
  /** 当前视图是否吃标签规则（总览不吃） */
  showTags: boolean;
  /** 多选态：排序 / 每页 / 卡片大小 / 源 / 搜索都要禁用（它们会换掉这一屏） */
  selecting: boolean;
  /** 当前视图没有「排序」这个概念时禁用下拉 */
  sortDisabled?: boolean;
  /** 窄屏（≤560）强制收起工具组进「更多」：补档页统一版面 */
  forceNarrowCollapse?: boolean;
  /** 能力开关：补档页只留搜索 / 视图切换 / 卡片大小，其余控件隐藏 */
  showSort?: boolean;
  showPerPage?: boolean;
  showSelect?: boolean;
  showSource?: boolean;
  /** 总览固定网格：常态保留切换但强制网格 / 禁止列表；多选态隐藏切换，不写用户偏好 */
  lockMode?: boolean;
  /** 总览固定每页：只显示当前用户偏好一项、置灰、提示「总览页不支持」 */
  lockPerPage?: boolean;
  /** 搜索框占位文案（补档页可覆盖） */
  searchPlaceholder?: string;
  /** 搜索历史作用域：发现页 / 补档页分开两份；null = 不显示历史 */
  searchHistoryScope?: SearchHistoryScope | null;
  /** 补档订阅页「索引器 / 分辨率」视图筛选（空数组 = 不显示） */
  bfIndexer?: string;
  bfResolution?: string;
  bfIndexerOptions?: string[];
  bfResolutionOptions?: string[];
}

export interface ToolbarEvents {
  onSearch(value: string): void;
  onSort(sort: string): void;
  onPerPage(perPage: number): void;
  onMode(mode: ViewMode): void;
  onCardSize(size: CardSize): void;
  onSource(host: string): void;
  onTags(rules: TagRules): void;
  onSelect(on: boolean): void;
  onBfIndexer?(value: string): void;
  onBfResolution?(value: string): void;
}

export interface ToolbarHandle {
  el: HTMLElement;
  /** 把多选条挂进工具栏（原版同位置：标签按钮之后、控件组之前） */
  mountSelbar(node: HTMLElement): void;
  update(state: ToolbarState): void;
  /** 多选计数 / 动作变化后重新判定横向退让 */
  refit(): void;
  relabel(): void;
  destroy(): void;
}

const SEARCH_MIN_WIDTH = 180;
const SEARCH_DEBOUNCE_MS = 280;
const SEARCH_HISTORY_SAVE_MS = 800;
const HISTORY_LABEL_MAX = 12;

function sortLabel(sort: SortKey): string {
  switch (sort) {
    case "date-asc":
      return tc("发布日期 ↑", "Date ↑");
    case "title":
      return tc("标题 A-Z", "Title A-Z");
    case "perf-asc":
      return tc("演员数 ↑", "Performers ↑");
    case "perf-desc":
      return tc("演员数 ↓", "Performers ↓");
    case "hot":
      return tc("原榜顺序", "List order");
    case "unread":
      return tc("未读场景", "Unread");
    case "published":
      return tc("已发布 ↓", "Released ↓");
    case "date-desc":
    default:
      return tc("发布日期 ↓", "Date ↓");
  }
}

/** 场景排序选项：按调用方给的白名单生成（热门隐藏未读等，顺序由白名单决定） */
export function sceneSortOptions(keys: readonly SortKey[] = SORT_KEYS): ToolbarSortOption[] {
  return keys.map((key) => ({ value: key, label: sortLabel(key) }));
}

export function mountToolbar(events: ToolbarEvents): ToolbarHandle {
  const bar = el("div", "ssd-dp-toolbar");

  // ── 搜索框 + 清空 + 历史 ────────────────────────────────────────────────
  const search = document.createElement("input");
  search.type = "search";
  search.className = "grow";
  search.value = "";
  search.setAttribute("autocomplete", "off");
  search.setAttribute("autocorrect", "off");
  search.setAttribute("autocapitalize", "off");
  search.spellcheck = false;
  const searchWrap = el("span", "ssd-dp-searchwrap");
  searchWrap.appendChild(search);
  const searchClear = el("button", "ssd-clear-x", ICONS.close);
  searchClear.type = "button";
  searchClear.tabIndex = -1;
  searchWrap.appendChild(searchClear);
  const historyPanel = el("div", "ssd-dp-searchhistory");
  historyPanel.hidden = true;
  historyPanel.setAttribute("role", "listbox");
  searchWrap.appendChild(historyPanel);
  bar.appendChild(searchWrap);

  let searchTimer = 0;
  let historyTimer = 0;
  let compositionTimer = 0;
  let composing = false;
  let searchFocused = false;
  let historyOpen = false;
  let historyScope: SearchHistoryScope | null = null;
  let history: string[] = [];
  let notifiedSearch: string | null = null;

  const stopSearchTimer = (): void => {
    if (searchTimer !== 0) window.clearTimeout(searchTimer);
    searchTimer = 0;
  };
  const stopHistoryTimer = (): void => {
    if (historyTimer !== 0) window.clearTimeout(historyTimer);
    historyTimer = 0;
  };
  const stopCompositionTimer = (): void => {
    if (compositionTimer !== 0) window.clearTimeout(compositionTimer);
    compositionTimer = 0;
  };
  const emitSearch = (value: string): void => {
    if (value === notifiedSearch) return;
    notifiedSearch = value;
    events.onSearch(value);
  };
  const scheduleSearch = (): void => {
    stopSearchTimer();
    if (search.value === "") {
      emitSearch("");
      return;
    }
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      emitSearch(search.value);
    }, SEARCH_DEBOUNCE_MS);
  };
  const syncClear = (): void => {
    searchClear.classList.toggle("on", search.value !== "");
  };
  const renderHistory = (): void => {
    if (historyScope === null || !searchFocused || !historyOpen) {
      historyPanel.hidden = true;
      return;
    }
    const items = filterSearchHistory(history, search.value);
    if (items.length === 0) {
      historyPanel.replaceChildren();
      historyPanel.hidden = true;
      return;
    }
    historyPanel.replaceChildren(
      ...items.map((term) => {
        const chip = el("div", "ssd-dp-searchhistory-chip");
        chip.setAttribute("role", "option");
        chip.tabIndex = -1;
        chip.title = term;
        const text = el("span", "ssd-dp-searchhistory-text");
        text.textContent =
          term.length > HISTORY_LABEL_MAX ? term.slice(0, HISTORY_LABEL_MAX) + "…" : term;
        const remove = el("button", "ssd-dp-searchhistory-x", ICONS.close);
        remove.type = "button";
        remove.title = tc("删除历史", "Remove from history");
        remove.setAttribute("aria-label", remove.title);
        chip.addEventListener("mousedown", (event) => event.preventDefault());
        chip.addEventListener("click", (event) => {
          event.preventDefault();
          stopSearchTimer();
          stopHistoryTimer();
          stopCompositionTimer();
          search.value = term;
          syncClear();
          historyOpen = false;
          if (historyScope !== null) {
            history = saveSearchHistoryTerm(historyScope, term);
          }
          emitSearch(term);
          renderHistory();
          search.focus();
        });
        remove.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        remove.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (historyScope === null) return;
          history = deleteSearchHistoryTerm(historyScope, term);
          renderHistory();
        });
        chip.append(text, remove);
        return chip;
      }),
    );
    historyPanel.hidden = false;
  };
  const scheduleHistorySave = (): void => {
    if (historyScope === null) return;
    stopHistoryTimer();
    historyTimer = window.setTimeout(() => {
      historyTimer = 0;
      if (historyScope === null) return;
      const next = saveSearchHistoryTerm(historyScope, search.value);
      if (next.join("\u0000") !== history.join("\u0000")) {
        history = next;
        renderHistory();
      }
    }, SEARCH_HISTORY_SAVE_MS);
  };
  const flushHistorySave = (): void => {
    if (historyTimer === 0) return;
    stopHistoryTimer();
    if (historyScope !== null) history = saveSearchHistoryTerm(historyScope, search.value);
  };

  search.addEventListener("focus", () => {
    searchFocused = true;
    historyOpen = true;
    renderHistory();
  });
  search.addEventListener("blur", () => {
    searchFocused = false;
    historyOpen = false;
    stopHistoryTimer();
    if (historyScope !== null) history = saveSearchHistoryTerm(historyScope, search.value);
    renderHistory();
  });
  search.addEventListener("compositionstart", () => {
    composing = true;
    stopSearchTimer();
    stopHistoryTimer();
    stopCompositionTimer();
  });
  search.addEventListener("input", (event) => {
    syncClear();
    if (composing || (event as InputEvent).isComposing === true) {
      stopSearchTimer();
      stopHistoryTimer();
      return;
    }
    historyOpen = true;
    scheduleSearch();
    scheduleHistorySave();
    renderHistory();
  });
  search.addEventListener("compositionend", () => {
    composing = false;
    syncClear();
    stopSearchTimer();
    stopHistoryTimer();
    stopCompositionTimer();
    compositionTimer = window.setTimeout(() => {
      compositionTimer = 0;
      syncClear();
      historyOpen = true;
      scheduleSearch();
      scheduleHistorySave();
      renderHistory();
    }, 0);
  });
  searchClear.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    stopSearchTimer();
    stopHistoryTimer();
    stopCompositionTimer();
    search.value = "";
    syncClear();
    historyOpen = true;
    emitSearch("");
    renderHistory();
    search.focus();
  });
  syncClear();

  // ── 标签筛选 ────────────────────────────────────────────────────────────
  const tagFilter: TagFilterHandle = mountTagFilter({
    onRules: (rules) => events.onTags(rules),
  });
  bar.appendChild(tagFilter.el);

  // ── 控件组 ──────────────────────────────────────────────────────────────
  const tools = el("div", "ssd-dp-tools");

  const bfIndexer = document.createElement("select");
  bfIndexer.className = "ssd-dp-bffilter ssd-dp-bffilter--idx";
  bfIndexer.hidden = true;
  bfIndexer.addEventListener("change", () => events.onBfIndexer?.(bfIndexer.value));
  tools.appendChild(bfIndexer);

  const bfResolution = document.createElement("select");
  bfResolution.className = "ssd-dp-bffilter ssd-dp-bffilter--res";
  bfResolution.hidden = true;
  bfResolution.addEventListener("change", () => events.onBfResolution?.(bfResolution.value));
  tools.appendChild(bfResolution);

  const sort = document.createElement("select");
  sort.title = tc("排序方式", "Sort by");
  sort.setAttribute("aria-label", tc("排序方式", "Sort by"));
  sort.addEventListener("change", () => events.onSort(sort.value));
  tools.appendChild(sort);

  const perPage = document.createElement("select");
  perPage.title = tc("每页数量", "Per page");
  perPage.setAttribute("aria-label", tc("每页数量", "Per page"));
  perPage.addEventListener("change", () => events.onPerPage(Number.parseInt(perPage.value, 10)));
  tools.appendChild(perPage);

  // 多选入口：紧跟「N / 页」，与视图切换语义相邻
  const selectButton = el("button", "ssd-dp-selbtn");
  selectButton.type = "button";
  selectButton.setAttribute("aria-pressed", "false");
  selectButton.addEventListener("click", () => events.onSelect(state?.selecting !== true));
  tools.appendChild(selectButton);

  const viewToggle = el("div", "ssd-dp-viewtoggle");
  const gridButton = el("button", "", ICONS.grid);
  const listButton = el("button", "", ICONS.list);
  gridButton.type = "button";
  listButton.type = "button";
  gridButton.addEventListener("click", () => {
    if (state?.lockMode === true) return;
    events.onMode("grid");
  });
  listButton.addEventListener("click", () => {
    if (state?.lockMode === true) return;
    events.onMode("list");
  });
  viewToggle.append(gridButton, listButton);
  tools.appendChild(viewToggle);

  const sourceWrap = el("span", "ssd-dp-srcwrap");
  tools.appendChild(sourceWrap);

  const csizeWrap = el("div", "ssd-dp-csize");
  const csize = document.createElement("input");
  csize.type = "range";
  csize.min = "0";
  csize.max = "2";
  csize.step = "1";
  csize.className = "ssd-dp-range";
  csize.value = String(DEFAULT_CARD_SIZE);
  csize.addEventListener("input", () => {
    const value = Number.parseInt(csize.value, 10);
    events.onCardSize(value === 0 || value === 2 ? value : 1);
  });
  csizeWrap.appendChild(csize);
  tools.appendChild(csizeWrap);

  bar.appendChild(tools);

  const more = el("button", "ssd-dp-more", ICONS.sliders);
  more.type = "button";
  more.setAttribute("aria-expanded", "false");
  more.addEventListener("click", () => setOpen(!bar.classList.contains("is-open")));
  bar.appendChild(more);

  let state: ToolbarState | null = null;
  let sourceSelect: HTMLSelectElement | null = null;
  let bfIdxSig = "";
  let bfResSig = "";
  let sortOptSig = "";
  let perPageSig = "";

  function syncSortOptions(options: readonly ToolbarSortOption[]): void {
    const sig = options.map((item) => item.value + "\u0001" + item.label).join("\u0002");
    if (sig === sortOptSig) return;
    sortOptSig = sig;
    sort.replaceChildren();
    for (const item of options) {
      const option = document.createElement("option");
      option.value = item.value;
      option.textContent = item.label;
      sort.appendChild(option);
    }
  }

  function perPageLabel(value: number): string {
    return String(value) + tc(" / 页", " / page");
  }

  function syncPerPageOptions(locked: boolean, value: number): void {
    const values = locked ? [value] : [...PER_PAGE_OPTIONS];
    const sig = values.join(",");
    if (sig !== perPageSig) {
      perPageSig = sig;
      perPage.replaceChildren();
      for (const optionValue of values) {
        const option = document.createElement("option");
        option.value = String(optionValue);
        option.textContent = perPageLabel(optionValue);
        perPage.appendChild(option);
      }
    }
    perPage.value = String(value);
  }

  function syncBfSelect(
    select: HTMLSelectElement,
    options: readonly string[],
    current: string,
    allLabel: string,
    sig: string,
  ): string {
    select.hidden = options.length === 0;
    const nextSig = options.join("\u0001");
    if (nextSig !== sig) {
      select.replaceChildren();
      const all = document.createElement("option");
      all.value = "";
      all.textContent = allLabel;
      select.appendChild(all);
      for (const value of options) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        select.appendChild(option);
      }
    }
    select.title = allLabel;
    select.setAttribute("aria-label", allLabel);
    select.disabled = state?.selecting === true || options.length === 0;
    select.value = options.includes(current) || current === "" ? current : "";
    return nextSig;
  }

  function syncBfFilters(next: ToolbarState): void {
    bfIdxSig = syncBfSelect(
      bfIndexer,
      next.bfIndexerOptions ?? [],
      next.bfIndexer ?? "",
      tc("全部索引器", "All indexers"),
      bfIdxSig,
    );
    bfResSig = syncBfSelect(
      bfResolution,
      next.bfResolutionOptions ?? [],
      next.bfResolution ?? "",
      tc("全部分辨率", "All resolutions"),
      bfResSig,
    );
  }

  function setOpen(open: boolean): void {
    bar.classList.toggle("is-open", open);
    more.setAttribute("aria-expanded", open ? "true" : "false");
    syncSelectFit();
  }

  let selbarNode: HTMLElement | null = null;

  /** 多选条按不换行时的自然宽度：临时绝对定位量一次 */
  function selbarNaturalWidth(): number {
    if (selbarNode === null || selbarNode.hidden) return 0;
    const style = selbarNode.style;
    const old = [
      style.position,
      style.width,
      style.flexWrap,
      style.visibility,
      style.pointerEvents,
    ];
    style.position = "absolute";
    style.width = "max-content";
    style.flexWrap = "nowrap";
    style.visibility = "hidden";
    style.pointerEvents = "none";
    const width = selbarNode.getBoundingClientRect().width;
    style.position = old[0] ?? "";
    style.width = old[1] ?? "";
    style.flexWrap = old[2] ?? "";
    style.visibility = old[3] ?? "";
    style.pointerEvents = old[4] ?? "";
    return width;
  }

  /**
   * 工具栏可用的横向宽度（不含自身边框）：按父容器内容宽计算，不能直接用 bar.clientWidth——
   * 宽屏布局下工具栏是 width: fit-content，收起态会把自己越量越窄，拉宽后无法解除收起。
   */
  function availableClientWidth(computed: CSSStyleDeclaration): number {
    const parent = bar.parentElement;
    if (parent === null) return bar.clientWidth;
    const parentStyle = getComputedStyle(parent);
    const parentPadX =
      (Number.parseFloat(parentStyle.paddingLeft) || 0) +
      (Number.parseFloat(parentStyle.paddingRight) || 0);
    const container = parent.clientWidth - parentPadX;
    if (container <= 0) return bar.clientWidth;
    const borderX =
      (Number.parseFloat(computed.borderLeftWidth) || 0) +
      (Number.parseFloat(computed.borderRightWidth) || 0);
    return Math.max(0, container - borderX);
  }

  /**
   * 多选态横向空间不足时的两级退让：先隐藏动作组右侧的视图切换（.is-select-tight），
   * 仍不够再把多选条整体挪到第二行（.is-select-wrap）。
   * ≤560 的移动布局由 CSS 的「更多」布局接管，不在这里重复判。
   */
  function syncSelectFit(): void {
    let tight = false;
    let wrap = false;
    if (
      state?.selecting === true &&
      !bar.classList.contains("is-open") &&
      window.innerWidth > 560 &&
      bar.isConnected &&
      bar.clientWidth > 0
    ) {
      const computed = getComputedStyle(bar);
      const client = availableClientWidth(computed);
      const wide = bar.closest(".ssd-dp-page")?.classList.contains("is-wide") === true;
      let gap = Number.parseFloat(computed.columnGap);
      if (Number.isNaN(gap)) gap = 0;
      const padX =
        (Number.parseFloat(computed.paddingLeft) || 0) +
        (Number.parseFloat(computed.paddingRight) || 0);
      const tagWidth = tagFilter.el.hidden ? 0 : tagFilter.el.offsetWidth + gap;
      const selWidth = selbarNaturalWidth();
      const reserveView = state?.lockMode !== true;
      // 宽屏布局：视图切换在 flex 文档流里紧跟多选条，按自然宽度与搜索 240 计算；
      // 非宽屏：保留原版右侧 90px 绝对定位预留，按搜索 240 / 退让后 120 计算。
      const viewWidth = reserveView ? viewToggle.getBoundingClientRect().width || 70 : 0;
      const withoutView = wide
        ? padX + 120 + gap + tagWidth + selWidth
        : 20 + 120 + gap + tagWidth + selWidth;
      const withView = wide
        ? padX + 240 + gap + tagWidth + selWidth + gap + viewWidth
        : 20 + 80 + 240 + gap + tagWidth + selWidth;
      if (reserveView && withView > client + 0.5) {
        tight = true;
        if (withoutView > client + 0.5) wrap = true;
      } else if (!reserveView && withoutView > client + 0.5) {
        wrap = true;
      }
    }
    bar.classList.toggle("is-select-tight", tight);
    bar.classList.toggle("is-select-wrap", wrap);
  }

  /** 控件组的自然宽度：临时绝对定位量一次，读写同一个 task 内完成，不会闪 */
  function toolsNaturalWidth(): number {
    const style = tools.style;
    const old = [style.display, style.position, style.width, style.visibility, style.pointerEvents];
    style.display = "flex";
    style.position = "absolute";
    style.width = "max-content";
    style.visibility = "hidden";
    style.pointerEvents = "none";
    const width = tools.getBoundingClientRect().width;
    style.display = old[0] ?? "";
    style.position = old[1] ?? "";
    style.width = old[2] ?? "";
    style.visibility = old[3] ?? "";
    style.pointerEvents = old[4] ?? "";
    return width;
  }

  function syncCollapse(): void {
    if (!bar.isConnected || bar.clientWidth < 1) return;
    // 原版：多选态在窄屏一律用收起布局（搜索 + 标签 + 更多，多选条落到下一行）；
    // 补档页窄屏常态也收起，保证搜索 + 更多工具的一行版面统一。
    const forced =
      window.innerWidth <= 560 &&
      (state?.selecting === true || state?.forceNarrowCollapse === true);
    const computed = getComputedStyle(bar);
    const padX =
      (Number.parseFloat(computed.paddingLeft) || 0) +
      (Number.parseFloat(computed.paddingRight) || 0);
    let gap = Number.parseFloat(computed.columnGap);
    if (Number.isNaN(gap)) gap = 0;
    const avail = availableClientWidth(computed) - padX;
    const tagWidth = tagFilter.el.hidden ? 0 : tagFilter.el.offsetWidth + gap;
    const need = SEARCH_MIN_WIDTH + gap + tagWidth + toolsNaturalWidth();
    const collapse = forced || need > avail + 0.5;
    if (collapse === bar.classList.contains("is-collapsed")) {
      if (!collapse) setOpen(false);
      return;
    }
    bar.classList.toggle("is-collapsed", collapse);
    if (!collapse) setOpen(false);
  }

  function syncSourceSelect(): void {
    if (state === null) return;
    const sources = state.showSource === false ? [] : state.sources;
    if (sources.length < 2) {
      sourceWrap.hidden = true;
      sourceWrap.replaceChildren();
      sourceSelect = null;
      return;
    }
    sourceWrap.hidden = false;
    if (sourceSelect === null) {
      sourceSelect = document.createElement("select");
      sourceSelect.title = tc("数据源", "Source");
      sourceSelect.setAttribute("aria-label", tc("数据源", "Source"));
      sourceSelect.addEventListener("change", () => {
        const picked = state?.sources.find((source) => source.endpoint === sourceSelect?.value);
        if (picked) events.onSource(picked.host);
      });
      sourceWrap.appendChild(sourceSelect);
    }
    sourceSelect.disabled = state?.selecting === true;
    if (sourceSelect.options.length !== sources.length) {
      sourceSelect.replaceChildren();
      for (const source of sources) {
        const option = document.createElement("option");
        // 值一律用 endpoint（与设置面板同一口径），显示品牌名（原版同口径）
        option.value = source.endpoint;
        option.textContent = boxBrandName(source.endpoint, source.name) || source.host;
        sourceSelect.appendChild(option);
      }
    }
    const current = sources.find((source) => source.host === state?.host) ?? sources[0];
    if (current && sourceSelect.value !== current.endpoint) sourceSelect.value = current.endpoint;
  }

  function syncModeTips(): void {
    gridButton.title = tc("网格", "Grid");
    gridButton.setAttribute("aria-label", tc("网格", "Grid"));
    const listTip =
      state?.lockMode === true
        ? tc("总览页不支持", "Not available on Overview")
        : tc("列表", "List");
    listButton.title = listTip;
    listButton.setAttribute("aria-label", listTip);
  }

  function relabel(): void {
    search.placeholder = tc("搜索场景 / 演员 / 工作室…", "Search scenes / performers / studios…");
    search.setAttribute("aria-label", tc("搜索", "Search"));
    searchClear.title = tc("清空", "Clear");
    searchClear.setAttribute("aria-label", tc("清空", "Clear"));
    sort.title = tc("排序方式", "Sort by");
    sort.setAttribute("aria-label", tc("排序方式", "Sort by"));
    syncSortOptions(state?.sortOptions ?? sceneSortOptions());
    const perPageLocked = state?.lockPerPage === true;
    syncPerPageOptions(perPageLocked, state?.perPage ?? DEFAULT_PER_PAGE);
    const perPageTip = perPageLocked
      ? tc("总览页不支持", "Not available on Overview")
      : tc("每页数量", "Per page");
    perPage.title = perPageTip;
    perPage.setAttribute("aria-label", perPageTip);
    syncModeTips();
    csize.title = tc("卡片大小", "Card size");
    csize.setAttribute("aria-label", tc("卡片大小", "Card size"));
    more.title = tc("更多筛选", "More filters");
    more.setAttribute("aria-label", tc("更多筛选", "More filters"));
    selectButton.innerHTML = ICONS.edit;
    selectButton.title = tc("多选", "Select");
    selectButton.setAttribute("aria-label", tc("多选", "Select"));
    if (sourceSelect !== null) {
      sourceSelect.title = tc("数据源", "Source");
      sourceSelect.setAttribute("aria-label", tc("数据源", "Source"));
    }
    if (state !== null) syncBfFilters(state);
    tagFilter.relabel();
  }

  // 点筛选区以外 / Esc 收回展开面板
  const onDocPointer = (event: PointerEvent): void => {
    if (!bar.isConnected || !bar.classList.contains("is-open")) return;
    const target = event.target;
    if (target instanceof Node && bar.contains(target)) return;
    setOpen(false);
  };
  const onDocKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !bar.isConnected) return;
    if (bar.classList.contains("is-open")) setOpen(false);
    if (tagFilter.isOpen()) tagFilter.close();
  };
  document.addEventListener("pointerdown", onDocPointer, true);
  document.addEventListener("keydown", onDocKey);

  let resizeTimer = 0;
  const onResize = (): void => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      syncCollapse();
      syncSelectFit();
    }, 150);
  };
  window.addEventListener("resize", onResize);

  relabel();

  return {
    el: bar,
    mountSelbar(node) {
      selbarNode = node;
      bar.insertBefore(node, tools);
    },
    update(next) {
      state = next;
      const nextScope = next.searchHistoryScope ?? null;
      if (nextScope !== historyScope) {
        flushHistorySave();
        stopHistoryTimer();
        historyScope = nextScope;
        history = historyScope === null ? [] : readSearchHistory(historyScope);
        historyOpen = false;
        renderHistory();
      }
      if (search.value !== next.search) {
        flushHistorySave();
        stopSearchTimer();
        stopCompositionTimer();
        composing = false;
        search.value = next.search;
        notifiedSearch = next.search;
        syncClear();
        renderHistory();
      }
      search.placeholder =
        next.searchPlaceholder ??
        tc("搜索场景 / 演员 / 工作室…", "Search scenes / performers / studios…");
      sort.hidden = next.showSort === false;
      perPage.hidden = next.showPerPage === false;
      selectButton.hidden = next.showSelect === false;
      const locked = next.lockMode === true;
      const lockedPerPage = next.lockPerPage === true;
      const selecting = next.selecting === true;
      bar.classList.toggle("is-grid-only", locked);
      bar.classList.toggle("is-no-mode", locked && selecting);
      syncModeTips();
      syncSortOptions(next.sortOptions ?? sceneSortOptions());
      const wantedSort = next.sort || DEFAULT_SORT;
      const hasWantedSort = [...sort.options].some((option) => option.value === wantedSort);
      sort.value = hasWantedSort ? wantedSort : (sort.options[0]?.value ?? "");
      syncPerPageOptions(lockedPerPage, next.perPage || DEFAULT_PER_PAGE);
      perPage.value = String(next.perPage || DEFAULT_PER_PAGE);
      const perPageTip = lockedPerPage
        ? tc("总览页不支持", "Not available on Overview")
        : tc("每页数量", "Per page");
      perPage.title = perPageTip;
      perPage.setAttribute("aria-label", perPageTip);
      const mode: ViewMode = locked ? "grid" : next.mode || DEFAULT_MODE;
      gridButton.classList.toggle("on", mode === "grid");
      listButton.classList.toggle("on", mode === "list");
      gridButton.setAttribute("aria-pressed", mode === "grid" ? "true" : "false");
      listButton.setAttribute("aria-pressed", mode === "list" ? "true" : "false");
      if (locked) {
        listButton.setAttribute("aria-disabled", "true");
        listButton.tabIndex = -1;
      } else {
        listButton.removeAttribute("aria-disabled");
        listButton.tabIndex = 0;
      }
      csize.value = String(next.csize ?? DEFAULT_CARD_SIZE);
      bar.classList.toggle("is-list", mode === "list");
      bar.classList.toggle("is-selecting", next.selecting);
      selectButton.classList.toggle("on", next.selecting);
      selectButton.setAttribute("aria-pressed", next.selecting ? "true" : "false");
      // 原版：多选态入口按钮变成「退出多选」，窄屏点开「更多」时也能退
      const selectTip = next.selecting
        ? tc("退出多选（Esc）", "Exit selection (Esc)")
        : tc("多选", "Select");
      selectButton.title = selectTip;
      selectButton.setAttribute("aria-label", selectTip);
      // 搜索 / 标签 / 「更多」多选态照常可用（搜索是找不在当前页条目的唯一入口）；
      // 排序 / 每页 / 卡片大小 / 数据源会换掉这一屏装的是哪些片，一律禁用。
      sort.disabled = next.selecting || next.sortDisabled === true;
      perPage.disabled = next.selecting || lockedPerPage;
      csize.disabled = next.selecting;
      tagFilter.el.hidden = !next.showTags;
      tagFilter.update({ rules: next.tags, options: next.tagOptions });
      if (sourceSelect !== null) sourceSelect.disabled = next.selecting;
      syncBfFilters(next);
      // 进多选收起「更多」：否则窄屏一进来先看到半排置灰控件
      if (next.selecting) setOpen(false);
      syncSourceSelect();
      syncCollapse();
      syncSelectFit();
    },
    refit() {
      syncCollapse();
      syncSelectFit();
    },
    relabel() {
      relabel();
      syncCollapse();
    },
    destroy() {
      flushHistorySave();
      stopSearchTimer();
      stopHistoryTimer();
      stopCompositionTimer();
      window.clearTimeout(resizeTimer);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("pointerdown", onDocPointer, true);
      document.removeEventListener("keydown", onDocKey);
      tagFilter.destroy();
      bar.remove();
    },
  };
}

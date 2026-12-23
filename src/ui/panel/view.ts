/**
 * 详情页 tab 的内容：状态行 + 窗口说明 + 源状态 / 源过滤 + 卡片网格 + 预告块。
 *
 * 内容只在 tab 第一次被点开时才挂载（见 panel/tab.ts），所以打开演员页不会自动扫源。
 * 关联流程是两步弹窗：先在源站按名字找候选，再确认把哪个编号写到哪个源。
 */
import { AppError, describeError } from "../../core/errors";
import { tc } from "../../core/i18n";
import { panelWindowLabel, type PanelWindow } from "../../domain/panel-window";
import { cardColumns } from "../../domain/grid";
import { windowStart } from "../../domain/window";
import type { SceneItem } from "../../domain/scene";
import { SCAN_MAX_PAGES } from "../../domain/scan-budget";
import {
  collectTags,
  isTagActive,
  newTagRules,
  type TagRules,
  tagMatches,
} from "../../domain/tags";
import { readSettings } from "../../api/settings";
import { readPagePrefs } from "../../store/page-prefs";
import {
  bootstrapIgnore,
  ignoreKey,
  ignoreScene,
  isSceneIgnored,
  sceneIgnoreRecord,
  unignore,
} from "../../store/ignore";
import { panelCardGrid, panelSceneRows } from "../components/tab-cards";
import { openDialog } from "../dialogs/base";
import { mountFindSection } from "../dialogs/find-dialog";
import { openSceneDialog, type SceneDialogActions } from "../dialogs/scene-dialog";
import { ICONS } from "../icons";
import { syncStickyEnv } from "../sticky-env";
import { showToast } from "../toast";
import { clear, el } from "../dom";
import { mountTagFilter, type TagFilterHandle } from "../toolbar/tag-filter";
import { type BatchSceneImportResult, importScenesBatch } from "../page/batch-import";
import { errorBox, loadingBox, stateBox } from "../views/shared";
import {
  findPerformerCandidates,
  linkPerformerToSource,
  loadPanel,
  type CandidateSearch,
  type PanelKind,
  type PanelResult,
  type PanelSourceState,
  type PanelStop,
  type PerformerCandidate,
} from "./data";

function modalTitle(text: string): HTMLElement {
  const title = el("h3", "ssd-modal-title");
  title.textContent = text;
  return title;
}

function statusItem(text: string, tone: "warn" | "error" | "" = "", native = false): HTMLElement {
  const item = el(
    "span",
    "ssd-panel-status-item" +
      (native ? " ssd-src-status" : "") +
      (tone === "" ? "" : " is-" + tone),
  );
  item.textContent = text;
  return item;
}

/** 状态/提示框：原版 .ssd-panel 结构与 card 类名，样式由 .ssd-tab-pane 内的 CSS 复刻 */
function statePanel(
  node: HTMLElement,
  variant: "loading" | "warn" | "danger" | "neutral",
): HTMLElement {
  const box = el("div", `ssd-panel-state ssd-panel--${variant} card`);
  const head = el("div", "ssd-panel-head");
  if (variant === "loading") {
    head.appendChild(el("span", "ssd-spinner ssd-spinner-sm"));
  } else {
    const icon = el(
      "span",
      "ssd-panel-icon ssd-panel-icon--" +
        (variant === "danger" ? "danger" : variant === "warn" ? "warn" : "info"),
    );
    icon.innerHTML =
      variant === "danger"
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>'
        : variant === "warn"
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3l9.5 16.5h-19z"/><path d="M12 9v5"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.5" r=".6" fill="currentColor"/></svg>';
    head.appendChild(icon);
  }
  box.appendChild(head);
  node.classList.add("ssd-panel-desc");
  box.appendChild(node);
  return box;
}

function stopText(stop: PanelStop | null): string | null {
  if (stop === "budget") {
    return tc(
      "本次扫描已到 45 秒上限，已取到的片仍显示",
      "Scan hit the 45s budget — scenes already fetched are shown",
    );
  }
  if (stop === "pages") {
    return tc(
      "已到单源 " + SCAN_MAX_PAGES + " 页上限",
      "Reached the " + SCAN_MAX_PAGES + "-page limit per source",
    );
  }
  return null;
}

export function mountPanel(pane: HTMLElement, kind: PanelKind, id: string): () => void {
  // 与原版同口径：打开详情页「发现」tab 时才对齐忽略名单（5 分钟节流 + rev 检查）
  void bootstrapIgnore();
  let seq = 0;
  let destroyed = false;
  let result: PanelResult | null = null;
  let loading = true;
  let error: string | null = null;
  let progress: { done: number; total: number } | null = null;
  let hostFilter = "";

  // 工具栏状态（原版 .filtered-list-toolbar 同口径）：搜索 / 排序 / 每页 / 发行时间范围 / 分页
  let search = "";
  let searchTimer = 0;
  let page = 1;
  let perPage = 40;
  type SortField = "DATE" | "TITLE" | "DURATION" | "PERFORMERS" | "POPULARITY";
  let sortField: SortField = "DATE";
  let sortDir: "ASC" | "DESC" = "DESC";
  let rangeKey: "default" | "7" | "30" | "365" | "all" | "custom" = "default";
  let rangeSince = "";
  /** 设置里的默认窗口：第一次成功取数后记下，范围切换不再依赖「当前结果」 */
  let baseWindow: PanelWindow | null = null;

  // 多选 / 视图 / 缩放（原版 tab 工具栏的后半段）
  let tabSelOn = false;
  let tabSelBusy = false;
  let tabSelProg = "";
  const tabSelKeys = new Set<string>();
  let displayMode: "grid" | "list" = "grid";
  try {
    displayMode = localStorage.getItem("ssdDisplayMode") === "list" ? "list" : "grid";
  } catch {
    displayMode = "grid";
  }
  let zoom = 1;
  /** 本次渲染出的本页条目：「全选本页」与 Esc 用 */
  let lastPageItems: SceneItem[] = [];

  // 标签筛选：按钮显示与「交源站」都读发现页同一份设备偏好（设置页写法在这一页之外）
  const prefs = readPagePrefs();
  const tagButtonOn = prefs.tagButton !== false;
  const askTagsOn = prefs.askTags === true;
  let rules: TagRules = newTagRules();
  /** 上次带标签问源站时「必须有」的签名：规则变了才重查 */
  let loadedSig = "";
  let reloadTimer = 0;

  const includeSig = (): string =>
    (rules.all ? "1|" : "0|") + Object.keys(rules.inc).sort().join("|");

  const root = el("div", "ssd-panel");
  const status = el("div", "ssd-panel-status ssd-find-note text-muted");
  // 1:1 Stash 原生 .filtered-list-toolbar 结构（第三方主题直接命中原生控件样式）
  const bar = el("div", "filtered-list-toolbar btn-toolbar ssd-panel-bar ssd-panel-toolbar");
  bar.setAttribute("role", "toolbar");
  const sourceSlot = el("span", "ssd-panel-srcslot");

  // ── 搜索：只筛已拉到的场景（与发现页搜索同一层，不回源） ───────────────
  const searchWrap = el("span", "clearable-input-group search-term-input ssd-panel-search");
  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "clearable-text-field form-control ssd-panel-input";
  const searchClear = el(
    "button",
    "clearable-text-field-clear btn btn-secondary ssd-clear-x",
    ICONS.close,
  );
  searchClear.type = "button";
  searchClear.tabIndex = -1;
  searchWrap.append(searchInput, searchClear);
  bar.appendChild(searchWrap);

  const tagFilter: TagFilterHandle | null = tagButtonOn
    ? mountTagFilter({
        native: true,
        onRules: (next) => {
          rules = next;
          page = 1;
          renderToolbar();
          renderBody();
          scheduleTagReload();
        },
      })
    : null;
  if (tagFilter !== null) bar.appendChild(tagFilter.el);

  // ── 发行时间范围：默认窗口 / 不限 / 自某日起（只影响这个 tab，会话内有效） ──
  const rangeWrap = el("span", "ssd-panel-range");
  const rangeSelect = document.createElement("select");
  rangeSelect.className = "btn-secondary form-control ssd-panel-select";
  for (const key of ["default", "7", "30", "365", "all", "custom"] as const) {
    const option = document.createElement("option");
    option.value = key;
    rangeSelect.appendChild(option);
  }
  const rangeDate = document.createElement("input");
  rangeDate.type = "date";
  rangeDate.className = "form-control ssd-panel-date";
  rangeDate.min = "1900-01-01";
  rangeDate.hidden = true;
  rangeWrap.append(rangeSelect, rangeDate);
  bar.appendChild(rangeWrap);

  // ── 排序：字段 + 方向（原版同一组五个字段；热度由源端排，本地没有这个数） ──
  const SORT_FIELDS: { value: SortField; zh: string; en: string }[] = [
    { value: "DATE", zh: "日期", en: "Date" },
    { value: "TITLE", zh: "标题", en: "Title" },
    { value: "DURATION", zh: "时长", en: "Duration" },
    { value: "PERFORMERS", zh: "演员数", en: "Performers" },
    { value: "POPULARITY", zh: "热度", en: "Popularity" },
  ];
  const sortWrap = el("span", "sort-by-select btn-group ssd-panel-sort");
  const sortSelect = document.createElement("select");
  sortSelect.className = "btn-secondary form-control ssd-panel-select";
  for (const field of SORT_FIELDS) {
    const option = document.createElement("option");
    option.value = field.value;
    sortSelect.appendChild(option);
  }
  const dirBtn = el("button", "btn btn-secondary ssd-panel-dir", ICONS.caretDown);
  dirBtn.type = "button";
  sortWrap.append(sortSelect, dirBtn);
  bar.appendChild(sortWrap);

  // ── 每页：原版 20 / 40 / 80 ────────────────────────────────────────────
  const perPageWrap = el("span", "page-size-selector ssd-panel-perpage");
  const perPageSelect = document.createElement("select");
  perPageSelect.className = "btn-secondary form-control ssd-panel-select";
  for (const value of [20, 40, 80]) {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = String(value);
    perPageSelect.appendChild(option);
  }
  perPageWrap.appendChild(perPageSelect);
  bar.appendChild(perPageWrap);

  // ── 多选入口 + 多选操作组（原版操作组在 toolbar 内、进入多选替换控件） ──
  const selBtn = el(
    "button",
    "btn btn-secondary ssd-tabsel-btn ssd-dp-selbtn ssd-panel-selbtn",
    ICONS.check,
  );
  selBtn.type = "button";
  bar.appendChild(selBtn);

  const selbar = el("div", "ssd-dp-selbar ssd-panel-selbar");
  const selCore = el("div", "ssd-panel-selcore btn-group");
  const selExit = el("button", "btn btn-secondary ssd-dp-selicon", ICONS.close);
  const selCount = el("span", "ssd-dp-selcount");
  const selAll = el("button", "btn btn-secondary ssd-dp-selicon", ICONS.check);
  selExit.type = "button";
  selAll.type = "button";
  selCore.append(selExit, selCount, selAll);
  const selIgnoreBtn = el("button", "btn btn-secondary ssd-dp-selact ssd-tabsel-ignore");
  const selImportBtn = el("button", "btn btn-primary ssd-dp-selact primary ssd-tabsel-import");
  selIgnoreBtn.type = "button";
  selImportBtn.type = "button";
  selbar.append(selCore, selIgnoreBtn, selImportBtn);
  selbar.hidden = true;
  bar.appendChild(selbar);

  // ── 网格 / 列表（本地持久化，原版同一把键） ─────────────────────────────
  const displayGroup = el("div", "btn-group ssd-dp-viewtoggle ssd-panel-display");
  const gridBtn = el("button", "btn btn-secondary", ICONS.grid);
  const listBtn = el("button", "btn btn-secondary", ICONS.list);
  gridBtn.type = "button";
  listBtn.type = "button";
  displayGroup.append(gridBtn, listBtn);
  bar.appendChild(displayGroup);
  // 全部源：原版没有的控件，位置放在刷新按钮左侧；刷新按钮仍在工具栏最末的可打断动作位置
  bar.appendChild(sourceSlot);

  // ── 刷新：清掉搜索与标签，重新问源站 ───────────────────────────────────
  const refreshBtn = el(
    "button",
    "btn btn-secondary ssd-tab-refresh ssd-dp-selbtn ssd-panel-refresh",
    ICONS.refresh,
  );
  refreshBtn.type = "button";
  bar.appendChild(refreshBtn);

  // ── 缩放：0-3，列表模式隐藏（原版同款） ────────────────────────────────
  const zoomWrap = el("div", "zoom-slider-container ssd-panel-zoom");
  const zoomInput = document.createElement("input");
  zoomInput.type = "range";
  zoomInput.className = "zoom-slider form-control-range ssd-panel-zoom-range";
  zoomInput.min = "0";
  zoomInput.max = "3";
  zoomInput.step = "1";
  zoomInput.value = String(zoom);
  zoomWrap.appendChild(zoomInput);
  bar.appendChild(zoomWrap);

  const body = el("div", "ssd-panel-body");
  root.append(status, bar, body);
  clear(pane);
  pane.appendChild(root);

  const stopSearchTimer = (): void => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
  };
  const applySearch = (): void => {
    stopSearchTimer();
    search = searchInput.value;
    page = 1;
    renderBody();
  };
  searchInput.addEventListener("input", (event) => {
    if ((event as InputEvent).isComposing === true) return;
    stopSearchTimer();
    searchTimer = window.setTimeout(applySearch, 250);
  });
  searchInput.addEventListener("compositionend", () => {
    stopSearchTimer();
    searchTimer = window.setTimeout(applySearch, 0);
  });
  searchClear.addEventListener("click", () => {
    searchInput.value = "";
    applySearch();
    searchInput.focus();
  });

  rangeSelect.addEventListener("change", () => {
    rangeKey = rangeSelect.value as typeof rangeKey;
    if (rangeKey === "custom") {
      if (rangeSince === "" && result !== null) rangeSince = result.defaultWindow.since ?? "";
      renderToolbar();
      if (rangeSince === "") {
        rangeDate.focus();
        return;
      }
    }
    page = 1;
    void load(true);
  });
  rangeDate.addEventListener("change", () => {
    const value = rangeDate.value;
    if (value === "" || value < "1900-01-01") {
      renderToolbar();
      return;
    }
    rangeSince = value;
    rangeKey = "custom";
    page = 1;
    void load(true);
  });

  sortSelect.addEventListener("change", () => {
    const next = sortSelect.value as SortField;
    if (next === sortField) return;
    const wasPopularity = sortField === "POPULARITY";
    sortField = next;
    // 原版 changeSortField：热度只有「最多人匹配在前」，切过去强制降序；
    // 选「演员数」的动机多是找单人场景，切过去默认少→多
    if (next === "POPULARITY") sortDir = "DESC";
    else if (next === "PERFORMERS" && sortDir !== "ASC") sortDir = "ASC";
    page = 1;
    renderToolbar();
    // 热度只能由源端排，进出热度都要重新问源站；其余字段本地就有全量，直接重排
    if (next === "POPULARITY" || wasPopularity) void load(true);
    else renderBody();
  });
  dirBtn.addEventListener("click", () => {
    if (sortField === "POPULARITY") return;
    sortDir = sortDir === "ASC" ? "DESC" : "ASC";
    page = 1;
    renderToolbar();
    renderBody();
  });
  perPageSelect.addEventListener("change", () => {
    perPage = Number.parseInt(perPageSelect.value, 10) || 40;
    page = 1;
    renderBody();
  });

  // ── 多选 / 视图 / 刷新 / 缩放 ──────────────────────────────────────────
  function panelKey(item: SceneItem): string {
    return `${item.host}:${item.id}`;
  }

  function endpointOf(host: string): string {
    return result?.sources.find((source) => source.host === host)?.endpoint ?? "";
  }

  function selectedPanelItems(): SceneItem[] {
    if (result === null) return [];
    return result.items.filter((item) => tabSelKeys.has(panelKey(item)));
  }

  function togglePanelSel(item: SceneItem): void {
    const key = panelKey(item);
    if (tabSelKeys.has(key)) tabSelKeys.delete(key);
    else tabSelKeys.add(key);
    renderBody();
  }

  function exitTabSel(): void {
    if (!tabSelOn || tabSelBusy) return;
    tabSelOn = false;
    tabSelKeys.clear();
    tabSelProg = "";
    renderToolbar();
    renderBody();
  }

  function enterTabSel(): void {
    if (tabSelOn) return;
    tabSelOn = true;
    renderToolbar();
    renderBody();
  }

  function selectAllPage(): void {
    if (lastPageItems.length === 0) return;
    const keys = lastPageItems.map((item) => panelKey(item));
    if (keys.every((key) => tabSelKeys.has(key))) {
      for (const key of keys) tabSelKeys.delete(key);
    } else {
      for (const key of keys) tabSelKeys.add(key);
    }
    renderBody();
  }

  async function importSelectedPanel(): Promise<void> {
    if (tabSelBusy) return;
    const items = selectedPanelItems();
    if (items.length === 0) return;
    tabSelBusy = true;
    tabSelProg = tc("准备中…", "Preparing…");
    renderToolbar();
    const codeDedupe = await readSettings()
      .then((settings) => settings.codeDedupe)
      .catch(() => false);
    let batch: BatchSceneImportResult;
    try {
      batch = await importScenesBatch(items, (item) => endpointOf(item.host), {
        codeDedupe,
        ownedKeys: new Set<string>(),
        onProgress: (done, total) => {
          tabSelProg = tc(done + "/" + total + " 入库中…", "importing " + done + "/" + total + "…");
          renderToolbar();
        },
        onImported: (item, localId) => {
          item.inLib = localId === "" ? {} : { id: localId };
        },
      });
    } catch (cause) {
      tabSelBusy = false;
      tabSelProg = "";
      renderToolbar();
      showToast({
        text:
          tc("入库失败：", "Import failed: ") +
          (cause instanceof AppError ? cause.message : describeError(cause)),
        duration: 7000,
      });
      return;
    }
    tabSelBusy = false;
    tabSelProg = "";
    tabSelKeys.clear();
    for (const item of batch.failed) tabSelKeys.add(panelKey(item));
    tabSelOn = batch.failed.length > 0;
    renderToolbar();
    renderBody();
    const parts = [tc("入库 " + batch.ok + " 部", batch.ok + " added")];
    if (batch.skip > 0) {
      parts.push(tc("跳过 " + batch.skip + " 部已在库", batch.skip + " already linked"));
    }
    if (batch.failed.length > 0) {
      parts.push(tc(batch.failed.length + " 部失败", batch.failed.length + " failed"));
    }
    showToast({ text: parts.join(" · "), duration: batch.failed.length > 0 ? 8000 : 5000 });
  }

  function ignoreSelectedPanel(): void {
    if (tabSelBusy) return;
    const keys: string[] = [];
    let already = 0;
    for (const item of selectedPanelItems()) {
      const endpoint = endpointOf(item.host);
      if (endpoint === "" || item.id === "") continue;
      if (isSceneIgnored(endpoint, item.id)) {
        already += 1;
        continue;
      }
      ignoreScene(endpoint, item.id, sceneIgnoreRecord(item));
      keys.push(ignoreKey(endpoint, item.id));
    }
    tabSelOn = false;
    tabSelKeys.clear();
    renderToolbar();
    renderBody();
    if (keys.length === 0) {
      showToast({
        text:
          already > 0
            ? tc(
                "选中的 " + already + " 部都已在忽略列表里",
                "Selected " + already + " scenes are already ignored",
              )
            : tc("没有可忽略的场景", "No scenes to ignore"),
      });
      return;
    }
    showToast({
      text:
        tc("已忽略 " + keys.length + " 部场景", keys.length + " scenes ignored") +
        (already > 0
          ? tc(" · " + already + " 部已在列表，跳过", " · " + already + " already ignored")
          : ""),
      actionText: tc("撤销", "Undo"),
      duration: 6000,
      onAction: () => {
        for (const key of keys) unignore("scenes", key);
        renderBody();
      },
    });
  }

  function setDisplayMode(mode: "grid" | "list"): void {
    if (displayMode === mode) return;
    displayMode = mode;
    try {
      localStorage.setItem("ssdDisplayMode", mode);
    } catch {
      // 隐私模式写不进就只在本次会话生效
    }
    renderToolbar();
    renderBody();
  }

  function refreshPanel(): void {
    stopSearchTimer();
    searchInput.value = "";
    search = "";
    page = 1;
    rules = newTagRules();
    tagFilter?.close();
    void load(true);
  }

  selBtn.addEventListener("click", () => (tabSelOn ? exitTabSel() : enterTabSel()));
  selExit.addEventListener("click", exitTabSel);
  selAll.addEventListener("click", selectAllPage);
  selIgnoreBtn.addEventListener("click", ignoreSelectedPanel);
  selImportBtn.addEventListener("click", () => void importSelectedPanel());
  gridBtn.addEventListener("click", () => setDisplayMode("grid"));
  listBtn.addEventListener("click", () => setDisplayMode("list"));
  refreshBtn.addEventListener("click", refreshPanel);
  zoomInput.addEventListener("input", () => {
    zoom = Number.parseInt(zoomInput.value, 10) || 0;
    const grid = body.querySelector<HTMLElement>(".ssd-panel-grid");
    if (grid !== null) grid.dataset.zoom = String(zoom);
    layoutGrid();
  });

  /** 卡片列数：照原版公式按容器宽 + 档位算，窄屏单列（原版 layoutCardGrid） */
  function layoutGrid(): void {
    const grid = body.querySelector<HTMLElement>(".ssd-panel-grid");
    if (grid === null) return;
    const cols = cardColumns(grid.clientWidth, zoom, window.innerWidth);
    grid.style.setProperty("--ssd-panel-cols", String(cols));
  }
  const onResize = (): void => {
    layoutGrid();
    syncStickyEnv();
  };
  syncStickyEnv();
  window.addEventListener("resize", onResize);
  const onTabKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !tabSelOn) return;
    // 场景弹窗在最上面：Esc 先关它，别把下层多选一起退掉
    if (document.querySelector(".ssd-modal") !== null) return;
    event.preventDefault();
    exitTabSel();
  };
  document.addEventListener("keydown", onTabKey);

  function renderStatus(): void {
    clear(status);
    if (loading) {
      status.appendChild(
        statusItem(
          progress !== null && progress.total > 0
            ? tc(
                "扫描中 " + progress.done + "/" + progress.total + " 源",
                "Scanning " + progress.done + "/" + progress.total + " sources",
              )
            : tc("正在读取源配置…", "Reading source configuration…"),
        ),
      );
    }

    if (result !== null) {
      const linked = result.sources.filter(
        (source) => source.ids.length > 0 && !source.unsupported,
      ).length;
      status.appendChild(
        statusItem(
          tc(
            "已扫 " + linked + " 个源 · " + result.items.length + " 条",
            linked + " source(s) · " + result.items.length + " scene(s)",
          ),
        ),
      );
      const stopped = stopText(result.stopped);
      if (stopped !== null) status.appendChild(statusItem(stopped, "warn"));
      for (const source of result.sources) {
        if (source.error !== null) {
          status.appendChild(statusItem(source.name + "：" + source.error, "error"));
        }
        if (source.missingTags.length > 0) {
          status.appendChild(
            statusItem(
              tc(
                source.name + "：缺少标签「" + source.missingTags.join("、") + "」· 已跳过",
                source.name + ": no tag " + source.missingTags.join(", ") + " · skipped",
              ),
              "warn",
            ),
          );
        }
      }
    }

    if (error !== null) status.appendChild(statusItem(error, "error"));
  }

  /** 当前源过滤之后的场景（标签筛选之前，标签面板的计数取这一层） */
  function hostFiltered(): SceneItem[] {
    if (result === null) return [];
    // 已入库（含刚批量入库）与已忽略的不再出现（原版 getSearchFilteredMissing 同口径）
    const base = result.items.filter(
      (item) => item.inLib === undefined && !isSceneIgnored(endpointOf(item.host), item.id),
    );
    return hostFilter === "" ? base : base.filter((item) => item.host === hostFilter);
  }

  function tagFiltering(): boolean {
    return tagFilter !== null && isTagActive(rules);
  }

  /** 规则变了：带标签问过源站的那一轮作废，防抖后带新规则重查（排除仍旧本地筛） */
  function scheduleTagReload(): void {
    if (!askTagsOn) return;
    const sig = includeSig();
    if (sig === loadedSig) return;
    window.clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(() => {
      reloadTimer = 0;
      if (destroyed || includeSig() === loadedSig) return;
      void load(true);
    }, 600);
  }

  function renderToolbar(): void {
    clear(sourceSlot);
    const current = result;
    const linkedSources =
      current === null
        ? []
        : current.sources.filter((source) => source.ids.length > 0 && !source.unsupported);
    // 原版只在「有卡片可筛」或「筛完为空」时显示工具栏；未关联 / 无源时整行收起
    bar.hidden = current === null || current.unlinked || linkedSources.length === 0;

    searchInput.placeholder = tc("搜索…", "Search…");
    searchInput.setAttribute("aria-label", tc("搜索场景", "Search scenes"));
    searchClear.title = tc("清除搜索", "Clear search");
    searchClear.setAttribute("aria-label", searchClear.title);
    searchClear.classList.toggle("on", searchInput.value !== "");

    const defaultDays = current?.defaultWindow.recentDays ?? baseWindow?.recentDays ?? 0;
    const rangeLabels = [
      defaultDays > 0
        ? tc("近 " + defaultDays + " 天", "Past " + defaultDays + " days")
        : tc("不限时间（默认）", "All time (default)"),
      tc("近一周", "Past week"),
      tc("近一个月", "Past month"),
      tc("近一年", "Past year"),
      tc("不限时间", "All time"),
      rangeSince !== ""
        ? tc("自 " + rangeSince + " 起", "Since " + rangeSince)
        : tc("自某日起…", "Since…"),
    ];
    rangeLabels.forEach((label, index) => {
      const option = rangeSelect.options[index];
      if (option !== undefined) option.textContent = label;
    });
    rangeSelect.title = tc("发行时间范围", "Release-date range");
    rangeSelect.setAttribute("aria-label", rangeSelect.title);
    rangeSelect.value = rangeKey;
    rangeDate.hidden = rangeKey !== "custom";
    if (rangeKey === "custom" && rangeDate.value !== rangeSince) rangeDate.value = rangeSince;

    SORT_FIELDS.forEach((field, index) => {
      const option = sortSelect.options[index];
      if (option !== undefined) option.textContent = tc(field.zh, field.en);
    });
    sortSelect.title = tc("排序字段", "Sort field");
    sortSelect.setAttribute("aria-label", sortSelect.title);
    sortSelect.value = sortField;
    const ascending = sortDir === "ASC";
    dirBtn.classList.toggle("is-asc", ascending);
    // 热度只有「最多人匹配在前」一种方向：方向按钮禁用（原版同款）
    const popularity = sortField === "POPULARITY";
    dirBtn.disabled = popularity;
    dirBtn.classList.toggle("is-disabled", popularity);
    dirBtn.title = popularity
      ? tc("热度只有「多→少」", "Popularity is always highest-first")
      : ascending
        ? tc("升序", "Ascending")
        : tc("降序", "Descending");
    dirBtn.setAttribute("aria-label", dirBtn.title);

    perPageSelect.title = tc("每页数量", "Per page");
    perPageSelect.setAttribute("aria-label", perPageSelect.title);
    perPageSelect.value = String(perPage);

    // 多选态：整行原地变身（原版同款）——搜索 / 范围 / 排序 / 每页 / 源过滤 /
    // 刷新 / 缩放 / 多选入口收起，只留标签、操作组与网格·列表。
    bar.classList.toggle("is-selecting", tabSelOn);
    searchWrap.hidden = tabSelOn;
    rangeWrap.hidden = tabSelOn;
    sortWrap.hidden = tabSelOn;
    perPageWrap.hidden = tabSelOn;
    sourceSlot.hidden = tabSelOn;
    refreshBtn.hidden = tabSelOn;
    zoomWrap.hidden = tabSelOn || displayMode === "list";
    selBtn.hidden = tabSelOn;
    selBtn.classList.toggle("on", tabSelOn);
    selbar.hidden = !tabSelOn;

    selExit.title = tc("退出多选（Esc）", "Exit selection (Esc)");
    selExit.setAttribute("aria-label", selExit.title);
    if (tabSelBusy) {
      selCount.textContent = tabSelProg;
    } else {
      const strong = el("b");
      strong.textContent = String(tabSelKeys.size);
      selCount.replaceChildren(strong);
    }
    const pageKeys = lastPageItems.map((item) => panelKey(item));
    const allOn = pageKeys.length > 0 && pageKeys.every((key) => tabSelKeys.has(key));
    selAll.title = allOn
      ? tc("取消全选", "Deselect this page")
      : tc("全选本页", "Select this page");
    selAll.setAttribute("aria-label", selAll.title);
    selIgnoreBtn.textContent = tc("忽略", "Ignore");
    selIgnoreBtn.disabled = tabSelBusy || tabSelKeys.size === 0;
    selImportBtn.textContent = tc("入库", "Add");
    selImportBtn.disabled = tabSelBusy || tabSelKeys.size === 0;
    selBtn.title = tabSelOn ? tc("退出多选（Esc）", "Exit selection (Esc)") : tc("多选", "Select");
    selBtn.setAttribute("aria-label", selBtn.title);

    gridBtn.classList.toggle("on", displayMode === "grid");
    listBtn.classList.toggle("on", displayMode === "list");
    gridBtn.setAttribute("aria-pressed", displayMode === "grid" ? "true" : "false");
    listBtn.setAttribute("aria-pressed", displayMode === "list" ? "true" : "false");
    gridBtn.title = tc("网格显示", "Grid view");
    gridBtn.setAttribute("aria-label", gridBtn.title);
    listBtn.title = tc("列表显示", "List view");
    listBtn.setAttribute("aria-label", listBtn.title);
    refreshBtn.title = tc("重新查询 stash-box", "Re-query stash-box");
    refreshBtn.setAttribute("aria-label", tc("刷新", "Refresh"));
    zoomInput.value = String(zoom);
    zoomInput.title = tc("卡片大小", "Card size");
    zoomInput.setAttribute("aria-label", zoomInput.title);

    if (current !== null && linkedSources.length > 1) {
      sourceSlot.appendChild(sourceFilterControl(linkedSources));
    }
    if (tagFilter !== null) {
      tagFilter.update({
        rules,
        options: collectTags(
          hostFiltered().map((item) => item.tags),
          rules,
        ),
      });
    }
  }

  function sourceStates(sources: readonly PanelSourceState[]): HTMLElement {
    const row = el("div", "ssd-panel-sources");
    for (const source of sources) {
      const linked = source.ids.length > 0;
      const chip = el("span", "badge badge-secondary ssd-panel-source");
      chip.classList.toggle("is-off", !linked || source.unsupported);
      chip.classList.toggle("is-error", source.error !== null);
      const state = source.unsupported
        ? tc("不支持按工作室查询", "studio queries unsupported")
        : source.missingTags.length > 0
          ? tc("缺少标签 · 已跳过", "tag missing · skipped")
          : (source.error ?? (linked ? tc("已关联", "linked") : tc("未关联", "not linked")));
      chip.textContent = source.name + "：" + state;
      if (source.error !== null) chip.title = source.error;
      else if (source.missingTags.length > 0) {
        chip.title = tc(
          "源上缺少标签「" + source.missingTags.join("、") + "」",
          "Source has no tag " + source.missingTags.join(", "),
        );
      }
      row.appendChild(chip);
    }
    return row;
  }

  function unlinkedBlock(): HTMLElement {
    const box = el("div", "ssd-panel-unlinked");
    const text = el("p", "");
    if (kind === "performer") {
      text.textContent = tc(
        "这位演员还没有 stash-box 编号，无法在源站上找片。",
        "This performer has no stash-box id yet, so the sources can't be searched.",
      );
    } else {
      text.textContent = tc(
        "这个工作室还没有 stash-box 编号。先在 Stash 里给它建好链接，这里就能扫到片。",
        "This studio has no stash-box id yet. Link it in Stash and its scenes will show here.",
      );
    }
    box.appendChild(text);
    if (kind === "performer") {
      const button = el("button", "ssd-panel-link");
      button.type = "button";
      button.textContent = tc("在源上查找", "Find on sources");
      button.addEventListener("click", () => {
        if (result !== null) openCandidates(result);
      });
      box.appendChild(button);
    }
    return box;
  }

  function sourceFilterControl(sources: readonly PanelSourceState[]): HTMLElement {
    const label = el("label", "ssd-panel-filter");
    const text = el("span", "ssd-panel-filter-label");
    text.textContent = tc("源", "Source");
    const select = document.createElement("select");
    select.className = "btn-secondary form-control ssd-panel-select";
    const all = document.createElement("option");
    all.value = "";
    all.textContent = tc("全部源", "All sources");
    select.appendChild(all);
    for (const source of sources) {
      const option = document.createElement("option");
      option.value = source.host;
      option.textContent = source.name + " (" + source.items.length + ")";
      select.appendChild(option);
    }
    select.value = hostFilter;
    select.addEventListener("change", () => {
      hostFilter = select.value;
      page = 1;
      renderBody();
    });
    label.append(text, select);
    return label;
  }

  /** 搜索：标题 / 番号 / 简介 / 工作室 / 导演 / 演员 / 标签 / 源名（原版同口径） */
  function matchesPanelQuery(
    item: SceneItem,
    needle: string,
    sources: readonly PanelSourceState[],
  ): boolean {
    const boxName = sources.find((source) => source.host === item.host)?.name ?? "";
    const haystack = [
      item.title,
      item.code,
      item.details,
      item.studio,
      item.director,
      item.performers.map((performer) => performer.name).join(" "),
      item.tags.join(" "),
      boxName,
    ]
      .filter((value) => value !== "")
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  }

  /** 本地排序（与原版 sortCachedMissing 同口径：空值恒沉底，与方向无关）
   *  热度不参与：源端已经按匹配人数排好，本地重排会打乱源端位次 */
  function sortPanelScenes(list: readonly SceneItem[]): SceneItem[] {
    if (sortField === "POPULARITY") return list.slice();
    const sign = sortDir === "ASC" ? 1 : -1;
    const keyOf = (item: SceneItem): string | number =>
      sortField === "TITLE"
        ? item.title || item.code
        : sortField === "DURATION"
          ? item.duration
          : sortField === "PERFORMERS"
            ? item.performers.length
            : item.releaseDate;
    return list.slice().sort((a, b) => {
      const ka = keyOf(a);
      const kb = keyOf(b);
      const ea = ka === "" || ka === 0;
      const eb = kb === "" || kb === 0;
      if (ea && eb) return 0;
      if (ea) return 1;
      if (eb) return -1;
      if (typeof ka === "number" && typeof kb === "number") return (ka - kb) * sign;
      return String(ka).localeCompare(String(kb)) * sign;
    });
  }

  /** 搜索把缓存筛空：给一条能自救的空态（清除搜索） */
  function filteredEmptyBlock(text: string): HTMLElement {
    const wrap = el("div", "ssd-panel-empty");
    wrap.appendChild(stateBox(text));
    const clearSearch = el("button", "ssd-panel-link");
    clearSearch.type = "button";
    clearSearch.textContent = tc("清除搜索", "Clear search");
    clearSearch.addEventListener("click", () => {
      searchInput.value = "";
      applySearch();
    });
    wrap.appendChild(clearSearch);
    return wrap;
  }

  function goPage(next: number, pages: number): void {
    page = Math.max(1, Math.min(next, pages));
    renderBody();
  }

  /** 详情页发现 tab 的场景详情弹窗：原版动作（忽略 / 入库 / 找资源）就地接到当前 tab */
  function openPanelScene(item: SceneItem, anchor?: HTMLElement): void {
    const endpoint = endpointOf(item.host);
    const actions: SceneDialogActions = {
      ignore: () => {
        if (endpoint === "" || item.id === "") return;
        if (!isSceneIgnored(endpoint, item.id)) {
          ignoreScene(endpoint, item.id, sceneIgnoreRecord(item));
        }
        renderToolbar();
        renderBody();
        showToast({ text: tc("已忽略 1 部场景", "1 scene ignored") });
      },
      find: (host, onBusy) =>
        mountFindSection(host, {
          scene: item,
          endpoint,
          ...(onBusy === undefined ? {} : { onBusy }),
        }),
      add: () => {
        if (endpoint === "") return;
        void (async () => {
          const codeDedupe = await readSettings()
            .then((settings) => settings.codeDedupe)
            .catch(() => false);
          try {
            const batch = await importScenesBatch([item], () => endpoint, {
              codeDedupe,
              ownedKeys: new Set<string>(),
              onImported: (scene, localId) => {
                scene.inLib = localId === "" ? {} : { id: localId };
              },
            });
            if (batch.ok > 0) {
              showToast({ text: tc("已入库 1 部", "1 added") });
            } else if (batch.skip > 0) {
              showToast({ text: tc("已在库中", "Already linked") });
            } else {
              showToast({ text: tc("入库失败", "Import failed"), duration: 7000 });
            }
            renderToolbar();
            renderBody();
          } catch (cause) {
            showToast({
              text:
                tc("入库失败：", "Import failed: ") +
                (cause instanceof AppError ? cause.message : describeError(cause)),
              duration: 7000,
            });
          }
        })();
      },
    };
    openSceneDialog(item, {
      ...(anchor === undefined ? {} : { anchor }),
      actions,
      surface: "tab",
    });
  }

  /** 底部翻页：上一页 / 页号窗口 / 下一页（原版 .pagination 同结构） */
  function panelPager(pages: number): HTMLElement {
    const wrap = el("div", "ssd-pager ssd-panel-pager is-dock");
    const prev = el("button", "ssd-pagebtn", "‹");
    prev.type = "button";
    prev.title = tc("上一页", "Previous");
    prev.setAttribute("aria-label", prev.title);
    prev.disabled = page <= 1;
    prev.addEventListener("click", () => goPage(page - 1, pages));
    wrap.appendChild(prev);

    const start = Math.max(1, Math.min(page - 2, pages - 4));
    const end = Math.min(pages, start + 4);
    for (let index = start; index <= end; index += 1) {
      const button = el("button", "ssd-pagebtn" + (index === page ? " on" : ""));
      button.type = "button";
      button.textContent = String(index);
      button.title = tc("第 " + index + " 页", "Page " + index);
      button.setAttribute("aria-label", button.title);
      if (index === page) {
        button.setAttribute("aria-current", "page");
        button.disabled = true;
      } else {
        button.addEventListener("click", () => goPage(index, pages));
      }
      wrap.appendChild(button);
    }

    const next = el("button", "ssd-pagebtn", "›");
    next.type = "button";
    next.title = tc("下一页", "Next");
    next.setAttribute("aria-label", next.title);
    next.disabled = page >= pages;
    next.addEventListener("click", () => goPage(page + 1, pages));
    wrap.appendChild(next);
    return wrap;
  }

  /** 这一轮要用的窗口：默认返回 undefined（沿用设置里的默认窗口） */
  function rangeWindow(): PanelWindow | undefined {
    if (baseWindow === null || rangeKey === "default") return undefined;
    if (rangeKey === "all") return { ...baseWindow, since: null, recentDays: 0 };
    if (rangeKey === "7" || rangeKey === "30" || rangeKey === "365") {
      // 原版 drCutoff：按天数算本地日历日的起点（近一周 = today-7）
      const days = Number.parseInt(rangeKey, 10);
      const since = windowStart(days, baseWindow.today);
      if (since === null) return undefined;
      return { ...baseWindow, since, recentDays: days };
    }
    if (rangeKey === "custom" && rangeSince !== "") {
      return { ...baseWindow, since: rangeSince, recentDays: 0 };
    }
    return undefined;
  }

  function renderBody(): void {
    clear(body);
    pane.classList.toggle("is-selecting", tabSelOn);
    // 先画工具栏（「全选本页」的标题要读上一屏的本页条目），再清空本页缓存
    renderToolbar();
    lastPageItems = [];

    if (loading) {
      body.appendChild(
        statePanel(loadingBox(tc("正在扫描源站…", "Scanning the sources…")), "loading"),
      );
      return;
    }
    if (result === null) {
      body.appendChild(
        statePanel(
          errorBox(error ?? tc("取数失败", "Failed to load"), () => void load()),
          "danger",
        ),
      );
      return;
    }

    const current = result;
    const windowLabel = panelWindowLabel(current.window);
    const info = el("div", "ssd-panel-window");
    const customSince = rangeKey === "custom" && rangeSince !== "";
    info.textContent = tc(
      customSince ? windowLabel.zh.replace("全部时间", "自 " + rangeSince + " 起") : windowLabel.zh,
      customSince ? windowLabel.en.replace("all time", "since " + rangeSince) : windowLabel.en,
    );
    body.appendChild(info);

    const linkedSources = current.sources.filter(
      (source) => source.ids.length > 0 && !source.unsupported,
    );
    const anyUnsupported = current.sources.some((source) => source.unsupported);
    const needsSourceState =
      current.sources.length === 0 ||
      current.sources.some(
        (source) => source.ids.length === 0 || source.error !== null || source.unsupported,
      );
    if (needsSourceState) body.appendChild(sourceStates(current.sources));

    if (current.sources.length === 0) {
      body.appendChild(
        statePanel(
          stateBox(
            tc(
              "还没有配置 stash-box 源。先在 Stash 设置里添加一个源。",
              "No stash-box source configured yet. Add one in Stash settings.",
            ),
          ),
          "warn",
        ),
      );
      return;
    }

    if (current.unlinked) {
      body.appendChild(statePanel(unlinkedBlock(), "neutral"));
      return;
    }

    if (linkedSources.length === 0) {
      body.appendChild(
        statePanel(
          stateBox(
            anyUnsupported
              ? tc(
                  "已关联的源暂不支持这类查询",
                  "The linked sources don't support this kind of query yet",
                )
              : tc("已关联的源上都没有这个工作室", "None of the linked sources has this studio"),
          ),
          "warn",
        ),
      );
      return;
    }

    const wanted = hostFiltered();
    const tagOn = tagFiltering();
    const needle = search.trim().toLowerCase();
    const searched =
      needle === ""
        ? wanted
        : wanted.filter((item) => matchesPanelQuery(item, needle, current.sources));
    const shown = sortPanelScenes(
      tagOn ? searched.filter((item) => tagMatches(item.tags, rules)) : searched,
    );

    if (shown.length === 0) {
      if (tagOn && wanted.length > 0) {
        body.appendChild(
          statePanel(
            stateBox(tc("没有符合标签筛选的新作品", "No new scenes match the tag filter")),
            "neutral",
          ),
        );
        return;
      }
      if (needle !== "") {
        body.appendChild(
          statePanel(
            filteredEmptyBlock(
              tc(
                "没有匹配「" + search.trim() + "」的场景",
                'No scenes match "' + search.trim() + '"',
              ),
            ),
            "neutral",
          ),
        );
        return;
      }
      const failed = linkedSources.every((source) => source.error !== null);
      body.appendChild(
        statePanel(
          failed
            ? errorBox(
                tc("源站都没有取到数据", "None of the sources returned data"),
                () => void load(),
              )
            : stateBox(
                tc(
                  "已关联的源上没有未拥有的场景",
                  "No scenes left to discover on the linked sources",
                ),
              ),
          failed ? "danger" : "neutral",
        ),
      );
      return;
    }

    const pages = Math.max(1, Math.ceil(shown.length / perPage));
    if (page > pages) page = pages;
    const start = (page - 1) * perPage;
    const pageItems = shown.slice(start, start + perPage);
    lastPageItems = pageItems;

    // 计数行：与原版一致 —— 有搜索 / 标签时写「匹配 N / M 个」
    const countInfo = el(
      "div",
      "ssd-count-info ssd-count-line filter-container paginationIndex center-text text-muted ssd-panel-count",
    );
    countInfo.textContent =
      needle !== "" || tagOn
        ? tc(
            "第 " +
              page +
              " / " +
              pages +
              " 页 · 匹配 " +
              shown.length +
              " / " +
              wanted.length +
              " 个",
            "Page " +
              page +
              " of " +
              pages +
              " · " +
              shown.length +
              " matched / " +
              wanted.length +
              " found",
          )
        : tc(
            "第 " + page + " / " + pages + " 页 · 共 " + shown.length + " 个",
            "Page " + page + " of " + pages + " · " + shown.length + " total",
          );
    body.appendChild(countInfo);

    const nameOf =
      linkedSources.length > 1
        ? (host: string): string =>
            current.sources.find((source) => source.host === host)?.name ?? host
        : undefined;
    const selectionOptions = {
      selecting: tabSelOn,
      isSelected: (item: SceneItem) => tabSelKeys.has(panelKey(item)),
      onToggleSelect: togglePanelSel,
    };
    if (displayMode === "list") {
      body.appendChild(
        panelSceneRows(pageItems, current.today, {
          ...selectionOptions,
          onOpen: openPanelScene,
        }),
      );
    } else {
      body.appendChild(
        panelCardGrid(pageItems, current.today, {
          ...selectionOptions,
          zoom,
          onOpen: openPanelScene,
          ...(nameOf === undefined ? {} : { sourceNameOf: nameOf }),
        }),
      );
    }
    if (pages > 1) body.appendChild(panelPager(pages));
    // 网格挂上后再算列数：pane 隐藏时容器宽为 0，等激活会再排一次
    window.requestAnimationFrame(() => layoutGrid());
  }

  async function load(keepHost = false): Promise<void> {
    const current = ++seq;
    // 窗口范围要按「上一轮结果」算：下面会把 result 清空
    const windowOverride = rangeWindow();
    loading = true;
    error = null;
    result = null;
    progress = null;
    if (!keepHost) hostFilter = "";
    renderStatus();
    renderBody();

    try {
      const next = await loadPanel(
        kind,
        id,
        {
          onProgress: (done, total) => {
            if (current !== seq) return;
            progress = { done, total };
            renderStatus();
          },
        },
        tagFilter === null ? null : { rules, askTags: askTagsOn },
        {
          ...(windowOverride === undefined ? {} : { window: windowOverride }),
          sort: sortField,
          direction: sortDir,
        },
      );
      if (current !== seq || destroyed) return;
      result = next;
      baseWindow = next.defaultWindow;
      loading = false;
      loadedSig = includeSig();
    } catch (cause) {
      if (current !== seq || destroyed) return;
      loading = false;
      error = cause instanceof AppError ? cause.message : describeError(cause);
    }
    renderStatus();
    renderBody();
  }

  function candidateRow(
    candidate: PerformerCandidate,
    onPick: (candidate: PerformerCandidate) => void,
  ): HTMLElement {
    const row = el("div", "ssd-candidate");
    const main = el("div", "ssd-candidate-main");
    const name = el("strong", "ssd-candidate-name");
    name.textContent = candidate.performer.name;
    const meta = el("span", "ssd-candidate-meta");
    meta.textContent = [
      candidate.box.name || candidate.box.host || candidate.box.endpoint,
      candidate.box.endpoint,
      candidate.performer.id,
    ]
      .filter((text) => text !== "")
      .join(" · ");
    main.append(name, meta);
    row.appendChild(main);

    const pick = el("button", "ssd-panel-link");
    pick.type = "button";
    pick.textContent = candidate.already ? tc("已关联", "Linked") : tc("选择", "Choose");
    pick.disabled = candidate.already;
    pick.addEventListener("click", () => {
      if (result === null) return;
      onPick(candidate);
    });
    row.appendChild(pick);
    return row;
  }

  function openCandidates(current: PanelResult): void {
    const dialogBody = el("div", "ssd-panel-dialog");
    dialogBody.append(
      modalTitle(tc("在源站上查找「" + current.name + "」", 'Find "' + current.name + '"')),
      loadingBox(tc("正在源站按名字查找…", "Looking up the name on the sources…")),
    );
    const dialog = openDialog({
      label: tc("在源上查找演员", "Find performer on sources"),
      body: dialogBody,
      className: "ssd-panel-candidate-dialog",
    });

    findPerformerCandidates(current.name, current.links)
      .then((search: CandidateSearch) => {
        if (!dialog.element.isConnected) return;
        clear(dialogBody);
        dialogBody.appendChild(modalTitle(tc("选择要关联的源", "Pick the source to link")));
        if (search.candidates.length === 0) {
          dialogBody.appendChild(
            stateBox(tc("没有在源站上找到同名演员", "No performer with this name was found")),
          );
        } else {
          const list = el("div", "ssd-candidate-list");
          for (const candidate of search.candidates) {
            list.appendChild(
              candidateRow(candidate, (picked) => {
                dialog.close();
                openConfirm(current, picked);
              }),
            );
          }
          dialogBody.appendChild(list);
        }
        if (search.errors.length > 0) {
          const errors = el("div", "ssd-panel-candidate-errors");
          for (const item of search.errors) {
            errors.appendChild(statusItem(item.name + "：" + item.message, "error"));
          }
          dialogBody.appendChild(errors);
        }
      })
      .catch((cause: unknown) => {
        if (!dialog.element.isConnected) return;
        clear(dialogBody);
        dialogBody.append(
          modalTitle(tc("查找失败", "Lookup failed")),
          statusItem(cause instanceof AppError ? cause.message : describeError(cause), "error"),
        );
      });
  }

  function openConfirm(current: PanelResult, candidate: PerformerCandidate): void {
    const sourceName = candidate.box.name || candidate.box.host || candidate.box.endpoint;
    const dialogBody = el("div", "ssd-panel-dialog");
    dialogBody.appendChild(modalTitle(tc("确认写入编号", "Confirm the stash-box link")));

    const text = el("p", "ssd-panel-confirm-text");
    text.textContent = tc(
      "将把「" + candidate.performer.name + "」写入为以下源上的演员编号，之后重新扫描：",
      'This will link "' + candidate.performer.name + '" to the performer id below, then rescan:',
    );
    const detail = el("div", "ssd-panel-confirm-id");
    detail.textContent = sourceName + " · " + candidate.box.endpoint;
    const id = el("div", "ssd-panel-confirm-id");
    id.textContent = candidate.performer.id;
    const note = el("p", "ssd-panel-confirm-text");
    note.textContent = tc(
      "其它源已有的关联会保留；取消则不改库。",
      "Links on other sources are kept. Cancel leaves the library untouched.",
    );
    dialogBody.append(text, detail, id, note);

    const acts = el("div", "ssd-panel-acts");
    const cancel = el("button", "ssd-panel-link");
    cancel.type = "button";
    cancel.textContent = tc("取消", "Cancel");
    const confirm = el("button", "ssd-panel-link is-primary");
    confirm.type = "button";
    confirm.textContent = tc("写入", "Write");
    acts.append(cancel, confirm);
    dialogBody.appendChild(acts);

    const dialog = openDialog({
      label: tc("确认关联", "Confirm link"),
      body: dialogBody,
      className: "ssd-panel-confirm-dialog",
    });
    cancel.addEventListener("click", () => dialog.close());

    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      cancel.disabled = true;
      confirm.textContent = tc("写入中…", "Writing…");
      void linkPerformerToSource(current.id, current.links, candidate)
        .then((links) => {
          current.links = links;
          dialog.close();
          showToast({ text: tc("已写入编号，正在重新扫描", "Link saved — rescanning") });
          void load();
        })
        .catch((cause: unknown) => {
          confirm.disabled = false;
          cancel.disabled = false;
          confirm.textContent = tc("写入", "Write");
          showToast({
            text:
              tc("写入失败：", "Write failed: ") +
              (cause instanceof AppError ? cause.message : describeError(cause)),
            duration: 7000,
          });
        });
    });
  }

  const relabel = (): void => {
    tagFilter?.relabel();
    renderStatus();
    renderBody();
  };
  window.addEventListener("ssd:locale-changed", relabel);

  renderToolbar();
  void load();

  return () => {
    destroyed = true;
    seq += 1;
    window.clearTimeout(reloadTimer);
    window.clearTimeout(searchTimer);
    window.removeEventListener("ssd:locale-changed", relabel);
    window.removeEventListener("resize", onResize);
    document.removeEventListener("keydown", onTabKey);
    tagFilter?.destroy();
    clear(pane);
  };
}

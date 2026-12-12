/**
 * 发现页外壳：页头（计数 / 状态 / 刷新）+ 一级 tab 条 + 筛选行 + 内容容器。
 *
 * 这一期接的是 P3 的镜像层：打开页面先读本机镜像（0 请求），超过 12 小时的镜像才让
 * 服务端补一轮；页头文案、看门狗、工具栏全部按旧实现的口径。视图内容（总览/热门/
 * 演员/工作室）还是空态，P6 接；卡片视觉在 P5 —— 这里用最简单的行式列表先把
 * 「筛选 / 排序 / 分页确实生效」跑通。
 */
import type { DiscoverData, Dataset, DiscoverSource } from "../../api/mirror-data";
import { mirrorIsStale } from "../../api/mirror-data";
import { tc } from "../../core/i18n";
import { AppError, classifyError, describeError } from "../../core/errors";
import { appUrl } from "../../core/url";
import {
  clampPage,
  normalizeCardSize,
  normalizeMode,
  normalizePerPage,
  normalizeSort,
  selectItems,
  type CardSize,
  type SortKey,
  type ViewMode,
} from "../../domain/list";
import {
  isPreview,
  uniquePerformerCount,
  type PerformerRef,
  type SceneItem,
} from "../../domain/scene";
import { highlight } from "../../domain/search";
import { collectTags, newTagRules, type TagRules } from "../../domain/tags";
import { takeReturn, saveReturn, type StorageLike } from "../../domain/back-stack";
import { readPagePrefs, writePagePrefs } from "../../store/page-prefs";
import { clear, el } from "../dom";
import { ICONS } from "../icons";
import { buildSceneCard } from "../cards/scene-card";
import { createSelection, sceneKey, type SelectionStore } from "../cards/selection";
import { openSceneDialog } from "../dialogs/scene-dialog";
import { mountHeader } from "./header";
import { REFRESH_NOTE_MS, staleAgeLabel, type RefreshNote } from "./status";
import { createWatchdog } from "./watchdog";
import {
  DEFAULT_VIEW,
  VIEWS,
  isViewId,
  viewLabel,
  renderView,
  type ViewDef,
  type ViewId,
} from "./views";
import { mountToolbar } from "../toolbar/toolbar";

const VIEW_PARAM = /[?&]view=([a-z]+)/i;
const LOCATION_POLL_MS = 300;
const CLOCK_TICK_MS = 60_000;
const BOOT_WATCH_MS = 60_000;
const REFRESH_WATCH_MS = 75_000;
/** TPDB 要先把库内演员解析成整数 id，本地排队就要几分钟，别按 60s 误判 */
const TPDB_WATCH_MS = 180_000;

/** `?view=xxx` 只认白名单里的六个 id；其它值当没写 */
export function viewFromSearch(search: string): ViewId | null {
  const id = VIEW_PARAM.exec(search)?.[1]?.toLowerCase();
  return id !== undefined && isViewId(id) ? id : null;
}

function isTpdbHost(host: string | null): boolean {
  return String(host ?? "").includes("theporndb");
}

function todayIso(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** sessionStorage 在隐私模式下会抛：拿不到就当没有返回原位 */
function sessionStore(): StorageLike | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export interface ShellOptions {
  /** 数据适配器：不传 = 纯空壳（单测/首帧） */
  data?: DiscoverData;
  initialView?: ViewId;
}

export interface ShellHandle {
  destroy(): void;
  setView(view: ViewId): void;
  getView(): ViewId;
}

interface ShellState {
  view: ViewId;
  dataset: Dataset | null;
  sources: DiscoverSource[];
  /** 当前源 host */
  host: string | null;
  search: string;
  tags: TagRules;
  sort: SortKey;
  perPage: number;
  mode: ViewMode;
  csize: CardSize;
  askTags: boolean;
  page: number;
  refreshing: boolean;
  booting: boolean;
  refreshDone: number;
  refreshTotal: number;
  displayAt: number;
  note: RefreshNote | null;
  /** 手里的数据是旧的（服务端不可达） */
  stale: boolean;
}

function initialPrefs(): {
  sort: SortKey;
  perPage: number;
  mode: ViewMode;
  csize: CardSize;
  source: string;
  askTags: boolean;
} {
  const prefs = readPagePrefs();
  return {
    sort: normalizeSort(prefs.sort),
    perPage: normalizePerPage(prefs.perPage),
    mode: normalizeMode(prefs.mode),
    csize: normalizeCardSize(prefs.csize),
    source: typeof prefs.source === "string" ? prefs.source : "",
    askTags: prefs.askTags === true,
  };
}

export function mountShell(host: HTMLElement, options: ShellOptions = {}): ShellHandle {
  clear(host);
  const prefs = initialPrefs();
  const restored = takeReturn(sessionStore(), location.pathname + location.search);
  const restoredView =
    restored !== null && isViewId(restored.view) ? (restored.view as ViewId) : null;
  /** 返回原位的滚动位置：等首屏数据画出来再写（提前写会被钳到 0） */
  let pendingScroll = restored?.scrollTop ?? 0;

  const state: ShellState = {
    view: options.initialView ?? restoredView ?? viewFromSearch(location.search) ?? DEFAULT_VIEW,
    dataset: null,
    sources: [],
    host: null,
    search: restored?.search ?? "",
    tags: newTagRules(),
    sort: prefs.sort,
    perPage: prefs.perPage,
    mode: prefs.mode,
    csize: prefs.csize,
    askTags: prefs.askTags,
    page: restored?.page ?? 1,
    refreshing: false,
    booting: false,
    refreshDone: 0,
    refreshTotal: 1,
    displayAt: 0,
    note: null,
    stale: false,
  };

  const watchdog = createWatchdog();
  // 结果类后缀（+3 / 无新增）挂 10 秒后自己退回纯时间；失败类没有 until，不会被这里清
  let noteTimer = 0;
  let noteExpiryAt = 0;
  function scheduleNoteExpiry(): void {
    const until = state.note?.until;
    if (until === undefined) {
      window.clearTimeout(noteTimer);
      noteTimer = 0;
      noteExpiryAt = 0;
      return;
    }
    if (noteExpiryAt === until) return;
    noteExpiryAt = until;
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(
      () => {
        noteTimer = 0;
        noteExpiryAt = 0;
        if (state.note?.until !== until) return;
        state.note = null;
        render();
      },
      Math.max(0, until - Date.now()),
    );
  }

  // ── 结构 ────────────────────────────────────────────────────────────────
  const header = mountHeader({ onRefresh: () => void doRefresh({ auto: false }) });

  const tabs = el("div", "ssd-dp-tabs");
  const tabButtons = new Map<ViewId, HTMLButtonElement>();
  for (const view of VIEWS) {
    const button = el("button", "ssd-dp-tab", `${ICONS[view.id]}<span></span>`);
    button.type = "button";
    button.dataset.view = view.id;
    const label = button.querySelector("span");
    if (label) label.textContent = viewLabel(view);
    button.addEventListener("click", () => setView(view.id));
    tabButtons.set(view.id, button);
    tabs.appendChild(button);
  }

  const toolbar = mountToolbar({
    onSearch: (value) => {
      state.search = value;
      state.page = 1;
      render();
    },
    onSort: (sort) => {
      state.sort = sort;
      state.page = 1;
      writePagePrefs({ sort });
      render();
    },
    onPerPage: (perPage) => {
      state.perPage = perPage;
      state.page = 1;
      writePagePrefs({ perPage });
      render();
    },
    onMode: (mode) => {
      state.mode = mode;
      writePagePrefs({ mode });
      render();
    },
    onCardSize: (csize) => {
      state.csize = csize;
      writePagePrefs({ csize });
      renderContent();
    },
    onSource: (nextHost) => {
      state.host = nextHost;
      state.page = 1;
      const source = state.sources.find((item) => item.host === nextHost);
      if (source !== undefined) writePagePrefs({ source: source.endpoint });
      void switchSource(nextHost);
    },
    onTags: (rules) => {
      state.tags = rules;
      state.page = 1;
      render();
    },
    onAskTags: (on) => {
      state.askTags = on;
      writePagePrefs({ askTags: on });
      render();
    },
    onSelect: (on) => {
      picker.setOn(on);
    },
  });

  // 多选：选中集跨页、跨视图保留；外壳只负责画与退出
  const picker: SelectionStore = createSelection();
  picker.subscribe(() => render());

  const selbar = el("div", "ssd-dp-selbar");
  const selCount = el("span", "ssd-dp-selcount");
  const selAll = el("button", "ssd-dp-selact");
  selAll.type = "button";
  const selExit = el("button", "ssd-dp-selact");
  selExit.type = "button";
  selbar.append(selCount, selAll, selExit);
  selbar.hidden = true;

  selAll.addEventListener("click", () => {
    picker.selectAll(selection().pageItems.map((item) => sceneKey(item)));
  });
  selExit.addEventListener("click", () => picker.setOn(false));

  const content = el("div", "ssd-dp-content");
  host.append(header.el, tabs, selbar, toolbar.el, content);

  // ── 渲染 ────────────────────────────────────────────────────────────────
  function currentView(): ViewDef {
    return VIEWS.find((view) => view.id === state.view) ?? (VIEWS[0] as ViewDef);
  }

  function selection(): ReturnType<typeof selectItems> {
    return selectItems(state.dataset?.items ?? [], {
      search: state.search,
      tags: state.tags,
      host: state.host,
      sort: state.sort,
      perPage: state.perPage,
      page: state.page,
    });
  }

  function syncHeader(result: ReturnType<typeof selectItems>): void {
    const hasData = state.dataset !== null;
    const sourceName =
      state.dataset?.sourceName ??
      state.sources.find((source) => source.host === state.host)?.name ??
      state.host ??
      "—";
    const sourceTip = tc("数据源：", "Source: ") + sourceName;
    header.update({
      counts: {
        scenes: hasData ? result.all.length : null,
        performers: hasData ? uniquePerformerCount(result.all) : null,
        sourceName,
        sourceTip,
      },
      status: {
        refreshing: state.refreshing,
        refreshDone: state.refreshDone,
        refreshTotal: state.refreshTotal,
        loadingPending: state.booting ? 1 : 0,
        loadingTotal: 1,
        displayAt: state.displayAt,
        note: state.note,
      },
      busy: state.refreshing || state.booting,
    });
  }

  function syncToolbar(result: ReturnType<typeof selectItems>): void {
    toolbar.update({
      search: state.search,
      sort: state.sort,
      perPage: state.perPage,
      mode: state.mode,
      csize: state.csize,
      sources: state.sources,
      host: state.host,
      tags: state.tags,
      tagOptions: collectTags(
        result.searched.map((item) => item.tags),
        state.tags,
      ),
      askTags: state.askTags,
      showTags: state.view !== "overview",
      selecting: picker.isOn(),
    });
  }

  function openItem(item: SceneItem): void {
    openSceneDialog(item, {
      onPerformer: (performer) => jumpPerformer(performer),
    });
  }

  function toggleItem(item: SceneItem): void {
    picker.toggle(sceneKey(item));
  }

  /** 演员详情跳转：只有拿到本地 id（P10 映射）才跳，否则静默 —— 不造死链 */
  function jumpPerformer(performer: PerformerRef): void {
    const localId = performer.localId ?? "";
    if (localId === "") return;
    saveReturn(sessionStore(), {
      path: location.pathname + location.search,
      view: state.view,
      page: state.page,
      search: state.search,
      scrollTop: window.scrollY || document.scrollingElement?.scrollTop || 0,
    });
    location.href = appUrl("/performer/" + encodeURIComponent(localId));
  }

  function rowOf(item: SceneItem): HTMLElement {
    const row = el("article", "ssd-dp-row");
    const selected = picker.has(sceneKey(item));
    row.classList.toggle("is-selecting", picker.isOn());
    row.classList.toggle("is-selected", selected);
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", item.title || item.code || tc("场景", "Scene"));

    const check = el("span", "ssd-scene-card-check");
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", selected ? "true" : "false");
    check.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleItem(item);
    });
    row.appendChild(check);

    const date = el("span", "ssd-dp-row-date");
    date.textContent = item.releaseDate || "—";
    const main = el("div", "ssd-dp-row-main");
    const title = el("div", "ssd-dp-row-title");
    for (const part of highlight(item.title || item.code, state.search)) {
      if (part.hit) {
        const mark = document.createElement("mark");
        mark.textContent = part.text;
        title.appendChild(mark);
      } else {
        title.appendChild(document.createTextNode(part.text));
      }
    }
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

    if (item.releaseDate !== "" && isPreview(item, todayIso())) {
      const badge = el("span", "ssd-dp-row-badge");
      badge.textContent = tc("预告", "Preview");
      row.appendChild(badge);
    }

    row.addEventListener("click", () => {
      if (picker.isOn()) toggleItem(item);
      else openItem(item);
    });
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (picker.isOn()) toggleItem(item);
      else openItem(item);
    });
    return row;
  }

  function renderPager(result: ReturnType<typeof selectItems>): HTMLElement | null {
    if (result.pages <= 1) return null;
    const pager = el("div", "ssd-dp-pager");
    const prev = el("button", "ssd-dp-pagebtn", "‹");
    const next = el("button", "ssd-dp-pagebtn", "›");
    prev.type = "button";
    next.type = "button";
    prev.disabled = result.page <= 1;
    next.disabled = result.page >= result.pages;
    prev.setAttribute("aria-label", tc("上一页", "Previous page"));
    next.setAttribute("aria-label", tc("下一页", "Next page"));
    prev.addEventListener("click", () => {
      state.page = clampPage(result.page - 1, result.pages);
      render();
    });
    next.addEventListener("click", () => {
      state.page = clampPage(result.page + 1, result.pages);
      render();
    });
    const label = el("span", "ssd-dp-pagelabel");
    label.textContent = `${result.page} / ${result.pages}`;
    pager.append(prev, label, next);
    return pager;
  }

  function renderContent(): void {
    clear(content);
    const view = currentView();
    if (view.id !== "latest") {
      // P6 起每个视图有自己的数据集；这一期只有「最新」接了镜像。
      // 有数据时别再写「还没有数据」—— 页头明明数着 16 个场景。
      if (state.dataset === null) {
        renderView(content, view);
      } else {
        const hint = el("div", "ssd-dp-state");
        hint.textContent = tc(
          "这个视图还在接入，先看「最新」",
          "This view is still being wired up — try Latest for now",
        );
        content.appendChild(hint);
      }
      return;
    }

    const result = selection();
    if (result.filtered.length === 0) {
      const empty = el("div", "ssd-dp-state");
      if (state.dataset === null) {
        empty.textContent = state.refreshing
          ? tc("正在取数…", "Loading…")
          : tc("还没有数据，点右上角刷新", "No data yet — press Refresh");
      } else if (result.all.length === 0) {
        empty.textContent = tc("这个源还没有场景", "No scenes on this source yet");
      } else {
        empty.textContent = tc("没有匹配的场景", "No matching scenes");
      }
      content.appendChild(empty);
      return;
    }

    const rows = el("div", "ssd-dp-rows");
    rows.dataset.csize = String(state.csize);
    rows.classList.add("is-list");
    if (state.mode === "grid") {
      const grid = el("div", "ssd-card-grid");
      grid.dataset.csize = String(state.csize);
      const boxName = state.sources.length > 1 ? (state.dataset?.sourceName ?? "") : "";
      for (const item of result.pageItems) {
        grid.appendChild(
          buildSceneCard({
            item,
            selecting: picker.isOn(),
            selected: picker.has(sceneKey(item)),
            onOpen: openItem,
            onToggleSelect: toggleItem,
            onPerformer: (sceneItem, performerId) => {
              const performer = sceneItem.performers.find((entry) => entry.id === performerId);
              if (performer !== undefined) jumpPerformer(performer);
            },
            ...(boxName === "" ? {} : { boxName }),
            today: todayIso(),
          }),
        );
      }
      content.appendChild(grid);
    } else {
      for (const item of result.pageItems) rows.appendChild(rowOf(item));
      content.appendChild(rows);
    }
    const pager = renderPager(result);
    if (pager !== null) content.appendChild(pager);
  }

  function render(): void {
    for (const [id, button] of tabButtons) {
      const active = id === state.view;
      button.classList.toggle("on", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    const selecting = picker.isOn();
    selbar.hidden = !selecting;
    if (selecting) {
      const count = picker.size();
      selCount.textContent = tc("已选 " + count + " 项", count + " selected");
      selAll.textContent = tc("全选本页", "Select page");
      selExit.textContent = tc("退出多选（Esc）", "Exit selection (Esc)");
    }
    const result = selection();
    // 页码被夹住时回写，避免「第 3 页只有 1 页数据」这种状态残留
    state.page = result.page;
    scheduleNoteExpiry();
    syncHeader(result);
    syncToolbar(result);
    renderContent();
  }

  // ── 数据：首屏读本机镜像，镜像旧了才让服务端补一轮 ──────────────────────
  function hasItems(): boolean {
    return (state.dataset?.items.length ?? 0) > 0;
  }

  /** 首屏数据落位后再恢复滚动；只恢复一次 */
  function restoreScroll(): void {
    if (pendingScroll <= 0) return;
    const top = pendingScroll;
    pendingScroll = 0;
    window.requestAnimationFrame(() => window.scrollTo(0, top));
  }

  function failNote(kind: string, message: string): RefreshNote {
    if (kind === "unreachable" && hasItems()) {
      return {
        text: tc("连不上服务端 · 本机镜像", "Server unreachable · local mirror"),
        tip: tc(
          "刷新失败：连不上 Stash 服务端（网络中断、反向代理不可用或被拦截）· 现在显示的是本机镜像",
          "Refresh failed: can't reach the Stash server (offline, proxy blocked) · showing the local mirror",
        ),
        fail: true,
      };
    }
    return {
      text: tc("刷新失败", "Refresh failed"),
      tip: message,
      fail: true,
    };
  }

  function applyDataset(dataset: Dataset): void {
    state.dataset = dataset;
    state.host = state.host ?? dataset.host;
    if (dataset.generatedAt > 0) state.displayAt = Math.max(state.displayAt, dataset.generatedAt);
  }

  function armBootWatch(): void {
    watchdog.arm("boot", isTpdbHost(state.host) ? TPDB_WATCH_MS : BOOT_WATCH_MS, (waited) => {
      if (!state.booting) return;
      state.booting = false;
      state.note = {
        text: tc("请求超时", "Request timed out"),
        tip: tc(
          "数据源 " + Math.round(waited / 1000) + " 秒内没有响应",
          "The source did not answer within " + Math.round(waited / 1000) + "s",
        ),
        fail: true,
      };
      render();
    });
  }

  function armRefreshWatch(): void {
    watchdog.arm("refresh", isTpdbHost(state.host) ? TPDB_WATCH_MS : REFRESH_WATCH_MS, () => {
      if (!state.refreshing) return;
      state.refreshing = false;
      state.refreshDone = state.refreshTotal;
      state.note = {
        text: tc("刷新超时：数据源没有响应", "Refresh timed out — the source did not answer"),
        fail: true,
      };
      render();
    });
  }

  async function boot(): Promise<void> {
    if (options.data === undefined) return;
    state.booting = true;
    armBootWatch();
    render();
    try {
      try {
        state.sources = await options.data.sources();
      } catch {
        state.sources = [];
      }
      const wanted = prefs.source;
      const picked =
        state.sources.find((source) => source.endpoint === wanted) ?? state.sources[0] ?? null;
      state.host = picked?.host ?? null;
      const dataset = await options.data.load(state.host);
      if (dataset !== null) {
        applyDataset(dataset);
        state.stale = mirrorIsStale(dataset.generatedAt);
      }
      state.booting = false;
      watchdog.disarm("boot");
      render();
      restoreScroll();
      // 一块镜像都没有：首跑要真去取一轮（旧实现同款）；有镜像但超过 12 小时才后台补
      if (dataset === null || state.stale) await doRefresh({ auto: true });
    } catch (error) {
      state.booting = false;
      watchdog.disarm("boot");
      const kind = classifyError(error);
      state.note = failNote(kind, error instanceof AppError ? error.message : String(error));
      render();
      restoreScroll();
    }
  }

  async function switchSource(nextHost: string): Promise<void> {
    state.note = null;
    state.dataset = null;
    state.displayAt = 0;
    render();
    if (options.data === undefined) return;
    try {
      const dataset = await options.data.load(nextHost);
      if (dataset !== null) {
        applyDataset(dataset);
        state.stale = mirrorIsStale(dataset.generatedAt);
        render();
        if (state.stale) await doRefresh({ auto: true });
        return;
      }
    } catch (error) {
      state.note = failNote(classifyError(error), describeError(error));
      render();
      return;
    }
    // 这个源本机还没有镜像：直接补一轮（用户切源就是要看它）
    await doRefresh({ auto: false });
  }

  async function doRefresh(optionsRefresh: { auto: boolean }): Promise<void> {
    if (state.refreshing || options.data === undefined) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      state.note = {
        text: tc(
          "已离线：暂不刷新，继续显示本机镜像",
          "Offline: refresh skipped, showing the local mirror",
        ),
        until: Date.now() + 4_000,
      };
      render();
      return;
    }

    state.refreshing = true;
    state.refreshDone = 0;
    state.refreshTotal = 1;
    state.note = null;
    armRefreshWatch();
    render();

    try {
      const outcome = await options.data.refresh(state.host);
      watchdog.disarm("refresh");
      state.refreshing = false;
      state.refreshDone = 1;
      state.stale = false;
      applyDataset(outcome);
      state.note = {
        text: outcome.added > 0 ? "+" + outcome.added : tc("无新增", "no new"),
        until: Date.now() + REFRESH_NOTE_MS,
      };
    } catch (error) {
      watchdog.disarm("refresh");
      state.refreshing = false;
      state.refreshDone = 1;
      const kind = classifyError(error);
      const message = error instanceof AppError ? error.message : describeError(error);
      if (optionsRefresh.auto && hasItems()) {
        // 静默失败：不打扰，只说明手里这份有多旧（旧实现同口径）
        const age = staleAgeLabel(state.displayAt);
        state.note = {
          text:
            age === ""
              ? tc("更新失败", "Update failed")
              : tc(age + "前快照 · 更新失败", age + "-old snapshot · update failed"),
          fail: true,
          soft: true,
          tip: message,
        };
        state.stale = true;
      } else {
        state.note = failNote(kind, message);
      }
    }
    render();
  }

  // ── 视图 / URL / 语言 ───────────────────────────────────────────────────
  function setView(view: ViewId): void {
    if (state.view === view) return;
    state.view = view;
    state.page = 1;
    render();
    content.scrollTop = 0;
  }

  const syncLabels = (): void => {
    header.relabel();
    toolbar.relabel();
    for (const view of VIEWS) {
      const label = tabButtons.get(view.id)?.querySelector("span");
      if (label) label.textContent = viewLabel(view);
    }
    render();
  };
  window.addEventListener("ssd:locale-changed", syncLabels);

  let seenSearch = location.search;
  const poll = window.setInterval(() => {
    if (location.search === seenSearch) return;
    seenSearch = location.search;
    const next = viewFromSearch(seenSearch);
    if (next !== null && next !== state.view) {
      state.view = next;
      state.page = 1;
      render();
    }
  }, LOCATION_POLL_MS);

  // 相对时间每分钟重算一次（触发条件是重绘，不是改数据）
  const clock = window.setInterval(() => {
    if (state.refreshing || state.booting) return;
    syncHeader(selection());
  }, CLOCK_TICK_MS);

  // Esc 退出多选（弹窗打开时它的捕获阶段监听会先截住，不会误退出）
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    if (picker.isOn()) picker.setOn(false);
  };
  document.addEventListener("keydown", onEscape);

  render();
  void boot();

  return {
    setView,
    getView: () => state.view,
    destroy: () => {
      window.clearInterval(poll);
      window.clearInterval(clock);
      window.clearTimeout(noteTimer);
      window.removeEventListener("ssd:locale-changed", syncLabels);
      document.removeEventListener("keydown", onEscape);
      watchdog.disarmAll();
      toolbar.destroy();
      header.destroy();
      clear(host);
    },
  };
}

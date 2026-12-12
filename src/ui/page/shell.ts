/**
 * 发现页外壳：页头（计数 / 状态 / 刷新）+ 一级 tab 条 + 筛选行 + 视图内容。
 *
 * 数据：五个数据集（latest / trending / popular / performers / studios）各自加载、各自
 * 成败；总览只做组合。壳子本身不做取数规则（在 page/view-data.ts），也不画卡片
 * （在 ui/views/*）。多选、弹窗、返回原位沿用 P5。
 */
import { tc } from "../../core/i18n";
import { AppError, classifyError, describeError } from "../../core/errors";
import { appUrl } from "../../core/url";
import { readSettings } from "../../api/settings";
import { datasetsFor, type DatasetKey } from "../../domain/datasets";
import {
  normalizeCardSize,
  normalizeMode,
  normalizePerPage,
  normalizeSort,
  type CardSize,
  type SortKey,
  type ViewMode,
} from "../../domain/list";
import { DEFAULT_GENDERS, normalizeGenders } from "../../domain/gender";
import { uniquePerformerCount, type PerformerRef, type SceneItem } from "../../domain/scene";
import { collectTags, newTagRules, type TagRules } from "../../domain/tags";
import { addDays } from "../../domain/window";
import { saveReturn, takeReturn, type StorageLike } from "../../domain/back-stack";
import { readPagePrefs, writePagePrefs } from "../../store/page-prefs";
import { clear, el } from "../dom";
import { ICONS } from "../icons";
import { createSelection, sceneKey, type SelectionStore } from "../cards/selection";
import { openSceneDialog } from "../dialogs/scene-dialog";
import { mountHeader } from "./header";
import { REFRESH_NOTE_MS, staleAgeLabel, type RefreshNote } from "./status";
import { createWatchdog } from "./watchdog";
import { renderLatestView } from "../views/latest";
import { renderOverviewView } from "../views/overview";
import { renderPerformersView } from "../views/performers";
import { capLatest, computePaged, errorBox, loadingBox, pagedScenes } from "../views/shared";
import { renderStudiosView } from "../views/studios";
import { renderTrendingView } from "../views/trending";
import type { DegradedFlags, ViewContext } from "../views/context";
import { matchesQuery } from "../../domain/search";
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
import {
  createViewData,
  popularDateAfter,
  type PerformerDataset,
  type SceneDataset,
  type StudioDataset,
  type ViewData,
} from "./view-data";

const VIEW_PARAM = /[?&]view=([a-z]+)/i;
const LOCATION_POLL_MS = 300;
const CLOCK_TICK_MS = 60_000;
const BOOT_WATCH_MS = 60_000;
const REFRESH_WATCH_MS = 75_000;
const TPDB_WATCH_MS = 180_000;
const MIRROR_WINDOW_DAYS = 30;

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

function sessionStore(): StorageLike | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function defaultSort(view: ViewId, persisted: SortKey): SortKey {
  if (view === "trending") return "hot";
  if (view === "studios") return "date-desc";
  return persisted;
}

type Drill =
  | { kind: "studio"; name: string; items: SceneItem[] }
  | {
      kind: "performer";
      id: string;
      name: string;
      items: SceneItem[] | null;
      error: string | null;
    };

export interface ShellOptions {
  data?: ViewData;
  initialView?: ViewId;
}

export interface ShellHandle {
  destroy(): void;
  setView(view: ViewId): void;
  getView(): ViewId;
}

interface ShellState {
  view: ViewId;
  sources: Awaited<ReturnType<ViewData["sources"]>>;
  host: string | null;
  search: string;
  tags: TagRules;
  sortByView: Record<string, SortKey>;
  perPage: number;
  mode: ViewMode;
  csize: CardSize;
  askTags: boolean;
  pageByView: Record<string, number>;
  latest: { items: SceneItem[]; sourceName: string; generatedAt: number; host: string } | null;
  trending: SceneDataset | null;
  popular: SceneDataset | null;
  performers: PerformerDataset | null;
  studios: StudioDataset | null;
  degraded: DegradedFlags;
  loading: Set<DatasetKey>;
  errors: Partial<Record<DatasetKey, string>>;
  trendingTab: "recent" | "popular";
  latestTab: "published" | "preview";
  popRange: number;
  drill: Drill | null;
  refreshing: boolean;
  booting: boolean;
  refreshDone: number;
  refreshTotal: number;
  displayAt: number;
  note: RefreshNote | null;
  stale: boolean;
  genders: string[];
  codeDedupe: boolean;
}

function prefsNow(): {
  sort: SortKey;
  perPage: number;
  mode: ViewMode;
  csize: CardSize;
  source: string;
  askTags: boolean;
  popRange: number;
  genders: string[];
} {
  const prefs = readPagePrefs();
  return {
    sort: normalizeSort(prefs.sort),
    perPage: normalizePerPage(prefs.perPage),
    mode: normalizeMode(prefs.mode),
    csize: normalizeCardSize(prefs.csize),
    source: typeof prefs.source === "string" ? prefs.source : "",
    askTags: prefs.askTags === true,
    popRange: Number.isFinite(Number(prefs.popRange)) ? Number(prefs.popRange) : 30,
    genders: normalizeGenders(prefs.genderFilter),
  };
}

export function mountShell(host: HTMLElement, options: ShellOptions = {}): ShellHandle {
  clear(host);
  const prefs = prefsNow();
  const restored = takeReturn(sessionStore(), location.pathname + location.search);
  const restoredView =
    restored !== null && isViewId(restored.view) ? (restored.view as ViewId) : null;
  let pendingScroll = restored?.scrollTop ?? 0;

  const state: ShellState = {
    view: options.initialView ?? restoredView ?? viewFromSearch(location.search) ?? DEFAULT_VIEW,
    sources: [],
    host: null,
    search: restored?.search ?? "",
    tags: newTagRules(),
    sortByView: {},
    perPage: prefs.perPage,
    mode: prefs.mode,
    csize: prefs.csize,
    askTags: prefs.askTags,
    pageByView: {},
    latest: null,
    trending: null,
    popular: null,
    performers: null,
    studios: null,
    degraded: { trending: false, popular: false, performers: false },
    loading: new Set(),
    errors: {},
    trendingTab: "recent",
    latestTab: "published",
    popRange: prefs.popRange,
    drill: null,
    refreshing: false,
    booting: false,
    refreshDone: 0,
    refreshTotal: 1,
    displayAt: 0,
    note: null,
    stale: false,
    genders: prefs.genders.length > 0 ? prefs.genders : [...DEFAULT_GENDERS],
    codeDedupe: false,
  };
  state.sortByView[state.view] = defaultSort(state.view, prefs.sort);
  state.pageByView[state.view] = restored?.page ?? 1;

  const data: ViewData = options.data ?? createViewData();
  const watchdog = createWatchdog();
  const picker: SelectionStore = createSelection();
  picker.subscribe(() => render());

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
  const header = mountHeader({ onRefresh: () => void doRefresh() });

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
      state.pageByView[state.view] = 1;
      render();
    },
    onSort: (sort) => {
      state.sortByView[state.view] = sort;
      state.pageByView[state.view] = 1;
      if (state.view === "latest" && state.latestTab === "published") writePagePrefs({ sort });
      render();
    },
    onPerPage: (perPage) => {
      state.perPage = perPage;
      state.pageByView[state.view] = 1;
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
      const source = state.sources.find((item) => item.host === nextHost);
      if (source !== undefined) writePagePrefs({ source: source.endpoint });
      void switchSource(nextHost);
    },
    onTags: (rules) => {
      state.tags = rules;
      state.pageByView[state.view] = 1;
      render();
    },
    onAskTags: (on) => {
      state.askTags = on;
      writePagePrefs({ askTags: on });
      render();
    },
    onSelect: (on) => picker.setOn(on),
  });

  const selbar = el("div", "ssd-dp-selbar");
  const selCount = el("span", "ssd-dp-selcount");
  const selAll = el("button", "ssd-dp-selact");
  const selExit = el("button", "ssd-dp-selact");
  selAll.type = "button";
  selExit.type = "button";
  selbar.append(selCount, selAll, selExit);
  selbar.hidden = true;
  selAll.addEventListener("click", () => {
    picker.selectAll(currentPageItems().map((item) => sceneKey(item)));
  });
  selExit.addEventListener("click", () => picker.setOn(false));

  const content = el("div", "ssd-dp-content");
  host.append(header.el, tabs, selbar, toolbar.el, content);

  // ── 视图上下文 ──────────────────────────────────────────────────────────
  function currentItemsRaw(): SceneItem[] {
    switch (state.view) {
      case "latest":
        return state.latest?.items ?? [];
      case "trending":
        return (state.trendingTab === "popular" ? state.popular : state.trending)?.items ?? [];
      case "studios":
        return state.drill?.kind === "studio"
          ? state.drill.items
          : (state.studios?.groups ?? []).flatMap((group) => group.items);
      default:
        return state.latest?.items ?? [];
    }
  }

  function currentPageItems(): SceneItem[] {
    const ctx = viewContext();
    return computePaged(currentItemsRaw(), ctx, state.view === "latest" ? { cap: capLatest } : {});
  }

  function viewContext(): ViewContext {
    const view = state.view;
    const sort = state.sortByView[view] ?? defaultSort(view, prefs.sort);
    return {
      view,
      today: todayIso(),
      tpdb: isTpdbHost(state.host),
      multiSource: state.sources.length > 1,
      boxName: state.latest?.sourceName ?? "",
      search: state.search,
      tags: state.tags,
      sort,
      perPage: state.perPage,
      page: state.pageByView[view] ?? 1,
      mode: state.mode,
      csize: state.csize,
      latest: state.latest?.items ?? null,
      trending: state.trending?.items ?? null,
      popular: state.popular?.items ?? null,
      performers: state.performers?.items ?? null,
      studios: state.studios?.groups ?? null,
      degraded: state.degraded,
      errors: state.errors,
      loading: state.loading,
      trendingTab: state.trendingTab,
      latestTab: state.latestTab,
      popRange: state.popRange,
      selecting: picker.isOn(),
      isSelected: (item) => picker.has(sceneKey(item)),
      onOpen: (item) => {
        openSceneDialog(item, { onPerformer: (performer) => jumpPerformer(performer) });
      },
      onPerformer: (item, performerId) => {
        const performer = item.performers.find((entry) => entry.id === performerId);
        if (performer !== undefined) jumpPerformer(performer);
      },
      onToggleSelect: (item) => picker.toggle(sceneKey(item)),
      onPage: (page) => {
        state.pageByView[view] = page;
        renderContent();
      },
      onNavigate: (next) => setView(next),
      onOpenStudio: (group) => {
        state.drill = { kind: "studio", name: group.name, items: group.items };
        state.pageByView[view] = 1;
        renderContent();
        scrollTop();
      },
      onOpenPerformer: (performer) => {
        const drill: Drill = {
          kind: "performer",
          id: performer.id,
          name: performer.name,
          items: null,
          error: null,
        };
        state.drill = drill;
        renderContent();
        scrollTop();
        void loadPerformerScenes(drill);
      },
      onRetry: (key) => void loadDataset(key, true),
      onTrendingTab: (tab) => {
        state.trendingTab = tab;
        state.pageByView[state.view] = 1;
        ensureDatasets();
        render();
      },
      onLatestTab: (tab) => {
        state.latestTab = tab;
        state.pageByView.latest = 1;
        state.sortByView.latest = tab === "preview" ? "date-asc" : normalizeSort(prefs.sort);
        render();
      },
      onPopRange: (days) => {
        state.popRange = days;
        writePagePrefs({ popRange: days });
        state.popular = null;
        delete state.errors.popular;
        state.pageByView[state.view] = 1;
        void loadDataset("popular", true);
        render();
      },
    };
  }

  function scrollTop(): void {
    const scrolling = document.scrollingElement ?? document.documentElement;
    if (scrolling) scrolling.scrollTop = 0;
  }

  // ── 数据加载：每个数据集独立成功/失败 ──────────────────────────────────
  function genderOptions(): { genders: readonly string[]; codeDedupe: boolean } {
    return { genders: state.genders, codeDedupe: state.codeDedupe };
  }

  async function loadDataset(key: DatasetKey, force = false): Promise<void> {
    if (state.loading.has(key)) return;
    if (!force && isLoaded(key)) return;
    state.loading.add(key);
    delete state.errors[key];
    // 每个数据集自己带一道闸：源站/镜像挂住时不能让页头永远停在「加载中」
    const watchMs = isTpdbHost(state.host) ? TPDB_WATCH_MS : BOOT_WATCH_MS;
    watchdog.arm("data:" + key, watchMs, (waited) => {
      if (!state.loading.has(key)) return;
      state.loading.delete(key);
      state.errors[key] = tc(
        "数据源 " + Math.round(waited / 1000) + " 秒内没有响应",
        "The source did not answer within " + Math.round(waited / 1000) + "s",
      );
      render();
    });
    renderHeaderAndToolbar();
    try {
      if (key === "latest") {
        const local = await data.mirror.load(state.host);
        if (local !== null) {
          state.latest = {
            items: local.items,
            sourceName: local.sourceName,
            generatedAt: local.generatedAt,
            host: local.host,
          };
          state.host = state.host ?? local.host;
          if (local.generatedAt > 0) state.displayAt = Math.max(state.displayAt, local.generatedAt);
          state.stale = local.generatedAt <= 0 || Date.now() - local.generatedAt > 12 * 3600 * 1000;
        }
      } else if (key === "trending") {
        const result = await data.trending(state.host, genderOptions());
        state.trending = result;
        state.degraded.trending = result.degraded;
      } else if (key === "popular") {
        const dateAfter = popularDateAfter(state.popRange, todayIso());
        const result = await data.popular(state.host, {
          ...genderOptions(),
          ...(dateAfter === undefined ? {} : { dateAfter }),
        });
        state.popular = result;
        state.degraded.popular = result.degraded;
      } else if (key === "performers") {
        const result = await data.performers(state.host, { genders: state.genders });
        state.performers = result;
        state.degraded.performers = result.degraded;
      } else if (key === "studios") {
        const result = await data.studios(state.host, { windowDays: MIRROR_WINDOW_DAYS });
        state.studios = result;
      }
    } catch (error) {
      state.errors[key] = error instanceof AppError ? error.message : describeError(error);
    } finally {
      watchdog.disarm("data:" + key);
      state.loading.delete(key);
      render();
    }
  }

  function isLoaded(key: DatasetKey): boolean {
    switch (key) {
      case "latest":
        return state.latest !== null;
      case "trending":
        return state.trending !== null;
      case "popular":
        return state.popular !== null;
      case "performers":
        return state.performers !== null;
      case "studios":
        return state.studios !== null;
    }
  }

  function ensureDatasets(): void {
    for (const key of datasetsFor(state.view)) {
      if (!isLoaded(key) && !state.loading.has(key)) void loadDataset(key);
    }
  }

  async function loadPerformerScenes(drill: Extract<Drill, { kind: "performer" }>): Promise<void> {
    try {
      drill.items = await data.performerScenes(state.host, drill.id, genderOptions());
    } catch (error) {
      drill.error = error instanceof AppError ? error.message : describeError(error);
    }
    renderContent();
  }

  // ── 页头 / 工具栏 ───────────────────────────────────────────────────────
  function renderHeaderAndToolbar(): void {
    const latest = state.latest;
    const sourceName =
      latest?.sourceName ??
      state.sources.find((source) => source.host === state.host)?.name ??
      state.host ??
      "—";
    header.update({
      counts: {
        scenes: latest === null ? null : latest.items.length,
        performers: latest === null ? null : uniquePerformerCount(latest.items),
        sourceName,
        sourceTip: tc("数据源：", "Source: ") + sourceName,
      },
      status: {
        refreshing: state.refreshing,
        refreshDone: state.refreshDone,
        refreshTotal: state.refreshTotal,
        loadingPending: state.loading.size,
        loadingTotal: Math.max(1, datasetsFor(state.view).length),
        displayAt: state.displayAt,
        note: state.note,
      },
      busy: state.refreshing || state.booting,
    });

    const sortable =
      state.view === "latest" || state.view === "trending" || state.view === "studios";
    const raw = currentItemsRaw();
    const searched = raw.filter((item) => matchesQuery(item, state.search));
    toolbar.update({
      search: state.search,
      sort: state.sortByView[state.view] ?? defaultSort(state.view, prefs.sort),
      perPage: state.perPage,
      mode: state.mode,
      csize: state.csize,
      sources: state.sources,
      host: state.host,
      tags: state.tags,
      tagOptions: collectTags(
        searched.map((item) => item.tags),
        state.tags,
      ),
      askTags: state.askTags,
      showTags: sortable,
      selecting: picker.isOn(),
      sortDisabled: !sortable,
    });
  }

  // ── 渲染 ────────────────────────────────────────────────────────────────
  function renderContent(): void {
    clear(content);
    if (state.drill !== null) {
      content.appendChild(renderDrill(state.drill));
      return;
    }
    const ctx = viewContext();
    switch (state.view) {
      case "overview":
        content.appendChild(renderOverviewView(ctx));
        break;
      case "latest":
        content.appendChild(renderLatestView(ctx));
        break;
      case "trending":
        content.appendChild(renderTrendingView(ctx));
        break;
      case "performers":
        content.appendChild(renderPerformersView(ctx));
        break;
      case "studios":
        content.appendChild(renderStudiosView(ctx));
        break;
      default:
        renderView(content, currentView());
        break;
    }
  }

  function renderDrill(drill: Drill): HTMLElement {
    const wrap = el("div", "ssd-drill");
    const bar = el("div", "ssd-drill-head");
    const back = el("button", "ssd-drill-back", "← " + tc("返回", "Back"));
    back.type = "button";
    back.addEventListener("click", () => {
      state.drill = null;
      state.pageByView[state.view] = 1;
      renderContent();
    });
    const title = el("h3", "ssd-drill-title");
    title.textContent = drill.name;
    bar.append(back, title);
    wrap.appendChild(bar);

    if (drill.kind === "performer" && drill.items === null) {
      wrap.appendChild(
        drill.error === null
          ? loadingBox()
          : errorBox(drill.error, () => void loadPerformerScenes(drill)),
      );
      return wrap;
    }
    const items = drill.kind === "studio" ? drill.items : (drill.items ?? []);
    wrap.appendChild(pagedScenes(items, viewContext()));
    return wrap;
  }

  function currentView(): ViewDef {
    return VIEWS.find((view) => view.id === state.view) ?? (VIEWS[0] as ViewDef);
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
    scheduleNoteExpiry();
    renderHeaderAndToolbar();
    renderContent();
  }

  // ── 刷新（镜像 + 当前视图的源站数据集）──────────────────────────────────
  function failNote(kind: string, message: string): RefreshNote {
    if (kind === "unreachable" && state.latest !== null) {
      return {
        text: tc("连不上服务端 · 本机镜像", "Server unreachable · local mirror"),
        tip: tc(
          "刷新失败：连不上 Stash 服务端（网络中断、反向代理不可用或被拦截）· 现在显示的是本机镜像",
          "Refresh failed: can't reach the Stash server (offline, proxy blocked) · showing the local mirror",
        ),
        fail: true,
      };
    }
    return { text: tc("刷新失败", "Refresh failed"), tip: message, fail: true };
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

  async function doRefresh(options: { silent?: boolean } = {}): Promise<void> {
    if (data === null || state.refreshing) return;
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
      const outcome = await data.mirror.refresh(state.host);
      state.refreshing = false;
      watchdog.disarm("refresh");
      state.stale = false;
      state.latest = {
        items: outcome.items,
        sourceName: outcome.sourceName,
        generatedAt: outcome.generatedAt,
        host: outcome.host,
      };
      state.host = state.host ?? outcome.host;
      if (outcome.generatedAt > 0) state.displayAt = Math.max(state.displayAt, outcome.generatedAt);
      state.note = {
        text: outcome.added > 0 ? "+" + outcome.added : tc("无新增", "no new"),
        until: Date.now() + REFRESH_NOTE_MS,
      };
      if (options.silent !== true) {
        // 刷新当前视图的源站数据集（镜像之外的）
        for (const key of datasetsFor(state.view)) {
          if (key === "latest") continue;
          state.trending = key === "trending" ? null : state.trending;
          state.popular = key === "popular" ? null : state.popular;
          state.performers = key === "performers" ? null : state.performers;
          state.studios = key === "studios" ? null : state.studios;
        }
        ensureDatasets();
      }
    } catch (error) {
      watchdog.disarm("refresh");
      state.refreshing = false;
      state.refreshDone = 1;
      const kind = classifyError(error);
      const message = error instanceof AppError ? error.message : describeError(error);
      if (options.silent === true && state.latest !== null) {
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
    state.refreshDone = 1;
    render();
  }

  // ── 启动 / 切源 ─────────────────────────────────────────────────────────
  function armBootWatch(): void {
    watchdog.arm("boot", isTpdbHost(state.host) ? TPDB_WATCH_MS : BOOT_WATCH_MS, (waited) => {
      if (!state.booting) return;
      state.booting = false;
      state.errors.latest = tc(
        "数据源 " + Math.round(waited / 1000) + " 秒内没有响应",
        "The source did not answer within " + Math.round(waited / 1000) + "s",
      );
      render();
    });
  }

  async function boot(): Promise<void> {
    if (data === null) return;
    state.booting = true;
    armBootWatch();
    render();
    try {
      try {
        state.sources = await data.sources();
      } catch {
        state.sources = [];
      }
      const wanted = prefs.source;
      const picked =
        state.sources.find((source) => source.endpoint === wanted) ?? state.sources[0] ?? null;
      state.host = picked?.host ?? null;
      try {
        const settings = await readSettings();
        state.codeDedupe = settings.codeDedupe;
      } catch {
        // 设置读不到就用默认值，不影响取数
      }
      await loadDataset("latest");
      state.booting = false;
      watchdog.disarm("boot");
      if (state.latest === null || state.stale) await doRefresh({ silent: true });
      ensureDatasets();
      restoreScroll();
    } catch (error) {
      state.booting = false;
      watchdog.disarm("boot");
      state.errors.latest = error instanceof AppError ? error.message : describeError(error);
      render();
      restoreScroll();
    }
  }

  function restoreScroll(): void {
    if (pendingScroll <= 0) return;
    const top = pendingScroll;
    pendingScroll = 0;
    window.requestAnimationFrame(() => window.scrollTo(0, top));
  }

  async function switchSource(nextHost: string): Promise<void> {
    state.latest = null;
    state.trending = null;
    state.popular = null;
    state.performers = null;
    state.studios = null;
    state.errors = {};
    state.degraded = { trending: false, popular: false, performers: false };
    state.displayAt = 0;
    state.drill = null;
    state.pageByView[state.view] = 1;
    state.host = nextHost;
    render();
    await loadDataset("latest");
    if (state.latest === null) await doRefresh({ silent: true });
    ensureDatasets();
  }

  // ── 演员跳转 / 返回原位 ─────────────────────────────────────────────────
  function jumpPerformer(performer: PerformerRef): void {
    const localId = performer.localId ?? "";
    if (localId === "") return;
    saveReturn(sessionStore(), {
      path: location.pathname + location.search,
      view: state.view,
      page: state.pageByView[state.view] ?? 1,
      search: state.search,
      scrollTop: window.scrollY || document.scrollingElement?.scrollTop || 0,
    });
    location.href = appUrl("/performer/" + encodeURIComponent(localId));
  }

  // ── 视图 / URL / 语言 ───────────────────────────────────────────────────
  function setView(view: ViewId): void {
    if (state.view === view) return;
    state.view = view;
    state.drill = null;
    if (!(view in state.sortByView)) state.sortByView[view] = defaultSort(view, prefs.sort);
    if (!(view in state.pageByView)) state.pageByView[view] = 1;
    ensureDatasets();
    render();
    scrollTop();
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
    if (next !== null && next !== state.view) setView(next);
  }, LOCATION_POLL_MS);

  const clock = window.setInterval(() => {
    if (state.refreshing || state.booting) return;
    renderHeaderAndToolbar();
  }, CLOCK_TICK_MS);

  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    if (picker.isOn()) {
      picker.setOn(false);
      return;
    }
    if (state.drill !== null) {
      state.drill = null;
      renderContent();
    }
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

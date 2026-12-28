/**
 * 发现页外壳：页头（计数 / 状态 / 刷新）+ 一级 tab 条 + 筛选行 + 视图内容。
 *
 * 数据：五个数据集（latest / trending / popular / performers / studios）各自加载、各自
 * 成败；总览只做组合。壳子本身不做取数规则（在 page/view-data.ts），也不画卡片
 * （在 ui/views/*）。
 */

import {
  type BackfillCapsuleResult,
  fetchBackfillCapsule,
  fetchBackfillList,
  subscribeBackfill,
} from "../../api/backfill";
import type { SourcePerformerDetail } from "../../api/box";
import { costarsSync } from "../../api/costars";
import { mediaConfigGet } from "../../api/media";
import { initPlugin } from "../../api/maintenance";
import { metaQuery } from "../../api/meta";
import { runPluginOp } from "../../api/plugin-op";
import { whisparrPush, whisparrStatus } from "../../api/push";
import { readSettings } from "../../api/settings";
import { createRequestMeter } from "../../api/transport";
import {
  addSceneSourceId,
  findExistingScene,
  localSceneTitleRows,
  type OwnedSceneSummary,
  ownedSceneIndex,
  performerCreate,
} from "../../api/stash";
import { sourceKind } from "../../core/capabilities";
import {
  boxBrandName,
  boxPerformerUrl,
  boxSceneUrl,
  boxStudioUrl,
  sameBoxEndpoint,
} from "../../core/endpoints";
import { AppError, classifyError, describeError, rateLimitMessage } from "../../core/errors";
import { isZh, tc } from "../../core/i18n";
import { POLL_EVENT } from "../../core/poll";
import { appUrl } from "../../core/url";
import { type StorageLike, takeReturn } from "../../domain/back-stack";
import {
  backfillBadgeText,
  downloadBucketOf,
  pendingCapsule,
  pickBackfillBadge,
} from "../../domain/backfill";
import {
  type DatasetKey,
  datasetsFor,
  OVERVIEW_MODULES,
  type OverviewModule,
} from "../../domain/datasets";
import {
  COSTAR_SYNC_MS,
  coStarGroupsFromCache,
  coStarKnown,
  coStarRanksHash,
  coStarSetFingerprint,
  coStarStatusOf,
  emptyCoStarCache,
  filterCoStarGroups,
  mergeCoStarResult,
  type CoStarCache,
  type CoStarSyncResult,
} from "../../domain/costars";
import {
  dedupeByCode,
  isOwnedScene,
  normalizeCodeKey,
  ownedSceneLocalId,
} from "../../domain/dedupe";
import { ageFromBirth, countryIso } from "../../domain/format";
import { DEFAULT_GENDERS, normalizeGenders, scenePassesGender } from "../../domain/gender";
import { type LocalSceneTitleRow, matchLocalSceneByTitle } from "../../domain/in-library";
import {
  type CardSize,
  clampPage,
  normalizeCardSize,
  normalizeMode,
  normalizePerPage,
  normalizeSort,
  pageCount,
  SORT_KEYS,
  type SortKey,
  sortItems,
  type ViewMode,
} from "../../domain/list";
import {
  mergeLegacyPerformerSide,
  mergePerformerSideEntry,
  oldestPerformerSideKeys,
  PERFORMER_SIDE_CAP,
  type PerformerSideEntry,
  parsePerformerSideEntry,
  performerSideNeedsRefresh,
} from "../../domain/performer-side";
import {
  buildLocalPerformers,
  type CoStarGroup,
  normalizePerformerSort,
  normalizePerformerTab,
  type PerformerSceneGroup,
  type PerformerSortKey,
  type PerformerTab,
} from "../../domain/performers";
import { isPreview, type PerformerRef, type SceneItem } from "../../domain/scene";
import { matchesQuery } from "../../domain/search";
import {
  type BadgePos,
  type Caps,
  capsFromPrefs,
  DEFAULT_CAPS,
  DEFAULT_OVERVIEW_ROWS,
  type DurationBadge,
  normalizeBadgePos,
  normalizeDurationBadge,
  normalizeLookbackDays,
  normalizeStudioBadge,
  OVERVIEW_ROW_MAX_COLS,
  type OverviewLayout,
  overviewLayoutFromPrefs,
  type StudioBadge,
} from "../../domain/settings-prefs";
import {
  followSortDefault,
  initialSceneSortFor,
  isPreviewSceneSortView,
  isSharedSceneSortView,
  normalizeSharedSort,
  PREVIEW_SORT_DEFAULT,
  publishedSortDefault,
  sceneSortDefault,
} from "../../domain/sort-policy";
import { collectTags, isTagActive, newTagRules, type TagRules } from "../../domain/tags";
import {
  type FollowGroup,
  followUnreadKeys,
  groupFollowedScenes,
  sceneIsPreview,
  totalUnread,
} from "../../domain/unread";
import { windowStart } from "../../domain/window";
import {
  BACKFILL_ENABLED_EVENT,
  cacheBackfillEnabled,
  readBackfillEnabled,
} from "../../store/backfill-switch";
import { readCoStarCache, writeCoStarCache } from "../../store/costars";
import {
  emptyFollow,
  type FollowSync,
  importFollowing,
  loadFollow,
  pruneFollows,
  readFollowLocal,
  toggleFollow,
} from "../../store/follow";
import { saveGenders, syncGender } from "../../store/gender";
import { dbExists } from "../../store/idb";
import {
  bootstrapIgnore,
  exportIgnoreKeys,
  flushIgnore,
  IGNORE_CHANGED,
  type IgnoreRecord,
  ignoreCount,
  ignoreCountByKind,
  ignoreHasPending,
  ignoreKey,
  ignorePerformer,
  ignoreScene,
  importIgnoreKeys,
  isPerformerIgnored,
  isSceneIgnored,
  performerIgnoreRecord,
  sceneIgnoreRecord,
  unignore,
  unignoreAll,
} from "../../store/ignore";
import { getSharedDb, DB_NAME as MIRROR_DB_NAME, MIRROR_FRESH_MS, stats } from "../../store/mirror";
import {
  beginNetworkRound,
  cancelNetworkRound,
  claimNetworkRoundTask,
  finishBackgroundRound,
  finishNetworkRoundMirror,
  type NetworkRoundToken,
  networkStatsEpoch,
  recordCoStarLookup,
  recordNetworkModule,
  resetNetworkStats,
} from "../../store/network-stats";
import { onPagePrefsWriteFailed, readPagePrefs, writePagePrefs } from "../../store/page-prefs";
import { readPollState } from "../../store/poll";
import { readRaw } from "../../store/prefs-local";
import { bootstrapRead, flushRead, isRead, markRead, markReadAll } from "../../store/read";
import { notifyMuted, setNotifyMuted } from "../../store/notify-prefs";
import { queueSharedPrefs, SHARED_PREFS_EVENT, syncSharedPrefs } from "../../store/shared-prefs";
import { getViewCache, readBootHint, writeBootHint } from "../../store/view-cache";
import { BF_ICONS } from "../backfill-icons";
import { subscribedBadge } from "../cards/overlays";
import { showPerformerCard } from "../cards/performer-card";
import { createSelection, performerKey, type SelectionStore, sceneKey } from "../cards/selection";
import { clearAllCoverFailures } from "../components/cover";
import { createImportBtn, subscribeBtnTitle } from "../components/import-btn";
import { confirmLinkSourceId } from "../components/link-source";
import { buildPager } from "../components/pager";
import { bindBackClose } from "../dialogs/back-stack";
import { mountFindSection } from "../dialogs/find-dialog";
import { closeImageViewer, openImageViewer } from "../dialogs/image-viewer";
import { openSceneImportConfirm } from "../dialogs/import-confirm";
import { openPerformerImport } from "../dialogs/performer-import";
import { openSceneDialog } from "../dialogs/scene-dialog";
import { clear, el } from "../dom";
import { applyBackendBadge } from "../follow-poll";
import { ICONS, MODAL_X_ICON } from "../icons";
import {
  ensureMediaPrefetchWorker,
  runMediaCacheRefreshAction,
  setMediaPrefetchSourcesProvider,
  type MediaPrefetchSources,
} from "../media-prefetch";
import { publishUnread } from "../nav-badge";
import { OPEN_TAB_KEY } from "../panel/tab";
import { networkStatusBox } from "../settings/network-status";
import { readWhisparrProfile } from "../settings/push-profile";
import {
  renderSettingsGenderModule,
  renderSettingsUiModule,
  renderSettingsView,
} from "../settings/sections";
import { syncStickyEnv } from "../sticky-env";
import {
  clearSubscribedKeys,
  isSubscribedItem,
  markSubscribedId,
  markSubscribedItem,
  onSubscribedChange,
  refreshSubscribedKeys,
} from "../subscribed";
import { showToast } from "../toast";
import { mountToolbar, sceneSortOptions, type ToolbarSortOption } from "../toolbar/toolbar";
import {
  backfillCanSelect,
  backfillSelectAllKeys,
  backfillSelectAllScope,
  backfillSelectionActions,
  backfillToolbarFilters,
  openBackfillSubtab,
  renderBackfillView,
  setBackfillSubFilter,
  syncBackfillSelection,
} from "../views/backfill";
import type {
  DegradedFlags,
  IgnoredRow,
  MirrorInfo,
  SettingsPatch,
  ViewContext,
} from "../views/context";
import { renderFollowBody, renderFollowView } from "../views/follow";
import { IGNORED_CHUNK, renderIgnoredView } from "../views/ignored";
import { renderLatestView } from "../views/latest";
import { flushOverviewTrims, renderOverviewModule, renderOverviewView } from "../views/overview";
import { genderIcon, genderLabel, renderPerformersView } from "../views/performers";
import {
  cardGrid,
  errorBox,
  filterScenes,
  type ItemNode,
  inLibraryRow,
  loadingBox,
  SEARCH_LIMIT,
  scenePage,
  sceneRows,
  stateBox,
  titleMatchedCount,
} from "../views/shared";
import { renderStudiosView } from "../views/studios";
import { renderTrendingView } from "../views/trending";
import { type BatchSceneImportResult, importScenesBatch } from "./batch-import";
import { mountHeader } from "./header";
import { planSceneImport, submitSceneImport } from "./scene-import";
import { REFRESH_NOTE_MS, type RefreshNote, staleAgeLabel } from "./status";
import {
  createViewData,
  type LocalPerformerMeta,
  type PerformerDataset,
  type PerformerItem,
  type PerformerLocalInfo,
  type PerformerSideInfo,
  popularDateAfter,
  popularSinceDateAfter,
  type SceneDataset,
  type StudioDataset,
  type StudioEmptyReason,
  shapeSceneDataset,
  type ViewData,
} from "./view-data";
import {
  DEFAULT_VIEW,
  isViewId,
  renderView,
  VIEWS,
  type ViewDef,
  type ViewId,
  viewLabel,
} from "./views";
import { createWatchdog } from "./watchdog";

const VIEW_PARAM = /[?&]view=([a-z]+)/i;
const LOCATION_POLL_MS = 300;
const CLOCK_TICK_MS = 60_000;
const BOOT_WATCH_MS = 60_000;
const REFRESH_WATCH_MS = 75_000;
const TPDB_WATCH_MS = 180_000;

const SEND_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/></svg>';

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

/** 发现演员专属排序选项：按各子 tab 真实可用字段提供 */
function performerSortOptions(tab: PerformerTab): { value: PerformerSortKey; label: string }[] {
  const base: { value: PerformerSortKey; label: string }[] = [
    { value: "default", label: tc("默认", "Default") },
    { value: "name", label: tc("名字 A→Z", "Name A→Z") },
  ];
  if (tab === "local") {
    return [
      { value: "new-desc", label: tc("新作数 ↓", "New works ↓") },
      ...base.filter((option) => option.value !== "default"),
      { value: "age-asc", label: tc("年龄 ↑", "Age ↑") },
      { value: "latest-desc", label: tc("最新作品 ↓", "Newest ↓") },
      { value: "works-desc", label: tc("作品数 ↓", "Scenes ↓") },
    ];
  }
  if (tab === "co") {
    return [
      ...base,
      { value: "count-desc", label: tc("同场次数 ↓", "Co-scenes ↓") },
      { value: "latest-desc", label: tc("最新作品 ↓", "Newest ↓") },
      { value: "co-desc", label: tc("共演人数 ↓", "Co-stars ↓") },
    ];
  }
  return [
    { value: "default", label: tc("原榜顺序", "List order") },
    { value: "name", label: tc("名字 A→Z", "Name A→Z") },
    { value: "works-desc", label: tc("作品数 ↓", "Scenes ↓") },
  ];
}

/** 原版 unreadSortAvailable：热门 / 发现演员没有「未读场景」排序（钻取页有）；最新-预告需开启预告统计 */
function sortUnreadAllowed(
  view: ViewId,
  drilling: boolean,
  latestTab: "published" | "preview",
  previewCounted: boolean,
): boolean {
  if (drilling) return true;
  if (view === "latest") return latestTab === "published" || previewCounted;
  return view === "overview" || view === "studios" || view === "follow";
}

/** 原榜顺序只有热门 tab 的源站位次有语义 */
function sortHotAllowed(view: ViewId): boolean {
  return view === "trending";
}

/** 总览与最新（含两个子 tab）不提供「已发布 ↓」；工作室开启预告统计后跟随共享排序也不提供，其余保留 */
function sortPublishedAllowed(view: ViewId, drilling: boolean, previewCounted: boolean): boolean {
  if (view === "studios" && !drilling) return !previewCounted;
  return drilling || view === "trending" || view === "follow";
}

/** 关注页只保留「已发布 ↓ / 发布日期 ↓ / 未读场景」三项 */
function followSortOnly(sort: SortKey): boolean {
  return sort === "published" || sort === "date-desc" || sort === "unread";
}

function sortAvailable(
  view: ViewId,
  drilling: boolean,
  latestTab: "published" | "preview",
  previewCounted: boolean,
  sort: SortKey,
): boolean {
  if (view === "follow" && !drilling && !followSortOnly(sort)) return false;
  if (sort === "published" && !sortPublishedAllowed(view, drilling, previewCounted)) return false;
  if (sort === "hot") return sortHotAllowed(view);
  if (sort === "unread") return sortUnreadAllowed(view, drilling, latestTab, previewCounted);
  return true;
}

/** 原版 effectiveSort：当前值不可用时回退（热门回 hot，预告回 date-asc，其余回 date-desc） */
function effectiveSortFor(
  view: ViewId,
  raw: SortKey,
  drilling: boolean,
  latestTab: "published" | "preview",
  previewCounted: boolean,
): SortKey {
  if (sortAvailable(view, drilling, latestTab, previewCounted, raw)) return raw;
  if (view === "trending") return "hot";
  if (view === "latest" && latestTab === "preview" && !drilling) return "date-asc";
  return "date-desc";
}

/** 场景排序下拉选项：已发布第一、发布日期第二；热门含原榜顺序但不含未读；其他页面隐藏原榜顺序 */
function sceneSortOptionKeys(
  view: ViewId,
  drilling: boolean,
  latestTab: "published" | "preview",
  previewCounted: boolean,
): SortKey[] {
  if (view === "follow" && !drilling) return ["published", "date-desc", "unread"];
  const showPublished = sortPublishedAllowed(view, drilling, previewCounted);
  const showHot = sortHotAllowed(view);
  const showUnread = sortUnreadAllowed(view, drilling, latestTab, previewCounted);
  return SORT_KEYS.filter((key) =>
    key === "published"
      ? showPublished
      : key === "hot"
        ? showHot
        : key === "unread"
          ? showUnread
          : true,
  );
}

type Drill =
  | {
      kind: "studio";
      id: string;
      name: string;
      image: string;
      localId: string;
      items: SceneItem[];
      /** undefined = 还没查本地场景；null = 查询中；[] = 无 */
      titleRows?: LocalSceneTitleRow[] | null;
      showInLib?: boolean;
    }
  | {
      kind: "performer";
      id: string;
      name: string;
      image: string;
      gender: string;
      sceneCount: number;
      items: SceneItem[] | null;
      error: string | null;
      /** 本地库内档案（别名 / 生日 / 国籍 / localId）；undefined = 还没查，null = 查过没有 */
      local?: PerformerLocalInfo | null;
      /** 从「本地有更新 / 共同出演」进来：统计行说「新作品」 */
      fresh?: boolean;
      titleRows?: LocalSceneTitleRow[] | null;
      showInLib?: boolean;
    };

export interface ShellOptions {
  data?: ViewData;
  initialView?: ViewId;
}

export interface ShellHandle {
  destroy(): void;
  setView(view: ViewId): void;
  getView(): ViewId;
  /** 跨导航 keep-alive：切走时摘出 DOM 置 false（暂停轮询/巡检），回来挂回置 true */
  setActive(active: boolean): void;
}

interface ShellState {
  view: ViewId;
  sources: Awaited<ReturnType<ViewData["sources"]>>;
  host: string | null;
  search: string;
  tags: TagRules;
  sortByView: Record<string, SortKey>;
  /** 最新 → 预告的会话排序：只在内存里，刷新/重开页面回到 date-asc */
  previewSort: SortKey;
  perPage: number;
  mode: ViewMode;
  csize: CardSize;
  /** 发现演员子源：本地有更新 / 共同出演 / 热门榜 */
  perfSrc: PerformerTab;
  /** 发现演员专属排序：按子 tab 各自记忆 */
  perfSortByTab: Record<PerformerTab, PerformerSortKey>;
  /** 当前源上库内已关联的演员 id；null = 还没读到 */
  perfLibIds: Set<string> | null;
  /** 源站演员 id（小写）→ 本地演员档案 id（卡片演员浮窗） */
  perfLibLocal: Map<string, string>;
  /** 源站演员 id（小写）→ 本地库别名（演员列表别名列） */
  perfLibAliases: Map<string, string[]>;
  /** 源站演员 id（小写）→ 本地演员详情（本地列表更多字段） */
  perfLibMeta: Map<string, LocalPerformerMeta>;
  /** 同一批关联演员的本地条数（页头「M 位演员」，原版 linkedCount）；null = 还没读到 */
  perfLibTotal: number | null;
  perfLibEndpoint: string;
  /** 当前源没有已关联演员：旧镜像保留但不展示，发现页走专门空态 */
  noLinkedPerformers: boolean;
  lookbackDays: number;
  badgePos: BadgePos;
  studioBadge: StudioBadge;
  durationBadge: DurationBadge;
  caps: Caps;
  overview: OverviewLayout;
  wideLayout: boolean;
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
  popSince: string;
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
  follow: FollowSync | null;
  followGroups: FollowGroup[];
  followUnread: Set<string>;
  followSeq: string[] | null;
  followTotal: number;
  followOpenKey: string | null;
  followBusy: boolean;
  followNote: string | null;
  followImportFace: "busy" | "ok" | "err" | null;
  followImportLabel: string | null;
  resetLayoutFace: "ok" | null;
  previewCounted: boolean;
  notifyOn: boolean;
  tagButton: boolean;
  askTags: boolean;
  pollGenAt: number;
  owned: OwnedSceneSummary;
  ignoredKind: "scenes" | "performers";
  ignoredQ: string;
  ignoredRows: IgnoredRow[];
  ignoredTotal: number;
  ignoredTrimmed: number;
  ignoredLoading: boolean;
  ignoredError: string | null;
  /** 已取到的 96 行块号（-1 = 还没取；换 tab / 搜索词时重置） */
  ignoredChunk: number;
  ignoredReturnView: ViewId;
}

function prefsNow(): {
  sort: SortKey;
  perPage: number;
  mode: ViewMode;
  csize: CardSize;
  perfSrc: PerformerTab;
  source: string;
  popRange: number;
  popSince: string;
  trendSub: "recent" | "popular";
  genders: string[];
  previewCounted: boolean;
  tagButton: boolean;
  askTags: boolean;
  lookbackDays: number;
  badgePos: BadgePos;
  studioBadge: StudioBadge;
  durationBadge: DurationBadge;
  caps: Caps;
  overview: OverviewLayout;
  wideLayout: boolean;
} {
  const prefs = readPagePrefs();
  return {
    sort: normalizeSort(prefs.sort),
    perPage: normalizePerPage(prefs.perPage),
    mode: normalizeMode(prefs.mode),
    csize: normalizeCardSize(prefs.csize),
    perfSrc: normalizePerformerTab(prefs.perfSrc),
    source: typeof prefs.source === "string" ? prefs.source : "",
    popRange: Number.isFinite(Number(prefs.popRange)) ? Number(prefs.popRange) : 30,
    popSince: typeof prefs.popSince === "string" ? prefs.popSince : "",
    trendSub: prefs.trendSub === "popular" ? "popular" : "recent",
    genders: normalizeGenders(prefs.genderFilter),
    previewCounted: prefs.notifyPreviewScenes === true,
    tagButton: prefs.tagButton !== false,
    askTags: prefs.askTags === true,
    lookbackDays: normalizeLookbackDays(prefs.lookbackDays),
    badgePos: normalizeBadgePos(prefs.badgePos),
    studioBadge: normalizeStudioBadge(prefs.studioBadge),
    durationBadge: normalizeDurationBadge(prefs.durationBadge),
    caps: capsFromPrefs(prefs as Record<string, unknown>),
    overview: overviewLayoutFromPrefs(prefs),
    wideLayout: prefs.wideLayout === true,
  };
}

export function mountShell(host: HTMLElement, options: ShellOptions = {}): ShellHandle {
  clear(host);
  // 吸顶 / 吸底分页避让：统一走 sticky-env（只认顶部固定的 Stash 顶栏；移动端底部导航写 --ssd-pager-offset）
  syncStickyEnv();
  window.addEventListener("resize", syncStickyEnv);
  // 总览：窗口宽度变化时按新列数重排卡片行数（原版 bindResize 同口径，仅宽度变化触发；
  // 高度变化如移动端地址栏收起不重绘，避免滚动位置被重置）。
  let lastWinWidth = window.innerWidth;
  let overviewResizeTimer = 0;
  const onOverviewResize = (): void => {
    const width = window.innerWidth;
    if (Math.abs(width - lastWinWidth) < 2) return;
    lastWinWidth = width;
    window.clearTimeout(overviewResizeTimer);
    overviewResizeTimer = window.setTimeout(() => {
      if (!host.isConnected || state.view !== "overview" || state.drill !== null) return;
      if (content.querySelector(".ssd-view-overview") === null) return;
      renderContent();
      if (picker.isOn()) renderSelCount();
    }, 200);
  };
  window.addEventListener("resize", onOverviewResize);
  const prefs = prefsNow();
  const restored = takeReturn(sessionStore(), location.pathname + location.search);
  const restoredView =
    restored !== null && isViewId(restored.view) ? (restored.view as ViewId) : null;
  let pendingScroll = restored?.scrollTop ?? 0;

  // 切源代次：换源时自增。在途的旧源请求回来直接丢弃 —— 否则会把上一个源的
  // 片单写进新源（state.host 已被改掉，`??` 也不会纠正），还会挡住新源这一轮取数。
  let dataEpoch = 0;
  const loadEpoch = new Map<DatasetKey, number>();
  /** 每次 loadDataset 的唯一运行号：超时收尾后迟到的旧请求不能清理/覆盖新请求 */
  let loadRunSeq = 0;
  const loadRun = new Map<DatasetKey, number>();
  /** 在途的数据集请求（缓存先出后，后台刷新仍算在途，避免重复发起） */
  const inFlight = new Set<DatasetKey>();
  /** 首屏渲染前从持久缓存预填的数据集（后续仍需做一次校验 / 后台刷新） */
  const bootHydrated = new Map<DatasetKey, { cacheKey: string; fresh: boolean }>();
  let coStarCache: CoStarCache | null = null;
  let coStarCacheHost = "";
  const coStarInFlight = new Set<string>();
  const coStarPending = new Map<string, { force: boolean }>();
  let coStarRetryTimer = 0;
  let coStarRetryDelay = 0;
  let coStarFailAt = 0;
  let coStarFailSig = "";
  let coStarFailed = false;
  /** 共演签名依赖已拥有场景 / 库内关联演员；首屏异步就绪前不判断签名，避免把空集合当成状态变化 */
  let coStarOwnedReady = false;
  let coStarPerfLibReady = false;

  const backfillInitial = readBackfillEnabled();
  const requestedView =
    options.initialView ?? restoredView ?? viewFromSearch(location.search) ?? DEFAULT_VIEW;
  const state: ShellState = {
    view: requestedView === "backfill" && !backfillInitial ? "overview" : requestedView,
    sources: [],
    host: null,
    search: restored?.search ?? "",
    tags: newTagRules(),
    sortByView: {},
    previewSort: PREVIEW_SORT_DEFAULT,
    perPage: prefs.perPage,
    mode: prefs.mode,
    csize: prefs.csize,
    perfSrc: prefs.perfSrc,
    perfSortByTab: { local: "new-desc", co: "default", hot: "default" },
    perfLibIds: null,
    perfLibLocal: new Map(),
    perfLibAliases: new Map(),
    perfLibMeta: new Map(),
    perfLibTotal: null,
    perfLibEndpoint: "",
    noLinkedPerformers: false,
    lookbackDays: prefs.lookbackDays,
    badgePos: prefs.badgePos,
    studioBadge: prefs.studioBadge,
    durationBadge: prefs.durationBadge,
    caps: prefs.caps,
    overview: prefs.overview,
    wideLayout: prefs.wideLayout,
    pageByView: {},
    latest: null,
    trending: null,
    popular: null,
    performers: null,
    studios: null,
    degraded: { trending: false, popular: false, performers: false },
    loading: new Set(),
    errors: {},
    trendingTab: prefs.trendSub,
    latestTab: "published",
    popRange: prefs.popRange,
    popSince: prefs.popSince,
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
    follow: null,
    followGroups: [],
    followUnread: new Set(),
    followSeq: null,
    followTotal: 0,
    followOpenKey: null,
    followBusy: false,
    followNote: null,
    followImportFace: null,
    followImportLabel: null,
    resetLayoutFace: null,
    previewCounted: prefs.previewCounted,
    notifyOn: !notifyMuted(),
    tagButton: prefs.tagButton,
    askTags: prefs.askTags,
    pollGenAt: readPollState().genAt,
    owned: {
      ids: new Set<string>(),
      codes: new Set<string>(),
      sceneIds: new Map<string, string>(),
      codeSceneIds: new Map<string, string>(),
      sourceEndpoints: new Map<string, string[]>(),
    },
    ignoredKind: "scenes",
    ignoredQ: "",
    ignoredRows: [],
    ignoredTotal: 0,
    ignoredTrimmed: 0,
    ignoredLoading: false,
    ignoredError: null,
    ignoredChunk: -1,
    ignoredReturnView: "follow",
  };
  let prefsWarned = false;
  onPagePrefsWriteFailed(() => {
    if (prefsWarned) return;
    prefsWarned = true;
    showToast({
      text: tc(
        "设置未能保存：浏览器存储写不进去（可能已满），这次修改刷新后会丢失",
        "Setting not saved — browser storage rejected the write (it may be full). This change is lost on reload.",
      ),
      duration: 8000,
    });
  });
  function sharedSortNow(): SortKey {
    return normalizeSharedSort(readPagePrefs().sort);
  }
  function syncSharedSort(sort: SortKey): void {
    state.sortByView.overview = sort;
    state.sortByView.latest = sort;
  }
  state.sortByView[state.view] = initialSceneSortFor(
    state.view,
    prefs.sort,
    state.latestTab,
    state.previewSort,
    state.previewCounted,
  );
  state.pageByView[state.view] = restored?.page ?? 1;
  function rawCurrentSort(): SortKey {
    if (state.drill !== null) {
      return (
        state.sortByView.drill ??
        state.sortByView[state.view] ??
        sceneSortDefault(state.view, sharedSortNow(), state.previewCounted)
      );
    }
    if (isPreviewSceneSortView(state.view, false, state.latestTab)) return state.previewSort;
    if (isSharedSceneSortView(state.view, false, state.latestTab)) return sharedSortNow();
    if (state.view === "studios" && state.previewCounted) return sharedSortNow();
    return (
      state.sortByView[state.view] ??
      sceneSortDefault(state.view, sharedSortNow(), state.previewCounted)
    );
  }
  function effectiveCurrentSort(): SortKey {
    return effectiveSortFor(
      state.view,
      rawCurrentSort(),
      state.drill !== null,
      state.latestTab,
      state.previewCounted,
    );
  }
  function currentSceneSortOptions(): ToolbarSortOption[] {
    return sceneSortOptions(
      sceneSortOptionKeys(state.view, state.drill !== null, state.latestTab, state.previewCounted),
    );
  }
  /** 补档页搜索词（与发现页各视图的 state.search 分开，避免切 tab 串词） */
  let bfSearch = "";

  const data: ViewData = options.data ?? createViewData();
  const watchdog = createWatchdog();
  const picker: SelectionStore = createSelection();
  let pickerWasOn = picker.isOn();
  picker.subscribe(() => {
    // 多选变化只原地同步节点状态：不重建内容区，列表/页面滚动位置无需再手工恢复
    syncSelectionUI();
  });
  /** 选中演员的完整信息（键 → 演员）：批量关注 / 入库要用名字和头像 */
  const selectedPerfs = new Map<string, PerformerItem>();
  /** 选中场景的完整信息（键 → 场景）：批量忽略 / 已读要用快照与源编号 */
  const selectedScenes = new Map<string, SceneItem>();
  /** 发现页多选上限（一页 + 搜索命中，v2 同口径） */
  const SEL_MAX = 192;
  function selToastOverflow(keepN: number, addN: number): void {
    showToast({
      text: keepN
        ? tc(
            "已选 " + keepN + " 项，再加 " + addN + " 项会超过上限 " + SEL_MAX + "，请先取消一些",
            "Selected " + keepN + ", adding " + addN + " would exceed the limit of " + SEL_MAX,
          )
        : tc(
            "最多选 " + SEL_MAX + " 项，请先取消一些再继续",
            "At most " + SEL_MAX + " items — deselect some first",
          ),
      duration: 5000,
    });
  }
  /** 全选本页前校验：保留页外已选 + 本页新增不超过上限；超限整次失败 */
  function canSelectAll(keys: readonly string[]): boolean {
    if (keys.length === 0) return false;
    let add = 0;
    let onPage = 0;
    for (const key of keys) {
      if (picker.has(key)) onPage += 1;
      else add += 1;
    }
    const keep = picker.size() - onPage;
    if (keep + keys.length > SEL_MAX) {
      selToastOverflow(keep, keys.length);
      return false;
    }
    return add >= 0;
  }
  type DrillReturn = { view: ViewId; page: number; scrollY: number };
  /** 进入钻取前的原视图 / 页码 / 滚动位置；返回按钮原地恢复 */
  let drillReturn: DrillReturn | null = null;

  let noteTimer = 0;
  let noteExpiryAt = 0;
  let followNoteTimer = 0;
  let followImportTimer = 0;
  let resetLayoutTimer = 0;
  let ignoredSeq = 0;
  let ignoredSearchTimer = 0;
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
        renderAfterDataChange();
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
    if (view.id === "follow") button.appendChild(el("span", "ssd-dp-tab-dot"));
    button.addEventListener("click", () => setView(view.id));
    tabButtons.set(view.id, button);
    tabs.appendChild(button);
  }

  const toolbar = mountToolbar({
    onSearch: (value) => {
      if (state.view === "backfill") {
        bfSearch = value;
        renderContent();
        return;
      }
      state.search = value;
      state.pageByView[state.view] = 1;
      render();
    },
    onSort: (sort) => {
      if (state.view === "performers" && state.drill === null) {
        state.perfSortByTab[state.perfSrc] = normalizePerformerSort(sort, state.perfSrc);
        state.pageByView[state.view] = 1;
        render();
        return;
      }
      const sceneSort = sort as SortKey;
      if (
        !sortAvailable(
          state.view,
          state.drill !== null,
          state.latestTab,
          state.previewCounted,
          sceneSort,
        )
      ) {
        return;
      }
      if (isPreviewSceneSortView(state.view, state.drill !== null, state.latestTab)) {
        state.previewSort = sceneSort;
        state.pageByView[state.view] = 1;
        render();
        return;
      }
      state.sortByView[state.drill !== null ? "drill" : state.view] = sceneSort;
      state.pageByView[state.view] = 1;
      // 关注页组内顺序在 rebuildFollow 里按排序键生成；组顺序由 followSeq 冻住
      if (state.view === "follow" && state.drill === null) rebuildFollow(false);
      const linkedShared =
        isSharedSceneSortView(state.view, state.drill !== null, state.latestTab) ||
        (state.view === "studios" && state.drill === null && state.previewCounted);
      if (linkedShared) {
        writePagePrefs({ sort: sceneSort });
        syncSharedSort(sceneSort);
      }
      render();
    },
    onPerPage: (perPage) => {
      state.perPage = perPage;
      state.pageByView[state.view] = 1;
      writePagePrefs({ perPage });
      render();
    },
    onMode: (mode) => {
      // 总览固定网格：不写 state / 本地偏好，避免覆盖其他页面的网格 / 列表选择
      if (state.view === "overview") return;
      state.mode = mode;
      writePagePrefs({ mode });
      render();
    },
    onCardSize: (csize) => {
      state.csize = csize;
      writePagePrefs({ csize });
      renderContent();
    },
    onSource: (nextHost) => changeSource(nextHost),
    onTags: (rules) => {
      state.tags = rules;
      state.pageByView[state.view] = 1;
      render();
    },
    onSelect: (on) => picker.setOn(on),
    onBfIndexer: (value) => {
      setBackfillSubFilter("indexer", value);
      renderContent();
      renderHeaderAndToolbar();
    },
    onBfResolution: (value) => {
      setBackfillSubFilter("resolution", value);
      renderContent();
      renderHeaderAndToolbar();
    },
  });

  const selbar = el("div", "ssd-dp-selbar");
  // 原版同款顺序：× / 计数 / 全选 / 关注 / 已读 / 忽略 / 入库；× 与全选是图标按钮
  const selExit = el("button", "ssd-dp-selicon", ICONS.close);
  const selCount = el("span", "ssd-dp-selcount");
  const selAll = el("button", "ssd-dp-selicon", ICONS.box);
  const selFollow = el("button", "ssd-dp-selact");
  const selRead = el("button", "ssd-dp-selact");
  const selIgnore = el("button", "ssd-dp-selact");
  const selImport = el("button", "ssd-dp-selact primary");
  const selBfWrap = el("div", "ssd-dp-selacts");
  selAll.type = "button";
  selFollow.type = "button";
  selRead.type = "button";
  selImport.type = "button";
  selIgnore.type = "button";
  selExit.type = "button";
  selBfWrap.hidden = true;
  selbar.append(selExit, selCount, selAll, selFollow, selRead, selIgnore, selImport, selBfWrap);
  selbar.hidden = true;
  selAll.addEventListener("click", () => {
    if (state.drill === null) {
      if (state.view === "overview") {
        selectAllOverview();
        return;
      }
      if (state.view === "performers") {
        selectAllPerformers();
        return;
      }
      if (state.view === "backfill") {
        const keys = backfillSelectAllKeys() ?? backfillGroupSelectKeys();
        if (keys.length === 0) return;
        if (keys.every((key) => picker.has(key))) {
          picker.clear();
          return;
        }
        picker.clear();
        picker.selectAll(keys);
        return;
      }
    }
    // 原版同款：从眼前渲染出的卡 / 行回读本页条目，已全选则整页取消
    const items = pageSelectItems();
    if (items.length === 0) return;
    const keys = items.map((item) => sceneKey(item));
    if (keys.every((key) => picker.has(key))) {
      for (const key of keys) selectedScenes.delete(key);
      picker.unselectAll(keys);
      return;
    }
    if (!canSelectAll(keys)) return;
    for (const item of items) selectedScenes.set(sceneKey(item), item);
    picker.selectAll(keys);
  });
  selFollow.addEventListener("click", () => void batchFollowSelected());
  selRead.addEventListener("click", () => batchReadSelected());
  selImport.addEventListener("click", () => {
    const kind = selectionProfile().importKind;
    if (kind === "performer") void batchImportSelected();
    else if (kind === "scene") {
      if (discoverPageEnabled()) void batchSubscribeScenes();
      else void batchImportScenes();
    }
  });
  selIgnore.addEventListener("click", () => batchIgnoreSelected());
  selExit.addEventListener("click", () => picker.setOn(false));

  // 批量入库进度：显示期间替换「已选 N」并禁用动作按钮（原版同款）
  let importBusy = false;
  let importProg = "";

  function setImportProgress(text: string): void {
    importProg = text;
    renderSelCount();
  }

  /** 抢占批量入库：已经在跑就不重入 */
  function beginImport(): boolean {
    if (importBusy) return false;
    importBusy = true;
    importProg = tc("准备中…", "Preparing…");
    for (const button of [selFollow, selRead, selImport, selIgnore]) button.disabled = true;
    renderSelCount();
    return true;
  }

  function endImport(): void {
    importBusy = false;
    importProg = "";
  }

  const content = el("div", "ssd-dp-content");
  const capsule = el("div", "ssd-dp-capgroup");
  const capSub = el("button", "ssd-dp-cap-grp");
  const capDl = el("button", "ssd-dp-cap-grp");
  const capRec = el("button", "ssd-dp-cap-grp");
  for (const b of [capSub, capDl, capRec]) {
    b.type = "button";
  }
  capsule.append(capSub, capDl, capRec);
  capsule.hidden = true;
  const openCapsuleTab = (tab: "subs" | "downloads" | "history"): void => {
    openBackfillSubtab(tab);
    if (state.view !== "backfill") setView("backfill");
  };
  capSub.addEventListener("click", () => openCapsuleTab("subs"));
  capDl.addEventListener("click", () => openCapsuleTab("downloads"));
  capRec.addEventListener("click", () => openCapsuleTab("history"));
  const tabbar = el("div", "ssd-dp-tabbar");
  tabbar.append(tabs, capsule);
  const bfTabBadge = el("span", "ssd-dp-tab-n");
  bfTabBadge.hidden = true;
  tabButtons.get("backfill")?.appendChild(bfTabBadge);
  toolbar.mountSelbar(selbar);
  host.append(header.el, tabbar, toolbar.el, content);

  // ── 补档总开关（服务端 control.enabled；缓存用于首帧隐藏）─────────────────
  let backfillEnabled = backfillInitial;
  const bfTabButton = tabButtons.get("backfill");
  if (bfTabButton !== undefined) bfTabButton.hidden = !backfillEnabled;

  // ── 补档胶囊（原 SB 统计栏口径：待处理 · 下载中 · 已关联）──────────────────
  const bfCap = {
    push: 0,
    judge: 0,
    seek: 0,
    dl: 0,
    dlActive: 0,
    dlPaused: 0,
    dlNoProgress: false,
    dlFail: false,
    awaitLink: 0,
    rec: 0,
    pipeline: "",
  };
  const BF_CAP_POLL_MS = 15000;
  let bfCapTimer = 0;
  let bfCapLastAt = 0;
  let bfCapBusy = false;
  let active = true;

  function stopBackfillCapsulePoll(): void {
    if (bfCapTimer !== 0) {
      window.clearTimeout(bfCapTimer);
      bfCapTimer = 0;
    }
  }

  function scheduleBackfillCapsulePoll(): void {
    stopBackfillCapsulePoll();
    if (!active || !backfillEnabled || document.visibilityState === "hidden") return;
    // 补档视图自己轮询并回传 capsule 数据；发现页只在存在活跃下载时定时刷新，
    // 空闲 / 仅暂停时不发周期请求（15s 周期请求只在真正有进度变化时才有意义）
    if (state.view === "backfill" || bfCap.dlActive <= 0) return;
    bfCapTimer = window.setTimeout(() => {
      bfCapTimer = 0;
      if (!active || !backfillEnabled || document.visibilityState === "hidden") return;
      void refreshBackfillCapsule();
    }, BF_CAP_POLL_MS);
  }

  function fitBackfillCapsule(): void {
    if (!backfillEnabled) {
      capsule.hidden = true;
      return;
    }
    if (window.matchMedia("(max-width: 760px)").matches) {
      capsule.hidden = true;
      return;
    }
    const wasHidden = capsule.hidden;
    if (wasHidden) {
      capsule.style.visibility = "hidden";
      capsule.hidden = false;
    }
    const gap = 8;
    const tabsW = Math.max(tabs.scrollWidth, tabs.getBoundingClientRect().width);
    const fits = tabsW + gap + capsule.offsetWidth <= tabbar.clientWidth + 1;
    capsule.style.visibility = "";
    capsule.hidden = !fits;
  }

  function paintBackfillBadge(): void {
    if (!backfillEnabled) {
      bfTabBadge.hidden = true;
      bfTabBadge.textContent = "";
      return;
    }
    const badge = pickBackfillBadge(
      {
        found: bfCap.pipeline === "whisparr" ? 0 : bfCap.push,
        ready: bfCap.awaitLink,
        active: bfCap.dl,
        pending: bfCap.judge + bfCap.seek,
      },
      bfCap.rec,
    );
    if (badge === null) {
      bfTabBadge.hidden = true;
      bfTabBadge.textContent = "";
      bfTabBadge.className = "ssd-dp-tab-n";
      return;
    }
    bfTabBadge.hidden = false;
    bfTabBadge.className = `ssd-dp-tab-n is-${badge.tone}`;
    bfTabBadge.textContent = backfillBadgeText(badge);
    bfTabBadge.title = tc(`补档待处理 ${badge.n} 项`, `${badge.n} backfill item(s)`);
  }

  function paintCapGroup(btn: HTMLButtonElement, icon: string, tip: string, count: number): void {
    const ico = el("span", "ssd-dp-cap-ico");
    ico.innerHTML = icon;
    const num = el("span", "ssd-dp-cap-n");
    num.textContent = String(count);
    btn.replaceChildren(ico, num);
    btn.dataset.tip = tip;
    btn.setAttribute("aria-label", `${tip} ${count}`);
  }

  function paintBackfillCapsule(): void {
    if (!backfillEnabled) {
      capsule.hidden = true;
      paintBackfillBadge();
      return;
    }
    const pending = pendingCapsule({ push: bfCap.push, judge: bfCap.judge, seek: bfCap.seek });
    capSub.classList.remove("is-gr", "is-ye", "is-mut");
    if (pending.zh === "待判断") {
      capSub.classList.add("is-ye");
      paintCapGroup(capSub, BF_ICONS.alert, tc("待判断", "To review"), pending.n);
    } else if (pending.zh === "待搜索") {
      capSub.classList.add("is-mut");
      paintCapGroup(capSub, BF_ICONS.search, tc("待搜索", "To search"), pending.n);
    } else {
      capSub.classList.add("is-gr");
      paintCapGroup(capSub, BF_ICONS.check, tc("待推送", "To push"), pending.n);
    }
    paintCapGroup(capDl, ICONS.download, tc("下载中", "Downloading"), bfCap.dl);
    capDl.classList.toggle("is-active", bfCap.dlActive > 0);
    capDl.classList.toggle("is-pause", bfCap.dlActive === 0 && bfCap.dlPaused > 0);
    capDl.classList.toggle("has-fail", bfCap.dlFail);
    capDl.classList.toggle("has-noprogress", !bfCap.dlFail && bfCap.dlNoProgress);
    capDl.classList.toggle(
      "has-awaitlink",
      !bfCap.dlFail && !bfCap.dlNoProgress && bfCap.awaitLink > 0,
    );
    capRec.classList.toggle("has-value", bfCap.rec > 0);
    paintCapGroup(capRec, ICONS.link, tc("已关联", "Linked"), bfCap.rec);
    capsule.classList.toggle("has-warn", bfCap.dlFail);
    paintBackfillBadge();
    fitBackfillCapsule();
  }

  function applyBackfillEnabledState(next: boolean, refresh = true): void {
    if (backfillEnabled === next) return;
    backfillEnabled = next;
    if (bfTabButton !== undefined) {
      bfTabButton.hidden = !next;
      if (!next) {
        bfTabButton.classList.remove("on");
        bfTabButton.setAttribute("aria-selected", "false");
      }
    }
    if (!next) {
      stopBackfillCapsulePoll();
      bfTabBadge.hidden = true;
      bfTabBadge.textContent = "";
      capsule.hidden = true;
      clearSubscribedKeys();
      if (state.view === "backfill") setView("overview");
      return;
    }
    if (active) void refreshSubscribedKeys(true);
    if (refresh) startBackfillCapsulePoll();
  }

  function applyBackfillCapsuleData(payload: BackfillCapsuleResult): void {
    const { status, history, progress } = payload;
    const enabled = status.control?.enabled !== false;
    if (backfillEnabled !== enabled) {
      cacheBackfillEnabled(enabled);
      applyBackfillEnabledState(enabled, false);
    }
    if (!enabled) {
      stopBackfillCapsulePoll();
      bfTabBadge.hidden = true;
      capsule.hidden = true;
      return;
    }
    const counts = status.counts ?? {};
    bfCap.push = counts.push || 0;
    bfCap.judge = counts.judge || 0;
    bfCap.seek = counts.seek || 0;
    bfCap.awaitLink = counts.awaitLink || 0;
    bfCap.pipeline = status.pipeline ?? "";
    let activeCount = 0;
    let paused = 0;
    let failed = 0;
    let noProgress = false;
    for (const row of progress.torrents ?? []) {
      const bucket = downloadBucketOf(row);
      if (bucket === "downloading") {
        activeCount += 1;
        // 原版 SB：qB 报 stalledDL 即「无进度」（长时间没动静），显示黄点；暂停/0% 不算
        if (row.state === "stalledDL") noProgress = true;
      } else if (bucket === "paused") {
        paused += 1;
      } else if (bucket === "failed" || bucket === "missing") {
        failed += 1;
      }
    }
    const warn = failed > 0 || Boolean(status.capsule?.warn);
    bfCap.dlActive = activeCount;
    bfCap.dlPaused = paused;
    bfCap.dl = activeCount + paused;
    bfCap.dlNoProgress = noProgress;
    bfCap.dlFail = warn;
    const seen = Number(readRaw("SSD:backfillHistSeen")) || 0;
    bfCap.rec = (history.items ?? []).filter(
      (row) => row.kind === "linked" && (Number(row.at) || 0) > seen,
    ).length;
    paintBackfillCapsule();
  }

  async function refreshBackfillCapsule(): Promise<void> {
    if (!discoverPageEnabled() || bfCapBusy) return;
    if (!backfillEnabled && bfCapLastAt > 0) return;
    bfCapBusy = true;
    bfCapLastAt = Date.now();
    try {
      applyBackfillCapsuleData(await fetchBackfillCapsule());
    } catch {
      // 补档后端不可达：胶囊保持现状
    } finally {
      bfCapBusy = false;
      scheduleBackfillCapsulePoll();
    }
  }

  function startBackfillCapsulePoll(immediate = true): void {
    stopBackfillCapsulePoll();
    if (!active) return;
    // 首次挂载仍探一次（本地缓存的开关可能落后于服务端）；关闭后不再周期探
    if (!backfillEnabled && bfCapLastAt > 0) return;
    // 补档视图的 refreshData 会回传 capsule 数据，不在外壳重复请求
    if (state.view === "backfill") {
      scheduleBackfillCapsulePoll();
      return;
    }
    const due = Date.now() - bfCapLastAt >= BF_CAP_POLL_MS;
    if (document.visibilityState !== "hidden" && (immediate || due)) {
      void refreshBackfillCapsule();
      return;
    }
    scheduleBackfillCapsulePoll();
  }

  const onCapsuleResize = (): void => {
    if (active && backfillEnabled) fitBackfillCapsule();
  };
  const onBackfillChanged = (event: Event): void => {
    if (!active || !backfillEnabled) return;
    void refreshSubscribedKeys(true);
    const capsule = (event as CustomEvent<{ capsule?: BackfillCapsuleResult }>).detail?.capsule;
    if (capsule !== undefined) {
      bfCapLastAt = Date.now();
      applyBackfillCapsuleData(capsule);
      scheduleBackfillCapsulePoll();
      return;
    }
    void refreshBackfillCapsule();
  };
  const onCapsuleVisibility = (): void => {
    if (document.visibilityState === "hidden") {
      stopBackfillCapsulePoll();
      return;
    }
    if (!active || !backfillEnabled || state.view === "backfill") return;
    if (Date.now() - bfCapLastAt >= BF_CAP_POLL_MS) void refreshBackfillCapsule();
    else scheduleBackfillCapsulePoll();
  };
  window.addEventListener("resize", onCapsuleResize);
  window.addEventListener("ssd:backfill-changed", onBackfillChanged);
  document.addEventListener("visibilitychange", onCapsuleVisibility);

  // ── 视图上下文 ──────────────────────────────────────────────────────────
  function currentItemsRaw(): SceneItem[] {
    if (state.drill !== null) return state.drill.items ?? [];
    switch (state.view) {
      case "latest": {
        const items = state.latest?.items ?? [];
        const today = todayIso();
        return items.filter((item) =>
          state.latestTab === "preview" ? isPreview(item, today) : !isPreview(item, today),
        );
      }
      case "trending":
        return (state.trendingTab === "popular" ? state.popular : state.trending)?.items ?? [];
      case "follow":
        return state.followGroups.flatMap((group) => group.items);
      case "studios":
        return (state.studios?.groups ?? []).flatMap((group) => group.items);
      default:
        // 总览 / 发现演员等不承载场景数据集的视图：标签筛选只保留已选标签且计数为 0
        return [];
    }
  }

  /** 当前源配置的规范 endpoint（只认完整 URL；找不到就返回空，不回退 host） */
  function canonicalEndpointFor(host: string | null): string {
    if (host === null || host === "") return "";
    return state.sources.find((source) => source.host === host)?.endpoint.trim() ?? "";
  }

  /** 当前源 endpoint（多选键与批量写入都用它；写入必须拿配置里的完整 URL） */
  function currentEndpoint(): string {
    return canonicalEndpointFor(state.host) || state.sources[0]?.endpoint.trim() || "";
  }

  /** 本页演员卡 / 列表行（发现演员视图与总览模块）：按 DOM 上的 data-* 回读，尊重搜索与分页 */
  function pagePerformerItems(): PerformerItem[] {
    const items: PerformerItem[] = [];
    for (const card of document.querySelectorAll<HTMLElement>(
      ".ssd-dp-content .ssd-perf-grid .ssd-dp-mini[data-perf-id]," +
        " .ssd-dp-content .ssd-perf-table .ssd-perf-row[data-perf-id]",
    )) {
      const id = card.dataset.perfId ?? "";
      if (id === "") continue;
      const rank = Number.parseInt(card.dataset.perfRank ?? "", 10);
      items.push({
        id,
        name: card.dataset.perfName ?? "",
        gender: card.dataset.perfGender ?? "",
        sceneCount: Number.parseInt(card.dataset.perfCount ?? "0", 10) || 0,
        image: card.querySelector<HTMLImageElement>("img")?.src ?? "",
        ...(Number.isFinite(rank) ? { rank } : {}),
      });
    }
    return items;
  }

  /** 发现演员「全选本页」：全选 / 取消本页演员小卡 */
  function selectAllPerformers(): void {
    const endpoint = currentEndpoint();
    if (endpoint === "") return;
    const items = pagePerformerItems();
    if (items.length === 0) return;
    const keys = items.map((item) => performerKey(endpoint, item.id));
    if (keys.every((key) => picker.has(key))) {
      for (const key of keys) selectedPerfs.delete(key);
      picker.unselectAll(keys);
      return;
    }
    if (!canSelectAll(keys)) return;
    for (const item of items) selectedPerfs.set(performerKey(endpoint, item.id), item);
    picker.selectAll(keys);
  }

  /** 总览「全选本页」：演员小卡 + 场景卡 / 行一起选（原版口径） */
  function selectAllOverview(): void {
    const endpoint = currentEndpoint();
    const items = pageSelectItems();
    const perfs = endpoint === "" ? [] : pagePerformerItems();
    const sceneKeys = items.map((item) => sceneKey(item));
    const perfKeys = perfs.map((item) => performerKey(endpoint, item.id));
    const keys = [...sceneKeys, ...perfKeys];
    if (keys.length === 0) return;
    if (keys.every((key) => picker.has(key))) {
      for (const key of sceneKeys) selectedScenes.delete(key);
      for (const key of perfKeys) selectedPerfs.delete(key);
      picker.unselectAll(keys);
      return;
    }
    if (!canSelectAll(keys)) return;
    for (const item of items) selectedScenes.set(sceneKey(item), item);
    for (const item of perfs) selectedPerfs.set(performerKey(endpoint, item.id), item);
    picker.selectAll(keys);
  }

  /**
   * 批量关注：只对选中的本地演员生效（外部演员只有入库一个路径），写入时带本地档案 id。
   * 串行写服务器（避免并发各带旧 rev 撞 stale）。
   */
  async function batchFollowSelected(): Promise<void> {
    if (currentEndpoint() === "") return;
    const followed = new Set(Object.keys(state.follow?.store.performers ?? {}));
    const targets: {
      id: string;
      name: string;
      endpoint: string;
      image: string;
      localId: string;
    }[] = [];
    const seen = new Set<string>();
    for (const item of selectedPerfs.values()) {
      const id = item.id;
      const key = id.toLowerCase();
      if (id === "" || seen.has(key)) continue;
      const localId = state.perfLibLocal.get(key);
      if (localId === undefined || localId === "") continue;
      seen.add(key);
      targets.push({
        id,
        name: item.name,
        endpoint: currentEndpoint(),
        image: item.image,
        localId,
      });
    }
    const pending = targets.filter((item) => !followed.has(item.id));
    if (pending.length === 0) {
      showToast({
        text:
          targets.length === 0
            ? tc("只有本地演员才能关注", "Only local performers can be followed")
            : tc("选中的演员都已关注", "All selected performers are already followed"),
      });
      picker.setOn(false);
      return;
    }
    let ok = 0;
    let fail = 0;
    for (const item of pending) {
      const on = await setFollowFor({
        stashId: item.id,
        endpoint: item.endpoint,
        name: item.name,
        image: item.image === "" ? null : item.image,
        localId: item.localId,
      });
      if (on) ok += 1;
      else fail += 1;
    }
    showToast({
      text: tc(
        "已关注 " + ok + " 位" + (fail > 0 ? " · " + fail + " 位没存上" : ""),
        "Followed " + ok + (fail > 0 ? " · " + fail + " failed" : ""),
      ),
    });
    picker.setOn(false);
  }

  /**
   * 批量加入库（演员）：不弹预览、不拉源站详情，用卡片上的名字与头像建最小档案。
   * 已有同源编号的跳过；串行 + 120ms 间隔，避免并发建档把 SQLite 锁到写超时。
   */
  async function batchImportSelected(): Promise<void> {
    const endpoint = currentEndpoint();
    if (endpoint === "") return;
    const items = [...selectedPerfs.values()];
    if (items.length === 0) return;
    if (!beginImport()) return;
    let linked: Set<string>;
    try {
      linked = (await data.libraryPerformers(state.host)).ids;
    } catch {
      linked = new Set();
    }
    const known = new Set([...linked].map((id) => id.toLowerCase()));
    let ok = 0;
    let exist = 0;
    let failed = 0;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item === undefined) continue;
      setImportProgress(
        tc(
          "入库 " + (index + 1) + "/" + items.length,
          "Adding " + (index + 1) + "/" + items.length,
        ),
      );
      if (known.has(item.id.toLowerCase())) {
        exist += 1;
        continue;
      }
      const input: Record<string, unknown> = {
        name: item.name || tc("未知演员", "Unknown"),
        stash_ids: [{ endpoint, stash_id: item.id }],
      };
      if (item.image !== "") input.image = item.image;
      try {
        await performerCreate(input);
        ok += 1;
        known.add(item.id.toLowerCase());
      } catch {
        if (input.image === undefined) {
          failed += 1;
        } else {
          delete input.image;
          try {
            await performerCreate(input);
            ok += 1;
            known.add(item.id.toLowerCase());
          } catch {
            failed += 1;
          }
        }
      }
      await new Promise((resolve) => window.setTimeout(resolve, 120));
    }
    // 库内锚点变了：重读本地演员库（失败保留旧映射，冷却后可重试）
    endImport();
    if (ok > 0) invalidatePerformerLibrary();
    else ensurePerformerLibrary();
    const parts = [tc("入库 " + ok + " 位", ok + " added")];
    if (exist > 0) parts.push(tc("跳过 " + exist + " 位已在库", exist + " already linked"));
    if (failed > 0) parts.push(tc(failed + " 位失败", failed + " failed"));
    showToast({ text: parts.join(" · ") });
    picker.setOn(false);
  }

  /**
   * 批量入库（场景）：与原版同口径 —— 不弹预览，按设置页默认字段写。
   * 番号重复先跳过（库内番号一次取回）；stash_id 判重交给 plan；成功即标已读、
   * 从选中集移除，失败留在选中集里可原地重试。
   */
  async function batchImportScenes(): Promise<void> {
    const seen = new Set<string>();
    const items: SceneItem[] = [];
    for (const item of selectedScenes.values()) {
      const key = sceneKey(item);
      if (item.id === "" || canonicalEndpointFor(item.host) === "" || seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    if (items.length === 0) return;
    if (!beginImport()) return;

    let batch: BatchSceneImportResult;
    try {
      batch = await importScenesBatch(items, (item) => canonicalEndpointFor(item.host), {
        codeDedupe: state.codeDedupe,
        ownedKeys: state.owned.ids,
        ownedEndpoints: state.owned.sourceEndpoints,
        onProgress: (done, total) =>
          setImportProgress(
            tc(done + "/" + total + " 入库中…", "importing " + done + "/" + total + "…"),
          ),
        onImported: (item, localId) => {
          const endpoint = canonicalEndpointFor(item.host);
          rememberOwned(endpoint, item);
          if (localId !== "") item.inLib = { id: localId };
          // 入库成功即视为已读（原版同口径）
          markRead(endpoint, item.id);
          selectedScenes.delete(sceneKey(item));
        },
      });
    } catch (error) {
      endImport();
      showToast({
        text: tc("入库失败：", "Import failed: ") + describeError(error),
        duration: 7000,
      });
      render();
      return;
    }
    const doneKeys = batch.done.map((item) => sceneKey(item));

    endImport();
    void flushRead();
    rebuildFollow();
    if (batch.ok > 0) invalidatePerformerLibrary();
    if (batch.failed.length === 0) {
      picker.setOn(false);
    } else {
      // 失败项留在选中集里：原地重试比重新翻页找片现实
      picker.unselectAll(doneKeys);
      render();
    }
    const parts = [tc("入库 " + batch.ok + " 部", batch.ok + " added")];
    if (batch.skip > 0) {
      parts.push(tc("跳过 " + batch.skip + " 部已在库", batch.skip + " already linked"));
    }
    if (batch.failed.length > 0) {
      parts.push(tc(batch.failed.length + " 部失败", batch.failed.length + " failed"));
    }
    showToast({ text: parts.join(" · "), duration: batch.failed.length > 0 ? 8000 : 5000 });
  }

  /** 批量订阅（场景，发现页开启时）：默认只入补档队列（B 型）；开启「同时保存无文件场景元数据」时先建无文件场景再按 A 型订阅 */
  async function batchSubscribeScenes(): Promise<void> {
    const seen = new Set<string>();
    const items: SceneItem[] = [];
    for (const item of selectedScenes.values()) {
      const key = sceneKey(item);
      if (item.id === "" || endpointFor(item.host) === "" || seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    if (items.length === 0) return;
    if (!beginImport()) return;
    let settingsSaveMeta = false;
    try {
      settingsSaveMeta = (await readSettings()).saveBackfillMeta;
    } catch {
      settingsSaveMeta = false;
    }
    if (settingsSaveMeta) {
      endImport();
      await batchImportScenes();
      // batchImportScenes 成功后会把已入库项写回 item.inLib；这里再按 A 型订阅
      const ids = items
        .map((item) => item.inLib?.id)
        .filter((id): id is string => typeof id === "string" && id !== "");
      if (ids.length === 0) return;
      try {
        await subscribeBackfill(ids.map((sceneId) => ({ sceneId })));
        for (const id of ids) markSubscribedId(id);
      } catch (error) {
        showToast({
          text: tc("订阅失败：", "Subscribe failed: ") + describeError(error),
          duration: 7000,
        });
      }
      return;
    }
    setImportProgress(tc("订阅中…", "Subscribing…"));
    let added = 0;
    let skipped = 0;
    let failed = 0;
    const doneKeys: string[] = [];
    for (const item of items) {
      try {
        const out = await subscribeBackfill([
          {
            host: item.host,
            remoteId: item.id,
            code: item.code,
            title: item.title,
            studio: item.studio,
            studioId: item.studioId ?? "",
            performers: item.performers.map((p) => p.name),
            performerIds: Object.fromEntries(
              item.performers.filter((p) => p.id !== "").map((p) => [p.name, p.id]),
            ),
            date: item.releaseDate,
            image: item.images[0] ?? "",
            links: item.urls.map((u) => u.url),
          },
        ]);
        if ((out.added ?? []).length > 0) {
          added += 1;
          markSubscribedItem(item);
        } else {
          skipped += 1;
          if ((out.skipped ?? []).some((s) => s.reason === "already")) {
            markSubscribedItem(item);
          }
        }
        const endpoint = endpointFor(item.host);
        markRead(endpoint, item.id);
        selectedScenes.delete(sceneKey(item));
        doneKeys.push(sceneKey(item));
      } catch {
        failed += 1;
      }
    }
    endImport();
    void flushRead();
    rebuildFollow();
    if (failed === 0) picker.setOn(false);
    else {
      picker.unselectAll(doneKeys);
      render();
    }
    const parts = [tc("订阅 " + added + " 部", added + " subscribed")];
    if (skipped > 0) parts.push(tc("跳过 " + skipped + " 部已在订阅", skipped + " already queued"));
    if (failed > 0) parts.push(tc(failed + " 部失败", failed + " failed"));
    showToast({ text: parts.join(" · "), duration: failed > 0 ? 8000 : 5000 });
  }

  /** 批量标记已读：只处理选中的场景；预告不计入统计时跳过（与角标同口径） */
  function batchReadSelected(): void {
    const pairs: [string, string][] = [];
    const seen = new Set<string>();
    for (const item of selectedScenes.values()) {
      if (!state.previewCounted && sceneIsPreview(item, todayIso())) continue;
      const key = sceneKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      const endpoint = endpointFor(item.host);
      if (endpoint === "" || item.id === "") continue;
      pairs.push([endpoint, item.id]);
    }
    picker.setOn(false);
    if (pairs.length === 0) {
      showToast({ text: tc("没有可标记的场景", "No scenes to mark as read") });
      return;
    }
    markReadAll(pairs);
    void flushRead();
    rebuildFollow(true);
    render();
    showToast({
      text: tc(
        "已标记 " + pairs.length + " 部为已读",
        "Marked " + pairs.length + " scene(s) as read",
      ),
    });
  }

  /** 批量忽略：场景与演员分流写本地快照，再排队合并到服务端；toast 可撤销 */
  function batchIgnoreSelected(): void {
    const sceneUndo: string[] = [];
    const perfUndo: string[] = [];
    let already = 0;
    for (const item of selectedScenes.values()) {
      const endpoint = endpointFor(item.host);
      if (endpoint === "" || item.id === "") continue;
      if (isSceneIgnored(endpoint, item.id)) {
        already += 1;
        continue;
      }
      ignoreScene(endpoint, item.id, sceneIgnoreRecord(item));
      sceneUndo.push(ignoreKey(endpoint, item.id));
    }
    for (const item of selectedPerfs.values()) {
      const endpoint = currentEndpoint();
      if (endpoint === "") continue;
      if (isPerformerIgnored(endpoint, item.id)) {
        already += 1;
        continue;
      }
      ignorePerformer(
        endpoint,
        item.id,
        performerIgnoreRecord({
          name: item.name,
          aliases: [],
          ...(item.image === "" ? {} : { image: item.image }),
          gender: item.gender,
        }),
      );
      perfUndo.push(ignoreKey(endpoint, item.id));
    }
    picker.setOn(false);
    if (sceneUndo.length === 0 && perfUndo.length === 0) {
      showToast({
        text:
          already > 0
            ? tc("选中的都已在忽略列表里", "Selected items are already ignored")
            : tc("没有可忽略的项", "Nothing to ignore"),
      });
      return;
    }
    void flushIgnore();
    const parts: string[] = [];
    if (sceneUndo.length > 0)
      parts.push(tc(sceneUndo.length + " 部场景", sceneUndo.length + " scenes"));
    if (perfUndo.length > 0) {
      parts.push(tc(perfUndo.length + " 位演员", perfUndo.length + " performers"));
    }
    showToast({
      text: tc("已忽略 ", "Ignored ") + parts.join(tc("、", " / ")),
      actionText: tc("撤销", "Undo"),
      duration: 6000,
      onAction: () => {
        for (const key of sceneUndo) unignore("scenes", key);
        for (const key of perfUndo) unignore("performers", key);
        void flushIgnore();
      },
    });
  }

  // ── 发现演员：库内锚点与头像 ─────────────────────────────────────────────
  const PERF_LIB_RETRY_MS = 15_000;
  let perfLibTask: Promise<void> | null = null;
  let perfLibQueued = false;
  let perfLibRetryAt = 0;
  let perfLibGen = 0;
  const perfFillChecked = new Set<string>();

  /** 进入发现页后按当前源检查一次新增的库内关联演员；单次页面会话内每个源只查一次 */
  function maybeFillNewPerformers(): void {
    if (data === null || state.host === null || state.perfLibIds === null) return;
    if (state.booting || state.refreshing || state.stale || state.latest === null) return;
    if (state.view === "settings") return;
    const host = state.host;
    const endpoint = endpointFor(host).trim().toLowerCase();
    if (endpoint === "") return;
    const checkKey = host + "|" + endpoint;
    if (perfFillChecked.has(checkKey)) return;
    perfFillChecked.add(checkKey);
    const ids = [...state.perfLibIds];
    if (ids.length === 0) return;
    const windowDays = state.lookbackDays;
    void runPluginOp<{ updated?: boolean }>({
      mode: "perf_fill_new",
      host,
      endpoint,
      performerIds: ids,
      windowDays,
    })
      .then(async (res) => {
        if (res.updated !== true || state.host !== host) return;
        await data?.mirror.syncScope(host, "perf", { fresh: true });
        if (state.host !== host) return;
        await loadDataset("latest", true);
        if (state.host !== host) return;
        markCoStarsDirty();
      })
      .catch(() => {});
  }

  function renderAfterPerformerLibrary(): void {
    // 演员钻取页打开时库内映射刚到：直读新映射重绘本地档案
    if (state.drill !== null && state.drill.kind === "performer") {
      renderContent();
      renderHeaderAndToolbar();
      return;
    }
    // 总览的「有新发布的演员」也吃这份锚点；页头「M 位演员」就是它的条数
    if (state.view === "overview" && state.drill === null) {
      renderChrome();
      renderHeaderAndToolbar();
      if (!refreshOverviewModules(["latest", "performers"])) renderContent();
      if (picker.isOn()) renderSelCount();
      return;
    }
    if (state.view === "follow" && state.drill === null) {
      renderContent();
      renderHeaderAndToolbar();
      return;
    }
    if (state.view === "performers") renderContent();
    renderHeaderAndToolbar();
  }

  function resetPerformerLibrary(): void {
    perfLibGen += 1;
    perfLibTask = null;
    perfLibQueued = false;
    perfLibRetryAt = 0;
    coStarPerfLibReady = false;
    state.perfLibIds = null;
    state.perfLibLocal = new Map();
    state.perfLibAliases = new Map();
    state.perfLibMeta = new Map();
    state.perfLibTotal = null;
    state.perfLibEndpoint = "";
    state.noLinkedPerformers = false;
  }

  async function pruneFollowsForLibrary(
    host: string,
    endpoint: string,
    ids: Set<string>,
  ): Promise<void> {
    const current = state.follow;
    if (current === null) return;
    const lower = new Set([...ids].map((id) => id.toLowerCase()));
    try {
      const outcome = await pruneFollows(current, endpoint, (stashId) =>
        lower.has(stashId.toLowerCase()),
      );
      // 期间换了源或关注名单被别处改写：丢弃这次清理结果，避免覆盖新名单
      if (state.host !== host || state.follow !== current || outcome.failed) return;
      if (outcome.sync !== current) {
        state.follow = outcome.sync;
        rebuildFollow(outcome.removed > 0);
      }
    } catch {
      // 清理失败不影响本轮演员库结果，下一轮成功重读再重试
    }
  }

  /** 当前源上关注的演员（未忽略）：共同出演的「强锚点」 */
  function followedPerformerIds(): Set<string> {
    const endpoint = canonicalEndpointFor(state.host);
    const ids = new Set<string>();
    if (endpoint === "") return ids;
    for (const record of Object.values(state.follow?.store.performers ?? {})) {
      if (!sameBoxEndpoint(record.endpoint, endpoint)) continue;
      if (isPerformerIgnored(record.endpoint, record.stashId)) continue;
      ids.add(record.stashId);
    }
    return ids;
  }

  /** 读一次库内关联演员；失败保留旧数据、不写 endpoint，冷却后允许重试 */
  function ensurePerformerLibrary(force = false): void {
    if (state.host === null) return;
    const endpoint = endpointFor(state.host).trim().toLowerCase();
    if (!force && state.perfLibIds !== null && state.perfLibEndpoint === endpoint) return;
    if (force) {
      if (state.perfLibIds !== null) state.perfLibEndpoint = "";
      perfLibRetryAt = 0;
      if (perfLibTask !== null) {
        perfLibQueued = true;
        return;
      }
    } else {
      if (perfLibTask !== null) return;
      if (perfLibRetryAt > Date.now()) return;
    }
    const host = state.host;
    const myGen = perfLibGen;
    perfLibTask = data
      .libraryPerformers(host)
      .then(async (lib) => {
        if (state.host !== host || myGen !== perfLibGen) return;
        state.perfLibIds = lib.ids;
        state.perfLibLocal = lib.localIds;
        state.perfLibAliases = lib.aliases;
        state.perfLibMeta = lib.meta;
        state.perfLibTotal = lib.total;
        state.perfLibEndpoint = endpoint;
        state.noLinkedPerformers = lib.ids.size === 0;
        void getViewCache().then((cache) =>
          cache?.write(`ssd3:${host}:perfLib`, host, "perfLib", {
            ids: [...lib.ids],
            localIds: [...lib.localIds.entries()],
            aliases: [...lib.aliases.entries()],
            meta: [...lib.meta.entries()],
            total: lib.total,
          }),
        );
        await pruneFollowsForLibrary(host, endpointFor(host), lib.ids);
      })
      .catch(() => {
        if (state.host !== host || myGen !== perfLibGen) return;
        perfLibRetryAt = Date.now() + PERF_LIB_RETRY_MS;
      })
      .finally(() => {
        if (myGen !== perfLibGen) return;
        perfLibTask = null;
        if (perfLibQueued) {
          perfLibQueued = false;
          ensurePerformerLibrary(true);
          return;
        }
        coStarPerfLibReady = true;
        renderAfterPerformerLibrary();
        maybeFillNewPerformers();
        maybeSyncCostars();
      });
  }

  function invalidatePerformerLibrary(): void {
    if (state.host !== null) state.perfLibEndpoint = "";
    perfLibRetryAt = 0;
    data?.clearPerformerScenes();
    ensurePerformerLibrary(true);
  }

  /** 外部演员侧信息（头像 + 别名）：同一次 findPerformer 批查，统一 200 条 / 12h 新鲜期 / 按条 at */
  const performerSideCache = new Map<string, PerformerSideEntry>();
  const sideCacheLoads = new Map<string, Promise<void>>();
  /** 在途批查按 id 登记：并发重绘共用同一次请求，后一遍等结果回填自己的卡片 */
  const sideFetching = new Map<string, Promise<void>>();
  const sideInfoChains = new Map<string, Promise<void>>();
  /** 场景刷新作废代数：在途批查落地时代数变了就丢弃，避免回写旧头像 / 旧别名 */
  const sideEpochs = new Map<string, number>();

  function sideCacheKey(endpoint: string): string {
    return "ssd3:" + endpoint + ":performerSide";
  }

  function portraitCacheKey(endpoint: string): string {
    return "ssd3:" + endpoint + ":coAvatar";
  }

  /** 上一版头像缓存键（只有头像 map）：仅用于旧缓存迁移 */
  function legacyPortraitCacheKey(endpoint: string): string {
    return "ssd3:" + endpoint + ":portraits";
  }

  /** 上一版别名缓存键：仅用于旧缓存迁移 */
  function aliasCacheKey(endpoint: string): string {
    return "ssd3:" + endpoint + ":performerAliases";
  }

  function trimSideCache(endpoint: string): void {
    const prefix = endpoint + "|";
    const rows: Array<[string, PerformerSideEntry]> = [];
    for (const [key, entry] of performerSideCache) {
      if (key.startsWith(prefix)) rows.push([key, entry]);
    }
    for (const key of oldestPerformerSideKeys(rows, PERFORMER_SIDE_CAP)) {
      performerSideCache.delete(key);
    }
  }

  function sideMapFor(endpoint: string): Record<string, PerformerSideEntry> {
    const prefix = endpoint + "|";
    const map: Record<string, PerformerSideEntry> = {};
    for (const [key, entry] of performerSideCache) {
      if (key.startsWith(prefix)) map[key.slice(prefix.length)] = entry;
    }
    return map;
  }

  function sideOutFor(ids: readonly string[], endpoint: string): Record<string, PerformerSideInfo> {
    const prefix = endpoint + "|";
    const out: Record<string, PerformerSideInfo> = {};
    for (const id of ids) {
      if (id === "") continue;
      const entry = performerSideCache.get(prefix + id);
      out[id] = { image: entry?.image ?? "", aliases: entry?.aliases ?? [] };
    }
    return out;
  }

  /** 当前源的侧信息缓存只读一次（并发调用共用同一个 Promise）；旧 coAvatar / performerAliases 首次读到自动迁移 */
  function loadSideCache(endpoint: string, host: string | null): Promise<void> {
    const existing = sideCacheLoads.get(endpoint);
    if (existing !== undefined) return existing;
    const epoch = sideEpochs.get(endpoint) ?? 0;
    const task = (async () => {
      const cache = await getViewCache();
      if (cache === null) return;
      const current = await cache.read<Record<string, unknown>>(sideCacheKey(endpoint));
      let loaded: Record<string, PerformerSideEntry> = {};
      if (current !== null && typeof current.value === "object" && current.value !== null) {
        for (const [id, raw] of Object.entries(current.value)) {
          const entry = parsePerformerSideEntry(raw);
          if (entry !== null) loaded[id] = entry;
        }
      }
      let migrated = false;
      if (Object.keys(loaded).length === 0) {
        const [portraitHit, legacyHit, aliasHit] = await Promise.all([
          cache.read<Record<string, unknown>>(portraitCacheKey(endpoint)),
          cache.read<Record<string, unknown>>(legacyPortraitCacheKey(endpoint)),
          cache.read<Record<string, unknown>>(aliasCacheKey(endpoint)),
        ]);
        const portrait = portraitHit ?? legacyHit;
        if (portrait !== null || aliasHit !== null) {
          loaded = mergeLegacyPerformerSide(
            portrait?.value,
            portrait?.fetchedAt ?? 0,
            aliasHit?.value,
            aliasHit?.fetchedAt ?? 0,
          );
          migrated = Object.keys(loaded).length > 0;
        }
      }
      if (epoch !== (sideEpochs.get(endpoint) ?? 0)) return;
      const prefix = endpoint + "|";
      for (const [id, entry] of Object.entries(loaded)) {
        const key = prefix + id;
        if (!performerSideCache.has(key)) performerSideCache.set(key, entry);
      }
      trimSideCache(endpoint);
      if (migrated && host !== null) {
        await cache.write(sideCacheKey(endpoint), host, "performerSide", sideMapFor(endpoint));
        await Promise.all([
          cache.delete(portraitCacheKey(endpoint)),
          cache.delete(legacyPortraitCacheKey(endpoint)),
          cache.delete(aliasCacheKey(endpoint)),
        ]);
      }
    })().catch(() => {});
    sideCacheLoads.set(endpoint, task);
    return task;
  }

  /** 场景刷新后作废外部演员侧信息：内存 + IDB 一起清；旧别名键一并清掉 */
  async function invalidatePerformerSideCache(endpoint: string): Promise<void> {
    if (endpoint === "") return;
    sideEpochs.set(endpoint, (sideEpochs.get(endpoint) ?? 0) + 1);
    const prefix = endpoint + "|";
    for (const key of [...performerSideCache.keys()]) {
      if (key.startsWith(prefix)) performerSideCache.delete(key);
    }
    for (const key of [...sideFetching.keys()]) {
      if (key.startsWith(prefix)) sideFetching.delete(key);
    }
    sideCacheLoads.delete(endpoint);
    const cache = await getViewCache();
    if (cache !== null) {
      await Promise.all([
        cache.delete(sideCacheKey(endpoint)),
        cache.delete(portraitCacheKey(endpoint)),
        cache.delete(legacyPortraitCacheKey(endpoint)),
        cache.delete(aliasCacheKey(endpoint)),
      ]);
    }
  }

  /** 同一源的批查串行执行：并发重绘只让第一遍发请求，后一遍等结果回填自己的卡片 */
  function enqueueSideInfo<T>(endpoint: string, task: () => Promise<T>): Promise<T> {
    const prev = sideInfoChains.get(endpoint) ?? Promise.resolve();
    const cur = prev.then(task, task);
    sideInfoChains.set(
      endpoint,
      cur.then(
        () => undefined,
        () => undefined,
      ),
    );
    return cur;
  }

  /** 批量补头像 + 别名：成功一次整批落统一缓存；失败的分块保持旧条目，下次重绘重试 */
  function fetchPerformerSide(
    endpoint: string,
    host: string,
    ids: readonly string[],
  ): Promise<void> {
    const epoch = sideEpochs.get(endpoint) ?? 0;
    const prefix = endpoint + "|";
    const task = enqueueSideInfo(endpoint, async () => {
      try {
        const { info: fetched, failed } = await data.performerSideInfo(host, ids);
        if (epoch !== (sideEpochs.get(endpoint) ?? 0)) return;
        const failedSet = new Set(failed);
        let answered = 0;
        for (const id of ids) {
          if (failedSet.has(id)) continue;
          const info = fetched[id];
          const previous = performerSideCache.get(prefix + id);
          const merged = mergePerformerSideEntry(
            previous,
            { image: info?.image ?? "", aliases: info?.aliases ?? [] },
            Date.now(),
          );
          // 无变化的演员只推进校验时间，不替换内容；空结果不覆盖旧值
          performerSideCache.set(prefix + id, merged.entry);
          answered += 1;
        }
        if (answered === 0) return;
        trimSideCache(endpoint);
        const cache = await getViewCache();
        if (cache !== null && epoch === (sideEpochs.get(endpoint) ?? 0)) {
          void cache.write(sideCacheKey(endpoint), host, "performerSide", sideMapFor(endpoint));
        }
      } catch {
        // 整批失败：缓存与时间戳保持不动，下次渲染还能重试
      }
    });
    for (const id of ids) sideFetching.set(prefix + id, task);
    void task.finally(() => {
      for (const id of ids) {
        if (sideFetching.get(prefix + id) === task) sideFetching.delete(prefix + id);
      }
    });
    return task;
  }

  /**
   * 卡片头像 + 别名按需批量补：
   * - 12h 内直接读缓存，不查源站；
   * - 超过 12h 先用旧缓存显示，只对当前可见 id 后台复核；有变化才更新内容，未见旧条目保留；
   * - 首次缺失等批查返回后给首次画面，陈旧缓存不等请求（结果通过 onUpdate 回填）。
   */
  async function performerSideInfoFor(
    ids: readonly string[],
    onUpdate?: (map: Record<string, PerformerSideInfo>) => void,
  ): Promise<Record<string, PerformerSideInfo>> {
    const wanted = ids.filter((id) => id !== "");
    if (wanted.length === 0) return {};
    const host = state.host;
    if (host === null) return {};
    const endpoint = endpointFor(host).trim().toLowerCase();
    await loadSideCache(endpoint, host);
    const prefix = endpoint + "|";
    const now = Date.now();
    const refresh: string[] = [];
    const wait: Promise<void>[] = [];
    const background: Promise<void>[] = [];
    for (const id of wanted) {
      const key = prefix + id;
      const entry = performerSideCache.get(key);
      if (!performerSideNeedsRefresh(entry, now)) continue;
      const inFlight = sideFetching.get(key);
      if (inFlight !== undefined) {
        if (entry === undefined) {
          if (!wait.includes(inFlight)) wait.push(inFlight);
        } else if (!background.includes(inFlight)) {
          background.push(inFlight);
        }
        continue;
      }
      if (!refresh.includes(id)) refresh.push(id);
    }
    if (refresh.length > 0) {
      const task = fetchPerformerSide(endpoint, host, refresh);
      const hasMissing = refresh.some((id) => !performerSideCache.has(prefix + id));
      if (hasMissing) wait.push(task);
      else background.push(task);
    }
    if (wait.length > 0) await Promise.all(wait);
    const out = sideOutFor(wanted, endpoint);
    if (background.length > 0 && onUpdate !== undefined) {
      void Promise.all(background).then(() => {
        onUpdate(sideOutFor(wanted, endpoint));
      });
    }
    return out;
  }

  // 镜像列表的最终口径（原版 hydrateSyncScenes + filterPipeline 的两道过滤）：
  //   ① 回看窗口下界 since：镜像块按服务端窗口切，用户把窗口调小之后块还在（服务端
  //      要到下一轮 incr 才裁），这里按 since 直接不显示 —— 调小窗口是纯本地动作，
  //      0 请求。预告是未来日期，不受下界影响。
  //   ② 场景层性别偏好：至少一位演员符合才收，全无演员的条目不拦；未知性别按源判
  //      ——TPDB 放行（源本身少带性别，按未知隐藏会把整源筛空），其它源隐藏。
  // 纯本地计算并带 memo（同一次镜像 + 同一组偏好只算一遍）：改偏好 / 改窗口零请求。
  let latestCache: {
    src: SceneItem[];
    since: string | null;
    genders: string;
    tpdb: boolean;
    items: SceneItem[];
  } | null = null;

  function noLinkedPerformers(): boolean {
    if (state.noLinkedPerformers) return true;
    if (state.perfLibIds === null) return false;
    const endpoint = endpointFor(state.host).trim().toLowerCase();
    return state.perfLibEndpoint === endpoint && state.perfLibIds.size === 0;
  }

  function latestItems(): SceneItem[] {
    if (noLinkedPerformers()) return [];
    const latest = state.latest;
    if (latest === null) {
      latestCache = null;
      return [];
    }
    const since = windowStart(state.lookbackDays, todayIso());
    const allowUnknown = isTpdbHost(state.host);
    const genders = state.genders.join(",");
    if (
      latestCache !== null &&
      latestCache.src === latest.items &&
      latestCache.since === since &&
      latestCache.genders === genders &&
      latestCache.tpdb === allowUnknown
    ) {
      return latestCache.items;
    }
    const items = latest.items.filter((item) => {
      if (since !== null && item.releaseDate !== "" && item.releaseDate < since) return false;
      return scenePassesGender(item.performers, state.genders, allowUnknown);
    });
    latestCache = { src: latest.items, since, genders, tpdb: allowUnknown, items };
    return items;
  }

  /** 演员侧当前可见列表：先摘掉已拥有 / 已忽略，再按 codeDedupe 决定是否按番号去重 */
  function visibleLatestItems(): SceneItem[] {
    const visible = latestItems().filter((item) => !isOwnedItem(item) && !isIgnoredItem(item));
    return dedupeByCode(visible, (item) => item.code, state.codeDedupe);
  }

  /**
   * 页头计数（原版 headerSceneCount + d.linkedCount）：
   *   · 场景 = 演员侧（去已拥有/已忽略）∪ 工作室侧，按 `endpoint:id` 去重；
   *     同一部片常同时出现在两边，不能相加。预告算不算跟「预告计入统计」开关走。
   *   · 演员 = 本地关联到该源的演员数，不是镜像里出现过的演员数。
   */
  function headerCounts(): { scenes: number | null; performers: number | null } {
    const latest = state.latest;
    if (latest === null) return { scenes: null, performers: null };
    const today = todayIso();
    const seen = new Set<string>();
    const seenCodes = new Set<string>();
    const add = (items: readonly SceneItem[]): void => {
      for (const item of items) {
        if (!state.previewCounted && isPreview(item, today)) continue;
        if (state.codeDedupe) {
          const code = normalizeCodeKey(item.code);
          if (code !== "") {
            if (seenCodes.has(code)) continue;
            seenCodes.add(code);
          }
        }
        seen.add(endpointFor(item.host).toLowerCase() + ":" + item.id.toLowerCase());
      }
    };
    add(visibleLatestItems());
    // 工作室侧同样去已拥有 / 已忽略（原版 buildStudio 在拼数据集时就剪掉了）
    for (const group of state.studios?.groups ?? []) {
      const visible = group.items.filter((item) => !isOwnedItem(item) && !isIgnoredItem(item));
      add(dedupeByCode(visible, (item) => item.code, state.codeDedupe));
    }
    return {
      scenes: seen.size,
      // 库内关联演员还没读到时画「—」，别用 0 冒充（原版 perfBlind 同一处理）
      performers: state.perfLibTotal,
    };
  }

  async function hydrateCoStarsCache(): Promise<void> {
    const host = state.host;
    if (host === null || host === "") {
      coStarCache = null;
      coStarCacheHost = "";
      return;
    }
    const cache = await readCoStarCache(host);
    if (state.host !== host) return;
    coStarCache = cache;
    coStarCacheHost = host;
  }

  function coStarSignature(): string {
    const endpoint = currentEndpoint().trim().toLowerCase();
    const ignored = exportIgnoreKeys();
    return [
      state.host ?? "",
      endpoint,
      state.lookbackDays,
      [...state.genders].sort().join(","),
      state.previewCounted ? 1 : 0,
      state.codeDedupe ? 1 : 0,
      state.follow?.rev ?? 0,
      coStarSetFingerprint(followedPerformerIds()),
      coStarSetFingerprint([...ignored.scenes, ...ignored.performers]),
      coStarSetFingerprint(state.owned.ids),
      coStarSetFingerprint(state.owned.codes),
      coStarSetFingerprint(state.perfLibIds ?? []),
      state.perfLibEndpoint,
      state.latest?.generatedAt ?? 0,
    ].join("|");
  }

  function clearCoStarsRetry(): void {
    if (coStarRetryTimer !== 0) {
      window.clearTimeout(coStarRetryTimer);
      coStarRetryTimer = 0;
    }
  }

  function rerenderCoStars(): void {
    if (state.view === "overview" || state.view === "performers") renderAfterDataChange();
  }

  function retryCoStarsNow(force: boolean): void {
    coStarFailed = false;
    coStarFailAt = 0;
    coStarFailSig = "";
    maybeSyncCostars(force);
    rerenderCoStars();
  }

  function currentCoStarStatus(): ReturnType<typeof coStarStatusOf> {
    const host = state.host;
    const cache = host !== null && host !== "" && coStarCacheHost === host ? coStarCache : null;
    const endpoint = host !== null && host !== "" ? currentEndpoint().trim().toLowerCase() : "";
    const inFlight =
      host !== null && host !== "" && endpoint !== "" && coStarInFlight.has(host + "|" + endpoint);
    return coStarStatusOf({
      hasCache: cache !== null,
      inFlight,
      failed: coStarFailed,
      degraded: cache?.degraded === true,
    });
  }

  function scheduleCoStarsRetry(host: string, epoch: number): void {
    if (state.host !== host || epoch !== dataEpoch) return;
    if (state.view !== "overview" && state.view !== "performers") return;
    if (coStarRetryTimer !== 0) return;
    const delay = coStarRetryDelay > 0 ? coStarRetryDelay : 15_000;
    coStarRetryDelay = Math.min(Math.max(delay * 2, 15_000), 5 * 60_000);
    coStarRetryTimer = window.setTimeout(() => {
      coStarRetryTimer = 0;
      if (state.host !== host || epoch !== dataEpoch) return;
      if (state.view !== "overview" && state.view !== "performers") return;
      retryCoStarsNow(false);
    }, delay);
  }

  function markCoStarsDirty(): void {
    if (coStarCache !== null) coStarCache = { ...coStarCache, sig: "" };
    maybeSyncCostars();
  }

  function maybeSyncCostars(force = false): void {
    const host = state.host;
    if (host === null || host === "" || data === null) return;
    if (!coStarOwnedReady || !coStarPerfLibReady) return;
    if (ignoreHasPending()) {
      void flushIgnore().then(() => {
        if (!ignoreHasPending()) {
          maybeSyncCostars(force);
          rerenderCoStars();
        }
      });
      return;
    }
    const endpoint = currentEndpoint().trim();
    if (endpoint === "") return;
    const sig = coStarSignature();
    const cache = coStarCacheHost === host ? coStarCache : null;
    const stale =
      cache === null || cache.at <= 0 || cache.degraded || Date.now() - cache.at > COSTAR_SYNC_MS;
    if (!force && !stale && cache?.sig === sig) return;
    if (!force && coStarFailAt > 0 && Date.now() - coStarFailAt < 15_000 && coStarFailSig === sig) {
      scheduleCoStarsRetry(host, dataEpoch);
      return;
    }
    const hostKey = host + "|" + endpoint.toLowerCase();
    if (coStarInFlight.has(hostKey)) {
      const prev = coStarPending.get(hostKey);
      coStarPending.set(hostKey, { force: force || (prev?.force ?? false) });
      return;
    }
    clearCoStarsRetry();
    coStarInFlight.add(hostKey);
    coStarFailed = false;
    const epoch = dataEpoch;
    const networkEpoch = networkStatsEpoch();
    const sentCache = cache;
    void costarsSync({
      host,
      endpoint,
      known: coStarKnown(sentCache),
      ranksHash: sentCache === null ? "" : coStarRanksHash(sentCache.ranks),
      ...(force ? { force: true } : {}),
    })
      .then(async (raw) => {
        if (epoch !== dataEpoch || state.host !== host) return;
        const result = raw as unknown as CoStarSyncResult;
        if (typeof result.host !== "string") return;
        recordCoStarLookup(
          typeof result.profileMs === "number" ? result.profileMs : null,
          result.profileOk !== false,
          networkEpoch,
        );
        const base = sentCache ?? emptyCoStarCache(host);
        const merged = mergeCoStarResult(base, result, host, sig);
        coStarCache = merged.cache;
        coStarCacheHost = host;
        coStarFailAt = 0;
        coStarFailSig = "";
        coStarFailed = false;
        try {
          await writeCoStarCache(host, merged.cache);
        } catch {
          // 本地存储不可用：保留本次内存结果，照常展示
        }
        if (epoch !== dataEpoch || state.host !== host) return;
        if (merged.cache.degraded) {
          scheduleCoStarsRetry(host, epoch);
        } else {
          coStarRetryDelay = 0;
          clearCoStarsRetry();
        }
      })
      .catch(() => {
        if (epoch === dataEpoch && state.host === host) {
          coStarFailAt = Date.now();
          coStarFailSig = sig;
          coStarFailed = true;
          scheduleCoStarsRetry(host, epoch);
        }
      })
      .finally(() => {
        coStarInFlight.delete(hostKey);
        const pending = coStarPending.get(hostKey);
        coStarPending.delete(hostKey);
        if (epoch !== dataEpoch || state.host !== host) return;
        if (pending !== undefined) {
          const current = coStarCacheHost === host ? coStarCache : null;
          if (pending.force || current === null || current.sig !== coStarSignature()) {
            maybeSyncCostars(pending.force);
          }
        } else if (
          coStarCacheHost === host &&
          coStarCache !== null &&
          coStarCache.sig !== coStarSignature()
        ) {
          maybeSyncCostars();
        }
        // 必须在清掉在途标记并决定是否续跑之后重绘：
        // 否则重绘时仍会被判成「同步中」，提示不会自动消失。
        rerenderCoStars();
      });
  }

  function coStarScenesFor(
    id: string,
    anchorItems: readonly SceneItem[],
    anchorIds: ReadonlySet<string>,
    today: string,
  ): SceneItem[] {
    const wanted = id.toLowerCase();
    const endpoint = currentEndpoint();
    const out: SceneItem[] = [];
    for (const item of anchorItems) {
      if (!state.previewCounted && isPreview(item, today)) continue;
      const performers = item.performers;
      if (!performers.some((p) => p.id.toLowerCase() === wanted)) continue;
      const hasAnchor = performers.some(
        (p) =>
          p.id !== "" && anchorIds.has(p.id.toLowerCase()) && !isPerformerIgnored(endpoint, p.id),
      );
      if (!hasAnchor) continue;
      out.push(item);
      if (out.length >= 12) break;
    }
    out.sort((a, b) =>
      a.releaseDate === b.releaseDate ? 0 : a.releaseDate < b.releaseDate ? 1 : -1,
    );
    return out;
  }

  function viewContext(): ViewContext {
    const view = state.view;
    const sort = effectiveCurrentSort();
    const ignoredKeys = exportIgnoreKeys();
    const today = todayIso();
    const followed = followedPerformerIds();
    let performerGroups: PerformerSceneGroup[] | null = null;
    let coStars: CoStarGroup[] | null = null;
    let performerPreviewOnly = false;
    // 总览的「有新发布的演员」与发现演员的派生 tab 共用同一份分组
    const wantsPerformers =
      view === "overview" || (view === "performers" && state.perfSrc !== "hot");
    if (wantsPerformers && state.latest !== null && state.perfLibIds !== null) {
      const anchors = new Set([...state.perfLibIds, ...followed]);
      const buildOptions = {
        today,
        previewCounted: state.previewCounted,
        genders: state.genders,
        followedIds: followed,
        isIgnored: (id: string) => isPerformerIgnored(endpointFor(state.host), id),
      };
      // 原版 byActor 是在过滤管线（去已拥有 / 已忽略）之后才分组的，
      // 所以「N 人次」「新作 N」里不含已拥有与已忽略的片。
      const anchorItems = visibleLatestItems();
      const local = buildLocalPerformers(anchorItems, anchors, buildOptions);
      performerGroups = local.groups;
      performerPreviewOnly = local.previewOnly;
      // 共同出演由服务端按同一套权威口径选固定 96 位；浏览器只读缓存并本地排序
      if (coStarCache !== null && coStarCacheHost === state.host) {
        const lowerAnchors = new Set([...anchors].map((id) => id.toLowerCase()));
        const cachedGroups = coStarGroupsFromCache(coStarCache, (id) =>
          coStarScenesFor(id, anchorItems, lowerAnchors, today),
        );
        const groups =
          cachedGroups === null ? null : filterCoStarGroups(cachedGroups, lowerAnchors);
        if (view === "overview" && groups !== null && state.caps.overviewCoStarPerSource > 0) {
          const used = new Map<string, number>();
          const cap = state.caps.overviewCoStarPerSource;
          coStars = groups.filter((group) => {
            const source = group.coWith[0]?.id ?? "";
            if (source === "") return true;
            const count = used.get(source) ?? 0;
            if (count >= cap) return false;
            used.set(source, count + 1);
            return true;
          });
        } else {
          coStars = groups;
        }
      } else {
        coStars = null;
      }
      maybeSyncCostars();
    }
    const coStarStatus = currentCoStarStatus();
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
      latest: state.latest === null ? null : latestItems(),
      noLinkedPerformers: noLinkedPerformers(),
      trending: state.trending?.items ?? null,
      popular: state.popular?.items ?? null,
      performers: state.performers?.items ?? null,
      studios: state.studios?.groups ?? null,
      studioEmptyReason: state.studios?.emptyReason ?? null,
      perfSrc: state.perfSrc,
      perfSort: state.perfSortByTab[state.perfSrc],
      performerGroups,
      coStars,
      coStarStatus,
      performerPreviewOnly,
      degraded: state.degraded,
      errors: state.errors,
      loading: state.loading,
      busyModules: overviewBusyModules(),
      trendingTab: state.trendingTab,
      latestTab: state.latestTab,
      latestPublishedSort: sharedSortNow(),
      latestPreviewSort: state.previewSort,
      popRange: state.popRange,
      popSince: state.popSince,
      popularFetchedAt: state.popular?.fetchedAt ?? 0,
      selecting: picker.isOn(),
      isSelected: (item) => picker.has(sceneKey(item)),
      isSelectedPerformer: (item) => picker.has(performerKey(currentEndpoint(), item.id)),
      onToggleSelect: (item) => {
        const key = sceneKey(item);
        // 与演员同理：先维护快照表，toggle 会同步触发 render
        if (picker.has(key)) {
          selectedScenes.delete(key);
          picker.toggle(key);
          return;
        }
        if (picker.size() >= SEL_MAX) {
          selToastOverflow(0, 1);
          return;
        }
        selectedScenes.set(key, item);
        picker.toggle(key);
      },
      onToggleSelectPerformer: (item) => {
        const key = performerKey(currentEndpoint(), item.id);
        // 先更新信息表再 toggle：toggle 会同步触发 render，晚一步按钮会短暂为灰
        if (picker.has(key)) {
          selectedPerfs.delete(key);
          picker.toggle(key);
          return;
        }
        if (picker.size() >= SEL_MAX) {
          selToastOverflow(0, 1);
          return;
        }
        selectedPerfs.set(key, item);
        picker.toggle(key);
      },
      isFollowUnread: (item) => state.followUnread.has(sceneKey(item)),
      isReadScene: (item) =>
        (sceneIsPreview(item, todayIso()) && !state.previewCounted) ||
        isRead(endpointFor(item.host), item.id),
      isFollowed: (performer) => state.follow?.store.performers[performer.id] !== undefined,
      isOwnedScene: (item) => isOwnedItem(item),
      ownedInLib: (item) => ownedInLibFor(item),
      isSubscribedScene: (item) => isSubscribedItem(item),
      onOpenLocal: (item) => openLocalCopy(item),
      onAddSourceId: (item) => addSourceIdFor(item),
      canAddSourceId: (item) => canAddSourceIdFor(item),
      isIgnoredScene: (item) => isIgnoredItem(item),
      isIgnoredPerformer: (id) => isPerformerIgnored(endpointFor(state.host), id),
      follow: {
        groups: state.followGroups,
        openKey: state.followOpenKey,
        unread: state.followTotal,
        busy: state.followBusy,
        note: state.followNote,
        importFace: state.followImportFace,
        importLabel: state.followImportLabel,
        allCount: state.follow === null ? 0 : Object.keys(state.follow.store.performers).length,
        previewCounted: state.previewCounted,
      },
      ignored: {
        kind: state.ignoredKind,
        q: state.ignoredQ,
        rows: state.ignoredRows,
        total: state.ignoredTotal,
        trimmed: state.ignoredTrimmed,
        loading: state.ignoredLoading,
        error: state.ignoredError,
        counts: ignoreCountByKind(),
        page: state.pageByView.ignored ?? 1,
        perPage: state.perPage,
        chunk: state.ignoredChunk,
      },
      ignoredCount: ignoreCount(),
      lookbackDays: state.lookbackDays,
      lookbackStart: windowStart(state.lookbackDays, todayIso()),
      badgePos: state.badgePos,
      studioBadge: state.studioBadge,
      durationBadge: state.durationBadge,
      genders: state.genders,
      caps: state.caps,
      // 演员上限只给库内已关联的演员计名额（原版 capByActor 口径）
      libIds: state.perfLibIds,
      libLocalIds: state.perfLibLocal,
      libAliases: state.perfLibAliases,
      libMeta: state.perfLibMeta,
      previewCounted: state.previewCounted,
      overview: state.overview,
      settings: {
        sources: state.sources,
        host: state.host,
        lookbackDays: state.lookbackDays,
        badgePos: state.badgePos,
        studioBadge: state.studioBadge,
        durationBadge: state.durationBadge,
        genders: state.genders,
        caps: state.caps,
        overview: state.overview,
        wideLayout: state.wideLayout,
        notifyOn: state.notifyOn,
        previewCounted: state.previewCounted,
        tagButton: state.tagButton,
        askTags: state.askTags,
        codeDedupe: state.codeDedupe,
        ignored: {
          scenes: ignoredKeys.scenes.length,
          performers: ignoredKeys.performers.length,
        },
        uiResetFace: state.resetLayoutFace,
      },
      onSettings: applySettingsPatch,
      onSource: changeSource,
      onRebuildMirror: rebuildMirror,
      onInitPlugin: initPluginAndReload,
      mirrorInfo,
      onOpen: (item, openOptions) => {
        const openFor = (current: SceneItem, anchor?: HTMLElement): void => {
          // 点开即记已读（关注与否都记；红框口径由各视图单独决定）。
          // readable:false（总览热门模块）不写已读；预告未计入统计时也不写，
          // 否则发布后会被当成已读。
          // 不在这里重绘：会换掉正在点击的卡片、丢掉弹窗关闭后的焦点归还。
          const endpoint = endpointFor(current.host);
          const readable =
            openOptions?.readable !== false &&
            (state.previewCounted || !sceneIsPreview(current, todayIso()));
          if (readable) {
            markRead(endpoint, current.id);
            rebuildFollow();
          }
          let dialog: ReturnType<typeof openSceneDialog> | null = null;
          const titleMatched = current.inLib?.how === "title";
          // 发现页与补档总开关都开启 → 「订阅」（默认只入补档队列；开启「同时保存无文件场景元数据」时先建无文件场景再订阅）
          // 任一关闭 → 「加入库」保存无文件场景元数据（原流程不变）
          const subscribeMode = discoverPageEnabled() && backfillEnabled;
          let importNode: HTMLButtonElement | null = null;
          if (!titleMatched) {
            importNode = createImportBtn({
              owned: isOwnedItem(current),
              variant: subscribeMode ? "subscribe" : "import",
              onImport: () => {
                if (importNode === null) return;
                const node = importNode;
                if (subscribeMode) {
                  void startSceneSubscribe(current, node);
                  return;
                }
                void startSceneImport(current, () => {
                  // 入库预览叠在场景弹窗上（原版同层级关系），成功后原地改按钮
                  if (!node.isConnected) return;
                  node.textContent = tc("在库中", "In Library");
                  node.disabled = true;
                  node.classList.add("is-owned");
                });
              },
            });
            if (subscribeMode) {
              const node = importNode;
              void readSettings()
                .then((settings) => {
                  if (!node.isConnected || isOwnedItem(current)) return;
                  node.title = subscribeBtnTitle(settings.saveBackfillMeta);
                })
                .catch(() => {
                  // 读不到设置时保持默认提示，点击时仍会按实际设置分支
                });
              void markIfSubscribed(current, importNode);
            }
          }
          const whisperNode = createWhisparrAction(current, endpoint);
          dialog = openSceneDialog(current, {
            ...(anchor === undefined ? {} : { anchor }),
            onNavigate: (nextItem, nextAnchor) => {
              dialog?.close(true);
              openFor(nextItem, nextAnchor);
            },
            onPerformer: (performer, pill) => {
              const localId =
                performer.localId ?? state.perfLibLocal.get(performer.id.toLowerCase());
              const localAvatar =
                localId === undefined
                  ? ""
                  : appUrl("/performer/" + encodeURIComponent(localId) + "/image");
              const ageText = (birth: string): string => {
                const age = ageFromBirth(birth);
                return age === null ? "" : tc(age + " 岁", age + "yo");
              };
              showPerformerCard(pill, {
                image: localAvatar,
                url: boxPerformerUrl(endpoint, performer.id),
                loadInfo: async () => {
                  if (localId !== undefined) {
                    const meta = state.perfLibMeta.get(performer.id.toLowerCase());
                    return {
                      age: meta === undefined ? "" : ageText(meta.birthdate),
                      country: meta?.country ?? "",
                      image: "",
                    };
                  }
                  const detail = await data
                    .performerDetail(state.host, performer.id)
                    .catch(() => null);
                  if (detail === null) return { age: "", country: "", image: "" };
                  return {
                    age: ageText(detail.birth_date),
                    country: detail.country,
                    image: detail.images[0]?.url ?? "",
                  };
                },
              });
            },
            ...(importNode === null ? {} : { addNode: importNode }),
            source: { url: boxSceneUrl(endpoint, current.id), label: boxBrandName(endpoint) },
            ...(whisperNode === null ? {} : { whisperNode }),
            isLocalPerformer: (performer) => {
              const key = performer.id.toLowerCase();
              return (
                performer.localId !== undefined ||
                state.perfLibLocal.has(key) ||
                state.perfLibIds?.has(performer.id) === true
              );
            },
            actions: {
              ignore: () => {
                dialog?.close();
                ignoreItem(current);
              },
              ...(titleMatched
                ? {
                    link: () => {
                      if (
                        !confirmLinkSourceId(current, current.sourceName || boxBrandName(endpoint))
                      ) {
                        return;
                      }
                      void (async () => {
                        try {
                          await addSourceIdFor(current);
                          dialog?.close();
                          showToast({ text: tc("已关联", "Linked") });
                        } catch (cause) {
                          showToast({
                            text:
                              tc("关联失败：", "Link failed: ") +
                              (cause instanceof AppError ? cause.message : describeError(cause)),
                            duration: 7000,
                          });
                        }
                      })();
                    },
                    openLocal: () => {
                      const id = current.inLib?.id ?? "";
                      if (id === "") return;
                      window.open(
                        appUrl("/scenes/" + encodeURIComponent(id)),
                        "_blank",
                        "noopener,noreferrer",
                      );
                    },
                  }
                : {
                    find: (host, onBusy) =>
                      mountFindSection(host, {
                        scene: current,
                        endpoint,
                        ...(onBusy === undefined ? {} : { onBusy }),
                      }),
                  }),
            },
            onClose: () => {
              rebuildFollow();
              render();
            },
          });
        };
        openFor(item, openOptions?.anchor);
      },
      onPerformer: (item, performerId) => {
        const performer = item.performers.find((entry) => entry.id === performerId);
        if (performer === undefined) return;
        const localId = state.perfLibLocal.get(performer.id.toLowerCase());
        openPerformerFromRef(performer, localId);
      },
      onPage: (page) => {
        state.pageByView[view] = page;
        renderContent();
      },
      onNavigate: (next) => setView(next),
      onOverviewMore: (target) => {
        if (target === "latest-published" || target === "latest-preview") {
          const tab = target === "latest-published" ? "published" : "preview";
          state.latestTab = tab;
          state.pageByView.latest = 1;
          if (tab === "preview") {
            state.sortByView.latest = state.previewSort;
          } else {
            const shared = sharedSortNow();
            syncSharedSort(shared);
            state.sortByView.latest = shared;
          }
          setView("latest");
          return;
        }
        if (target === "performers-local" || target === "performers-co") {
          const tab = target === "performers-local" ? "local" : "co";
          state.perfSrc = tab;
          state.pageByView.performers = 1;
          writePagePrefs({ perfSrc: tab });
          setView("performers");
          return;
        }
        state.trendingTab = "recent";
        state.pageByView.trending = 1;
        writePagePrefs({ trendSub: "recent" });
        setView("trending");
      },
      onOpenStudio: (group) => {
        // 钻取列表照常给全量（含预告）：原版关掉「预告计入统计」时列表也不剔除预告，
        // 只在头部把「N 部新作品 · M 部预告」分开写。
        openDrill({
          kind: "studio",
          id: group.id,
          name: group.name,
          image: group.image,
          localId: group.localId,
          items: group.items,
        });
      },
      onOpenPerformer: (performer) => {
        const drill: Drill = {
          kind: "performer",
          id: performer.id,
          name: performer.name,
          image: performer.image,
          gender: performer.gender,
          sceneCount: performer.sceneCount,
          items: null,
          error: null,
        };
        openDrill(drill);
        void loadPerformerScenes(drill);
      },
      onOpenPerformerScenes: (performer, items) => {
        // 本地有更新 / 共同出演：场景已经在镜像里，直接开钻取，不再问源站
        openDrill({
          kind: "performer",
          id: performer.id,
          name: performer.name,
          image: performer.image,
          gender: performer.gender,
          sceneCount: Math.max(performer.sceneCount, items.length),
          items,
          error: null,
          fresh: true,
        });
      },
      onOpenPerformerModal: (performer, items) => openPerformerModal(performer, items),
      onPerfSrc: (tab) => {
        state.perfSrc = tab;
        state.pageByView[state.view] = 1;
        writePagePrefs({ perfSrc: tab });
        render();
      },
      performerSideInfo: performerSideInfoFor,
      onRetry: (key) => void loadDataset(key, true),
      onRetryCoStars: () => retryCoStarsNow(true),
      onTrendingTab: (tab) => {
        state.trendingTab = tab;
        writePagePrefs({ trendSub: tab });
        state.pageByView[state.view] = 1;
        ensureDatasets();
        render();
      },
      onLatestTab: (tab) => {
        state.latestTab = tab;
        state.pageByView.latest = 1;
        if (tab === "preview") {
          state.sortByView.latest = state.previewSort;
        } else {
          const shared = sharedSortNow();
          syncSharedSort(shared);
          state.sortByView.latest = shared;
        }
        render();
      },
      onPopRange: (days) => {
        state.popRange = days;
        state.popSince = "";
        writePagePrefs({ popRange: days, popSince: "" });
        state.popular = null;
        delete state.errors.popular;
        state.pageByView[state.view] = 1;
        void loadDataset("popular", true);
        render();
      },
      onPopSince: (date) => {
        const before = popularDateAfterFor();
        state.popSince = date;
        writePagePrefs({ popSince: date });
        const after = popularDateAfterFor();
        // 只是换了写法（近一周 → 同一日的「自某日起…」）：同一份数据，不重查
        if (after === before) {
          render();
          return;
        }
        state.popular = null;
        delete state.errors.popular;
        state.pageByView[state.view] = 1;
        void loadDataset("popular", true);
        render();
      },
      onToggleFollowPerformer: (performer) => togglePerformerFollowCard(performer),
      onFollowToggleGroup: (stashId) => {
        state.followOpenKey = state.followOpenKey === stashId ? null : stashId;
        renderContent();
        if (state.followOpenKey !== null) stickGroupTop(stashId);
      },
      onFollowMarkAll: markAllFollowRead,
      onFollowUnfollow: unfollowPerformer,
      onImportFollow: () => void importFollowFavorites(),
      onImport: (item) => void startSceneImport(item),
      onOpenIgnored: openIgnored,
      onBack: backFromIgnored,
      onIgnoredTab: (kind) => {
        if (state.ignoredKind === kind) return;
        state.ignoredKind = kind;
        resetIgnored(true);
      },
      onIgnoredSearch: (q) => {
        state.ignoredQ = q;
        if (ignoredSearchTimer !== 0) window.clearTimeout(ignoredSearchTimer);
        ignoredSearchTimer = window.setTimeout(() => {
          ignoredSearchTimer = 0;
          resetIgnored(true);
        }, 300);
      },
      onIgnoredPage: (page) => {
        state.pageByView.ignored = Math.max(1, page);
        state.ignoredError = null;
        renderContent();
      },
      onIgnoredPageSize: (perPage) => {
        const next = normalizePerPage(perPage);
        state.perPage = next;
        state.pageByView.ignored = 1;
        writePagePrefs({ perPage: next });
        render();
      },
      onIgnoredRestoreAll: (kind) => void restoreAllIgnored(kind),
      onIgnoredRestore: (kind, key) => void restoreIgnored(kind, key),
      onIgnoredExport: exportIgnored,
      onIgnoredImportFile: (file) => void importIgnoredFile(file),
    };
  }

  function scrollTop(): void {
    const scrolling = document.scrollingElement ?? document.documentElement;
    if (scrolling) scrolling.scrollTop = 0;
  }

  // ── 设置页：写入偏好并立即生效 ─────────────────────────────────────────
  function changeSource(nextHost: string): void {
    if (nextHost === state.host) return;
    state.host = nextHost;
    resetPerformerLibrary();
    data?.clearPerformerScenes();
    const source = state.sources.find((item) => item.host === nextHost);
    if (source !== undefined) writePagePrefs({ source: source.endpoint });
    void switchSource(nextHost);
  }

  function persistPrefs(patch: Parameters<typeof writePagePrefs>[0]): boolean {
    if (writePagePrefs(patch)) return true;
    // 失败提示由 mountShell 里注册的 onPagePrefsWriteFailed 统一 toast（每个页面会话一次）
    render();
    return false;
  }

  /** 只替换设置页「界面」模块容器：重置布局/反馈态切换时不动其他模块 DOM 与异步状态。 */
  function refreshSettingsUiModule(): void {
    if (state.view !== "settings" || state.drill !== null) {
      render();
      return;
    }
    const current = content.querySelector(".ssd-set-ui-module");
    if (current === null) {
      render();
      return;
    }
    current.replaceWith(renderSettingsUiModule(viewContext()));
  }

  function isSettingsView(): boolean {
    return state.view === "settings" && state.drill === null;
  }

  /** 只替换设置页性别偏好模块：保存/失败时恢复按钮状态，不动其他模块 DOM。 */
  function refreshSettingsGenderModule(): void {
    if (!isSettingsView()) {
      render();
      return;
    }
    const current = content.querySelector(".ssd-set-gender-module");
    if (current === null) {
      render();
      return;
    }
    current.replaceWith(renderSettingsGenderModule(viewContext()));
  }

  function refreshSettingsLookbackLabel(): void {
    if (!isSettingsView()) return;
    const button = content.querySelector<HTMLButtonElement>(".ssd-set-lookback-btn");
    const label = button?.querySelector("span");
    if (label === null || label === undefined) return;
    label.textContent =
      state.lookbackDays > 0
        ? tc(state.lookbackDays + " 天", state.lookbackDays + "d")
        : tc("不限", "Unlimited");
  }

  /** 设置页不随数据集/刷新状态整页重建（避免媒体、补档、自检模块反复异步初始化与闪烁）。 */
  function renderAfterDataChange(): void {
    renderChrome();
    renderHeaderAndToolbar();
    if (isSettingsView()) {
      refreshSettingsLookbackLabel();
      return;
    }
    renderContent();
    if (picker.isOn()) renderSelCount();
  }

  function applySettingsPatch(patch: SettingsPatch): void {
    if (patch.notifyOn !== undefined) {
      if (!setNotifyMuted(!patch.notifyOn)) {
        showToast({
          text: tc("保存失败：本地存储已满", "Could not save: local storage is full"),
          duration: 7000,
        });
        render();
        return;
      }
      state.notifyOn = patch.notifyOn;
      // 通知总闸也跨设备（原版 DP_NOTIFY_KEY 在 meta-prefs 的 notify 里）
      queueSharedPrefs({ notify: patch.notifyOn });
    }
    if (patch.previewCounted !== undefined) {
      if (!persistPrefs({ notifyPreviewScenes: patch.previewCounted })) return;
      state.previewCounted = patch.previewCounted;
      state.sortByView.follow = followSortDefault(state.previewCounted);
      state.sortByView.studios = state.previewCounted ? sharedSortNow() : "published";
      rebuildFollow(true);
    }
    if (patch.tagButton !== undefined) {
      if (!persistPrefs({ tagButton: patch.tagButton })) return;
      state.tagButton = patch.tagButton;
      // 关掉按钮等于不用标签筛选：规则一起清掉，否则列表还被筛着却找不到取消入口
      if (!patch.tagButton) state.tags = newTagRules();
    }
    if (patch.askTags !== undefined) {
      if (!persistPrefs({ askTags: patch.askTags })) return;
      state.askTags = patch.askTags;
    }
    if (patch.resetUiLayout === true) {
      const defaults = {
        badgePos: "tl",
        studioBadge: "tr",
        durationBadge: "text",
        wideLayout: false,
        ...DEFAULT_CAPS,
        overviewOrder: [...OVERVIEW_MODULES],
        overviewModules: Object.fromEntries(OVERVIEW_MODULES.map((id) => [id, true])),
        mergeTrendPreview: true,
        overviewRows: { ...DEFAULT_OVERVIEW_ROWS },
      };
      if (!persistPrefs(defaults)) return;
      state.badgePos = "tl";
      state.studioBadge = "tr";
      state.durationBadge = "text";
      state.wideLayout = false;
      state.caps = capsFromPrefs(defaults as Record<string, unknown>);
      state.overview = overviewLayoutFromPrefs(defaults);
      state.resetLayoutFace = "ok";
      if (resetLayoutTimer !== 0) window.clearTimeout(resetLayoutTimer);
      resetLayoutTimer = window.setTimeout(() => {
        resetLayoutTimer = 0;
        state.resetLayoutFace = null;
        refreshSettingsUiModule();
      }, 1400);
      renderChrome();
      refreshSettingsUiModule();
      return;
    }
    if (patch.wideLayout !== undefined) {
      if (!persistPrefs({ wideLayout: patch.wideLayout })) return;
      state.wideLayout = patch.wideLayout;
    }
    if (patch.badgePos !== undefined) {
      if (!persistPrefs({ badgePos: patch.badgePos })) return;
      state.badgePos = patch.badgePos;
    }
    if (patch.studioBadge !== undefined) {
      if (!persistPrefs({ studioBadge: patch.studioBadge })) return;
      state.studioBadge = patch.studioBadge;
    }
    if (patch.durationBadge !== undefined) {
      if (!persistPrefs({ durationBadge: patch.durationBadge })) return;
      state.durationBadge = patch.durationBadge;
    }
    if (patch.genders !== undefined) {
      // 性别偏好也走服务端（meta-gender）：先写服务器，成功后再落本地并重载
      void changeGenders(normalizeGenders(patch.genders));
      return;
    }
    if (patch.caps !== undefined) {
      if (!persistPrefs(patch.caps)) return;
      state.caps = { ...state.caps, ...patch.caps };
    }
    if (patch.overview !== undefined) {
      if (
        !persistPrefs({
          overviewOrder: patch.overview.order,
          overviewModules: patch.overview.enabled,
          mergeTrendPreview: patch.overview.merge,
          overviewRows: patch.overview.rows,
        })
      ) {
        return;
      }
      state.overview = patch.overview;
    }
    if (patch.lookbackDays !== undefined) {
      if (!persistPrefs({ lookbackDays: patch.lookbackDays })) return;
      void applyLookback(patch.lookbackDays);
      return;
    }
    const uiPatch =
      patch.wideLayout !== undefined ||
      patch.badgePos !== undefined ||
      patch.studioBadge !== undefined ||
      patch.durationBadge !== undefined ||
      patch.caps !== undefined ||
      patch.overview !== undefined;
    if (uiPatch && isSettingsView()) {
      if (patch.wideLayout !== undefined) renderChrome();
      refreshSettingsUiModule();
      return;
    }
    if (!isSettingsView()) render();
  }

  /**
   * 性别偏好：热门 / 累计 / 演员榜 / 工作室要按新偏好重取；最新与关注也吃偏好
   * （原版在 hydrateSyncScenes + filterPipeline 两处都按偏好剪），但那两道是纯本地
   * 过滤 —— 这里只让 memo 失效重算，不重发请求。
   */
  async function changeGenders(next: string[]): Promise<void> {
    const result = await saveGenders(next);
    if (result.ok) {
      if (!persistPrefs({ genderFilter: next })) return;
      applyGenders(next);
      return;
    }
    if (result.stale === true) {
      showToast({
        text: tc(
          "另一台设备刚改过性别偏好，已同步最新版本，请再操作一次",
          "Gender preference was changed on another device; synced the latest copy, please try again.",
        ),
        duration: 7000,
      });
      const server = result.genders ?? normalizeGenders(readPagePrefs().genderFilter);
      if (!persistPrefs({ genderFilter: server })) return;
      applyGenders(server);
      return;
    }
    showToast({
      text:
        tc("性别偏好保存失败：", "Could not save gender preference: ") +
        (result.error !== undefined && result.error !== ""
          ? result.error
          : tc("未知错误", "unknown error")),
      duration: 7000,
    });
    refreshSettingsGenderModule();
  }

  function applyGenders(next: string[]): void {
    state.genders = next;
    state.trending = null;
    state.popular = null;
    state.performers = null;
    state.studios = null;
    // trending 缓存键不随偏好变化，必须丢掉旧预填，让 loadDataset 重新按新偏好裁剪缓存原榜
    bootHydrated.delete("trending");
    delete state.errors.trending;
    delete state.errors.popular;
    delete state.errors.performers;
    delete state.errors.studios;
    state.degraded.trending = false;
    state.degraded.popular = false;
    state.degraded.performers = false;
    // 最新 / 关注也按偏好剪：memo 换组合自动失效，未读与组头跟着重算
    if (state.follow !== null) rebuildFollow(true);
    state.pageByView[state.view] = 1;
    ensureDatasets();
    refreshSettingsGenderModule();
  }

  async function applyLookback(days: number): Promise<void> {
    state.lookbackDays = days;
    state.latest = null;
    state.trending = null;
    state.popular = null;
    state.performers = null;
    state.studios = null;
    state.errors = {};
    state.drill = null;
    drillReturn = null;
    state.pageByView[state.view] = 1;
    if (isSettingsView()) {
      refreshSettingsLookbackLabel();
      renderChrome();
      renderHeaderAndToolbar();
    } else {
      render();
    }
    await bootstrapRead(days);
    await loadDataset("latest");
    await doRefresh({ silent: true, track: false });
    ensureDatasets();
    if (isSettingsView()) {
      refreshSettingsLookbackLabel();
      renderChrome();
      renderHeaderAndToolbar();
    } else {
      render();
    }
  }

  async function mirrorInfo(): Promise<MirrorInfo | null> {
    if (!(await dbExists(MIRROR_DB_NAME))) return null;
    const db = await getSharedDb();
    if (db === null) return null;
    const stateOfMirror = await stats({ db });
    const host = state.host ?? "";
    const perf = stateOfMirror.hosts[host];
    const studios = stateOfMirror.hosts[`${host}#studios`];
    if (perf === undefined && studios === undefined) return null;
    return {
      chunks: (perf?.chunks ?? 0) + (studios?.chunks ?? 0),
      rows: (perf?.rows ?? 0) + (studios?.rows ?? 0),
      bytes: (perf?.bytes ?? 0) + (studios?.bytes ?? 0),
    };
  }

  async function rebuildMirror(): Promise<MirrorInfo | null> {
    if (data === null) throw new AppError("unknown", "数据层不可用");
    const outcome = await data.mirror.rebuild(state.host, state.lookbackDays);
    state.latest = {
      items: outcome.items,
      sourceName: outcome.sourceName,
      generatedAt: outcome.generatedAt,
      host: outcome.host,
    };
    state.host = state.host ?? outcome.host;
    state.stale = false;
    state.displayAt = Math.max(state.displayAt, outcome.generatedAt);
    rebuildFollow(true);
    void invalidatePerformerSideCache(endpointFor(state.host).trim().toLowerCase());
    renderAfterDataChange();
    return mirrorInfo();
  }

  async function initPluginAndReload(): Promise<void> {
    await initPlugin();
    location.replace(appUrl("/plugins/stashDiscover?view=settings"));
  }

  // ── 关注与未读 ──────────────────────────────────────────────────────────
  function endpointFor(host: string | null): string {
    if (host === null || host === "") return "";
    return state.sources.find((source) => source.host === host)?.endpoint ?? host;
  }

  function unreadOptions(endpoint: string) {
    const today = todayIso();
    return {
      today,
      windowStart: windowStart(state.lookbackDays, today),
      previewCounted: state.previewCounted,
      isRead: (sceneId: string) => isRead(endpoint, sceneId),
    };
  }

  /**
   * 重新分组 / 未读集合 / 角标；数据、关注、已读任一变都要调用。
   * resetOrder = 重排组顺序（取数 / 关注变动 / 全部已读 / 重进关注页）；
   * 只读不重排 —— 否则刚点开的那位立刻沉底，正在看的分组被换出视窗。
   */
  function rebuildFollow(resetOrder = false): void {
    if (resetOrder) state.followSeq = null;
    const latest = state.latest;
    if (latest === null || state.follow === null) {
      state.followGroups = [];
      state.followUnread = new Set();
      state.followSeq = [];
      state.followTotal = 0;
      publishUnread(0);
      return;
    }
    const endpoint = endpointFor(latest.host);
    const followed = Object.values(state.follow.store.performers).filter(
      (record) =>
        sameBoxEndpoint(record.endpoint, endpoint) &&
        !isPerformerIgnored(record.endpoint, record.stashId),
    );
    const options = unreadOptions(endpoint);
    const items = visibleLatestItems();
    const followSort = effectiveSortFor(
      "follow",
      state.sortByView.follow ?? sceneSortDefault("follow", sharedSortNow(), state.previewCounted),
      false,
      state.latestTab,
      state.previewCounted,
    );
    const groups = groupFollowedScenes(
      items,
      followed,
      options,
      followSort === "unread" ? "unread" : followSort === "date-desc" ? "date-desc" : "published",
    );
    if (state.followSeq === null) {
      state.followSeq = groups.map((group) => group.performer.stashId);
    } else {
      const rank = new Map(state.followSeq.map((id, index) => [id, index]));
      groups.sort((a, b) => {
        const ra = rank.get(a.performer.stashId);
        const rb = rank.get(b.performer.stashId);
        if (ra === undefined && rb === undefined) return 0;
        if (ra === undefined) return 1;
        if (rb === undefined) return -1;
        return ra - rb;
      });
    }
    state.followGroups = groups;
    state.followUnread = followUnreadKeys(groups, options);
    state.followTotal = totalUnread(groups);
    // 原版关注页默认全折叠（`followOpenKey: null`，没有自动展开），
    // 展开态只由用户点击决定
    publishUnread(state.followTotal);
  }

  /** 预取名单来源：最新发布 / 热门 / 即将发布 / 工作室 / 关注（工作室与关注各自过滤） */
  function collectMediaPrefetchSources(): MediaPrefetchSources {
    const ROW_CAP = OVERVIEW_ROW_MAX_COLS;
    const rows = state.overview.rows;
    const today = todayIso();
    const overviewSort = effectiveSortFor(
      "overview",
      sharedSortNow(),
      false,
      state.latestTab,
      state.previewCounted,
    );
    const unread = {
      mode: "all" as const,
      isUnread: (item: SceneItem) => !isRead(endpointFor(item.host), item.id),
      isFollowUnread: (item: SceneItem) => state.followUnread.has(`${item.host}:${item.id}`),
    };
    const latestPool = latestItems();
    const latest =
      overviewSort === "hot" ? latestPool : sortItems(latestPool, overviewSort, unread, { today });
    const latestCandidates = latest.slice(0, Math.max(0, rows.latest) * ROW_CAP);
    const trendingCandidates = (state.trending?.items ?? state.popular?.items ?? []).slice(
      0,
      Math.max(0, rows.trending) * ROW_CAP,
    );
    const previewCandidates = latestPool
      .filter((item) => isPreview(item, today))
      .slice()
      .sort((a, b) => (a.releaseDate || "9999").localeCompare(b.releaseDate || "9999"))
      .slice(0, Math.max(0, rows.preview) * ROW_CAP);
    const studioCap = Math.max(0, rows.studios) * ROW_CAP;
    const studioRaw: SceneItem[] = [];
    for (const group of state.studios?.groups ?? []) {
      for (const item of group.items ?? []) studioRaw.push(item);
    }
    const studiosAll = studioRaw.slice(0, studioCap);
    const studiosUnread = studioRaw
      .filter(
        (item) =>
          !(
            (isPreview(item, today) && !state.previewCounted) ||
            isRead(endpointFor(item.host), item.id)
          ),
      )
      .slice(0, studioCap);
    const studioListItems = (group: { items?: readonly SceneItem[] }): SceneItem[] => {
      const visible = (group.items ?? []).filter((item) => {
        if (!state.previewCounted && isPreview(item, today)) return false;
        return !isOwnedItem(item) && !isIgnoredItem(item);
      });
      return dedupeByCode(visible, (item) => item.code, state.codeDedupe);
    };
    const newestDate = (items: readonly SceneItem[]): string =>
      items.reduce((max, item) => (item.releaseDate > max ? item.releaseDate : max), "");
    const studioGroups = (state.studios?.groups ?? [])
      .map((group) => ({ group, items: studioListItems(group) }))
      .sort((a, b) => {
        if (b.items.length !== a.items.length) return b.items.length - a.items.length;
        return newestDate(b.items).localeCompare(newestDate(a.items));
      });
    const studiosList: SceneItem[] = [];
    for (const entry of studioGroups) {
      studiosList.push(...entry.items.slice(0, state.caps.studioListCapPerStudio));
    }
    const followAll: SceneItem[] = [];
    const followSeen = new Set<string>();
    for (const group of state.followGroups) {
      for (const item of group.items) {
        const key = `${item.host}|${item.id}`;
        if (followSeen.has(key)) continue;
        followSeen.add(key);
        followAll.push(item);
      }
    }
    const followUnread = followAll.filter((item) =>
      state.followUnread.has(`${item.host}:${item.id}`),
    );
    return {
      latest: latestCandidates,
      trending: trendingCandidates,
      preview: previewCandidates,
      studiosAll,
      studiosUnread,
      studiosList,
      followAll,
      followUnread,
    };
  }
  function triggerMediaRefreshAction(): void {
    const sources = collectMediaPrefetchSources();
    void runMediaCacheRefreshAction(sources);
  }

  /** 设置页直接打开时点击「重写名单」：补拉名单来源所需数据集与关注名单 */
  async function ensureMediaPrefetchSourcesReady(): Promise<void> {
    const config = await mediaConfigGet()
      .then((result) => result.config)
      .catch(() => null);
    const jobs: Promise<void>[] = [];
    const wantLatest =
      config === null ||
      config.prefetchSourceLatest ||
      config.prefetchSourcePreview ||
      config.prefetchSourceFollow;
    if (wantLatest && state.latest === null) {
      jobs.push(loadDataset("latest"));
    }
    if ((config === null || config.prefetchSourceTrending) && state.trending === null) {
      jobs.push(loadDataset("trending"));
    }
    if ((config === null || config.prefetchSourceStudios) && state.studios === null) {
      jobs.push(loadDataset("studios"));
    }
    jobs.push(
      loadFollow()
        .then((result) => {
          state.follow = result;
        })
        .catch(() => {
          // 关注读取失败时保留当前关注快照，不阻断名单重写
        }),
    );
    await Promise.all(jobs);
    if (state.follow !== null) rebuildFollow(true);
  }

  setMediaPrefetchSourcesProvider(async () => {
    await ensureMediaPrefetchSourcesReady();
    return collectMediaPrefetchSources();
  });

  function setFollowNote(text: string | null): void {
    state.followNote = text;
    if (followNoteTimer !== 0) {
      window.clearTimeout(followNoteTimer);
      followNoteTimer = 0;
    }
    if (text === null) return;
    followNoteTimer = window.setTimeout(() => {
      followNoteTimer = 0;
      state.followNote = null;
      renderContent();
    }, 2600);
  }

  async function togglePerformerFollowCard(performer: PerformerItem): Promise<boolean> {
    const key = performer.id.toLowerCase();
    const localId = state.perfLibLocal.get(key);
    // 只有本地演员才能关注；外部演员只有入库一个路径
    if (localId === undefined || localId === "") return false;
    return setFollowFor({
      stashId: performer.id,
      endpoint: canonicalEndpointFor(state.host),
      name: performer.name,
      image: performer.image === "" ? null : performer.image,
      localId,
    });
  }

  /** 关注 / 取关一条记录：先写服务器，成功后重绘并返回新状态 */
  async function setFollowFor(record: {
    stashId: string;
    endpoint: string;
    name: string;
    image: string | null;
    localId: string | null;
  }): Promise<boolean> {
    const current = state.follow;
    if (current === null) return false;
    const before = current.store.performers[record.stashId] !== undefined;
    const result = await toggleFollow(current, record);
    if (result.outcome === "fail") {
      setFollowNote(tc("关注没能保存", "Follow was not saved"));
      return before;
    }
    if (result.outcome === "stale") {
      setFollowNote(
        tc(
          "另一台设备刚改过关注，已同步最新版本，请再操作一次",
          "Another device changed the follow list — synced the latest, try again",
        ),
      );
    }
    state.follow = result.sync;
    rebuildFollow(true);
    render();
    return result.outcome === "on";
  }

  async function unfollowPerformer(stashId: string): Promise<boolean> {
    const current = state.follow;
    const record = current?.store.performers[stashId];
    if (current === null || record === undefined) return false;
    const result = await toggleFollow(current, record);
    if (result.outcome === "fail") {
      setFollowNote(tc("取消关注没能保存", "Unfollow was not saved"));
      return true;
    }
    state.follow = result.sync;
    if (state.followOpenKey === stashId) state.followOpenKey = null;
    rebuildFollow(true);
    render();
    return false;
  }

  function markAllFollowRead(): void {
    const endpoint = endpointFor(state.latest?.host ?? state.host);
    const pairs: [string, string][] = [];
    for (const group of state.followGroups) {
      for (const item of group.items) {
        // 预告不计入统计时也不标记已读（与组头计数 / 角标同一口径）
        if (!state.previewCounted && sceneIsPreview(item, todayIso())) continue;
        pairs.push([endpoint, item.id]);
      }
    }
    if (pairs.length === 0) {
      return;
    }
    markReadAll(pairs);
    void flushRead();
    rebuildFollow(true);
    render();
  }

  function paintImportFollowButtons(): void {
    const face = state.followImportFace;
    const label = state.followImportLabel;
    for (const button of content.querySelectorAll<HTMLButtonElement>(".ssd-follow-import")) {
      const isSettings = button.classList.contains("ssd-set-btn");
      const idle = isSettings
        ? tc("从收藏导入关注", "Import follows from favorites")
        : (button.dataset.idleLabel ?? tc("从收藏导入", "Import favorites"));
      const text = button.querySelector("span");
      if (text !== null) text.textContent = label ?? idle;
      button.classList.remove("busy", "ok", "err");
      if (face !== null) button.classList.add(face);
      button.disabled = state.followBusy || face === "busy";
      if (face === "ok") button.setAttribute("aria-disabled", "true");
      else button.removeAttribute("aria-disabled");
      button.removeAttribute("title");
      if (face === "err") {
        button.title = tc(
          "关注名单没能保存到服务器，这次修改没有生效",
          "The follow list could not be saved to the server — the change did not apply",
        );
      } else if (face === "ok" && (label ?? idle) === tc("均已关注", "Already followed")) {
        button.title = tc(
          "库内收藏均已关注，或未关联当前数据源",
          "Favorites already followed, or not linked to the current source",
        );
      } else if (!isSettings) {
        button.title = tc(
          "把库内收藏的演员（已关联当前源）加入关注",
          "Follow your library favorites that are linked to the current source",
        );
      }
    }
  }

  function refreshFollowBodyAfterImport(): void {
    if (state.view !== "follow" || state.drill !== null) {
      paintImportFollowButtons();
      return;
    }
    const old = content.querySelector(".ssd-follow-body");
    if (old === null) {
      paintImportFollowButtons();
      return;
    }
    const ctx = viewContext();
    old.replaceWith(renderFollowBody(ctx));
    const count = content.querySelector(".ssd-view-follow .ssd-dp-pcount");
    if (count !== null) {
      count.textContent = tc(
        ctx.follow.groups.length + " 位关注 · " + ctx.follow.unread + " 部未读",
        ctx.follow.groups.length + " followed · " + ctx.follow.unread + " unread",
      );
    }
    paintImportFollowButtons();
  }

  async function importFollowFavorites(): Promise<void> {
    if (state.followBusy) return;
    state.followBusy = true;
    state.followNote = null;
    state.followImportFace = "busy";
    state.followImportLabel = tc("导入中…", "Importing…");
    if (followImportTimer !== 0) {
      window.clearTimeout(followImportTimer);
      followImportTimer = 0;
    }
    paintImportFollowButtons();
    let follow = state.follow;
    if (follow === null) {
      follow = await loadFollow().catch(() => ({ store: emptyFollow(), rev: 0 }));
      state.follow = follow;
    }
    const endpoint = currentEndpoint() || endpointFor(state.latest?.host ?? null);
    const outcome = await importFollowing(follow, endpoint);
    state.followBusy = false;
    state.follow = outcome.sync;
    const finish = (face: "ok" | "err", label: string, delay: number): void => {
      state.followImportFace = face;
      state.followImportLabel = label;
      paintImportFollowButtons();
      if (followImportTimer !== 0) window.clearTimeout(followImportTimer);
      followImportTimer = window.setTimeout(() => {
        followImportTimer = 0;
        state.followImportFace = null;
        state.followImportLabel = null;
        paintImportFollowButtons();
      }, delay);
    };
    if (outcome.failed) {
      finish("err", tc("导入失败", "Import failed"), 2600);
    } else if (outcome.imported > 0) {
      finish("ok", tc("已导入 " + outcome.imported + " 位", "Imported " + outcome.imported), 1400);
    } else {
      finish("ok", tc("均已关注", "Already followed"), 2000);
    }
    rebuildFollow(true);
    if (outcome.imported > 0) refreshFollowBodyAfterImport();
    else paintImportFollowButtons();
    if (!outcome.failed && outcome.imported > 0) void doRefresh({ silent: true, track: false });
  }

  // ── 库内拥有 / 忽略 / 入库 ──────────────────────────────────────────────
  function rememberOwnedEndpoint(endpoint: string, sceneId: string): void {
    const id = String(sceneId ?? "")
      .trim()
      .toLowerCase();
    if (id === "") return;
    const map = state.owned.sourceEndpoints;
    const list = map.get(id) ?? [];
    if (!list.some((ep) => sameBoxEndpoint(ep, endpoint))) list.push(endpoint);
    map.set(id, list);
  }

  function rememberOwned(endpoint: string, item: SceneItem): void {
    const key = ignoreKey(endpoint, item.id);
    state.owned.ids.add(key);
    rememberOwnedEndpoint(endpoint, item.id);
    const localId = item.inLib?.id ?? "";
    if (localId !== "") state.owned.sceneIds.set(key, localId);
    if (state.codeDedupe) {
      const code = normalizeCodeKey(item.code);
      if (code !== "") state.owned.codes.add(code);
    }
  }

  function isOwnedItem(item: SceneItem): boolean {
    return isOwnedScene(state.owned, endpointFor(item.host), item.id, item.code, state.codeDedupe);
  }

  function ownedInLibFor(item: SceneItem): { id?: string; how: "id" | "code" } | null {
    if (!isOwnedItem(item)) return null;
    const endpoint = endpointFor(item.host);
    const byId = ownedSceneLocalId(state.owned, endpoint, item.id);
    if (byId !== undefined && byId !== "") return { id: byId, how: "id" };
    if (state.codeDedupe) {
      const code = normalizeCodeKey(item.code);
      const byCode = code === "" ? undefined : state.owned.codeSceneIds.get(code);
      if (byCode !== undefined && byCode !== "") return { id: byCode, how: "code" };
    }
    return { how: "id" };
  }

  function canAddSourceIdFor(item: SceneItem): boolean {
    return sourceKind(endpointFor(item.host)) !== "tpdb";
  }

  async function addSourceIdFor(item: SceneItem): Promise<void> {
    const localId = item.inLib?.id ?? "";
    if (localId === "") throw new Error("missing local scene id");
    const endpoint = endpointFor(item.host);
    await addSceneSourceId(localId, endpoint, item.id);
    const key = ignoreKey(endpoint, item.id);
    state.owned.ids.add(key);
    rememberOwnedEndpoint(endpoint, item.id);
    state.owned.sceneIds.set(key, localId);
    item.inLib = { id: localId, how: "id" };
  }

  function openLocalCopy(item: SceneItem): void {
    const known = item.inLib?.id ?? "";
    if (known !== "") {
      window.open(appUrl("/scenes/" + encodeURIComponent(known)), "_blank", "noopener,noreferrer");
      return;
    }
    const endpoint = endpointFor(item.host);
    void findExistingScene(endpoint, item.id, item.code, true)
      .then((id) => {
        if (id === null || id === "") {
          showToast({ text: tc("库里找不到这部片，可能已删除", "Library copy not found") });
          return;
        }
        window.open(appUrl("/scenes/" + encodeURIComponent(id)), "_blank", "noopener,noreferrer");
      })
      .catch(() => {
        showToast({ text: tc("库里找不到这部片，可能已删除", "Library copy not found") });
      });
  }

  function isIgnoredItem(item: SceneItem): boolean {
    return isSceneIgnored(endpointFor(item.host), item.id);
  }

  async function loadOwned(renderAfter = true): Promise<void> {
    try {
      state.owned = await ownedSceneIndex();
    } catch {
      // 读不到就按「都不在库」跑，不影响其它功能
    } finally {
      coStarOwnedReady = true;
    }
    rebuildFollow();
    if (renderAfter) render();
    maybeSyncCostars();
  }

  function ignoreItem(item: SceneItem): void {
    const endpoint = endpointFor(item.host);
    if (isSceneIgnored(endpoint, item.id)) return;
    ignoreScene(endpoint, item.id, sceneIgnoreRecord(item));
    void flushIgnore();
    showToast({
      text: tc("已忽略", "Ignored"),
      actionText: tc("撤销", "Undo"),
      onAction: () => {
        unignore("scenes", ignoreKey(endpoint, item.id));
        void flushIgnore();
      },
    });
  }

  function splitIgnoreKey(key: string): [string, string] {
    const cut = key.lastIndexOf(":");
    return cut > 0 ? [key.slice(0, cut), key.slice(cut + 1)] : ["", key];
  }

  /** 撤销「恢复」：把整份快照原样写回（含封面 / 别名计数这些新字段） */
  function reignoreRow(kind: "scenes" | "performers", row: IgnoredRow): void {
    const [endpoint, id] = splitIgnoreKey(row.key);
    if (endpoint === "" || id === "") return;
    const record: IgnoreRecord = {
      at: row.at ?? Date.now(),
      ...(row.title === undefined ? {} : { title: row.title }),
      ...(row.code === undefined ? {} : { code: row.code }),
      ...(row.studio === undefined ? {} : { studio: row.studio }),
      ...(row.date === undefined ? {} : { date: row.date }),
      ...(row.p === undefined ? {} : { p: row.p }),
      ...(row.pn === undefined ? {} : { pn: row.pn }),
      ...(row.cover === undefined ? {} : { cover: row.cover }),
      ...(row.name === undefined ? {} : { name: row.name }),
      ...(row.alias_list === undefined ? {} : { alias_list: row.alias_list }),
      ...(row.an === undefined ? {} : { an: row.an }),
      ...(row.image === undefined ? {} : { image: row.image }),
      ...(row.birthdate === undefined ? {} : { birthdate: row.birthdate }),
      ...(row.country === undefined ? {} : { country: row.country }),
      ...(row.gender === undefined ? {} : { gender: row.gender }),
    };
    if (kind === "scenes") ignoreScene(endpoint, id, record);
    else ignorePerformer(endpoint, id, record);
  }

  async function restoreIgnored(kind: "scenes" | "performers", key: string): Promise<void> {
    const row = state.ignoredRows.find((entry) => entry.key === key);
    unignore(kind, key);
    await flushIgnore();
    reloadIgnoredChunk();
    showToast({
      text: tc("已恢复", "Restored"),
      actionText: tc("撤销", "Undo"),
      onAction: () => {
        if (row === undefined) return;
        reignoreRow(kind, row);
        void flushIgnore().then(() => reloadIgnoredChunk());
      },
    });
  }

  function ignoredChunkOf(page: number): number {
    return Math.max(0, Math.floor(((page - 1) * state.perPage) / IGNORED_CHUNK));
  }

  /** 当前页落在哪一块就取哪一块；同块内翻页 / 换页大小零请求 */
  function ensureIgnoredChunk(): void {
    if (state.ignoredLoading || state.ignoredError !== null) return;
    const chunk = ignoredChunkOf(state.pageByView.ignored ?? 1);
    if (state.ignoredChunk === chunk) return;
    void loadIgnoredChunk(chunk);
  }

  /** 换 tab / 换搜索词 / 恢复后作废旧缓存，按需重取第 0 块 */
  function resetIgnored(load: boolean): void {
    ignoredSeq += 1;
    state.pageByView.ignored = 1;
    state.ignoredChunk = -1;
    state.ignoredRows = [];
    state.ignoredTotal = 0;
    state.ignoredError = null;
    state.ignoredLoading = false;
    if (load) void loadIgnoredChunk(0);
  }

  function reloadIgnoredChunk(): void {
    state.ignoredChunk = -1;
    void loadIgnoredChunk(ignoredChunkOf(state.pageByView.ignored ?? 1));
  }

  async function loadIgnoredChunk(chunk: number): Promise<void> {
    const seq = ++ignoredSeq;
    state.ignoredLoading = true;
    renderContent();
    try {
      const result = await metaQuery({
        kind: state.ignoredKind,
        q: state.ignoredQ,
        offset: chunk * IGNORED_CHUNK,
        limit: IGNORED_CHUNK,
      });
      if (seq !== ignoredSeq) return;
      if (result.ok !== true) {
        state.ignoredError =
          result.error ?? tc("读取忽略名单失败", "Could not read the ignore list");
      } else {
        const rows = (result.rows ?? []) as unknown as IgnoredRow[];
        state.ignoredRows = rows;
        state.ignoredTotal = Number(result.total ?? rows.length) || 0;
        state.ignoredTrimmed = Number(result.trimmed ?? 0) || 0;
        state.ignoredChunk = chunk;
        // 页数变小（换搜索词 / 恢复）：回到第 1 页重绘
        const pages = Math.max(1, Math.ceil(state.ignoredTotal / state.perPage));
        if ((state.pageByView.ignored ?? 1) > pages) state.pageByView.ignored = 1;
      }
    } catch (error) {
      if (seq === ignoredSeq) {
        state.ignoredError = error instanceof AppError ? error.message : describeError(error);
      }
    } finally {
      if (seq === ignoredSeq) {
        state.ignoredLoading = false;
        renderContent();
      }
    }
  }

  async function restoreAllIgnored(kind: "scenes" | "performers"): Promise<void> {
    const count = unignoreAll(kind);
    await flushIgnore();
    resetIgnored(false);
    await loadIgnoredChunk(0);
    showToast({
      text: tc("已恢复 " + count + " 条", count + " record(s) restored"),
    });
  }

  function openIgnored(): void {
    if (state.view !== "ignored") state.ignoredReturnView = state.view;
    state.ignoredKind = "scenes";
    state.ignoredQ = "";
    state.drill = null;
    drillReturn = null;
    resetIgnored(false);
    if (state.view === "ignored") {
      render();
      void loadIgnoredChunk(0);
    } else {
      setView("ignored");
      void loadIgnoredChunk(0);
    }
  }

  function backFromIgnored(): void {
    setView(state.ignoredReturnView);
  }

  function exportIgnored(): void {
    const payload = exportIgnoreKeys();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "stashDiscover-ignore.json";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast({ text: tc("已导出忽略名单", "Ignore list exported") });
  }

  async function importIgnoredFile(file: File): Promise<void> {
    try {
      const parsed = JSON.parse(await file.text()) as {
        scenes?: unknown;
        performers?: unknown;
      };
      const keys = (value: unknown): string[] =>
        Array.isArray(value)
          ? value.filter((entry): entry is string => typeof entry === "string")
          : typeof value === "object" && value !== null
            ? Object.keys(value)
            : [];
      const added = importIgnoreKeys({
        scenes: keys(parsed.scenes),
        performers: keys(parsed.performers),
      });
      await flushIgnore();
      showToast({
        text:
          added > 0
            ? tc("已导入 " + added + " 条", "Imported " + added)
            : tc("没有新的忽略记录", "Nothing new to import"),
      });
      resetIgnored(true);
    } catch {
      showToast({
        text: tc("导入失败：文件不是有效的 JSON", "Import failed: not valid JSON"),
        duration: 6000,
      });
    }
  }

  /**
   * Whisparr 动作按钮（原版只在 stashdb 源出现）：配置齐全才显示，
   * 未配置 / 已经存在时自己隐藏或禁用。查询失败不影响手动推送。
   */
  function createWhisparrAction(item: SceneItem, endpoint: string): HTMLButtonElement | null {
    if (!/stashdb\.org/i.test(endpoint)) return null;
    const button = el("button", "ssd-dp-btn");
    button.type = "button";
    button.title = tc(
      "让 Whisparr 搜索并下载这条场景",
      "Let Whisparr search for and download this scene",
    );
    button.innerHTML = `<span class="ssd-dp-bico">${SEND_ICON}</span><span class="ssd-dp-btxt">Whisparr</span>`;
    const setLabel = (text: string): void => {
      const label = button.querySelector(".ssd-dp-btxt");
      if (label) label.textContent = text;
    };
    let ready = false;

    void (async () => {
      try {
        const settings = await readSettings();
        if (settings.whisparrUrl.trim() === "" || settings.whisparrApiKey.trim() === "") {
          button.remove();
          return;
        }
        const status = await whisparrStatus(settings.whisparrUrl, settings.whisparrApiKey, item.id);
        if (status.configured !== true) {
          button.remove();
          return;
        }
        if (status.exists === true) {
          button.disabled = true;
          setLabel(tc("已发送", "Sent"));
        }
        ready = true;
      } catch {
        ready = true;
      }
    })();

    button.addEventListener("click", () => {
      if (!ready || button.disabled) return;
      button.disabled = true;
      void (async () => {
        const settings = await readSettings();
        if (settings.whisparrUrl.trim() === "" || settings.whisparrApiKey.trim() === "") {
          button.disabled = false;
          return;
        }
        setLabel(tc("发送中…", "Sending…"));
        try {
          const outcome = await whisparrPush({
            whisparrUrl: settings.whisparrUrl,
            whisparrApiKey: settings.whisparrApiKey,
            stashId: item.id,
            title: item.title || item.code || item.id,
            year: item.releaseDate.slice(0, 4),
            profile: readWhisparrProfile(),
          });
          setLabel(tc("已发送", "Sent"));
          showToast({ text: outcome.message });
        } catch (error) {
          button.disabled = false;
          setLabel("Whisparr");
          showToast({
            text: tc("Whisparr 发送失败：", "Whisparr failed: ") + describeError(error),
            duration: 7000,
          });
        }
      })();
    });
    return button;
  }

  function discoverPageEnabled(): boolean {
    return readRaw("SSD:discoverOn") !== "0";
  }

  function syncSubscribedBadges(): void {
    content.querySelectorAll<HTMLElement>(".ssd-scene-card, .ssd-dp-row").forEach((node) => {
      const item = (node as ItemNode).__ssdItem;
      const subscribed = item !== undefined && isSubscribedItem(item);
      const existing = node.querySelector<HTMLElement>(".ssd-overlay-subscribed");
      if (!subscribed) {
        if (existing === null) return;
        const badges = existing.closest<HTMLElement>(".ssd-badges");
        existing.remove();
        if (
          badges !== null &&
          badges.classList.contains("ssd-list-badges") &&
          badges.childElementCount === 0
        ) {
          badges.remove();
        }
        return;
      }
      if (existing !== null) return;
      let badges = node.querySelector<HTMLElement>(".ssd-badges");
      if (badges === null) {
        if (!node.classList.contains("ssd-dp-row")) return;
        const titleCell = node.querySelector<HTMLElement>("td.title-data");
        if (titleCell === null) return;
        badges = el("div", "ssd-badges ssd-list-badges");
        titleCell.appendChild(badges);
      }
      const badgeNode = subscribedBadge();
      const before = badges.querySelector(
        ".ssd-overlay-preview, .ssd-overlay-days, .ssd-overlay-box",
      );
      if (before !== null) badges.insertBefore(badgeNode, before);
      else badges.appendChild(badgeNode);
    });
  }

  const offSubscribedChange = onSubscribedChange(() => {
    if (active) syncSubscribedBadges();
  });

  function markSubscribed(node: HTMLButtonElement): void {
    if (!node.isConnected) return;
    node.textContent = tc("已订阅", "Subscribed");
    node.disabled = true;
    node.classList.add("is-owned");
  }

  async function markIfSubscribed(item: SceneItem, node: HTMLButtonElement): Promise<void> {
    if (isOwnedItem(item)) {
      const localId = item.inLib?.id;
      if (localId === undefined) return;
      try {
        const list = await fetchBackfillList();
        const hit = (list.scenes ?? []).find(
          (scene) => scene.id === localId || scene.id === backfillKeyOf(item),
        );
        if (hit !== undefined) {
          markSubscribedId(hit.id);
          markSubscribed(node);
        }
      } catch {
        // 列表取不到就不抢先改按钮
      }
      return;
    }
    try {
      const list = await fetchBackfillList();
      const key = backfillKeyOf(item);
      if ((list.scenes ?? []).some((scene) => scene.id === key)) {
        markSubscribedId(key);
        markSubscribed(node);
      }
    } catch {
      // 忽略：点击订阅时后端仍会判重
    }
  }

  function backfillKeyOf(item: SceneItem): string {
    return `src:${item.host}:${item.id}`;
  }

  async function startSceneSubscribe(item: SceneItem, node: HTMLButtonElement): Promise<void> {
    try {
      const settings = await readSettings();
      if (settings.saveBackfillMeta) {
        // 同时保存无文件场景元数据：走现有入库预览建无文件场景，再按 A 型订阅
        await startSceneImport(item, (localId) => {
          if (localId !== undefined) void subscribeSceneById(localId, node);
        });
        return;
      }
      const out = await subscribeBackfill([
        {
          host: item.host,
          remoteId: item.id,
          code: item.code,
          title: item.title,
          studio: item.studio,
          studioId: item.studioId ?? "",
          performers: item.performers.map((p) => p.name),
          performerIds: Object.fromEntries(
            item.performers.filter((p) => p.id !== "").map((p) => [p.name, p.id]),
          ),
          date: item.releaseDate,
          image: item.images[0] ?? "",
          links: item.urls.map((u) => u.url),
        },
      ]);
      if ((out.added ?? []).length > 0) {
        markSubscribedItem(item);
        markSubscribed(node);
        showToast({ text: tc("已订阅", "Subscribed") });
      } else if ((out.skipped ?? []).some((s) => s.reason === "already")) {
        markSubscribedItem(item);
        markSubscribed(node);
        showToast({ text: tc("已在订阅中", "Already subscribed") });
      } else {
        showToast({ text: tc("订阅失败", "Subscribe failed"), duration: 6000 });
      }
    } catch (error) {
      const message = error instanceof AppError ? error.message : describeError(error);
      showToast({ text: tc("订阅失败：", "Subscribe failed: ") + message, duration: 7000 });
    }
  }

  async function subscribeSceneById(sceneId: string, node: HTMLButtonElement): Promise<void> {
    try {
      const out = await subscribeBackfill([{ sceneId }]);
      if ((out.added ?? []).length > 0) {
        markSubscribedId(sceneId);
        markSubscribed(node);
        showToast({ text: tc("已订阅", "Subscribed") });
      } else if ((out.skipped ?? []).some((s) => s.reason === "already")) {
        markSubscribedId(sceneId);
        markSubscribed(node);
      }
    } catch (error) {
      const message = error instanceof AppError ? error.message : describeError(error);
      showToast({ text: tc("订阅失败：", "Subscribe failed: ") + message, duration: 7000 });
    }
  }

  async function startSceneImport(
    item: SceneItem,
    onImported?: (localId?: string) => void,
  ): Promise<void> {
    const endpoint = canonicalEndpointFor(item.host);
    if (endpoint === "") {
      showToast({
        text: tc("当前场景没有可用的数据源", "No source is available for this scene"),
      });
      return;
    }
    try {
      const plan = await planSceneImport(item, endpoint, {
        codeDedupe: state.codeDedupe,
        ownedKeys: state.owned.ids,
        ownedEndpoints: state.owned.sourceEndpoints,
      });
      if (plan.existingId !== null) {
        rememberOwned(endpoint, item);
        item.inLib = { id: plan.existingId };
        rebuildFollow();
        render();
        onImported?.(plan.existingId);
        showToast({
          text: tc("该场景已在库中，未重复创建", "Already in library — nothing created"),
        });
        return;
      }
      openSceneImportConfirm({
        plan,
        codeLocked: state.codeDedupe,
        onSubmit: async (pick) => {
          const result = await submitSceneImport(plan, pick);
          rememberOwned(endpoint, item);
          item.inLib = { id: result.id };
          markRead(endpoint, item.id);
          void flushRead();
          rebuildFollow();
          invalidatePerformerLibrary();
          render();
          onImported?.(result.id);
          showToast({ text: tc("已加入库", "Added to library") });
        },
      });
    } catch (error) {
      const message = error instanceof AppError ? error.message : describeError(error);
      showToast({ text: tc("入库失败：", "Import failed: ") + message, duration: 7000 });
    }
  }

  /** 展开某位演员后把组头顶到视口上方（手风琴单开，页面高度骤减时不跑偏） */
  function stickGroupTop(stashId: string): void {
    let node: HTMLElement | null = null;
    for (const candidate of content.querySelectorAll<HTMLElement>(".ssd-dp-fgrp")) {
      if (candidate.dataset.stashId === stashId) {
        node = candidate;
        break;
      }
    }
    if (node === null) return;
    const head = node.querySelector<HTMLElement>(".ssd-dp-fgrp-head") ?? node;
    const rect = head.getBoundingClientRect();
    // 顶栏是 fixed；多选态下工具栏也吸顶，两者都不能把分组头压在下面（原版 stickGroupTop 同口径）
    let off = 0;
    try {
      off =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--ssd-stick-top"),
        ) || 0;
    } catch {
      off = 0;
    }
    const bars = document.querySelectorAll<HTMLElement>(
      ".ssd-dp-toolbar, .ssd-tab-pane .filtered-list-toolbar",
    );
    for (const bar of bars) {
      const cs = getComputedStyle(bar);
      if (cs.position !== "sticky" && cs.position !== "fixed") continue;
      const br = bar.getBoundingClientRect();
      if (br.height && br.top <= off + 4) off = Math.max(off, br.bottom);
    }
    const delta = rect.top - off - 8;
    if (Math.abs(delta) < 8) return; // 已经贴顶，别为几像素抖一下
    const y = Math.max(0, (window.scrollY || 0) + delta);
    try {
      window.scrollTo({ top: y, behavior: "auto" });
    } catch {
      window.scrollTo(0, y);
    }
  }

  // ── 数据加载：每个数据集独立成功/失败 ──────────────────────────────────
  function genderOptions(): { genders: readonly string[]; codeDedupe: boolean } {
    return { genders: state.genders, codeDedupe: state.codeDedupe };
  }

  const OVERVIEW_MODULES_OF_DATASET: Record<DatasetKey, readonly OverviewModule[]> = {
    latest: ["actors", "latest", "preview"],
    trending: ["trending"],
    popular: [],
    performers: ["performers"],
    studios: ["studios"],
  };

  /** 总览模块依赖的数据集：任一份在加载 / 后台刷新中，该模块图标就转圈 */
  const OVERVIEW_MODULE_DATASETS: Record<OverviewModule, readonly DatasetKey[]> = {
    actors: ["latest"],
    latest: ["latest"],
    trending: ["trending"],
    preview: ["latest"],
    studios: ["studios"],
    performers: ["performers"],
  };

  function overviewBusyModules(): Set<OverviewModule> {
    // 只有尚未出数的加载态（state.loading）与手动刷新才转圈/压暗；
    // 陈旧缓存先出后的 SWR 后台刷新不算忙碌（原版 syncBusyMarks 同口径），
    // 否则缓存命中时模块会一直转圈、已显示的卡片被 .is-busy 压暗发黑。
    const keys = new Set<DatasetKey>(state.loading);
    if (state.refreshing) {
      for (const key of ["latest", "trending", "performers", "studios"] as const) keys.add(key);
    }
    const busy = new Set<OverviewModule>();
    for (const id of Object.keys(OVERVIEW_MODULE_DATASETS) as OverviewModule[]) {
      if (OVERVIEW_MODULE_DATASETS[id].some((key) => keys.has(key))) busy.add(id);
    }
    return busy;
  }

  function syncOverviewBusy(): void {
    if (state.view !== "overview" || state.drill !== null) return;
    const wrap = content.querySelector<HTMLElement>(".ssd-view-overview");
    if (wrap === null) return;
    const busy = overviewBusyModules();
    for (const section of wrap.querySelectorAll<HTMLElement>(".ssd-overview-module[data-mod]")) {
      const id = section.dataset.mod as OverviewModule | undefined;
      if (id === undefined) continue;
      section.classList.toggle("is-busy", busy.has(id));
    }
  }

  /** 就地替换总览里受某几份数据集影响的模块；返回 false = 当前 DOM 不能局部刷新 */
  function refreshOverviewModules(keys: readonly DatasetKey[]): boolean {
    if (state.view !== "overview" || state.drill !== null) return false;
    const wrap = content.querySelector<HTMLElement>(".ssd-view-overview");
    if (wrap === null) return false;
    const ctx = viewContext();
    let changed = false;
    for (const key of keys) {
      for (const id of OVERVIEW_MODULES_OF_DATASET[key]) {
        const old = wrap.querySelector<HTMLElement>(`.ssd-overview-module[data-mod="${id}"]`);
        if (old === null) continue;
        old.replaceWith(renderOverviewModule(id, ctx));
        changed = true;
      }
    }
    if (changed) flushOverviewTrims();
    return true;
  }

  /** 数据集落地后的刷新：总览只换受影响模块，其他视图保持整页重绘 */
  function afterDataset(key: DatasetKey): void {
    renderChrome();
    renderHeaderAndToolbar();
    if (isSettingsView()) return;
    if (state.view === "overview" && state.drill === null && refreshOverviewModules([key])) {
      if (picker.isOn()) {
        renderSelCount();
        requestAnimationFrame(() => {
          if (picker.isOn()) renderSelCount();
        });
      }
      return;
    }
    renderContent();
    if (picker.isOn()) renderSelCount();
  }

  function popularDateAfterFor(): string | undefined {
    return state.popSince === ""
      ? popularDateAfter(state.popRange, todayIso())
      : popularSinceDateAfter(state.popSince);
  }

  /** 源站数据集的持久缓存键（含会影响本地筛选结果的偏好维度） */
  function datasetCacheKey(
    key: DatasetKey,
    hostOverride?: string | null,
    codeDedupeOverride?: boolean,
  ): string | null {
    const host = hostOverride === undefined ? state.host : hostOverride;
    if (host === null) return null;
    const codeDedupe = codeDedupeOverride === undefined ? state.codeDedupe : codeDedupeOverride;
    const genders = [...state.genders].sort().join(",");
    const base = `ssd3:${host}:${key}`;
    if (key === "latest") return base;
    if (key === "studios") return `${base}:${state.lookbackDays}:${genders}`;
    // 近期热门缓存源站原榜，不按偏好分键：读取时本地裁剪（原版 trending 口径）
    if (key === "trending") return base;
    if (key === "popular") {
      const dateAfter = popularDateAfterFor();
      return `${base}:${genders}:${codeDedupe ? "1" : "0"}:${dateAfter ?? ""}`;
    }
    if (key === "performers") return `${base}:${genders}`;
    return null;
  }

  function applyCachedDataset(key: DatasetKey, value: unknown): boolean {
    if (typeof value !== "object" || value === null) return false;
    if (key === "latest") {
      const result = value as {
        items?: unknown;
        sourceName?: unknown;
        generatedAt?: unknown;
        host?: unknown;
      };
      if (!Array.isArray(result.items)) return false;
      if (
        typeof result.sourceName !== "string" ||
        typeof result.generatedAt !== "number" ||
        typeof result.host !== "string"
      ) {
        return false;
      }
      state.latest = {
        items: result.items as SceneItem[],
        sourceName: result.sourceName,
        generatedAt: result.generatedAt,
        host: result.host,
      };
      if (result.generatedAt > 0) state.displayAt = Math.max(state.displayAt, result.generatedAt);
      return true;
    }
    if (key === "studios") {
      const result = value as Partial<StudioDataset>;
      if (!Array.isArray(result.groups)) return false;
      const reason = result.emptyReason;
      const validReason: StudioEmptyReason | null =
        reason === "no-favorites" || reason === "no-linked-favorites" || reason === "no-scenes"
          ? reason
          : null;
      state.studios = {
        groups: result.groups,
        generatedAt: typeof result.generatedAt === "number" ? result.generatedAt : 0,
        emptyReason: result.groups.length > 0 ? null : validReason,
      };
      return true;
    }
    if (key === "trending") {
      const result = value as SceneDataset;
      if (!Array.isArray(result.items)) return false;
      state.trending = shapeSceneDataset(result, genderOptions());
      state.degraded.trending = result.degraded === true;
      return true;
    }
    if (key === "popular") {
      const result = value as SceneDataset;
      if (!Array.isArray(result.items)) return false;
      state.popular = result;
      state.degraded.popular = result.degraded === true;
      return true;
    }
    if (key === "performers") {
      const result = value as PerformerDataset;
      if (!Array.isArray(result.items)) return false;
      state.performers = result;
      state.degraded.performers = result.degraded === true;
      return true;
    }
    return false;
  }

  /**
   * 首屏渲染前用上次持久缓存把当前视图要的数据集填进 state。
   * 只做同步状态填充（不触发布局计算）；后续仍由 loadDataset 校验新鲜度并刷新。
   */
  async function hydrateBootCache(): Promise<{ host: string; codeDedupe: boolean } | null> {
    bootHydrated.clear();
    if (state.view === "settings") return null;
    const hint = readBootHint();
    if (hint === null) return null;
    const localSource = prefsNow().source;
    if (
      localSource !== "" &&
      hint.endpoint !== "" &&
      !sameBoxEndpoint(localSource, hint.endpoint)
    ) {
      return null;
    }
    const cache = await getViewCache();
    if (cache === null) return null;
    const keys = loadKeys();
    const [entries, libHit] = await Promise.all([
      Promise.all(
        keys.map(async (key) => {
          const ck = datasetCacheKey(key, hint.host, hint.codeDedupe);
          if (ck === null) return null;
          const hit = await cache.read<unknown>(ck);
          return hit === null ? null : { key, ck, hit };
        }),
      ),
      cache.read<{
        ids?: unknown;
        localIds?: unknown;
        aliases?: unknown;
        meta?: unknown;
        total?: unknown;
      }>(`ssd3:${hint.host}:perfLib`),
    ]);
    let applied = 0;
    for (const entry of entries) {
      if (entry === null) continue;
      if (!applyCachedDataset(entry.key, entry.hit.value)) continue;
      delete state.errors[entry.key];
      bootHydrated.set(entry.key, { cacheKey: entry.ck, fresh: entry.hit.fresh });
      applied += 1;
    }
    let libPrefilled = false;
    const libIds = libHit?.value.ids;
    if (Array.isArray(libIds) && libIds.every((id) => typeof id === "string")) {
      state.perfLibIds = new Set(libIds as string[]);
      const localRaw = libHit?.value.localIds;
      const localMap = new Map<string, string>();
      if (Array.isArray(localRaw)) {
        for (const pair of localRaw) {
          if (
            Array.isArray(pair) &&
            typeof pair[0] === "string" &&
            typeof pair[1] === "string" &&
            pair[1] !== ""
          ) {
            localMap.set(pair[0].toLowerCase(), pair[1]);
          }
        }
      }
      state.perfLibLocal = localMap;
      const aliasRaw = libHit?.value.aliases;
      const aliasMap = new Map<string, string[]>();
      if (Array.isArray(aliasRaw)) {
        for (const pair of aliasRaw) {
          if (Array.isArray(pair) && typeof pair[0] === "string" && Array.isArray(pair[1])) {
            aliasMap.set(
              pair[0].toLowerCase(),
              pair[1].filter((entry): entry is string => typeof entry === "string" && entry !== ""),
            );
          }
        }
      }
      state.perfLibAliases = aliasMap;
      const metaRaw = libHit?.value.meta;
      const metaMap = new Map<string, LocalPerformerMeta>();
      if (Array.isArray(metaRaw)) {
        for (const pair of metaRaw) {
          if (!Array.isArray(pair) || typeof pair[0] !== "string") continue;
          const raw = pair[1] as Partial<LocalPerformerMeta> | null | undefined;
          if (raw === null || typeof raw !== "object") continue;
          metaMap.set(pair[0].toLowerCase(), {
            gender: typeof raw.gender === "string" ? raw.gender : "",
            birthdate: typeof raw.birthdate === "string" ? raw.birthdate : "",
            country: typeof raw.country === "string" ? raw.country : "",
            heightCm:
              typeof raw.heightCm === "number" && Number.isFinite(raw.heightCm) && raw.heightCm > 0
                ? raw.heightCm
                : null,
            sceneTotal:
              typeof raw.sceneTotal === "number" && Number.isFinite(raw.sceneTotal)
                ? raw.sceneTotal
                : 0,
          });
        }
      }
      state.perfLibMeta = metaMap;
      state.perfLibTotal =
        typeof libHit?.value.total === "number" && Number.isFinite(libHit.value.total)
          ? libHit.value.total
          : libIds.length;
      // 不写 perfLibEndpoint：ensurePerformerLibrary 仍会向本地库校验并把最新结果回写缓存
      state.perfLibEndpoint = "";
      libPrefilled = true;
    }
    return applied > 0 || libPrefilled ? { host: hint.host, codeDedupe: hint.codeDedupe } : null;
  }

  function writeDatasetCache(key: DatasetKey, cacheKey: string | null, value: unknown): void {
    const host = state.host;
    if (cacheKey === null || host === null) return;
    void getViewCache().then((cache) => cache?.write(cacheKey, host, key, value));
  }

  let studiosRevalidateRun = 0;
  let studiosRevalidating = false;

  function revalidateStudiosView(): void {
    const host = state.host;
    if (host === null || !isLoaded("studios") || inFlight.has("studios") || studiosRevalidating) {
      return;
    }
    const epoch = dataEpoch;
    const run = ++studiosRevalidateRun;
    studiosRevalidating = true;
    void data
      .studios(host, {
        windowDays: state.lookbackDays,
        genders: state.genders,
      })
      .then((result) => {
        if (epoch !== dataEpoch || run !== studiosRevalidateRun) return;
        state.studios = result;
        delete state.errors.studios;
        afterDataset("studios");
        writeDatasetCache("studios", datasetCacheKey("studios"), result);
      })
      .catch(() => {
        // 切回工作室页的静默校验失败时保留现有列表；手动刷新会明确报错
      })
      .finally(() => {
        if (run === studiosRevalidateRun) studiosRevalidating = false;
      });
  }

  async function loadDataset(
    key: DatasetKey,
    force = false,
    round?: NetworkRoundToken,
  ): Promise<void> {
    if (key === "studios") {
      // 手动 / 定时加载会接管本次校验，作废进行中的静默校验结果
      studiosRevalidateRun += 1;
      studiosRevalidating = false;
    }
    if (loadEpoch.get(key) === dataEpoch && inFlight.has(key)) return;
    const requestCacheKey = datasetCacheKey(key);
    const prehit = !force ? bootHydrated.get(key) : undefined;
    const cachePreApplied =
      prehit !== undefined && requestCacheKey !== null && prehit.cacheKey === requestCacheKey;
    if (cachePreApplied) bootHydrated.delete(key);
    if (!force && !cachePreApplied && isLoaded(key)) return;
    const myEpoch = dataEpoch;
    const myRun = ++loadRunSeq;
    loadEpoch.set(key, myEpoch);
    loadRun.set(key, myRun);
    inFlight.add(key);
    let cacheShown = false;
    let networkOk = false;
    let timedOut = false;

    if (cachePreApplied && prehit !== undefined) {
      cacheShown = true;
      // 首屏已经用持久缓存画过：新鲜源站数据直接跳过源站请求与重绘；
      // latest / studios 走本机镜像，仍要校验一次，但全程不出现加载占位。
      if (prehit.fresh && key !== "latest" && key !== "studios") {
        if (loadRun.get(key) === myRun) {
          loadRun.delete(key);
          loadEpoch.delete(key);
          inFlight.delete(key);
        }
        return;
      }
    } else if (!force && requestCacheKey !== null) {
      const cache = await getViewCache();
      if (myEpoch !== dataEpoch) {
        if (loadRun.get(key) === myRun) {
          loadRun.delete(key);
          loadEpoch.delete(key);
          inFlight.delete(key);
        }
        return;
      }
      if (cache !== null) {
        const hit = await cache.read<unknown>(requestCacheKey);
        if (myEpoch !== dataEpoch) {
          if (loadRun.get(key) === myRun) {
            loadRun.delete(key);
            loadEpoch.delete(key);
            inFlight.delete(key);
          }
          return;
        }
        if (hit !== null && applyCachedDataset(key, hit.value)) {
          delete state.errors[key];
          cacheShown = true;
          afterDataset(key);
          if (hit.fresh && key !== "latest" && key !== "studios") {
            if (loadRun.get(key) === myRun) {
              loadRun.delete(key);
              loadEpoch.delete(key);
              inFlight.delete(key);
            }
            return;
          }
        }
      }
    }

    if (!cacheShown) state.loading.add(key);
    // 网络状态采样：latest/studios 的模块耗时由后端 sync_fetch 的 fetchMs 记录；
    // 这里只给浏览器直查源站的三个榜单累计真实 HTTP 请求耗时。
    const meter =
      key === "trending" || key === "popular" || key === "performers" ? createRequestMeter() : null;
    const statsEpoch = networkStatsEpoch();
    const timingStart = performance.now();
    let timingDone = false;
    const finishRoundTask = round === undefined ? null : claimNetworkRoundTask(round);
    const finishTiming = (forcedOk?: boolean): void => {
      if (timingDone) return;
      timingDone = true;
      const ms = Math.max(0, Math.round(performance.now() - timingStart));
      const ok = forcedOk ?? (networkOk && !timedOut && myEpoch === dataEpoch);
      if (meter !== null && meter.requests > 0 && networkStatsEpoch() === statsEpoch) {
        recordNetworkModule(key, meter.ms, ok);
      }
      finishRoundTask?.(key, ms, ok);
    };
    // 每个数据集自己带一道闸：源站/镜像挂住时不能让页头/模块永远停在加载态。
    // 缓存先出后的后台刷新同样要收尾，否则 inFlight 会把后续同名请求一直挡在门外。
    const watchMs = isTpdbHost(state.host) ? TPDB_WATCH_MS : BOOT_WATCH_MS;
    watchdog.arm("data:" + key, watchMs, (waited) => {
      if (loadRun.get(key) !== myRun || myEpoch !== dataEpoch) {
        finishTiming(false);
        return;
      }
      timedOut = true;
      loadRun.delete(key);
      loadEpoch.delete(key);
      inFlight.delete(key);
      state.loading.delete(key);
      finishTiming(false);
      if (!cacheShown) {
        state.errors[key] = tc(
          "数据源 " + Math.round(waited / 1000) + " 秒内没有响应",
          "The source did not answer within " + Math.round(waited / 1000) + "s",
        );
        afterDataset(key);
      } else {
        // 陈旧缓存已经展示：保留画面，只收掉忙碌态；不重建模块避免封面重新解码
        renderHeaderAndToolbar();
      }
    });
    delete state.errors[key];
    renderHeaderAndToolbar();
    try {
      if (key === "latest") {
        const local = await data.mirror.load(state.host);
        if (myEpoch !== dataEpoch || timedOut) return;
        if (local !== null) {
          state.latest = {
            items: local.items,
            sourceName: local.sourceName,
            generatedAt: local.generatedAt,
            host: local.host,
          };
          state.host = state.host ?? local.host;
          if (local.generatedAt > 0) state.displayAt = Math.max(state.displayAt, local.generatedAt);
          state.stale = local.generatedAt <= 0 || Date.now() - local.generatedAt > MIRROR_FRESH_MS;
          rebuildFollow(true);
          if (state.latest !== null) writeDatasetCache(key, requestCacheKey, state.latest);
        }
        networkOk = true;
      } else if (key === "trending") {
        const raw = await data.trendingRaw(state.host, meter ?? undefined);
        if (myEpoch !== dataEpoch || timedOut) return;
        state.trending = shapeSceneDataset(raw, genderOptions());
        state.degraded.trending = raw.degraded;
        writeDatasetCache(key, requestCacheKey, raw);
        networkOk = true;
      } else if (key === "popular") {
        const dateAfter = popularDateAfterFor();
        const result = await data.popular(
          state.host,
          {
            ...genderOptions(),
            ...(dateAfter === undefined ? {} : { dateAfter }),
          },
          meter ?? undefined,
        );
        if (myEpoch !== dataEpoch || timedOut) return;
        state.popular = result;
        state.degraded.popular = result.degraded;
        writeDatasetCache(key, requestCacheKey, result);
        networkOk = true;
      } else if (key === "performers") {
        const result = await data.performers(
          state.host,
          { genders: state.genders },
          meter ?? undefined,
        );
        if (myEpoch !== dataEpoch || timedOut) return;
        state.performers = result;
        state.degraded.performers = result.degraded;
        writeDatasetCache(key, requestCacheKey, result);
        networkOk = true;
      } else if (key === "studios") {
        const result = await data.studios(state.host, {
          windowDays: state.lookbackDays,
          genders: state.genders,
          ...(force ? { force: true } : {}),
        });
        if (myEpoch !== dataEpoch || timedOut) return;
        state.studios = result;
        writeDatasetCache(key, requestCacheKey, result);
        networkOk = true;
      }
    } catch (error) {
      // 陈旧缓存已经展示时，后台刷新失败不清掉画面，也不把模块打成错误框；
      // 已经超时收尾过的旧请求不再回写错误。
      if (!timedOut && myEpoch === dataEpoch && !cacheShown) {
        state.errors[key] = error instanceof AppError ? error.message : describeError(error);
      }
    } finally {
      finishTiming();
      if (loadRun.get(key) === myRun) {
        loadRun.delete(key);
        loadEpoch.delete(key);
        inFlight.delete(key);
        watchdog.disarm("data:" + key);
        state.loading.delete(key);
        if (!cacheShown || networkOk) afterDataset(key);
        else renderHeaderAndToolbar();
      }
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

  /**
   * 这一屏要哪几份数据 = 视图依赖 + 页头依赖。
   * 页头「N 个场景」是演员侧 ∪ 工作室侧的并集（原版 viewDataKeysWithHeader），
   * 所以任意 tab 都得让 latest / studios 就位，否则切 tab 页头数字会跳。
   */
  function loadKeys(): DatasetKey[] {
    const keys = [...datasetsFor(state.view)];
    if (state.view === "settings") return keys;
    for (const key of ["latest", "studios"] as const) {
      if (!keys.includes(key)) keys.push(key);
    }
    return keys;
  }

  // 按需加载默认只记模块耗时 + 服务端侧项，不计入刷新轮次；
  // 超 12 小时后台自动更新会把它的数据集任务挂到同一轮，再统一收尾
  //（刷新耗时只来自手动刷新 / 超 12 小时后台更新，见 network-stats.ts 口径）
  function ensureDatasets(existingRound?: NetworkRoundToken): void {
    const round = existingRound ?? beginNetworkRound({ background: true, track: false });
    const loads: Promise<void>[] = [];
    for (const key of loadKeys()) {
      if (bootHydrated.has(key) || (!isLoaded(key) && !state.loading.has(key))) {
        loads.push(loadDataset(key, false, round));
      }
    }
    if (loads.length === 0) {
      finishBackgroundRound(round);
      return;
    }
    void Promise.allSettled(loads).finally(() => finishBackgroundRound(round));
  }

  async function loadPerformerScenes(drill: Extract<Drill, { kind: "performer" }>): Promise<void> {
    try {
      drill.items = await data.performerScenes(state.host, drill.id, {
        ...genderOptions(),
        windowDays: state.lookbackDays,
      });
    } catch (error) {
      drill.error = error instanceof AppError ? error.message : describeError(error);
    }
    renderContent();
  }

  // ── 页头 / 工具栏 ───────────────────────────────────────────────────────
  function renderHeaderAndToolbar(): void {
    const latest = state.latest;
    // 页头源名与原版一致：显示品牌名（JAVStash / TPDB），不是配置里填的 box 名
    const activeSource = state.sources.find((source) => source.host === state.host);
    const sourceEp = activeSource?.endpoint ?? latest?.host ?? state.host ?? "";
    const sourceName = sourceEp === "" ? "—" : boxBrandName(sourceEp, activeSource?.name ?? "");
    header.update({
      counts: {
        ...headerCounts(),
        sourceName,
        sourceTip: tc("数据源：", "Source: ") + sourceName,
      },
      status: {
        refreshing: state.refreshing,
        refreshDone: state.refreshDone,
        refreshTotal: state.refreshTotal,
        loadingPending: state.loading.size,
        loadingTotal: Math.max(1, loadKeys().length),
        // 页头时间取「镜像生成时间」与「角标轮询时间」里较新的一个
        displayAt: Math.max(state.displayAt, state.pollGenAt),
        note: state.note,
      },
      busy: state.refreshing || state.booting,
    });

    const sortable =
      state.drill !== null ||
      state.view === "overview" ||
      state.view === "latest" ||
      state.view === "trending" ||
      state.view === "performers" ||
      state.view === "studios" ||
      state.view === "follow";
    // 原版 TAG_VIEWS（`discover.js:3667`）：关注 / 最新 / 预告 / 热门 / 工作室 / 演员钻取 / 工作室钻取
    // 才挂「标签筛选」按钮；总览与设置页藏起来。规则还生效时不藏，否则找不到取消入口。
    const tagViews =
      state.drill !== null ||
      state.view === "follow" ||
      state.view === "latest" ||
      state.view === "trending" ||
      state.view === "studios";
    const raw = currentItemsRaw();
    const searched = raw.filter((item) => matchesQuery(item, state.search));
    const isBf = state.view === "backfill";
    const bfFilters = isBf ? backfillToolbarFilters() : null;
    const perfView = state.view === "performers" && state.drill === null;
    toolbar.update({
      search: isBf ? bfSearch : state.search,
      sort: perfView ? state.perfSortByTab[state.perfSrc] : effectiveCurrentSort(),
      sortOptions: perfView ? performerSortOptions(state.perfSrc) : currentSceneSortOptions(),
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
      // 列表类视图才吃标签规则；规则仍生效时按钮不藏，否则找不到取消入口
      showTags: !isBf && state.tagButton && (tagViews || isTagActive(state.tags)),
      showSort: !isBf,
      showPerPage: !isBf,
      showSelect: !isBf || backfillCanSelect(),
      showSource: !isBf,
      lockMode: state.view === "overview",
      lockPerPage: state.view === "overview",
      forceNarrowCollapse: isBf,
      selecting: picker.isOn(),
      sortDisabled: isBf || !sortable,
      bfIndexer: bfFilters?.indexer ?? "",
      bfResolution: bfFilters?.resolution ?? "",
      bfIndexerOptions: bfFilters?.indexers ?? [],
      bfResolutionOptions: bfFilters?.resolutions ?? [],
      ...(isBf
        ? {
            searchPlaceholder: tc(
              "搜索番号 / 标题 / 演员 / 工作室…",
              "Search code / title / performer / studio…",
            ),
          }
        : {}),
    });
    syncOverviewBusy();
  }

  // ── 渲染 ────────────────────────────────────────────────────────────────
  function renderContent(): void {
    // 重绘会换掉卡片节点：先收掉挂在 body 上的徽章浮窗，避免遗留成孤儿。
    for (const pop of document.querySelectorAll(".popover.hover-popover-content")) pop.remove();
    content.dataset.view = state.view;
    clear(content);
    if (state.drill !== null) {
      content.appendChild(renderDrill(state.drill));
      return;
    }
    // 三个子源都要库内演员表：热门榜靠它把已在库的人从榜上摘掉（原版同口径）
    if (state.view === "performers") ensurePerformerLibrary();
    if (state.view === "overview") ensurePerformerLibrary();
    const ctx = viewContext();
    switch (state.view) {
      case "overview":
        content.appendChild(renderOverviewView(ctx));
        break;
      case "latest":
        content.appendChild(renderLatestView(ctx));
        break;
      case "follow":
        content.appendChild(renderFollowView(ctx));
        break;
      case "trending":
        content.appendChild(renderTrendingView(ctx));
        break;
      case "backfill":
        content.appendChild(
          renderBackfillView({
            mode: state.mode,
            csize: state.csize,
            query: bfSearch,
            selecting: picker.isOn(),
            selected: new Set(picker.keys()),
            onToggleSelect: (key) => picker.toggle(key),
            onExitSelect: () => {
              if (picker.isOn()) picker.setOn(false);
            },
            onTabChange: () => renderHeaderAndToolbar(),
          }),
        );
        break;
      case "performers":
        content.appendChild(renderPerformersView(ctx));
        break;
      case "studios":
        content.appendChild(renderStudiosView(ctx));
        break;
      case "ignored":
        ensureIgnoredChunk();
        content.appendChild(renderIgnoredView(ctx));
        break;
      case "settings":
        content.appendChild(renderSettingsView(ctx));
        break;
      default:
        renderView(content, currentView());
        break;
    }
  }

  function renderDrill(drill: Drill): HTMLElement {
    if (drill.kind === "studio") return renderStudioDrill(drill);
    return renderPerformerDrill(drill);
  }

  function drillBackButton(): HTMLButtonElement {
    const back = el("button", "ssd-dp-extbtn");
    back.type = "button";
    back.title = tc("返回", "Back");
    back.setAttribute("aria-label", tc("返回", "Back"));
    back.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>';
    back.addEventListener("click", () => leaveDrill());
    return back;
  }

  /** 从已加载的库内关联演员表直读本地档案；undefined = 库内映射尚未就绪 */
  function libraryLocalInfo(stashId: string): PerformerLocalInfo | null | undefined {
    const key = stashId.toLowerCase();
    const meta = state.perfLibMeta.get(key);
    if (meta !== undefined) {
      return {
        localId: state.perfLibLocal.get(key) ?? "",
        gender: meta.gender,
        birthdate: meta.birthdate,
        country: meta.country,
        aliases: state.perfLibAliases.get(key) ?? [],
      };
    }
    const endpoint = state.host === null ? "" : endpointFor(state.host).trim().toLowerCase();
    if (
      state.perfLibIds !== null &&
      (state.perfLibEndpoint === endpoint || state.perfLibEndpoint === "")
    ) {
      return null;
    }
    return undefined;
  }

  /** 演员钻取头的本地档案：直读库内映射；尚未加载时才触发库内演员表加载 */
  function ensureDrillLocal(drill: Extract<Drill, { kind: "performer" }>): void {
    if (drill.local !== undefined) return;
    const info = libraryLocalInfo(drill.id);
    if (info !== undefined) {
      drill.local = info;
      return;
    }
    ensurePerformerLibrary();
  }

  function drillTitleLocalId(drill: Drill): string {
    if (drill.kind === "studio") {
      return /^\d+$/.test(drill.localId) ? drill.localId : /^\d+$/.test(drill.id) ? drill.id : "";
    }
    if (drill.local !== undefined && drill.local !== null && drill.local.localId !== "") {
      return drill.local.localId;
    }
    return state.perfLibLocal.get(drill.id.toLowerCase()) ?? "";
  }

  function ensureDrillTitleRows(drill: Drill, localId: string): void {
    if (drill.titleRows !== undefined || localId === "") return;
    drill.titleRows = null;
    const kind = drill.kind;
    void localSceneTitleRows(kind, localId)
      .then((rows) => {
        drill.titleRows = rows;
      })
      .catch(() => {
        drill.titleRows = [];
      })
      .finally(() => {
        if (state.drill === drill) renderContent();
      });
  }

  /** 给钻取页的源场景补「按标题认领」标记（只在本实体的本地场景集内匹配） */
  function decorateTitleMatches(
    items: readonly SceneItem[],
    rows: readonly LocalSceneTitleRow[],
  ): SceneItem[] {
    return items.map((item) => {
      if (item.inLib !== undefined || isOwnedItem(item)) return item;
      const hit = matchLocalSceneByTitle(item, rows);
      return hit === null ? item : { ...item, inLib: { id: hit.id, how: "title" as const } };
    });
  }

  /** 统计行：`N 部新作品 · M 部预告 · 最新 YYYY-MM-DD`（预告口径跟设置走） */
  function drillStatText(drill: Extract<Drill, { kind: "performer" }>): string {
    if (drill.items === null) {
      return drill.sceneCount > 0
        ? tc(drill.sceneCount + " 部作品", drill.sceneCount + " scenes")
        : "";
    }
    const today = todayIso();
    const previews = state.previewCounted
      ? 0
      : drill.items.filter((item) => sceneIsPreview(item, today)).length;
    const count = Math.max(0, drill.items.length - previews);
    const newest = drill.items.reduce(
      (acc, item) => (item.releaseDate > acc ? item.releaseDate : acc),
      "",
    );
    const segments = [
      drill.fresh === true
        ? tc(count + " 部新作品", count + " new")
        : tc(count + " 部作品", count + " scenes"),
    ];
    if (previews > 0) segments.push(tc(previews + " 部预告", previews + " preview"));
    if (newest !== "") segments.push(tc("最新 " + newest, "newest " + newest));
    return segments.join(" · ");
  }

  /** 统计行按「 · 」分段：段内禁换行，窄屏折行时日期不会被拆成两截 */
  function fillStatLine(node: HTMLElement, text: string): void {
    node.textContent = "";
    text.split(" · ").forEach((segment, index) => {
      if (index > 0) node.appendChild(document.createTextNode(" "));
      const span = el("span", "ssd-dp-statseg");
      span.textContent = (index > 0 ? "· " : "") + segment;
      node.appendChild(span);
    });
  }

  /** 性别行：符号 + 文字 · 年龄 · 生日（缺字段整段不出） */
  function fillGenderLine(node: HTMLElement, gender: string, birthdate: string): void {
    node.textContent = "";
    const parts: HTMLElement[] = [];
    if (gender !== "") {
      const sex = el("span", "ssd-dp-pfpart ssd-dp-pfsex");
      const icon = genderIcon(gender);
      if (icon !== null) sex.appendChild(icon);
      sex.appendChild(document.createTextNode(genderLabel(gender)));
      parts.push(sex);
    }
    const age = ageFromBirth(birthdate);
    if (age !== null) {
      parts.push(el("span", "ssd-dp-pfpart", tc(age + " 岁", age + " y/o")));
    }
    if (birthdate !== "") {
      const born = birthdate.slice(0, 10);
      parts.push(el("span", "ssd-dp-pfpart", tc("生日 " + born, "Born " + born)));
    }
    parts.forEach((part, index) => {
      if (index > 0) {
        const sep = el("span", "ssd-dp-pfsep", "·");
        sep.setAttribute("aria-hidden", "true");
        node.appendChild(sep);
      }
      node.appendChild(part);
    });
  }

  /** 别名行：只列 3 个，其余用 +N 徽标（原版同口径） */
  function fillAliasLine(node: HTMLElement, aliases: readonly string[]): void {
    if (aliases.length === 0) return;
    node.textContent = tc("别名：", "Aliases: ") + aliases.slice(0, 3).join(" / ");
    if (aliases.length > 3) {
      node.appendChild(document.createTextNode(" "));
      const more = el("span", "ssd-dp-pfmore");
      more.textContent = "+" + (aliases.length - 3);
      node.appendChild(more);
    }
  }

  /** 国旗徽标：flagcdn 小图，加载失败退回 ISO 文字 */
  function fillFlag(node: HTMLElement, country: string): void {
    const iso = countryIso(country);
    if (iso === "") return;
    node.title = country;
    const img = document.createElement("img");
    img.src = "https://flagcdn.com/w40/" + iso.toLowerCase() + ".png";
    img.alt = iso;
    img.addEventListener("error", () => {
      img.remove();
      node.textContent = iso;
    });
    node.replaceChildren(img);
    node.style.display = "";
  }

  function heartLabel(on: boolean): string {
    return (
      '<span class="ssd-dp-heart">' +
      (on ? ICONS.heartFill : ICONS.follow) +
      "</span><span>" +
      (on ? tc("已关注", "Following") : tc("关注", "Follow")) +
      "</span>"
    );
  }

  /** 忽略演员：两次点击确认（原版 ssdBanButton 同款），确认后由 after 关掉当前容器 */
  function performerIgnoreButton(
    target: {
      id: string;
      name: string;
      aliases: readonly string[];
      image?: string;
      birthdate?: string;
      country?: string;
      gender?: string;
    },
    after: () => void,
  ): HTMLButtonElement {
    const label = tc("忽略", "Ignore");
    const button = el("button", "ssd-dp-btn solid ssd-dp-banbtn");
    button.type = "button";
    button.title = tc(
      "忽略这位演员（可在忽略记录里恢复）",
      "Ignore this performer (restore from the ignore records)",
    );
    button.setAttribute("aria-label", tc("忽略这位演员", "Ignore this performer"));
    button.innerHTML =
      '<span class="ssd-dp-banico">' + ICONS.ban + "</span><span>" + label + "</span>";
    let timer = 0;
    const disarm = (): void => {
      window.clearTimeout(timer);
      button.removeAttribute("data-armed");
      button.classList.remove("danger");
      const text = button.querySelector("span:last-child");
      if (text !== null) text.textContent = label;
    };
    button.addEventListener("click", () => {
      if (button.disabled) return;
      if (button.getAttribute("data-armed") !== "1") {
        button.setAttribute("data-armed", "1");
        button.classList.add("danger");
        const text = button.querySelector("span:last-child");
        if (text !== null) text.textContent = tc("确认忽略？", "Confirm?");
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (button.isConnected) disarm();
        }, 4000);
        return;
      }
      disarm();
      const endpoint = endpointFor(state.host);
      ignorePerformer(
        endpoint,
        target.id,
        performerIgnoreRecord({
          name: target.name,
          aliases: target.aliases,
          ...(target.image === undefined ? {} : { image: target.image }),
          ...(target.birthdate === undefined ? {} : { birthdate: target.birthdate }),
          ...(target.country === undefined ? {} : { country: target.country }),
          ...(target.gender === undefined ? {} : { gender: target.gender }),
        }),
      );
      void flushIgnore();
      after();
      showToast({
        text: tc("已忽略「" + target.name + "」", "Ignored: " + target.name),
        actionText: tc("撤销", "Undo"),
        onAction: () => {
          unignore("performers", ignoreKey(endpoint, target.id));
          void flushIgnore();
          renderContent();
        },
      });
    });
    return button;
  }

  function drillIgnoreButton(drill: Extract<Drill, { kind: "performer" }>): HTMLButtonElement {
    return performerIgnoreButton(
      {
        id: drill.id,
        name: drill.name,
        aliases: drill.local?.aliases ?? [],
        ...(drill.image === "" ? {} : { image: drill.image }),
        ...(drill.local?.birthdate === undefined ? {} : { birthdate: drill.local.birthdate }),
        ...(drill.local?.country === undefined ? {} : { country: drill.local.country }),
        gender: drill.local?.gender || drill.gender,
      },
      () => {
        leaveDrill();
      },
    );
  }

  /** 当前打开的演员详情弹窗关闭器（同一时间只留一个，Esc 监听随它摘掉） */
  let performerModalClose: (() => void) | null = null;

  /**
   * 演员详情弹窗（原版 `.ssd-dp-modal`）：共同出演 / 热门演员榜 / 总览发现演员点开的都是它。
   * 结构照原版：760 宽、86vh 上限 → 头（108×162 头像 + 名称 / 性别 / 统计）
   * → 动作行（关注 / 源站 / 忽略）→ 相关场景。
   */
  function openPerformerModal(performer: PerformerItem, items: SceneItem[] | null): void {
    performerModalClose?.();
    const endpoint = canonicalEndpointFor(state.host);
    const overlay = el("div", "ssd-dp-modal-overlay");
    const modal = el("div", "ssd-dp-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", performer.name);

    let releaseHistory: (() => void) | null = null;
    const close = (): void => {
      releaseHistory?.();
      releaseHistory = null;
      window.removeEventListener("keydown", onKey);
      overlay.remove();
      closeImageViewer();
      if (performerModalClose === close) performerModalClose = null;
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") close();
    };

    const closeBtn = el("button", "ssd-dp-modal-close");
    closeBtn.type = "button";
    closeBtn.title = tc("关闭", "Close");
    closeBtn.setAttribute("aria-label", tc("关闭", "Close"));
    closeBtn.innerHTML = MODAL_X_ICON;
    closeBtn.addEventListener("click", close);
    modal.appendChild(closeBtn);

    const body = el("div", "ssd-dp-modal-body");

    // 头部：竖版头像 + 名称 / 别名 / 性别 / 统计（源站没给的字段整行不占位）
    const head = el("div", "ssd-dp-pfhead ssd-dp-modal-head");
    const fav = el("div", "ssd-dp-pfav");
    const pic = el("div", "ssd-dp-pfpic");
    const flag = el("span", "ssd-dp-pfflag");
    flag.style.display = "none";
    const loadBar = el("span", "ssd-dp-avload");
    loadBar.appendChild(document.createElement("i"));
    let avatarUrls: string[] = [];
    let avatarIdx = 0;
    let currentAvatarUrl = performer.image;
    let avatarCount: HTMLElement | null = null;
    let avatarPrev: HTMLButtonElement | null = null;
    let avatarNext: HTMLButtonElement | null = null;

    const paintImage = (url: string): void => {
      currentAvatarUrl = url;
      pic.replaceChildren();
      if (url === "") {
        pic.textContent = (performer.name || "?").slice(0, 1);
        return;
      }
      const img = document.createElement("img");
      img.className = "ssd-dp-pfavatar";
      img.loading = "lazy";
      img.decoding = "async";
      img.alt = performer.name;
      img.src = url;
      img.addEventListener("load", () => loadBar.classList.remove("on"));
      img.addEventListener("error", () => {
        loadBar.classList.remove("on");
        img.remove();
        pic.textContent = (performer.name || "?").slice(0, 1);
      });
      pic.appendChild(img);
    };
    const paintAvatar = (url: string): void => {
      paintImage(url);
      pic.appendChild(flag);
    };
    paintAvatar(performer.image);
    fav.appendChild(pic);
    pic.addEventListener("click", () => {
      const images =
        avatarUrls.length > 0
          ? avatarUrls.slice()
          : currentAvatarUrl === ""
            ? []
            : [currentAvatarUrl];
      if (images.length === 0) return;
      const startIndex = avatarUrls.length > 0 ? Math.max(0, avatarIdx) : 0;
      openImageViewer({
        images,
        startIndex,
        onClose: (index) => {
          if (!modal.isConnected || avatarUrls.length === 0) return;
          showAvatar(index);
        },
      });
    });

    /** 头像翻页：stash-box 演员常有多张，箭头挂在头像左右外侧（原版同款） */
    const showAvatar = (index: number): void => {
      if (avatarUrls.length === 0) return;
      const next = Math.max(0, Math.min(avatarUrls.length - 1, index));
      if (next !== avatarIdx) loadBar.classList.add("on");
      avatarIdx = next;
      paintAvatar(avatarUrls[next] ?? "");
      if (avatarPrev !== null) avatarPrev.disabled = next === 0;
      if (avatarNext !== null) avatarNext.disabled = next === avatarUrls.length - 1;
      if (avatarCount !== null) avatarCount.textContent = next + 1 + "/" + avatarUrls.length;
    };
    const attachAvatarPager = (images: readonly { url: string }[]): void => {
      const urls: string[] = [];
      for (const image of images) {
        if (image.url !== "" && !urls.includes(image.url)) urls.push(image.url);
      }
      if (urls.length === 0) return;
      avatarUrls = urls;
      avatarIdx = -1;
      if (urls.length > 1) {
        avatarPrev = el("button", "ssd-dp-avnav prev", "❮");
        avatarNext = el("button", "ssd-dp-avnav next", "❯");
        avatarPrev.type = "button";
        avatarNext.type = "button";
        avatarPrev.title = tc("上一张头像", "Previous avatar");
        avatarNext.title = tc("下一张头像", "Next avatar");
        avatarPrev.setAttribute("aria-label", avatarPrev.title);
        avatarNext.setAttribute("aria-label", avatarNext.title);
        avatarPrev.addEventListener("click", () => showAvatar(avatarIdx - 1));
        avatarNext.addEventListener("click", () => showAvatar(avatarIdx + 1));
        avatarCount = el("span", "ssd-dp-avcount");
        fav.append(avatarPrev, avatarNext, avatarCount);
      }
      fav.appendChild(loadBar);
      showAvatar(0);
    };

    // 共演缓存已带全部头像 URL：打开弹窗直接可用，不等源站详情
    if (performer.detailCached === true) {
      const seenImages = new Set<string>();
      const cachedImages: { url: string }[] = [];
      for (const url of [performer.image, ...(performer.images ?? [])]) {
        if (url === "" || seenImages.has(url)) continue;
        seenImages.add(url);
        cachedImages.push({ url });
      }
      if (cachedImages.length > 0) attachAvatarPager(cachedImages);
    }

    const info = el("div", "ssd-dp-pfinfo");
    const name = el("div", "ssd-dp-pfname");
    name.textContent = performer.name;
    const aliasLine = el("div", "ssd-dp-pfmeta ssd-dp-pfalias");
    const genderLine = el("div", "ssd-dp-pfmeta ssd-dp-pfgender");
    const statLine = el("div", "ssd-dp-pfmeta ssd-dp-pfstat");
    fillAliasLine(aliasLine, performer.aliases ?? []);
    fillGenderLine(genderLine, performer.gender, performer.birthdate ?? "");
    if ((performer.country ?? "") !== "") fillFlag(flag, performer.country ?? "");
    const fromSource = items === null;
    const statText = (list: readonly SceneItem[] | null): string => {
      // 共演：与 A/B 等 N 位演员 · 共演 M 部（M 优先用分组总数，场景列表只是当前展示的全部）
      const coWith = performer.coWith ?? [];
      if (coWith.length > 0) {
        const count = performer.sceneCount > 0 ? performer.sceneCount : (list?.length ?? 0);
        const names = coWith
          .slice(0, 2)
          .map((entry) => entry.name)
          .filter((name) => name !== "")
          .join("/");
        if (names === "") return count > 0 ? tc("共演 " + count + " 部", count + " scenes") : "";
        if (coWith.length > 2) {
          return tc(
            "与 " + names + " 等 " + coWith.length + " 位演员 · 共演 " + count + " 部",
            "with " + names + " and " + (coWith.length - 2) + " more actors · " + count + " scenes",
          );
        }
        return tc(
          "与 " + names + " 共演 " + count + " 部",
          "with " + names + " · " + count + " scenes",
        );
      }
      if (fromSource) {
        const count = performer.sceneCount > 0 ? performer.sceneCount : (list?.length ?? 0);
        return count > 0
          ? tc(
              "热门榜 #" + (performer.rank ?? "?") + " · " + count + " 部作品",
              "Trending #" + (performer.rank ?? "?") + " · " + count + " scenes",
            )
          : "";
      }
      const count = list?.length ?? 0;
      return count > 0 ? tc("共演 " + count + " 场", count + " co-starred") : "";
    };
    fillStatLine(statLine, statText(items));
    info.append(name, aliasLine, genderLine, statLine);
    head.append(fav, info);
    body.appendChild(head);

    // 详情补全（别名 / 生日 / 国籍 / 多张头像）：与「加入库」预览共用同一次查询
    let detailPromise: Promise<SourcePerformerDetail | null> | null = null;
    const loadDetail = (): Promise<SourcePerformerDetail | null> => {
      if (detailPromise === null) {
        detailPromise = data.performerDetail(state.host, performer.id).catch(() => null);
      }
      return detailPromise;
    };
    const applyDetail = (detail: SourcePerformerDetail): void => {
      if (detail.aliases.length > 0) fillAliasLine(aliasLine, detail.aliases);
      fillGenderLine(genderLine, detail.gender || performer.gender, detail.birth_date);
      if (detail.country !== "") fillFlag(flag, detail.country);
      attachAvatarPager(detail.images);
    };
    // 共演弹窗字段已由共演缓存给全：零等待，不向源站查详情；入库预览仍按需调 loadDetail
    if (performer.detailCached !== true) {
      void loadDetail().then((detail) => {
        if (detail === null || !modal.isConnected) return;
        applyDetail(detail);
      });
    }

    // 非共演卡头像没带过来时按 id 补一张；共演资料以缓存为准，即使没有头像也不回源
    if (performer.detailCached !== true && performer.image === "") {
      const applyAvatar = (map: Record<string, PerformerSideInfo>): void => {
        const url = map[performer.id]?.image ?? "";
        if (url === "" || !pic.isConnected) return;
        if (avatarUrls.length === 0 && currentAvatarUrl !== url) paintAvatar(url);
      };
      void performerSideInfoFor([performer.id], applyAvatar).then(applyAvatar);
    }

    // 动作行：加入库 / 关注 / 源站 / 忽略（原版首钮是「＋ 加入库」）
    const acts = el("div", "ssd-dp-pfactions");
    const addBtn = el("button", "ssd-dp-btn primary");
    addBtn.type = "button";
    addBtn.textContent = tc("＋ 加入库", "Add to library");
    const markAdded = (): void => {
      addBtn.disabled = true;
      addBtn.textContent = tc("在库中", "In Library");
      addBtn.classList.remove("primary");
      addBtn.classList.add("ok");
    };
    addBtn.addEventListener("click", () => {
      if (addBtn.disabled || endpoint === "") return;
      openPerformerImport({
        endpoint,
        stashId: performer.id,
        name: performer.name,
        image: avatarUrls[avatarIdx] ?? performer.image,
        ...(avatarUrls.length > 0
          ? { imageIndex: Math.max(0, avatarIdx), imageCount: avatarUrls.length }
          : {}),
        loadDetail,
        onDone: (_id, mode) => {
          markAdded();
          state.latest = null;
          state.studios = null;
          invalidatePerformerLibrary();
          if (mode === "link") {
            showToast({ text: tc("已关联到本地已有档案", "Linked to the existing record") });
          }
          void ensureDatasets();
          render();
        },
      });
    });
    acts.appendChild(addBtn);
    void data
      .libraryPerformers(state.host)
      .then((lib) => {
        if (lib.ids.has(performer.id) && addBtn.isConnected && !addBtn.disabled) markAdded();
      })
      .catch(() => {});

    // 外部演员弹窗不提供「关注」（原版只有本地演员钻取页能关注）
    const boxBtn = el("a", "ssd-dp-btn");
    boxBtn.href = boxPerformerUrl(endpoint, performer.id);
    boxBtn.target = "_blank";
    boxBtn.rel = "noopener noreferrer";
    boxBtn.title = tc("在 stash-box 打开", "Open on stash-box");
    boxBtn.innerHTML =
      '<span class="ssd-dp-btxt"></span>' +
      '<span class="ssd-dp-bico ssd-dp-bico-trail">' +
      ICONS.external +
      "</span>";
    const boxText = boxBtn.querySelector(".ssd-dp-btxt");
    if (boxText !== null) boxText.textContent = boxBrandName(endpoint);
    acts.appendChild(boxBtn);
    acts.appendChild(
      performerIgnoreButton(
        {
          id: performer.id,
          name: performer.name,
          aliases: [],
          ...(performer.image === "" ? {} : { image: performer.image }),
          gender: performer.gender,
        },
        close,
      ),
    );
    body.appendChild(acts);

    // 相关场景：共演直接用镜像里的；热门榜按 id 问源站
    const scenes = el("div", "ssd-dp-modal-scenes");
    scenes.appendChild(el("h4", "ssd-dp-pfsect", tc("相关场景", "Related scenes")));
    const holder = el("div");
    scenes.appendChild(holder);
    body.appendChild(scenes);
    modal.appendChild(body);

    const fillScenes = (list: readonly SceneItem[]): void => {
      if (list.length === 0) {
        holder.replaceChildren(stateBox(tc("没有相关场景", "No related scenes")));
        return;
      }
      const ctx = viewContext();
      holder.replaceChildren(cardGrid(filterScenes(list, ctx), ctx));
    };
    if (items !== null) {
      fillScenes(items);
    } else {
      holder.appendChild(loadingBox(tc("加载中…", "Loading…")));
      void data
        .performerScenes(state.host, performer.id, {
          ...genderOptions(),
          windowDays: state.lookbackDays,
        })
        .then((list) => {
          if (!holder.isConnected) return;
          fillStatLine(statLine, statText(list));
          // 榜单弹窗只铺前一屏相关场景（原版实测最多 6 张）
          fillScenes(list.slice(0, 6));
        })
        .catch((error: unknown) => {
          if (!holder.isConnected) return;
          holder.replaceChildren(
            errorBox(error instanceof AppError ? error.message : describeError(error), () =>
              openPerformerModal(performer, null),
            ),
          );
        });
    }

    overlay.appendChild(modal);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close();
    });
    window.addEventListener("keydown", onKey);
    document.body.appendChild(overlay);
    releaseHistory = bindBackClose(close);
    performerModalClose = close;
  }

  /** 演员钻取：pfhead（头像 108×162 / 国旗 / 名称 / 别名 / 性别·年龄·生日 / 统计）
   *  + 动作行（关注 / 发现 Tab / 源站 / 忽略 + 顶部分页）+ 网格 */
  function renderPerformerDrill(drill: Extract<Drill, { kind: "performer" }>): HTMLElement {
    // 缓存命中时必须在构建头部前回填本地档案，否则二次打开会丢失别名/国旗/性别生日等详情
    ensureDrillLocal(drill);
    const wrap = el("div", "ssd-drill ssd-dp-performer-drill");
    const head = el("div", "ssd-dp-pfhead has-back");

    const fav = el("div", "ssd-dp-pfav");
    const pic = el("div", "ssd-dp-pfpic");
    const flag = el("span", "ssd-dp-pfflag");
    flag.style.display = "none";
    // 源站头像可能还没补到（卡片刚滚进来就点）；有本地档案时退回本地头像
    const localImage =
      drill.local !== undefined && drill.local !== null
        ? appUrl("/performer/" + drill.local.localId + "/image")
        : "";
    const image = drill.image !== "" ? drill.image : localImage;
    if (image !== "") {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.decoding = "async";
      img.alt = drill.name;
      img.src = image;
      img.addEventListener("error", () => {
        img.remove();
        pic.textContent = (drill.name || "?").slice(0, 1);
      });
      pic.appendChild(img);
    } else {
      pic.textContent = (drill.name || "?").slice(0, 1);
    }
    pic.appendChild(flag);
    fav.appendChild(pic);

    const info = el("div", "ssd-dp-pfinfo");
    const name = el("div", "ssd-dp-pfname");
    name.textContent = drill.name;
    const aliasLine = el("div", "ssd-dp-pfmeta ssd-dp-pfalias");
    const genderLine = el("div", "ssd-dp-pfmeta ssd-dp-pfgender");
    const statLine = el("div", "ssd-dp-pfmeta ssd-dp-pfstat");
    fillStatLine(statLine, drillStatText(drill));
    if (drill.local !== undefined && drill.local !== null) {
      fillAliasLine(aliasLine, drill.local.aliases);
      fillFlag(flag, drill.local.country);
    }
    fillGenderLine(genderLine, drill.local?.gender || drill.gender, drill.local?.birthdate ?? "");
    info.append(name, aliasLine, genderLine, statLine);

    head.append(fav, info, drillBackButton());
    wrap.appendChild(head);

    // 动作行：关注 / 发现 Tab（库内已关联才给）/ 源站 / 忽略
    const acts = el("div", "ssd-dp-pfactions");
    const endpoint = canonicalEndpointFor(state.host);
    const followed = state.follow?.store.performers[drill.id] !== undefined;
    const heartBtn = el("button", "ssd-dp-btn" + (followed ? " loved" : ""), heartLabel(followed));
    heartBtn.type = "button";
    heartBtn.title = followed
      ? tc("取消关注这位演员", "Unfollow this performer")
      : tc("关注这位演员", "Follow this performer");
    heartBtn.addEventListener("click", () => {
      if (heartBtn.disabled || endpoint === "") return;
      heartBtn.disabled = true;
      void setFollowFor({
        stashId: drill.id,
        endpoint,
        name: drill.name,
        image: drill.image === "" ? null : drill.image,
        localId: drill.local?.localId ?? null,
      }).then(() => {
        if (heartBtn.isConnected) heartBtn.disabled = false;
      });
    });
    acts.appendChild(heartBtn);

    if (drill.local !== undefined && drill.local !== null) {
      const localId = drill.local.localId;
      const tabBtn = el("button", "ssd-dp-btn", tc("发现 Tab", "Discover tab"));
      tabBtn.type = "button";
      tabBtn.title = tc("去该演员页的「发现」标签", "Open this performer's Discover tab");
      tabBtn.addEventListener("click", () => {
        try {
          window.sessionStorage.setItem(OPEN_TAB_KEY, localId);
        } catch {
          // 隐私模式写不进：只跳详情页，不会自动切 tab
        }
        window.location.assign(appUrl("/performers/" + localId));
      });
      acts.appendChild(tabBtn);
    }

    const boxBtn = el("a", "ssd-dp-btn");
    boxBtn.href = boxPerformerUrl(endpoint, drill.id);
    boxBtn.target = "_blank";
    boxBtn.rel = "noopener noreferrer";
    boxBtn.title = tc("在 stash-box 打开", "Open on stash-box");
    boxBtn.innerHTML =
      '<span class="ssd-dp-btxt"></span>' +
      '<span class="ssd-dp-bico ssd-dp-bico-trail">' +
      ICONS.external +
      "</span>";
    const boxText = boxBtn.querySelector(".ssd-dp-btxt");
    if (boxText !== null) boxText.textContent = boxBrandName(endpoint);
    acts.appendChild(boxBtn);
    acts.appendChild(drillIgnoreButton(drill));
    wrap.appendChild(acts);

    // 已在发现页忽略：给占位 + 恢复，不然下面是空列表，看着像坏了
    if (isPerformerIgnored(endpoint, drill.id)) {
      const box = stateBox(tc("这位演员已在发现页被忽略", "This performer is ignored on Discover"));
      const restore = el("button", "ssd-dp-btn primary", tc("恢复显示", "Restore"));
      restore.type = "button";
      restore.addEventListener("click", () => {
        restore.disabled = true;
        unignore("performers", ignoreKey(endpoint, drill.id));
        void flushIgnore();
        restore.disabled = false;
        renderContent();
      });
      box.appendChild(restore);
      wrap.appendChild(box);
      return wrap;
    }

    if (drill.items === null) {
      wrap.appendChild(
        drill.error === null
          ? loadingBox()
          : errorBox(drill.error, () => void loadPerformerScenes(drill)),
      );
      return wrap;
    }

    const ctx = viewContext();
    const titleLocalId = drillTitleLocalId(drill);
    if (titleLocalId !== "") {
      ensureDrillTitleRows(drill, titleLocalId);
      if (drill.titleRows === null) {
        wrap.appendChild(loadingBox());
        return wrap;
      }
    }
    const decorated = decorateTitleMatches(drill.items, drill.titleRows ?? []);
    const inLibCount = titleMatchedCount(decorated, ctx);
    const showInLib = drill.showInLib === true;
    // 原版钻取页按当前排序对全量排（未传 unreadMode，未读场景 = 全部未读两档）
    const pageData = scenePage(decorated, ctx, {
      showInLib,
      sort: (list) =>
        sortItems(
          list,
          ctx.sort,
          {
            mode: "all",
            isUnread: (item) => !ctx.isReadScene(item),
          },
          { today: ctx.today },
        ),
    });
    const { pageItems, page, pages, total, searchCapped } = pageData;

    if (pages > 1) {
      const row = el("div", "ssd-dp-headrow-pager");
      row.appendChild(buildPager({ page, pages, total, onGo: (next) => ctx.onPage(next) }));
      acts.appendChild(row);
    }
    const inLibRow = inLibraryRow(inLibCount, showInLib, () => {
      drill.showInLib = !showInLib;
      state.pageByView[state.view] = 1;
      renderContent();
    });
    if (inLibRow !== null) {
      const metaRow = el("div", "ssd-window-row");
      metaRow.appendChild(inLibRow);
      wrap.appendChild(metaRow);
    }

    wrap.appendChild(
      pageItems.length === 0
        ? stateBox(tc("没有匹配的场景", "No matching scenes"))
        : ctx.mode === "list"
          ? sceneRows(pageItems, ctx, false, { unread: true })
          : cardGrid(pageItems, ctx, { unread: true }),
    );
    if (searchCapped > 0) {
      const hint = el("div", "ssd-dp-genderhint");
      hint.textContent = tc(
        "命中 " + searchCapped + " 部，此处只列前 " + SEARCH_LIMIT + " 部，请细化关键词",
        searchCapped + " matches — showing the first " + SEARCH_LIMIT + "; narrow the keyword",
      );
      wrap.appendChild(hint);
    }
    if (pages > 1) {
      wrap.appendChild(
        buildPager({ page, pages, count: false, dock: true, onGo: (next) => ctx.onPage(next) }),
      );
    }
    return wrap;
  }

  /** 工作室钻取：原版是 pfhead 卡（封面 136 + 名称 + 状态行）+ 操作行（主页 + 计数分页）+ 网格 + 分页 */
  function renderStudioDrill(drill: Extract<Drill, { kind: "studio" }>): HTMLElement {
    const wrap = el("div", "ssd-drill ssd-dp-studio-drill");
    const head = el("div", "ssd-dp-pfhead has-back");

    const pic = el("div", "ssd-dp-studiopic");
    // 分组 id 是源站 studio UUID；只有本地收藏工作室才有数字 id、站内主页与封面
    const localId = /^\d+$/.test(drill.localId)
      ? drill.localId
      : /^\d+$/.test(drill.id)
        ? drill.id
        : "";
    const local = localId !== "";
    const image =
      typeof drill.image === "string" && drill.image !== ""
        ? drill.image
        : local
          ? appUrl("/studio/" + localId + "/image")
          : "";
    const fallback = (): void => {
      pic.style.removeProperty("--ssd-studio-bg");
      pic.textContent = (drill.name || "?").slice(0, 1);
    };
    if (image !== "") {
      // 铺底走 CSS 变量：模糊层是伪元素，容器本身不能自带 background-image，
      // 否则图片 contain 区域之外会露出一份未模糊的原图
      pic.style.setProperty("--ssd-studio-bg", 'url("' + String(image).replace(/"/g, "%22") + '")');
      const img = document.createElement("img");
      img.className = "ssd-dp-pfavatar ssd-dp-pfavatar--studio";
      img.loading = "lazy";
      img.decoding = "async";
      img.alt = drill.name;
      img.src = image;
      img.addEventListener("error", () => {
        img.remove();
        fallback();
      });
      pic.appendChild(img);
    } else {
      fallback();
    }

    const info = el("div", "ssd-dp-pfinfo");
    const name = el("div", "ssd-dp-pfname");
    name.textContent = drill.name;
    const meta = el("div", "ssd-dp-pfmeta ssd-dp-pfstat");
    // 工作室头部：`39 部新作品 · 36 部预告 · 最新 YYYY-MM-DD`。
    // 列表照常给全量，「预告计入统计」开着时不再单列预告段（预告当已发布算）。
    const today = todayIso();
    const published = state.previewCounted
      ? drill.items
      : drill.items.filter((item) => !sceneIsPreview(item, today));
    const previews = drill.items.length - published.length;
    const statParts = [tc(published.length + " 部新作品", published.length + " new")];
    if (previews > 0) statParts.push(tc(previews + " 部预告", previews + " preview"));
    const newest = published.reduce(
      (acc, item) => (item.releaseDate > acc ? item.releaseDate : acc),
      "",
    );
    if (newest !== "") statParts.push(tc("最新 " + newest, "newest " + newest));
    fillStatLine(meta, statParts.join(" · "));
    info.append(name, meta);

    const back = el("button", "ssd-dp-extbtn");
    back.type = "button";
    back.title = tc("返回工作室列表", "Back to studios");
    back.setAttribute("aria-label", back.title);
    back.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>';
    back.addEventListener("click", () => leaveDrill());
    head.append(pic, info, back);
    wrap.appendChild(head);

    const ctx = viewContext();
    if (localId !== "") {
      ensureDrillTitleRows(drill, localId);
      if (drill.titleRows === null) {
        wrap.appendChild(loadingBox());
        return wrap;
      }
    }
    const decorated = decorateTitleMatches(drill.items, drill.titleRows ?? []);
    const inLibCount = titleMatchedCount(decorated, ctx);
    const showInLib = drill.showInLib === true;
    // 原版钻取页按当前排序对全量排（未传 unreadMode，未读场景 = 全部未读两档）
    const pageData = scenePage(decorated, ctx, {
      showInLib,
      sort: (list) =>
        sortItems(
          list,
          ctx.sort,
          {
            mode: "all",
            isUnread: (item) => !ctx.isReadScene(item),
          },
          { today: ctx.today },
        ),
    });
    const { pageItems, page, pages, total, searchCapped } = pageData;

    const acts = el("div", "ssd-dp-pfactions");
    if (local) {
      const home = el("a", "ssd-dp-btn");
      home.href = appUrl("/studios/" + localId);
      home.target = "_blank";
      home.rel = "noreferrer noopener";
      home.textContent = tc("工作室主页", "Studio page");
      acts.appendChild(home);
    }
    const endpoint = currentEndpoint();
    if (endpoint !== "") {
      const boxBtn = el("a", "ssd-dp-btn");
      boxBtn.href = boxStudioUrl(endpoint, drill.id);
      boxBtn.target = "_blank";
      boxBtn.rel = "noopener noreferrer";
      boxBtn.title = tc("在 stash-box 打开", "Open on stash-box");
      boxBtn.innerHTML =
        '<span class="ssd-dp-btxt"></span>' +
        '<span class="ssd-dp-bico ssd-dp-bico-trail">' +
        ICONS.external +
        "</span>";
      const boxText = boxBtn.querySelector(".ssd-dp-btxt");
      if (boxText !== null) boxText.textContent = boxBrandName(endpoint);
      acts.appendChild(boxBtn);
    }
    if (pages > 1) {
      const row = el("div", "ssd-dp-headrow-pager");
      row.appendChild(buildPager({ page, pages, total, onGo: ctx.onPage }));
      acts.appendChild(row);
    }
    wrap.appendChild(acts);
    const inLibRow = inLibraryRow(inLibCount, showInLib, () => {
      drill.showInLib = !showInLib;
      state.pageByView[state.view] = 1;
      renderContent();
    });
    if (inLibRow !== null) {
      const metaRow = el("div", "ssd-window-row");
      metaRow.appendChild(inLibRow);
      wrap.appendChild(metaRow);
    }

    wrap.appendChild(
      pageItems.length === 0
        ? stateBox(tc("没有匹配的场景", "No matching scenes"))
        : ctx.mode === "list"
          ? sceneRows(pageItems, ctx, false, { unread: true })
          : cardGrid(pageItems, ctx, { unread: true }),
    );
    if (searchCapped > 0) {
      const hint = el("div", "ssd-dp-genderhint");
      hint.textContent = tc(
        "命中 " + searchCapped + " 部，此处只列前 " + SEARCH_LIMIT + " 部，请细化关键词",
        searchCapped + " matches — showing the first " + SEARCH_LIMIT + "; narrow the keyword",
      );
      wrap.appendChild(hint);
    }
    if (pages > 1) {
      wrap.appendChild(buildPager({ page, pages, count: false, dock: true, onGo: ctx.onPage }));
    }
    return wrap;
  }

  function currentView(): ViewDef {
    return VIEWS.find((view) => view.id === state.view) ?? (VIEWS[0] as ViewDef);
  }

  /** 本页渲染出来的场景条目（卡片 / 列表行都挂了 __ssdItem，原版 pageSelItems 同口径） */
  function pageSelectItems(): SceneItem[] {
    const out: SceneItem[] = [];
    for (const node of document.querySelectorAll<ItemNode>(
      ".ssd-dp-content .scene-card, .ssd-dp-content .ssd-dp-row",
    )) {
      if (node.__ssdItem !== undefined) out.push(node.__ssdItem);
    }
    return out;
  }

  /** 多选计数用：本页可选项键集（场景回读条目，演员按卡上的 data-perf-id） */
  function pageSelectKeys(): Set<string> {
    const keys = new Set<string>(pageSelectItems().map((item) => sceneKey(item)));
    if (state.view === "backfill") {
      for (const node of document.querySelectorAll<HTMLElement>(".ssd-dp-page [data-bf-key]")) {
        const key = node.dataset.bfKey ?? "";
        if (key !== "") keys.add(key);
      }
    }
    if (state.view === "performers" || state.view === "overview") {
      const endpoint = currentEndpoint();
      // 与「全选本页」共用同一个回读函数，保证键集完全一致（否则全选按钮永远算不出 allOn）
      for (const item of pagePerformerItems()) {
        if (item.id !== "") keys.add(performerKey(endpoint, item.id));
      }
    }
    return keys;
  }

  /** 补档页全选范围：只取第一个未折叠且非空的组（原版 SB 口径） */
  function backfillGroupSelectKeys(): string[] {
    const groups = document.querySelectorAll<HTMLElement>(".ssd-dp-page .ssd-bf .sb-group");
    for (const group of groups) {
      const list = group.querySelector<HTMLElement>(":scope > .sb-cards, :scope > .sb-rows");
      if (list === null) continue;
      const keys = [...list.querySelectorAll<HTMLElement>("[data-bf-key]")]
        .map((node) => node.dataset.bfKey ?? "")
        .filter((key) => key !== "");
      if (keys.length > 0) return keys;
    }
    return [];
  }

  /** 原版同款计数：已选 N · 本页 M 项 / 其中 X 项不在列表里 / 场景 X · 演员 Y */
  function renderSelCount(): void {
    // 入库进行中：计数位显示进度
    if (importBusy) {
      const prog = el("b", "ssd-dp-selprog");
      prog.textContent = importProg;
      selCount.replaceChildren(prog);
      toolbar.refit();
      return;
    }
    const count = picker.size();
    const pageKeys = pageSelectKeys();
    let onList = 0;
    for (const key of picker.keys()) if (pageKeys.has(key)) onList += 1;
    // 全选按钮兼状态显示：本页都选上后提示语变「取消全选」（原版同款）；
    // 补档页只全选第一个未折叠且非空的组。
    const isBfView = state.view === "backfill";
    const bfPageScope = isBfView && backfillSelectAllScope() === "page";
    const groupKeys = isBfView ? (backfillSelectAllKeys() ?? backfillGroupSelectKeys()) : null;
    const selectableKeys = groupKeys === null ? pageKeys : new Set(groupKeys);
    const allOn = selectableKeys.size > 0 && [...selectableKeys].every((key) => picker.has(key));
    selAll.disabled = isBfView && selectableKeys.size === 0;
    const selectAllLabel = allOn
      ? tc("取消全选", "Deselect all")
      : isBfView
        ? bfPageScope
          ? tc("全选本页", "Select this page")
          : tc("全选本组", "Select this group")
        : tc("全选本页", "Select this page");
    selAll.title = selectAllLabel;
    selAll.setAttribute("aria-label", selectAllLabel);
    selAll.innerHTML = allOn ? ICONS.boxOn : ICONS.box;
    selAll.classList.toggle("on", allOn);
    const offList = Math.max(0, count - onList);
    const sceneN = selectedScenes.size;
    const perfN = selectedPerfs.size;
    const label = el("span", "ssd-dp-selcount-lb");
    label.textContent = tc("已选", "Selected");
    const strong = el("b");
    strong.textContent = String(count);
    const mix = el("i");
    mix.textContent =
      sceneN > 0 && perfN > 0
        ? "· " +
          tc("场景 " + sceneN + " · 演员 " + perfN, sceneN + " scenes · " + perfN + " performers")
        : offList > 0
          ? "· " + tc("其中 " + offList + " 项不在列表里", offList + " not in this list")
          : "· " + tc("本页 " + pageKeys.size + " 项", pageKeys.size + " on page");
    selCount.replaceChildren(...(isZh() ? [label, strong, mix] : [strong, label, mix]));
    toolbar.refit();
  }

  /** 原版 discover.js selProfile()：不同 tab 给不同的多选动作；总览按实际选中类型细分 */
  function selectionProfile(): {
    follow: boolean;
    read: boolean;
    importKind: "scene" | "performer" | null;
  } {
    if (state.drill !== null) return { follow: false, read: true, importKind: "scene" };
    switch (state.view) {
      case "overview": {
        const sceneN = selectedScenes.size;
        const perfs = [...selectedPerfs.values()];
        // 总览「有新发布的演员」是本地演员（无 rank），「发现演员」来自热门榜（带 rank）
        const external = perfs.filter((performer) => performer.rank !== undefined).length;
        const local = perfs.length - external;
        if (sceneN === 0 && perfs.length === 0) {
          return { follow: false, read: false, importKind: "scene" };
        }
        if (sceneN > 0 && perfs.length === 0) {
          return { follow: false, read: false, importKind: "scene" };
        }
        if (sceneN === 0 && local > 0 && external === 0) {
          return { follow: true, read: false, importKind: null };
        }
        if (sceneN === 0 && external > 0 && local === 0) {
          return { follow: false, read: false, importKind: "performer" };
        }
        return { follow: false, read: false, importKind: null };
      }
      case "follow":
        return { follow: false, read: true, importKind: "scene" };
      case "latest":
        return {
          follow: false,
          read: state.latestTab === "preview" ? state.previewCounted : true,
          importKind: "scene",
        };
      case "trending":
        return { follow: false, read: false, importKind: "scene" };
      case "performers":
        return state.perfSrc === "local"
          ? { follow: true, read: false, importKind: null }
          : { follow: false, read: false, importKind: "performer" };
      case "studios":
        return { follow: false, read: true, importKind: "scene" };
      default:
        return { follow: false, read: false, importKind: null };
    }
  }

  function renderChrome(): void {
    for (const [id, button] of tabButtons) {
      const active = id === state.view;
      button.classList.toggle("on", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    const followTab = tabButtons.get("follow");
    if (followTab !== undefined) {
      const dot = followTab.querySelector(".ssd-dp-tab-dot");
      const showDot = state.notifyOn && state.followTotal > 0;
      dot?.classList.toggle("on", showDot);
      followTab.title = showDot
        ? tc(
            state.followTotal + " 部关注中的未读新作",
            state.followTotal + " unread from followed performers",
          )
        : "";
    }
    const selecting = picker.isOn();
    selbar.hidden = !selecting;
    host.classList.toggle("is-selecting", selecting);
    host.classList.toggle("is-wide", state.wideLayout);
    toolbar.el.hidden = state.view === "ignored" || state.view === "settings";
    if (backfillEnabled) window.requestAnimationFrame(fitBackfillCapsule);
    if (!selecting) {
      if (selectedPerfs.size > 0) selectedPerfs.clear();
      if (selectedScenes.size > 0) selectedScenes.clear();
    }
    if (selecting) {
      selExit.title = tc("退出多选（Esc）", "Exit selection (Esc)");
      selExit.setAttribute("aria-label", selExit.title);
      selFollow.textContent = tc("关注", "Follow");
      selRead.textContent = tc("已读", "Read");
      const sceneSubscribe =
        (state.drill !== null || state.view !== "performers") && discoverPageEnabled();
      const profile = selectionProfile();
      selImport.textContent =
        profile.importKind === "performer"
          ? tc("入库", "Add")
          : sceneSubscribe
            ? tc("订阅", "Subscribe")
            : tc("入库", "Add");
      selIgnore.textContent = tc("忽略", "Ignore");
      const sceneCount = selectedScenes.size;
      const perfCount = selectedPerfs.size;
      const bfView = state.view === "backfill";
      const hideFollow = bfView || !profile.follow;
      const hideRead = bfView || !profile.read;
      const hideImport = bfView || profile.importKind === null;
      selFollow.hidden = hideFollow;
      selFollow.setAttribute("aria-hidden", hideFollow ? "true" : "false");
      selImport.hidden = hideImport;
      selImport.setAttribute("aria-hidden", hideImport ? "true" : "false");
      selRead.hidden = hideRead;
      selRead.setAttribute("aria-hidden", hideRead ? "true" : "false");
      selIgnore.hidden = bfView || (sceneCount + perfCount === 0 && state.view !== "overview");
      selFollow.disabled =
        importBusy || (profile.importKind === null ? perfCount === 0 : sceneCount === 0);
      selImport.disabled =
        importBusy || (profile.importKind === "performer" ? perfCount === 0 : sceneCount === 0);
      selRead.disabled = importBusy || sceneCount === 0;
      selIgnore.disabled = importBusy || sceneCount + perfCount === 0;
      selFollow.title = tc("关注选中的演员", "Follow the selected performers");
      selRead.title = tc("标记选中的场景为已读", "Mark the selected scenes as read");
      selImport.title =
        profile.importKind === "performer"
          ? tc("把选中的演员加入库", "Add the selected performers to the library")
          : sceneSubscribe
            ? tc("把选中的场景加入补档订阅", "Subscribe the selected scenes to Backfill")
            : tc("把选中的场景加入库", "Add the selected scenes to the library");
      selIgnore.title = tc("忽略选中的场景 / 演员", "Ignore the selected scenes / performers");
      selBfWrap.hidden = !bfView;
      if (bfView) {
        selBfWrap.replaceChildren();
        for (const spec of backfillSelectionActions(picker.keys())) {
          const b = el(
            "button",
            "ssd-dp-selact" + (spec.variant === "ghost" ? "" : " " + spec.variant),
          );
          b.type = "button";
          b.disabled = spec.disabled === true;
          if (spec.icon !== undefined) {
            const icon = el("span", "ssd-dp-selact-ico");
            icon.innerHTML = spec.icon;
            b.appendChild(icon);
          }
          b.appendChild(document.createTextNode(spec.label));
          b.title = spec.label;
          b.addEventListener("click", () => {
            if (b.disabled) return;
            b.disabled = true;
            void spec.run().then((done) => {
              if (done) picker.setOn(false);
              else b.disabled = false;
            });
          });
          selBfWrap.appendChild(b);
        }
      } else {
        selBfWrap.replaceChildren();
      }
    } else {
      selFollow.hidden = true;
      selFollow.setAttribute("aria-hidden", "true");
      selRead.hidden = true;
      selRead.setAttribute("aria-hidden", "true");
      selImport.hidden = true;
      selImport.setAttribute("aria-hidden", "true");
      selIgnore.hidden = true;
      selBfWrap.hidden = true;
      selBfWrap.replaceChildren();
    }
    scheduleNoteExpiry();
  }

  /** 多选原地同步：内容区卡片/行只切选中相关 class，不重建 DOM（保留滚动位置与节点状态） */
  function syncSelectionUI(): void {
    const nextOn = picker.isOn();
    const modeChanged = nextOn !== pickerWasOn;
    pickerWasOn = nextOn;

    renderChrome();
    if (modeChanged) renderHeaderAndToolbar();
    syncContentSelection();
    if (state.view === "backfill" && state.drill === null) {
      syncBackfillSelection(nextOn, new Set(picker.keys()));
    }
    if (nextOn) renderSelCount();
  }

  function syncContentSelection(): void {
    const on = picker.isOn();
    content.querySelectorAll<HTMLElement>(".ssd-scene-card, .ssd-dp-row").forEach((node) => {
      const key = node.dataset.key ?? "";
      if (key === "") return;
      const selected = on && picker.has(key);
      node.classList.toggle("is-selecting", on);
      node.classList.toggle("is-selected", selected);
      const check = node.querySelector<HTMLElement>(".ssd-scene-card-check");
      if (check !== null) check.setAttribute("aria-checked", selected ? "true" : "false");
    });
    const endpoint = currentEndpoint();
    content
      .querySelectorAll<HTMLElement>(".ssd-dp-mini[data-perf-id], .ssd-perf-row[data-perf-id]")
      .forEach((node) => {
        const key = performerKey(endpoint, node.dataset.perfId ?? "");
        const selected = on && picker.has(key);
        node.classList.toggle("is-selecting", on);
        node.classList.toggle("is-selected", selected);
        const check = node.querySelector<HTMLElement>(".ssd-scene-card-check, .ssd-mini-check");
        if (check !== null) check.setAttribute("aria-checked", selected ? "true" : "false");
      });
  }

  function render(): void {
    renderChrome();
    renderHeaderAndToolbar();
    renderContent();
    pickerWasOn = picker.isOn();
    // 计数依赖本页实际渲染出的卡（本页 N 项），必须在 renderContent 之后算
    if (picker.isOn()) renderSelCount();
    // 总览的行数裁剪在下一帧才真正移除多余卡片；裁剪后再算一次本页键集，
    // 否则全选后会把尚未移除的卡片算进「本页 N 项」，全选按钮永远算不出 allOn。
    if (picker.isOn() && state.view === "overview" && state.drill === null) {
      requestAnimationFrame(() => {
        if (picker.isOn() && state.view === "overview" && state.drill === null) renderSelCount();
      });
    }
  }

  // ── 刷新（镜像 + 当前视图的源站数据集）──────────────────────────────────
  function failNote(kind: string, message: string, error: unknown): RefreshNote {
    if (error instanceof AppError && error.kind === "rate-limit") {
      return { text: rateLimitMessage(error), tip: message, fail: true };
    }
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
    // 源站侧失败：拒绝（blocked）/ 接口报错（graphql）/ 坏响应（parse）/ 兜底 source
    if (kind === "source" || kind === "blocked" || kind === "graphql" || kind === "parse") {
      return {
        text: tc("源站取数失败", "Source error"),
        tip: message,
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
      renderHeaderAndToolbar();
    });
  }

  async function doRefresh(
    options: {
      silent?: boolean;
      track?: boolean;
      round?: NetworkRoundToken;
      holdRound?: boolean;
    } = {},
  ): Promise<void> {
    const abandonExternalRound = (): void => {
      if (options.round !== undefined) cancelNetworkRound(options.round);
    };
    if (data === null || state.refreshing) {
      abandonExternalRound();
      return;
    }
    const myEpoch = dataEpoch;
    host.classList.remove("is-refresh-fail");
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      abandonExternalRound();
      state.note = {
        text: tc(
          "已离线：暂不刷新，继续显示本机镜像",
          "Offline: refresh skipped, showing the local mirror",
        ),
        until: Date.now() + 4_000,
      };
      showToast({
        text: tc(
          "已离线：暂不刷新，继续显示本机镜像",
          "Offline: refresh skipped, showing the local mirror",
        ),
      });
      renderAfterDataChange();
      return;
    }

    if (options.silent !== true) clearAllCoverFailures();
    state.refreshing = true;
    state.refreshDone = 0;
    state.refreshTotal = 1;
    state.note = null;
    const round =
      options.round ??
      beginNetworkRound({
        background: options.silent === true,
        track: options.track !== false,
      });
    let mirrorStartedAt = performance.now();
    armRefreshWatch();
    renderHeaderAndToolbar();

    try {
      mirrorStartedAt = performance.now();
      const outcome = await data.mirror.refresh(state.host, {
        windowDays: state.lookbackDays,
      });
      const mirrorMs = Math.max(0, performance.now() - mirrorStartedAt);
      if (myEpoch !== dataEpoch) {
        // 刷新期间换了源：这一轮结果属于旧源，丢弃；刷新态收尾后重绘
        cancelNetworkRound(round);
        state.refreshing = false;
        watchdog.disarm("refresh");
        renderHeaderAndToolbar();
        return;
      }
      state.refreshing = false;
      watchdog.disarm("refresh");
      state.stale = false;
      state.latest = {
        items: outcome.items,
        sourceName: outcome.sourceName,
        generatedAt: outcome.generatedAt,
        host: outcome.host,
      };
      state.noLinkedPerformers = outcome.noLinkedPerformers === true;
      state.host = state.host ?? outcome.host;
      if (outcome.generatedAt > 0) state.displayAt = Math.max(state.displayAt, outcome.generatedAt);
      rebuildFollow(true);
      // 场景缓存换了一代：外部演员侧信息跟着作废（原版 coAvatarInvalidate）
      void invalidatePerformerSideCache(endpointFor(state.host).trim().toLowerCase());
      // 手动刷新与静默后台更新都走后端 sync_fetch：计时已在服务端重置，角标用共享快照校正
      applyBackendBadge(outcome.badge);
      state.note =
        outcome.noLinkedPerformers === true
          ? {
              text: tc("没有关联演员", "No linked performers"),
              tip: tc(
                "当前源没有已关联的演员：先在演员库给演员添加这个源的 stash-box 关联，再刷新",
                "No linked performers on this source: link performers to this source in your library, then refresh",
              ),
              until: Date.now() + REFRESH_NOTE_MS,
            }
          : {
              text: outcome.added > 0 ? "+" + outcome.added : tc("无新增", "no new"),
              until: Date.now() + REFRESH_NOTE_MS,
            };
      host.classList.remove("is-refresh-fail");
      // 手动刷新与超 12 小时静默后台更新成功后都重读本地已拥有场景
      await loadOwned(false);
      if (options.silent !== true) {
        // 手动刷新：清掉演员钻取页短缓存并重读库内演员锚点
        invalidatePerformerLibrary();
        // 手动刷新：强制绕过缓存重取当前视图的源站数据集（保留旧卡直到新数据到达）
        for (const key of loadKeys()) {
          if (key === "latest") continue;
          void loadDataset(key, true, round);
        }
      }
      maybeFillNewPerformers();
      maybeSyncCostars(options.silent !== true);
      // 任务已同步登记 pending，镜像完成后即可在最后一个模块落定时收尾这一轮
      finishNetworkRoundMirror(round, mirrorMs, true, options.holdRound === true);
    } catch (error) {
      watchdog.disarm("refresh");
      state.refreshing = false;
      if (myEpoch !== dataEpoch) {
        // 旧源的失败不该写进新源的页头
        cancelNetworkRound(round);
        renderAfterDataChange();
        return;
      }
      finishNetworkRoundMirror(
        round,
        Math.max(0, performance.now() - mirrorStartedAt),
        false,
        options.holdRound === true,
      );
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
        state.note = failNote(kind, message, error);
        // 手动刷新失败：保留画面但降暗，页头红字；静默失败只走灰字，不降暗
        if (state.latest !== null) host.classList.add("is-refresh-fail");
      }
    }
    state.refreshDone = 1;
    afterDataset("latest");
    triggerMediaRefreshAction();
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
    const initialGenders = [...state.genders].sort().join(",");
    // 关注名单先拿本机镜像同步垫上，服务端那份随后覆盖；这样首屏演员模块不用等网络
    state.follow = { store: readFollowLocal(), rev: 0 };
    // 先同步读跨刷新缓存（IDB 本机读，几十毫秒），首屏第一次 render 就是缓存内容
    const hydrated = await hydrateBootCache();
    render();
    try {
      const initialLookback = state.lookbackDays;
      // 源列表与设置读取不依赖共享偏好，先并行发起，别排在 syncSharedPrefs 后面
      const sourcesPromise = data.sources().catch(() => []);
      const settingsPromise = readSettings().catch(() => null);
      // 设置与性别偏好跨设备先落地：首屏选哪个源、回看窗口、标签两项与性别都按服务器那份来
      await Promise.all([syncSharedPrefs().catch(() => false), syncGender()]);
      const shared = prefsNow();
      prefs.source = shared.source;
      state.lookbackDays = shared.lookbackDays;
      const previewBefore = state.previewCounted;
      state.previewCounted = shared.previewCounted;
      if (state.previewCounted !== previewBefore) {
        if (state.view === "follow")
          state.sortByView.follow = followSortDefault(state.previewCounted);
        if (state.view === "studios") {
          state.sortByView.studios = sceneSortDefault(
            "studios",
            sharedSortNow(),
            state.previewCounted,
          );
        }
      }
      state.tagButton = shared.tagButton;
      state.askTags = shared.askTags;
      state.genders = shared.genders;
      const gendersChanged = [...state.genders].sort().join(",") !== initialGenders;
      state.sources = await sourcesPromise;
      const wanted = prefs.source;
      const picked =
        state.sources.find((source) => source.endpoint === wanted) ?? state.sources[0] ?? null;
      state.host = picked?.host ?? null;
      const settings = await settingsPromise;
      if (settings !== null) state.codeDedupe = settings.codeDedupe;
      else if (hydrated !== null) state.codeDedupe = hydrated.codeDedupe;
      await hydrateCoStarsCache();
      if (state.host !== null) {
        writeBootHint({
          host: state.host,
          endpoint: picked?.endpoint ?? "",
          codeDedupe: state.codeDedupe,
        });
      }
      // 实际源 / 番号去重 / 回看窗口与缓存预填时不一致：丢掉不适用的预填内容
      if (hydrated !== null && state.host !== hydrated.host) {
        state.latest = null;
        state.trending = null;
        state.popular = null;
        state.performers = null;
        state.studios = null;
        resetPerformerLibrary();
        data?.clearPerformerScenes();
        state.errors = {};
        state.degraded = { trending: false, popular: false, performers: false };
        state.displayAt = 0;
        bootHydrated.clear();
        render();
      } else {
        if (hydrated !== null && state.codeDedupe !== hydrated.codeDedupe) {
          state.trending = null;
          state.popular = null;
          bootHydrated.delete("trending");
          bootHydrated.delete("popular");
        }
        if (state.lookbackDays !== initialLookback && bootHydrated.has("studios")) {
          state.studios = null;
          bootHydrated.delete("studios");
        }
      }
      // 服务端性别偏好与本地镜像不同：预填缓存是按旧偏好取的，丢掉重取
      if (gendersChanged) {
        state.latest = null;
        state.trending = null;
        state.popular = null;
        state.performers = null;
        state.studios = null;
        state.errors = {};
        state.degraded = { trending: false, popular: false, performers: false };
        state.displayAt = 0;
        bootHydrated.clear();
        if (hydrated !== null) render();
      }

      // 设置页不取源站：初始化后重载停在这里时，Network 里不应出现源站查询
      if (state.view === "settings") {
        state.notifyOn = !notifyMuted();
        state.pollGenAt = Math.max(state.pollGenAt, readPollState().genAt);
        void bootstrapIgnore().then(() => {
          if (state.view === "ignored") renderContent();
          else renderAfterDataChange();
        });
        state.booting = false;
        watchdog.disarm("boot");
        render();
        restoreScroll();
        void ensureMediaPrefetchWorker();
        return;
      }

      // 关注名单与已读记录先就位：latest 落地后就能立刻算未读 / 红框
      const followPromise = loadFollow().catch(() => ({ store: emptyFollow(), rev: 0 }));
      const [follow] = await Promise.all([followPromise, bootstrapRead(state.lookbackDays)]);
      state.follow = follow;
      state.notifyOn = !notifyMuted();
      state.pollGenAt = Math.max(state.pollGenAt, readPollState().genAt);
      // 库内拥有与忽略名单：异步对齐，不阻塞首屏
      void loadOwned();
      void bootstrapIgnore();
      if (backfillEnabled) void refreshSubscribedKeys(true);
      await loadDataset("latest");
      // 页头「M 位演员」= 本地关联演员数：首屏就把这份锚点备好，别等切 tab
      ensurePerformerLibrary();
      maybeSyncCostars();
      state.booting = false;
      watchdog.disarm("boot");
      // 首屏可能完全命中镜像缓存（不触发刷新与后续取数），这里必须自己重绘一次：
      // 否则页头的「刷新中」状态留在 DOM 上，品牌图标与刷新按钮会一直转圈。
      // 总览各模块已由预填 / loadDataset 局部替换，不再整页重建。
      renderChrome();
      renderHeaderAndToolbar();
      if (state.view !== "overview" || state.drill !== null) renderContent();
      if (picker.isOn()) renderSelCount();
      let autoRound: NetworkRoundToken | null = null;
      if (state.latest === null || state.stale) {
        autoRound = beginNetworkRound({ background: true, autoUpdate: true });
        await doRefresh({ silent: true, round: autoRound, holdRound: true });
      }
      ensureDatasets(autoRound ?? undefined);
      maybeFillNewPerformers();
      restoreScroll();
      void ensureMediaPrefetchWorker();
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
    // 代次自增：上一源在途的取数回来会被 loadDataset 丢弃；
    // 同时清空在途标记，让新源这一轮不必等旧请求跑完。
    dataEpoch += 1;
    resetNetworkStats();
    loadEpoch.clear();
    loadRun.clear();
    inFlight.clear();
    bootHydrated.clear();
    state.loading.clear();
    // 旧源的刷新也属于上一代：收回刷新态，别挡住新源的补拉
    state.refreshing = false;
    watchdog.disarm("refresh");
    state.latest = null;
    state.trending = null;
    state.popular = null;
    state.performers = null;
    state.studios = null;
    resetPerformerLibrary();
    data?.clearPerformerScenes();
    state.errors = {};
    state.degraded = { trending: false, popular: false, performers: false };
    state.displayAt = 0;
    state.drill = null;
    drillReturn = null;
    state.followOpenKey = null;
    state.pageByView[state.view] = 1;
    state.host = nextHost;
    coStarCache = null;
    coStarCacheHost = "";
    coStarPending.clear();
    clearCoStarsRetry();
    coStarRetryDelay = 0;
    coStarFailAt = 0;
    coStarFailSig = "";
    coStarFailed = false;
    await hydrateCoStarsCache();
    const picked = state.sources.find((source) => source.host === nextHost);
    writeBootHint({
      host: nextHost,
      endpoint: picked?.endpoint ?? "",
      codeDedupe: state.codeDedupe,
    });
    renderAfterDataChange();
    if (isSettingsView()) {
      const currentBox = content.querySelector(".ssd-net-box");
      if (currentBox !== null) currentBox.replaceWith(networkStatusBox());
    }
    await loadDataset("latest");
    ensurePerformerLibrary();
    maybeSyncCostars();
    if (state.latest === null) await doRefresh({ silent: true, track: false });
    ensureDatasets();
  }

  // ── 钻取 / 返回原位 ────────────────────────────────────────────────────
  function openDrill(drill: Drill): void {
    if (state.drill === null) {
      drillReturn = {
        view: state.view,
        page: state.pageByView[state.view] ?? 1,
        scrollY: window.scrollY || document.scrollingElement?.scrollTop || 0,
      };
      // 钻取页排序独立：工作室钻取继承工作室 tab 当前排序；演员钻取三种入口统一默认随预告统计切换
      state.sortByView.drill =
        drill.kind === "studio"
          ? effectiveCurrentSort()
          : publishedSortDefault(state.previewCounted);
    }
    state.drill = drill;
    state.pageByView[state.view] = 1;
    // 钻取页始终支持排序（含从关注/演员等页进入），工具栏随之重绘启用
    renderHeaderAndToolbar();
    renderContent();
    scrollTop();
  }

  function leaveDrill(): void {
    const back = drillReturn;
    drillReturn = null;
    state.drill = null;
    delete state.sortByView.drill;
    if (back !== null && back.view === state.view) state.pageByView[state.view] = back.page;
    else state.pageByView[state.view] = 1;
    renderHeaderAndToolbar();
    renderContent();
    if (back !== null && back.view === state.view && back.scrollY > 0) {
      const top = back.scrollY;
      window.requestAnimationFrame(() => window.scrollTo(0, top));
    } else {
      scrollTop();
    }
  }

  /** 卡片演员浮窗 / 详情演员名：本地或源站演员都进发现页演员钻取，返回时恢复原页与位置 */
  function openPerformerFromRef(performer: PerformerRef, localIdHint?: string): void {
    const localId =
      localIdHint ?? performer.localId ?? state.perfLibLocal.get(performer.id.toLowerCase());
    if (performer.id === "") {
      if (localId !== undefined && localId !== "") {
        window.location.href = appUrl("/performer/" + encodeURIComponent(localId));
      }
      return;
    }
    const key = performer.id.toLowerCase();
    const items = visibleLatestItems()
      .filter((item) => item.performers.some((entry) => entry.id.toLowerCase() === key))
      .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
    const drill: Drill = {
      kind: "performer",
      id: performer.id,
      name: performer.name,
      image:
        localId === undefined || localId === ""
          ? ""
          : appUrl("/performer/" + encodeURIComponent(localId) + "/image"),
      gender: performer.gender,
      sceneCount: items.length,
      items: items.length > 0 ? items : null,
      error: null,
      ...(items.length > 0 ? { fresh: true } : {}),
    };
    openDrill(drill);
    if (items.length === 0) void loadPerformerScenes(drill);
  }

  // ── 视图 / URL / 语言 ───────────────────────────────────────────────────
  function setView(view: ViewId): void {
    if (view === "backfill" && !backfillEnabled) view = "overview";
    if (state.view === view) return;
    state.view = view;
    scheduleBackfillCapsulePoll();
    state.drill = null;
    delete state.sortByView.drill;
    drillReturn = null;
    // 多选不跨 tab：切到任何视图都退出多选，新 tab 只显示自己的动作按钮
    if (picker.isOn()) picker.setOn(false);
    if (!(view in state.sortByView)) {
      state.sortByView[view] = initialSceneSortFor(
        view,
        sharedSortNow(),
        state.latestTab,
        state.previewSort,
        state.previewCounted,
      );
    }
    if (!(view in state.pageByView)) state.pageByView[view] = 1;
    if (view !== "settings" && state.latest === null && !state.booting) {
      // 初始化后第一次离开设置页：这时才建镜像 / 取源站数据
      void (async () => {
        if (state.follow === null) {
          state.follow = await loadFollow().catch(() => ({ store: emptyFollow(), rev: 0 }));
        }
        void loadOwned();
        await loadDataset("latest");
        if (state.latest === null) await doRefresh({ silent: true, track: false });
        ensureDatasets();
        render();
      })();
    } else {
      ensureDatasets();
    }
    if (view === "studios") revalidateStudiosView();
    render();
    scrollTop();
  }

  // 在 Stash 里收藏 / 取消收藏后切回工作室页：静默重读收藏列表，指纹没变不发源站请求
  document.addEventListener("visibilitychange", () => {
    if (active && document.visibilityState === "visible" && state.view === "studios") {
      revalidateStudiosView();
    }
  });
  window.addEventListener("pageshow", (event) => {
    if (active && event.persisted && state.view === "studios") revalidateStudiosView();
  });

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

  // 角标轮询刷新了镜像：重读本机镜像（不再发源站查询），未读与页头时间一起更新
  const onPollUpdate = (event: Event): void => {
    if (!active) return;
    const detail = (event as CustomEvent<{ genAt?: number }>).detail;
    const genAt = Number(detail?.genAt ?? 0);
    if (!Number.isFinite(genAt) || genAt <= state.pollGenAt) return;
    state.pollGenAt = genAt;
    // 关注轮询耗时由 side.followPoll 单列，重读镜像不写刷新轮次
    const round = beginNetworkRound({ background: true, track: false });
    void loadDataset("latest", true, round)
      .then(() => {
        rebuildFollow(true);
        renderAfterDataChange();
      })
      .finally(() => finishBackgroundRound(round));
  };
  window.addEventListener(POLL_EVENT, onPollUpdate);

  const onIgnoreChanged = (): void => {
    rebuildFollow();
    markCoStarsDirty();
    if (state.view === "ignored") renderContent();
    else renderAfterDataChange();
  };
  window.addEventListener(IGNORE_CHANGED, onIgnoreChanged);

  // 另一台设备改了跨设备那几项：本机镜像已被 adopt 写过，这里只把它搬进内存状态
  const onSharedPrefs = (): void => {
    const next = prefsNow();
    const lookbackChanged = next.lookbackDays !== state.lookbackDays;
    if (next.previewCounted !== state.previewCounted) {
      state.sortByView.follow = followSortDefault(next.previewCounted);
      state.sortByView.studios = sceneSortDefault("studios", sharedSortNow(), next.previewCounted);
    }
    state.previewCounted = next.previewCounted;
    state.tagButton = next.tagButton;
    state.askTags = next.askTags;
    state.lookbackDays = next.lookbackDays;
    prefs.source = next.source;
    if (lookbackChanged) {
      // 回看窗口变了要重新过滤各视图，与设置页改它时同一套动作
      void applyLookback(state.lookbackDays);
      return;
    }
    renderAfterDataChange();
  };
  window.addEventListener(SHARED_PREFS_EVENT, onSharedPrefs);

  const onBackfillToggle = (event: Event): void => {
    const detail = (event as CustomEvent<{ enabled?: boolean }>).detail;
    applyBackfillEnabledState(
      typeof detail?.enabled === "boolean" ? detail.enabled : readBackfillEnabled(),
    );
  };
  window.addEventListener(BACKFILL_ENABLED_EVENT, onBackfillToggle);

  let seenSearch = location.search;
  startBackfillCapsulePoll();
  const poll = window.setInterval(() => {
    if (!active || location.search === seenSearch) return;
    seenSearch = location.search;
    const next = viewFromSearch(seenSearch);
    if (next !== null && next !== state.view) setView(next);
  }, LOCATION_POLL_MS);

  const clock = window.setInterval(() => {
    if (!active || state.refreshing || state.booting) return;
    renderHeaderAndToolbar();
  }, CLOCK_TICK_MS);

  const onEscape = (event: KeyboardEvent): void => {
    if (!active || event.key !== "Escape") return;
    if (picker.isOn()) {
      picker.setOn(false);
      return;
    }
    if (state.drill !== null) {
      leaveDrill();
      return;
    }
    if (state.view === "ignored") {
      backFromIgnored();
      return;
    }
    if (state.followOpenKey !== null) {
      state.followOpenKey = null;
      renderContent();
    }
  };
  document.addEventListener("keydown", onEscape);

  render();
  void boot();
  return {
    setView,
    getView: () => state.view,
    setActive: (next: boolean) => {
      if (active === next) return;
      active = next;
      if (!active) {
        stopBackfillCapsulePoll();
        return;
      }
      // 回来先对齐当前 URL（角标直达关注带 ?view=follow），不重建状态，也不重新取数
      seenSearch = location.search;
      const wanted = viewFromSearch(seenSearch);
      if (wanted !== null && wanted !== state.view) setView(wanted);
      startBackfillCapsulePoll(false);
      renderHeaderAndToolbar();
    },
    destroy: () => {
      active = false;
      onPagePrefsWriteFailed(null);
      window.clearInterval(poll);
      window.clearInterval(clock);
      window.clearTimeout(noteTimer);
      window.clearTimeout(followNoteTimer);
      window.clearTimeout(followImportTimer);
      window.clearTimeout(resetLayoutTimer);
      window.clearTimeout(ignoredSearchTimer);
      window.clearTimeout(overviewResizeTimer);
      stopBackfillCapsulePoll();
      offSubscribedChange();
      window.removeEventListener("resize", onOverviewResize);
      window.removeEventListener("resize", syncStickyEnv);
      window.removeEventListener("resize", onCapsuleResize);
      window.removeEventListener("ssd:locale-changed", syncLabels);
      window.removeEventListener("ssd:backfill-changed", onBackfillChanged);
      window.removeEventListener(POLL_EVENT, onPollUpdate);
      window.removeEventListener(IGNORE_CHANGED, onIgnoreChanged);
      window.removeEventListener(SHARED_PREFS_EVENT, onSharedPrefs);
      window.removeEventListener(BACKFILL_ENABLED_EVENT, onBackfillToggle);
      document.removeEventListener("visibilitychange", onCapsuleVisibility);
      document.removeEventListener("keydown", onEscape);
      watchdog.disarmAll();
      toolbar.destroy();
      header.destroy();
      clear(host);
    },
  };
}

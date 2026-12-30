/**
 * 补档视图（SceneBackfill 并入 3.0）：订阅 / 下载 / 记录 三个子 tab。
 *
 * 自包含：自己取数（api/backfill.ts）、自己轮询（可见 15s，不可见停，
 * 结果连续相同降到 60s）、自己记忆上次停留的子 tab（SSD:backfillSub）。
 * 外壳把发现页的工具栏状态（搜索 / 网格或列表 / 卡片大小）传进来；
 * 子 tab 沿用发现页 `.ssd-dp-subtabs`，卡片与列表行沿用原 SB 设计。
 */
import {
  deleteBackfill,
  deleteBackfillHistory,
  fetchBackfillCapsule,
  fetchBackfillList,
  fetchBackfillPrefetchStatus,
  ignoreBackfill,
  importBackfillEmpty,
  importBackfillScene,
  pickBackfillImport,
  pushBackfill,
  resubscribeBackfill,
  retryBackfill,
  scanBackfillImport,
  searchBackfill,
  torrentBackfill,
  type BackfillCapsuleResult,
  type BackfillPrefetchJob,
  type ImportScanScene,
} from "../../api/backfill";
import { describeError } from "../../core/errors";
import { tc } from "../../core/i18n";
import {
  SUB_GROUPS,
  bestCandidate,
  downloadBucketOf,
  filterHistory,
  filterProgressByQuery,
  filterPushScenes,
  filterScenesByQuery,
  formatSize,
  formatSpeed,
  groupHistoryByDate,
  groupSubscriptions,
  historyCounts,
  historyKeyOf,
  historySelectId,
  isAlreadySubscribed,
  linkMediaBadge,
  sceneDisplayTitle,
  subsCandidateFilterOptions,
  verdictCounts,
  type BackfillCandidate,
  type BackfillControl,
  type BackfillHistoryEntry,
  type BackfillLinkMedia,
  type BackfillProgressRow,
  type BackfillScene,
  type BackfillSubTab,
  type SubGroupId,
} from "../../domain/backfill";
import { type CardSize, DEFAULT_CARD_SIZE, DEFAULT_MODE, type ViewMode } from "../../domain/list";
import { readRaw, writeRaw } from "../../store/prefs-local";
import { openDialog } from "../dialogs/base";
import { el } from "../dom";
import { BF_ICONS } from "../backfill-icons";
import { openBackfillConfigDialog } from "../settings/backfill-panels";
import { showToast } from "../toast";
import { subtabs } from "./shared";

const SUBTAB_KEY = "SSD:backfillSub";
const HISTORY_PAGE = 50;
/** 导入扫描结果：单次网页内复用，刷新按钮显式重扫；网页刷新后清空 */
let importScanCache: ImportScanScene[] | null = null;

function cloneImportRows(rows: readonly ImportScanScene[]): ImportScanScene[] {
  return rows.map((row) => ({ ...row, performers: [...row.performers] }));
}

export interface BackfillViewOptions {
  mode?: ViewMode;
  csize?: CardSize;
  query?: string;
  selecting?: boolean;
  selected?: ReadonlySet<string>;
  onToggleSelect?: (key: string) => void;
  onExitSelect?: () => void;
  onTabChange?: () => void;
}

export interface BackfillSelectionAction {
  key: string;
  label: string;
  icon?: string;
  variant: "primary" | "danger" | "ghost";
  disabled?: boolean;
  run: () => Promise<boolean>;
}

interface BfState {
  tab: BackfillSubTab;
  scenes: BackfillScene[];
  subs: Record<string, unknown>;
  control: BackfillControl;
  progress: BackfillProgressRow[];
  connError: string;
  connOk: boolean;
  downloader: string;
  pipeline: string;
  /** 规则文本里 `resolution in [...]` 的分辨率集合，用于卡片分辨率徽章命中判断 */
  ruleRes: string[];
  history: BackfillHistoryEntry[];
  historyKind: "all" | "linked" | "deleted";
  historyShown: number;
  loading: boolean;
  error: string;
  busy: boolean;
  mode: ViewMode;
  csize: CardSize;
  query: string;
  subsIndexer: string;
  subsResolution: string;
  folded: Record<string, boolean>;
}

const state: BfState = {
  tab: readTab(),
  scenes: [],
  subs: {},
  control: {},
  progress: [],
  connError: "",
  connOk: true,
  downloader: "qBittorrent",
  pipeline: "self",
  ruleRes: [],
  history: [],
  historyKind: "all",
  historyShown: HISTORY_PAGE,
  loading: true,
  error: "",
  busy: false,
  mode: DEFAULT_MODE,
  csize: DEFAULT_CARD_SIZE,
  query: "",
  subsIndexer: "",
  subsResolution: "",
  folded: {},
};

let viewOpts: BackfillViewOptions = {};

function readTab(): BackfillSubTab {
  const raw = readRaw(SUBTAB_KEY);
  return raw === "downloads" || raw === "history" || raw === "subs" ? raw : "subs";
}

let pollTimer = 0;
let pollSig = "";
/** 上次真正 paint 时的数据指纹：轮询无变化时不再整棵重画，避免页面周期性强制刷新 */
let renderSig = "";
let pollSame = 0;
let viewHost: HTMLElement | null = null;
let mounted = false;
/** 当前打开的详情/下载/记录弹窗的局部重绘器（关闭时清空） */
let activeModalRender: (() => void) | null = null;

/** 正在请求搜索的场景（点击「搜索 / 重新搜索」到接口返回之间） */
const searchPending: Record<string, boolean> = {};
/** 后台取清单队列里仍在 running 的 job（详情弹窗的进度条来源） */
const prefetchJobs: Record<string, BackfillPrefetchJob> = {};
let prefetchTimer = 0;
let prefetchPolling = false;

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 把后端透出的已知英文错误映射成中文；未知错误原样返回，英文界面同样保留原文 */
function bfErrorExact(text: string, conn: boolean): string {
  if (/^Indexer URL is empty$/i.test(text)) return tc("索引器地址未填写", text);
  if (/^qBittorrent URL is empty$/i.test(text)) {
    return conn ? tc("地址未填写", text) : tc("qBittorrent 地址未填写", text);
  }
  if (/^Motrix URL is empty$/i.test(text)) {
    return conn ? tc("地址未填写", text) : tc("Motrix 地址未填写", text);
  }
  if (/^Whisparr URL \/ API key not set$/i.test(text)) {
    return tc("Whisparr 地址或 API Key 未填写", text);
  }
  let m = /^API key rejected \(HTTP (\d+)\); keys need qB 5\.2\+$/i.exec(text);
  if (m) return tc(`API Key 被拒绝（HTTP ${m[1]}），需要 qBittorrent 5.2 及以上`, text);
  if (/^login returned no session cookie$/i.test(text)) {
    return tc(
      "登录成功但会话无效，请检查下载器设置",
      "Logged in, but the session was not accepted — check the downloader settings",
    );
  }
  m = /^login rejected:\s*(.*)$/i.exec(text);
  if (m) return tc(`登录被拒绝${m[1] ? `：${m[1]}` : ""}`, text);
  m = /^login failed \(HTTP (\d+)\)$/i.exec(text);
  if (m) return tc(`登录失败（HTTP ${m[1]}）`, text);
  if (/^add -> HTTP 409 and no matching torrent$/i.test(text)) {
    return tc("添加种子失败（HTTP 409，且未找到匹配任务）", text);
  }
  m = /^add -> HTTP (\d+)\s*(.*)$/i.exec(text);
  if (m) return tc(`添加种子失败（HTTP ${m[1]}${m[2] ? `：${m[2]}` : ""}）`, text);
  m = /^add magnet -> HTTP (\d+)$/i.exec(text);
  if (m) return tc(`添加磁力失败（HTTP ${m[1]}）`, text);
  m = /^export -> HTTP (\d+)$/i.exec(text);
  if (m) return tc(`导出种子失败（HTTP ${m[1]}）`, text);
  m = /^(.+?) -> HTTP (\d+)\s*(.*)$/i.exec(text);
  if (m) {
    return tc(`请求 ${m[1]} 失败（HTTP ${m[2]}${m[3] ? `：${m[3]}` : ""}）`, text);
  }
  if (/^Motrix Web auth failed; check the login key$/i.test(text)) {
    return tc("Motrix Web 认证失败，请检查登录密钥", text);
  }
  m = /^RPC HTTP (\d+)$/i.exec(text);
  if (m) return tc(`Motrix RPC 失败（HTTP ${m[1]}）`, text);
  if (/^Whisparr returned non-JSON \(wrong URL\?\)$/i.test(text)) {
    return tc(
      "Whisparr 响应异常，请检查地址与 API Key",
      "Whisparr returned an unexpected response — check the URL and API key",
    );
  }
  m = /^torrent fetch HTTP (\d+)$/i.exec(text);
  if (m) return tc(`种子下载失败（HTTP ${m[1]}）`, text);
  if (
    /^Connection refused$/i.test(text) ||
    /\bECONNREFUSED\b/.test(text) ||
    /积极拒绝/.test(text)
  ) {
    return tc("连接被拒绝", text);
  }
  if (/timed out|timeout/i.test(text)) return tc("连接超时", text);
  if (/Name or service not known|getaddrinfo failed|ENOTFOUND|nodename nor servname/i.test(text)) {
    return tc("无法解析主机名", text);
  }
  if (/No route to host/i.test(text)) return tc("无法访问目标主机", text);
  if (/Network is unreachable/i.test(text)) return tc("网络不可达", text);
  return text;
}

function bfErrorText(raw: string | undefined, conn = false): string {
  const text = (raw ?? "").trim();
  if (text === "") return "";
  const exact = bfErrorExact(text, conn);
  if (exact !== text) return exact;
  // 形如「搜索失败：Indexer URL is empty」：前缀已是中文，只翻译内层原因
  const m = /^(.+?：)(.+)$/.exec(text);
  if (m) {
    const prefix = m[1] ?? "";
    const rest = (m[2] ?? "").trim();
    const inner = bfErrorExact(rest, conn);
    if (inner !== rest) return prefix + inner;
  }
  return text;
}

function parseRuleResolutions(text: string | undefined): string[] {
  const m = /^\s*resolution\s+in\s+\[([^\]]*)\]/im.exec(text ?? "");
  if (!m) return [];
  return (m[1] ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter((s) => s !== "");
}

async function refreshData(forceModal = false): Promise<void> {
  let capsuleData: BackfillCapsuleResult | null = null;
  try {
    const [list, capsule] = await Promise.all([fetchBackfillList(), fetchBackfillCapsule()]);
    capsuleData = capsule;
    const { status, history, progress } = capsule;
    state.scenes = list.scenes ?? [];
    state.subs = list.subs ?? {};
    state.control = list.control ?? {};
    state.ruleRes = parseRuleResolutions(list.rules?.text);
    state.progress = progress.torrents ?? [];
    state.connError =
      progress.conn && progress.conn.ok === false ? (progress.conn.error ?? "") : "";
    state.connOk = progress.conn ? progress.conn.ok !== false : true;
    state.downloader =
      progress.downloader || (progress.pipeline === "whisparr" ? "Whisparr" : "qBittorrent");
    state.pipeline = progress.pipeline || status.pipeline || "self";
    state.history = history.items ?? [];
    state.loading = false;
    state.error = "";
  } catch (error) {
    state.loading = false;
    state.error = errText(error);
  }
  if (capsuleData !== null) {
    // 补档页的轮询已经把 capsule 取回来了：直接交给外壳同步胶囊，不再额外发 backfill_capsule
    window.dispatchEvent(
      new CustomEvent("ssd:backfill-changed", { detail: { capsule: capsuleData } }),
    );
  }
  const sig = JSON.stringify([
    state.scenes.map((s) => [s.id, s.status, s.error]),
    state.progress.map((p) => [p.sceneId, p.state, p.progress, p.ready]),
    state.history.length,
  ]);
  pollSame = sig === pollSig ? pollSame + 1 : 0;
  pollSig = sig;
  const nextRenderSig = JSON.stringify([
    state.scenes,
    state.subs,
    state.control,
    state.ruleRes,
    state.progress,
    state.connError,
    state.connOk,
    state.downloader,
    state.pipeline,
    state.history,
    state.error,
  ]);
  if (nextRenderSig === renderSig) {
    // 本地动作 / 取清单结束时数据可能没变，但 busy 置灰、进度条等局部状态需重绘
    if (forceModal) {
      paint();
      activeModalRender?.();
    }
    return;
  }
  renderSig = nextRenderSig;
  paint();
  activeModalRender?.();
}

function schedulePoll(): void {
  window.clearTimeout(pollTimer);
  if (!mounted || viewHost === null || !viewHost.isConnected) {
    mounted = false;
    return;
  }
  if (document.visibilityState === "hidden") {
    pollTimer = window.setTimeout(schedulePoll, 5000);
    return;
  }
  const delay = pollSame >= 2 ? 60000 : 15000;
  pollTimer = window.setTimeout(() => {
    void refreshData().then(schedulePoll);
  }, delay);
}

function onVisibility(): void {
  if (document.visibilityState === "visible" && mounted && viewHost?.isConnected) {
    void refreshData().then(schedulePoll);
    if (hasRunningPrefetch()) schedulePrefetchPoll();
  }
}

function runningPrefetchOf(sceneId: string): BackfillPrefetchJob | null {
  const job = prefetchJobs[sceneId];
  return job && job.status === "running" ? job : null;
}

function hasRunningPrefetch(): boolean {
  return Object.values(prefetchJobs).some((job) => job?.status === "running");
}

/** 场景当前的搜索进度：请求中 → 取清单中 → null（完成或未搜索） */
function searchProgressOf(
  sceneId: string,
):
  | { phase: "search"; done: number; total: number }
  | { phase: "prefetch"; done: number; total: number }
  | null {
  if (searchPending[sceneId]) return { phase: "search", done: 0, total: 0 };
  const job = runningPrefetchOf(sceneId);
  if (job) {
    return {
      phase: "prefetch",
      done: Math.max(0, Number(job.done ?? 0)),
      total: Math.max(0, Number(job.total ?? 0)),
    };
  }
  return null;
}

function schedulePrefetchPoll(): void {
  if (prefetchTimer) return;
  if (!hasRunningPrefetch()) return;
  if (document.visibilityState === "hidden") {
    prefetchTimer = window.setTimeout(() => {
      prefetchTimer = 0;
      schedulePrefetchPoll();
    }, 5000);
    return;
  }
  prefetchTimer = window.setTimeout(() => {
    prefetchTimer = 0;
    void pollPrefetchOnce();
  }, 2000);
}

async function pollPrefetchOnce(): Promise<void> {
  if (prefetchPolling) return;
  if (!hasRunningPrefetch()) return;
  prefetchPolling = true;
  const before = Object.keys(prefetchJobs).filter((sid) => runningPrefetchOf(sid) !== null);
  let finished = false;
  try {
    const res = await fetchBackfillPrefetchStatus();
    const jobs = res.jobs && typeof res.jobs === "object" ? res.jobs : {};
    for (const sid of before) {
      const job = jobs[sid];
      if (job && job.status === "running") {
        prefetchJobs[sid] = { ...job, sid: job.sid ?? sid };
      } else {
        delete prefetchJobs[sid];
        finished = true;
      }
    }
    for (const [sid, job] of Object.entries(jobs)) {
      if (job?.status === "running" && !searchPending[sid]) {
        prefetchJobs[sid] = { ...job, sid: job.sid ?? sid };
      }
    }
  } catch {
    // 瞬时失败不打断轮询，下一轮继续
  } finally {
    prefetchPolling = false;
  }
  if (finished) {
    await refreshData(true);
  } else {
    activeModalRender?.();
  }
  if (hasRunningPrefetch()) schedulePrefetchPoll();
}

/** 进入补档页时接管后台仍在跑的取清单任务，重新打开弹窗也能看到进度 */
async function syncPrefetchOnOpen(): Promise<void> {
  try {
    const res = await fetchBackfillPrefetchStatus();
    const jobs = res.jobs && typeof res.jobs === "object" ? res.jobs : {};
    for (const [sid, job] of Object.entries(jobs)) {
      if (job?.status === "running" && !searchPending[sid]) {
        prefetchJobs[sid] = { ...job, sid: job.sid ?? sid };
      }
    }
    if (hasRunningPrefetch()) {
      schedulePrefetchPoll();
      activeModalRender?.();
    }
  } catch {
    // 忽略：下次搜索会重新建立进度
  }
}

/** 点击搜索 / 重新搜索：立即进入进度态，接口返回后切换到取清单进度并轮询 */
function startBackfillSearch(sceneId: string): void {
  if (state.busy) return;
  searchPending[sceneId] = true;
  void runAction(
    async () => {
      try {
        const res = await searchBackfill(sceneId);
        const job = res.prefetch as BackfillPrefetchJob | undefined;
        if (job && job.status === "running" && Number(job.total ?? 0) > 0) {
          prefetchJobs[sceneId] = { ...job, sid: job.sid ?? sceneId };
          schedulePrefetchPoll();
        }
      } finally {
        delete searchPending[sceneId];
      }
    },
    tc("已开始搜索", "Search started"),
  ).then(() => {
    paint();
    activeModalRender?.();
  });
}

/** 视图入口：外壳每次重绘都会调用；旧轮询自动收掉 */
export function renderBackfillView(options: BackfillViewOptions = {}): HTMLElement {
  const nextMode = options.mode ?? DEFAULT_MODE;
  const nextCsize = options.csize ?? DEFAULT_CARD_SIZE;
  const nextQuery = options.query ?? "";
  const queryChanged = nextQuery !== state.query;
  viewOpts = options;
  state.mode = nextMode;
  state.csize = nextCsize;
  state.query = nextQuery;
  if (queryChanged) state.historyShown = HISTORY_PAGE;
  if (viewHost === null) viewHost = el("div", "ssd-view ssd-bf");
  viewHost.replaceChildren();
  const firstMount = !mounted;
  mounted = true;
  paint();
  if (firstMount) {
    // 离开补档页后由下一次轮询发现断连并置 mounted=false；回来时重新取数
    void refreshData().then(schedulePoll);
    void syncPrefetchOnOpen();
  }
  window.removeEventListener("visibilitychange", onVisibility);
  window.addEventListener("visibilitychange", onVisibility);
  return viewHost;
}

export interface BackfillToolbarFilters {
  indexer: string;
  resolution: string;
  indexers: string[];
  resolutions: string[];
}

/** 订阅页工具栏的索引器 / 分辨率筛选状态与候选项 */
export function backfillToolbarFilters(): BackfillToolbarFilters {
  if (state.tab !== "subs") {
    return {
      indexer: state.subsIndexer,
      resolution: state.subsResolution,
      indexers: [],
      resolutions: [],
    };
  }
  return {
    indexer: state.subsIndexer,
    resolution: state.subsResolution,
    ...subsCandidateFilterOptions(state.scenes),
  };
}

export function setBackfillSubFilter(kind: "indexer" | "resolution", value: string): void {
  if (kind === "indexer") state.subsIndexer = value;
  else state.subsResolution = value;
}

export function backfillCanSelect(): boolean {
  return true;
}

/** 补档全选范围：订阅 / 下载取第一个未折叠非空组（由外壳读 DOM），记录取当前筛选全部结果 */
export function backfillSelectAllScope(): "group" | "page" {
  return state.tab === "history" ? "page" : "group";
}

/** 记录子 tab 的全选键（当前「全部/已关联/已删除」+ 搜索过滤后的全部结果）；其他子 tab 返回 null */
export function backfillSelectAllKeys(): string[] | null {
  if (state.tab !== "history") return null;
  return filterHistory(state.history, state.historyKind, state.query).map(
    (entry) => "bf:hist:" + historySelectId(entry),
  );
}

/** 外部（补档胶囊）直接切子 tab；已挂载时同步重绘 */
export function openBackfillSubtab(tab: BackfillSubTab): void {
  setTab(tab);
}

function setTab(tab: BackfillSubTab): void {
  if (state.tab === tab) return;
  if (viewOpts.selecting === true) viewOpts.onExitSelect?.();
  state.tab = tab;
  writeRaw(SUBTAB_KEY, tab);
  // 看过「记录」后把新增基线推到最新已关联时间（胶囊记录数据此归零）
  if (tab === "history") {
    let maxAt = 0;
    for (const row of state.history) {
      if (row.kind === "linked") maxAt = Math.max(maxAt, Number(row.at) || 0);
    }
    if (maxAt > 0) {
      writeRaw("SSD:backfillHistSeen", String(maxAt));
      window.dispatchEvent(new Event("ssd:backfill-changed"));
    }
  }
  state.historyShown = HISTORY_PAGE;
  paint();
  viewOpts.onTabChange?.();
}

function toastError(error: unknown): void {
  showToast({
    text: tc("操作失败：", "Failed: ") + bfErrorText(errText(error)),
    duration: 6000,
  });
}

async function runAction(fn: () => Promise<unknown>, okText?: string): Promise<boolean> {
  if (state.busy) return false;
  state.busy = true;
  paint();
  activeModalRender?.();
  let ok = false;
  try {
    await fn();
    ok = true;
    if (okText !== undefined) showToast({ text: okText, duration: 3000 });
  } catch (error) {
    toastError(error);
  } finally {
    state.busy = false;
    await refreshData(true);
  }
  return ok;
}

// ── DOM 小件（搬 SB 的 pill / badge / 按钮 / 分组头）──────────────────────────

function iconSpan(icon: string, className = "sb-ico"): HTMLElement {
  const node = el("span", className);
  node.innerHTML = icon;
  return node;
}

function pill(hue: string, icon: string, label: string, title = ""): HTMLElement {
  const node = el("span", `sb-pill is-h-${hue}`);
  if (title !== "") node.title = title;
  if (icon !== "") node.appendChild(iconSpan(icon));
  node.appendChild(document.createTextNode(label));
  return node;
}

function badge(hue: string, text: string, title = ""): HTMLElement {
  const node = el("span", `sb-badge${hue === "" ? " is-mute" : ` is-h-${hue}`}`);
  if (title !== "") node.title = title;
  if (text !== "") {
    const span = el("span", "sb-badge-t");
    span.textContent = text;
    node.appendChild(span);
  }
  return node;
}

/** 带图标的徽章：图标与文字必须是两个子节点，语义/样式对齐原版 SF badgeIco */
function badgeIco(hue: string, icon: string, text: string, title = ""): HTMLElement {
  const node = el("span", `sb-badge${hue === "" ? " is-mute" : ` is-h-${hue}`}`);
  if (title !== "") node.title = title;
  if (icon !== "") node.appendChild(iconSpan(icon));
  const span = el("span", "sb-badge-t");
  span.textContent = text;
  node.appendChild(span);
  return node;
}

function countBadge(hue: string, icon: string, count: number, title: string): HTMLElement {
  return badgeIco(hue, icon, String(count), title);
}

/** 锁：无边框无文字，只在桌面端用 title 说明（防止自动推送） */
function lockMark(): HTMLElement {
  const node = el("span", "sb-lock");
  node.title = tc("锁：不会被自动推送", "Hold: auto push off");
  node.appendChild(iconSpan(BF_ICONS.lock));
  return node;
}

function rejectBadge(scene: BackfillScene): HTMLElement {
  const hit = (scene.reject?.rules ?? []).join(" / ");
  return badgeIco(
    "re",
    BF_ICONS.ban,
    tc("已否决", "VETOED"),
    hit !== "" ? tc(`推送后复核不通过：${hit}`, `failed post-push check: ${hit}`) : "",
  );
}

function fullTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dayShort(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}/${md}`;
}

/** 日期徽章：日历 + M-D，title 给完整时间（对齐 SF dateBadge） */
function dateBadge(ms: number | undefined, zhLabel: string, enLabel: string): HTMLElement | null {
  const v = Number(ms) || 0;
  if (!v) return null;
  return badgeIco(
    "",
    BF_ICONS.calendar,
    dayShort(v),
    tc(`${zhLabel}${fullTime(v)}`, `${enLabel} ${fullTime(v)}`),
  );
}

function clockText(ts: number): string {
  const v = Number(ts) || 0;
  if (!v) return "";
  const d = new Date(v * 1000);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

type BtnVariant = "" | "primary" | "danger" | "risk" | "warn" | "acc";

function btn(label: string, variant: BtnVariant, onClick: () => void): HTMLButtonElement {
  const cls =
    variant === "primary"
      ? "sb-btn sb-btn-md"
      : variant === "danger"
        ? "sb-btn sb-btn-md sb-btn-ghost is-warn"
        : variant === "risk"
          ? "sb-btn sb-btn-md sb-btn-ghost is-risk"
          : variant === "warn"
            ? "sb-btn sb-btn-md sb-btn-ghost hv-warn"
            : variant === "acc"
              ? "sb-btn sb-btn-md sb-btn-ghost hv-acc"
              : "sb-btn sb-btn-md sb-btn-ghost";
  const b = el("button", cls);
  b.type = "button";
  b.textContent = label;
  b.disabled = state.busy;
  b.addEventListener("click", onClick);
  return b;
}

function iconTextBtn(
  icon: string,
  label: string,
  variant: BtnVariant,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const b = btn(label, variant, onClick);
  const text = el("span", "sb-btn-t");
  text.textContent = label;
  b.replaceChildren(iconSpan(icon), text);
  b.title = label;
  b.setAttribute("aria-label", label);
  b.disabled = state.busy || disabled;
  return b;
}

function autoFlag(label: string, on: boolean, icon: string): HTMLElement {
  const node = el("span", "sb-auto-flag" + (on ? " is-on" : ""));
  node.setAttribute("role", "status");
  node.setAttribute("aria-disabled", "true");
  node.setAttribute("aria-label", `${label}：${on ? tc("已开启", "On") : tc("未开启", "Off")}`);
  node.dataset.tip = label;
  node.append(el("span", "sb-auto-dot"), iconSpan(icon, "sb-auto-ico"));
  return node;
}

function iconLinkBtn(icon: string, title: string, href: string): HTMLAnchorElement {
  const link = el("a", "sb-icb");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = title;
  link.setAttribute("aria-label", title);
  link.appendChild(iconSpan(icon));
  return link;
}

function iconBtn(
  icon: string,
  title: string,
  onClick: () => void,
  extraClass = "",
  disabled = false,
): HTMLButtonElement {
  const b = el("button", "sb-icb" + (extraClass === "" ? "" : " " + extraClass));
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.disabled = state.busy || disabled;
  b.appendChild(iconSpan(icon));
  b.addEventListener("click", onClick);
  return b;
}

function groupHead(
  foldKey: string,
  hue: string,
  icon: string,
  label: string,
  count: number,
): HTMLElement {
  const folded = state.folded[foldKey] === true;
  const head = el("button", `sb-gh is-h-${hue}${folded ? " is-fold" : ""}`);
  head.type = "button";
  head.setAttribute("aria-expanded", folded ? "false" : "true");
  head.append(iconSpan(icon), el("span", "sb-gh-name"), el("span", "sb-gn"));
  const name = head.querySelector(".sb-gh-name");
  if (name) name.textContent = label;
  const countNode = head.querySelector(".sb-gn");
  if (countNode) countNode.textContent = String(count);
  head.appendChild(el("span", "sb-gh-tail"));
  head.appendChild(iconSpan(BF_ICONS.chevron, "sb-ico sb-gh-caret"));
  head.addEventListener("click", () => {
    state.folded[foldKey] = !folded;
    paint();
  });
  return head;
}

function listBar(meta: Node | string, actions: Node[] = []): HTMLElement {
  const bar = el("div", "sb-listbar sb-listbar--wide");
  const left = el("div", "sb-listbar-meta");
  if (typeof meta === "string") {
    const text = el("span", "sb-meta");
    text.textContent = meta;
    left.appendChild(text);
  } else {
    left.appendChild(meta);
  }
  bar.appendChild(left);
  if (actions.length > 0) {
    const right = el("div", "sb-listbar-btns");
    right.append(...actions);
    bar.appendChild(right);
  }
  return bar;
}

// ── 状态 → 徽章 / 色 / 文案（对齐 SB SMETA）────────────────────────────────

interface StatusMeta {
  hue: string;
  icon: string;
  zh: string;
  en: string;
}

const SMETA: Record<string, StatusMeta> = {
  captured: { hue: "tx3", icon: BF_ICONS.clock, zh: "待搜索", en: "New" },
  searching: { hue: "bl", icon: BF_ICONS.search, zh: "搜索中", en: "Searching" },
  matched: { hue: "gr", icon: BF_ICONS.check, zh: "有结果", en: "Found" },
  low_confidence: { hue: "ye", icon: BF_ICONS.alert, zh: "需确认", en: "Check" },
  no_result: { hue: "tx3", icon: BF_ICONS.search, zh: "无结果", en: "No result" },
  pushed: { hue: "cy", icon: BF_ICONS.download, zh: "下载中", en: "Downloading" },
  downloaded: { hue: "bl", icon: BF_ICONS.link, zh: "待关联", en: "To link" },
  importing: { hue: "cy", icon: BF_ICONS.refresh, zh: "关联中", en: "Linking" },
  missing: { hue: "re", icon: BF_ICONS.x, zh: "任务丢失", en: "Lost" },
  ignored: { hue: "tx3", icon: BF_ICONS.ban, zh: "已搁置", en: "Parked" },
  linked: { hue: "gr", icon: BF_ICONS.check, zh: "已关联", en: "Linked" },
  deleted: { hue: "tx3", icon: BF_ICONS.trash, zh: "已删除", en: "Deleted" },
};

function metaOf(status: string | undefined, fallback = "captured"): StatusMeta {
  const key = status ?? "";
  if (
    state.pipeline === "whisparr" &&
    (key === "captured" || (key === "" && fallback === "captured"))
  ) {
    return { hue: "tx3", icon: BF_ICONS.send, zh: "待加片", en: "To add" };
  }
  return SMETA[key] ?? SMETA[fallback] ?? (SMETA.captured as StatusMeta);
}

function statusPill(status: string | undefined, fallback = "captured"): HTMLElement {
  const meta = metaOf(status, fallback);
  return pill(meta.hue, meta.icon, tc(meta.zh, meta.en));
}

const SUB_HUE: Record<SubGroupId, string> = { push: "gr", judge: "ye", seek: "tx3" };
const SUB_ICON: Record<SubGroupId, string> = {
  push: BF_ICONS.check,
  judge: BF_ICONS.alert,
  seek: BF_ICONS.search,
};

// ── 封面 / 卡片 / 行外壳 ────────────────────────────────────────────────────

function mediaUrl(value: string | undefined): string {
  const url = (value ?? "").trim();
  return url;
}

function coverOf(options: {
  shot: string;
  placeholder: string;
  pillNode: HTMLElement | null;
  term: string;
  termTitle?: string;
  prog?: number | null;
  date?: string;
}): HTMLElement {
  const hasProg = typeof options.prog === "number";
  const cover = el("div", "sb-shot" + (hasProg ? " has-prog" : ""));
  const ph = el("span", "sb-shot-ph ");
  ph.textContent = options.placeholder || "—";
  cover.appendChild(ph);
  if (options.shot !== "") {
    const img = document.createElement("img");
    img.src = options.shot;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => img.remove());
    cover.appendChild(img);
  }
  if (options.pillNode !== null) cover.appendChild(options.pillNode);
  if (options.term !== "") {
    const code = el("span", "sb-shot-code ");
    code.textContent = options.term;
    if (options.termTitle) code.title = options.termTitle;
    cover.appendChild(code);
  }
  if (hasProg && typeof options.prog === "number") {
    const prog = el("div", "sb-shot-prog");
    const fill = el("i");
    fill.style.width = `${options.prog}%`;
    prog.appendChild(fill);
    cover.appendChild(prog);
    const pct = el("span", "sb-shot-pct");
    pct.textContent = `${options.prog}%`;
    cover.appendChild(pct);
  } else if (options.date) {
    const date = el("span", "sb-shot-date ");
    date.textContent = options.date;
    date.title = tc("发行日期", "Release date");
    cover.appendChild(date);
  }
  return cover;
}

interface PickOpts {
  key: string;
  selecting: boolean;
  selected: boolean;
}

function pickOpts(key: string): PickOpts {
  const selecting = viewOpts.selecting === true;
  return {
    key,
    selecting,
    selected: selecting && viewOpts.selected?.has(key) === true,
  };
}

function ensurePickCheck(node: HTMLElement): HTMLElement {
  const existing = node.querySelector<HTMLElement>(":scope > .sb-selcheck");
  if (existing !== null) return existing;
  const check = el("span", "sb-selcheck");
  check.setAttribute("role", "checkbox");
  check.setAttribute("aria-checked", "false");
  check.title = tc("多选", "Select");
  if (node.classList.contains("sb-row")) check.classList.add("is-row");
  check.addEventListener("click", (event) => {
    event.stopPropagation();
    const key = node.dataset.bfKey;
    if (key !== undefined) viewOpts.onToggleSelect?.(key);
  });
  node.appendChild(check);
  return check;
}

function bindPickClick(node: HTMLElement): void {
  if (node.dataset.bfPickBound === "1") return;
  node.dataset.bfPickBound = "1";
  node.addEventListener("click", (event) => {
    if (!node.classList.contains("is-selecting")) return;
    if ((event.target as Element).closest("button,a,.sb-selcheck")) return;
    const key = node.dataset.bfKey;
    if (key !== undefined) viewOpts.onToggleSelect?.(key);
  });
}

function paintPickNode(node: HTMLElement, selecting: boolean, selected: boolean): void {
  node.classList.toggle("is-selecting", selecting);
  node.classList.toggle("is-selected", selecting && selected);
  node.classList.toggle("is-pick", selecting);
  if (!selecting) {
    node.querySelector<HTMLElement>(":scope > .sb-selcheck")?.remove();
    return;
  }
  const check = ensurePickCheck(node);
  check.setAttribute("aria-checked", selected ? "true" : "false");
}

function attachPick(node: HTMLElement, pick: PickOpts): void {
  node.dataset.bfKey = pick.key;
  bindPickClick(node);
  paintPickNode(node, pick.selecting, pick.selected);
}

/** 多选原地更新：进入/退出与勾选变化只切节点状态，不重建补档内容区 */
export function syncBackfillSelection(selecting: boolean, keys: ReadonlySet<string>): void {
  viewOpts = { ...viewOpts, selecting, selected: keys };
  if (viewHost === null) return;
  viewHost.querySelectorAll<HTMLElement>("[data-bf-key]").forEach((node) => {
    const key = node.dataset.bfKey ?? "";
    paintPickNode(node, selecting, selecting && keys.has(key));
  });
}

function bindOpenTrigger(node: HTMLElement, label: string, onOpen: () => void): void {
  node.classList.add("is-open-trigger");
  node.tabIndex = 0;
  node.setAttribute("role", "button");
  node.setAttribute("aria-label", label);
  node.addEventListener("click", (event) => {
    if (viewOpts.selecting === true) return;
    if ((event.target as Element).closest("button,a,.sb-selcheck")) return;
    onOpen();
  });
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (viewOpts.selecting === true) return;
    if ((event.target as Element).closest("button,a,.sb-selcheck")) return;
    event.preventDefault();
    onOpen();
  });
}

function tile(
  cover: HTMLElement,
  body: Node[],
  foot: Node[],
  pick?: PickOpts,
  onOpen?: () => void,
): HTMLElement {
  const node = el("div", "sb-tile");
  node.appendChild(cover);
  const bodyWrap = el("div", "sb-tile-body");
  bodyWrap.append(...body.filter((item) => item !== null));
  node.appendChild(bodyWrap);
  const footItems = foot.filter((item) => item !== null);
  if (footItems.length > 0) {
    const footWrap = el("div", "sb-tile-foot");
    footWrap.append(...footItems);
    node.appendChild(footWrap);
  }
  if (onOpen) {
    node.classList.add("is-openable");
    const openLabel = tc("查看详情", "Open details");
    bindOpenTrigger(cover, openLabel, onOpen);
    const title = bodyWrap.querySelector<HTMLElement>(".sb-tile-title");
    if (title) bindOpenTrigger(title, openLabel, onOpen);
  }
  if (pick !== undefined) attachPick(node, pick);
  return node;
}

interface RowSpec {
  shot: string;
  code: string;
  title: string;
  sub: string;
  release: string;
  prog?: number | null;
  state: Node | null;
  badges: Node[];
  actions: Node[];
  pick?: PickOpts | undefined;
  onOpen?: (() => void) | undefined;
}

function rowOf(spec: RowSpec): HTMLElement {
  const row = el("div", "sb-row");
  const shotWrap = el("div", "sb-row-shotwrap");
  const shot = el("div", "sb-row-shot");
  const ph = el("span", "sb-shot-ph ");
  ph.textContent = spec.code || "—";
  shot.appendChild(ph);
  if (spec.shot !== "") {
    const img = document.createElement("img");
    img.src = spec.shot;
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => img.remove());
    shot.appendChild(img);
  }
  shotWrap.appendChild(shot);
  if (typeof spec.prog === "number") {
    const bar = el("div", "sb-row-bar");
    const fill = el("i");
    fill.style.width = `${spec.prog}%`;
    bar.appendChild(fill);
    shotWrap.appendChild(bar);
  }
  row.appendChild(shotWrap);

  const main = el("div", "sb-row-main");
  const title = el("div", "sb-row-title ");
  title.textContent = spec.title;
  title.title = spec.title;
  main.appendChild(title);
  if (spec.sub !== "") {
    const sub = el("div", "sb-row-sub");
    sub.textContent = spec.sub;
    main.appendChild(sub);
  }
  if (spec.release !== "") {
    const release = el("div", "sb-row-release ");
    release.textContent = spec.release;
    release.title = spec.release;
    main.appendChild(release);
  }
  row.appendChild(main);

  if (spec.state !== null) {
    const stateCol = el("div", "sb-row-state");
    stateCol.appendChild(spec.state);
    row.appendChild(stateCol);
  }
  if (spec.badges.length > 0) {
    const others = el("div", "sb-row-others");
    others.append(...spec.badges);
    row.appendChild(others);
  }
  const acts = el("div", "sb-row-act");
  acts.append(...spec.actions);
  row.appendChild(acts);
  if (spec.onOpen) {
    row.classList.add("is-openable");
    const openLabel = tc("查看详情", "Open details");
    shot.title = openLabel;
    title.title = spec.title || openLabel;
    bindOpenTrigger(shot, openLabel, spec.onOpen);
    bindOpenTrigger(title, openLabel, spec.onOpen);
  }
  if (spec.pick !== undefined) attachPick(row, spec.pick);
  return row;
}

function cardsContainer(): HTMLElement {
  const grid = el("div", "sb-cards");
  grid.dataset.csize = String(state.csize);
  return grid;
}

function rowsContainer(): HTMLElement {
  return el("div", "sb-rows");
}

function sceneSub(scene: BackfillScene): string {
  return (
    [(scene.performers ?? []).join(" / "), scene.date, scene.studio]
      .filter((x) => typeof x === "string" && x !== "")
      .join(" · ") || "—"
  );
}

function sceneLine(scene: BackfillScene, noDate: boolean): HTMLElement {
  const bits = [
    (scene.performers ?? []).join(" / "),
    noDate ? "" : (scene.date ?? ""),
    scene.studio ?? "",
  ].filter((x) => x !== "");
  const line = el("div", "sb-meta" + (bits.length > 0 ? " " : ""));
  line.textContent = bits.join(" · ") || "—";
  return line;
}

/** 封面左下角：与 SB searchBadge 同口径（无搜索词时退回旧记录字段） */
function searchBadge(scene: BackfillScene): string {
  const q = scene.query ?? "";
  const kind = scene.queryKind ?? "";
  const code = scene.code ?? "";
  if (kind === "code" || (q !== "" && q === code)) return code || q;
  if (kind === "title") return tc("标题", "Title");
  if (kind === "studio_perf") return tc("片商+演员", "Studio + performer");
  if (kind === "date_perf") return tc("日期+演员", "Date + performer");
  if (kind === "performer") return tc("演员+日期", "Performer + date");
  if (kind === "studio") return tc("工作室+日期", "Studio + date");
  if (q !== "") return q.length > 18 ? q.slice(0, 18) + "…" : q;
  return code;
}

/** 待搜索组里从未搜索过的卡片（刚采集进来） */
function neverSearched(scene: BackfillScene): boolean {
  return (scene.attempts ?? 0) === 0 && (scene.status ?? "captured") === "captured";
}

function isVrTitle(title: string): boolean {
  return /(^|[^a-z0-9])(8kvr|4kvr|vr180|vr360|kmpvr|sivr|vr)([^a-z0-9]|$)/i.test(title);
}

function resBadgeNode(res: string, hit: boolean): HTMLElement {
  const node = el("span", `sb-badge sb-badge--res ${hit ? "is-h-gr" : "is-h-tx2"}`);
  node.title = tc("分辨率", "Resolution");
  if (hit) node.appendChild(iconSpan(BF_ICONS.check));
  const text = el("span", "sb-badge-t");
  text.textContent = res;
  node.appendChild(text);
  return node;
}

/** 分辨率徽章：默认中性粗体；命中用户规则里的 resolution in [...] 才转绿 + check */
function resBadge(candidate: BackfillCandidate): HTMLElement {
  const res = candidate.resolution ?? "";
  const picked = state.ruleRes.map((x) => x.toLowerCase());
  const hit =
    (res !== "" && picked.includes(res.toLowerCase())) ||
    (picked.includes("vr") && isVrTitle(candidate.title ?? ""));
  return resBadgeNode(res, hit);
}

function topupBadge(scene: BackfillScene): HTMLElement | null {
  const topup = scene.topup;
  if (!topup) return null;
  const why = topup.why || topup.reason || "";
  return badgeIco(
    "ye",
    BF_ICONS.alert,
    tc("无清单", "No list"),
    tc(`补两轮仍无清单${why ? `：${why}` : ""}`, `no list after retries${why ? `: ${why}` : ""}`),
  );
}

function sceneExtraMarks(scene: BackfillScene): HTMLElement[] {
  const out: HTMLElement[] = [];
  const topup = topupBadge(scene);
  if (topup) out.push(topup);
  if (scene.reject) out.push(rejectBadge(scene));
  if (scene.hold) out.push(lockMark());
  return out;
}

function releaseBadges(candidate: BackfillCandidate, showIndexer = false): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (candidate.resolution) out.push(resBadge(candidate));
  if (candidate.size) out.push(badge("", formatSize(candidate.size), tc("文件大小", "Size")));
  if (candidate.seeders !== undefined) {
    out.push(
      badgeIco(
        "",
        BF_ICONS.seed,
        String(candidate.seeders),
        tc(`做种 ${candidate.seeders} 个`, `${candidate.seeders} seeders`),
      ),
    );
  }
  if (showIndexer && candidate.indexer) {
    out.push(badgeIco("", BF_ICONS.folder, candidate.indexer, tc("来源站", "indexer")));
  }
  if (candidate.tag) {
    out.push(
      badge("or", candidate.tag, tc("标题里带着这个词", "This word appears in the release name")),
    );
  }
  return out;
}

function verdictBadges(scene: BackfillScene): HTMLElement[] {
  if ((scene.candidates ?? []).length === 0) return [];
  const counts = verdictCounts(scene);
  const out: HTMLElement[] = [];
  if (counts.pass > 0) {
    out.push(
      countBadge(
        "gr",
        BF_ICONS.check,
        counts.pass,
        tc(`通过筛选 ${counts.pass} 个`, `${counts.pass} passed`),
      ),
    );
  }
  if (counts.pending > 0) {
    out.push(
      countBadge(
        "cy",
        BF_ICONS.magnet,
        counts.pending,
        tc(`${counts.pending} 个缺清单`, `${counts.pending} pending`),
      ),
    );
  }
  if (counts.unknown > 0) {
    out.push(
      countBadge(
        "ye",
        BF_ICONS.alert,
        counts.unknown,
        tc(`${counts.unknown} 个待确认`, `${counts.unknown} unknown`),
      ),
    );
  }
  if (counts.fail > 0) {
    out.push(
      countBadge(
        "",
        BF_ICONS.x,
        counts.fail,
        tc(`规则淘汰 ${counts.fail} 个`, `${counts.fail} rejected by rules`),
      ),
    );
  }
  out.push(...sceneExtraMarks(scene));
  return out;
}

/** 待搜索卡片 / 列表行：候选数、筛选计数、待自动/手动搜索、第几次、下次搜索、锁/否决 */
function pendingBadges(scene: BackfillScene): HTMLElement[] {
  const out: HTMLElement[] = [];
  const cands = (scene.candidates ?? []).length;
  const scr = scene.screen ?? {};
  const pass = Number(scr.pass) || 0;
  const wait = Number(scr.pending) || 0;
  const unknown = Number(scr.unknown) || 0;
  const fail = Number(scr.fail) || 0;
  if (cands > 0) {
    out.push(
      countBadge(
        "",
        BF_ICONS.search,
        cands,
        tc(`搜到 ${cands} 个候选`, `${cands} candidates found`),
      ),
    );
  }
  if (pass > 0) {
    out.push(countBadge("gr", BF_ICONS.check, pass, tc(`通过筛选 ${pass} 个`, `${pass} passed`)));
  }
  if (wait > 0) {
    out.push(countBadge("cy", BF_ICONS.magnet, wait, tc(`${wait} 个缺清单`, `${wait} pending`)));
  }
  if (unknown > 0) {
    out.push(
      countBadge("ye", BF_ICONS.alert, unknown, tc(`${unknown} 个待确认`, `${unknown} unknown`)),
    );
  }
  if (fail > 0) {
    out.push(
      countBadge("", BF_ICONS.x, fail, tc(`规则淘汰 ${fail} 个`, `${fail} rejected by rules`)),
    );
  }
  const autoOn = state.control.autoSearch === true;
  const attempts = Number(scene.attempts) || 0;
  // 已经搜过（有「第 N 次」徽章）就不再重复挂「待手动/待自动搜索」
  if (scene.status === "captured" && state.pipeline !== "whisparr" && attempts === 0) {
    out.push(
      badgeIco(
        "",
        BF_ICONS.search,
        autoOn ? tc("待自动搜索", "Auto search") : tc("待手动搜索", "Search by hand"),
        autoOn
          ? tc("等待自动搜索", "Waiting for automatic search")
          : tc("自动搜索已关闭，需要手动搜索", "Auto search is off; search by hand"),
      ),
    );
  }
  if (attempts > 0) {
    out.push(
      badgeIco(
        "",
        BF_ICONS.refresh,
        tc(`第${attempts}次`, `Try ${attempts}`),
        tc(`已搜索 ${attempts} 次`, `searched ${attempts} times`),
      ),
    );
  }
  const next = Number(scene.nextSearchAt) || 0;
  if (autoOn && next > 0 && next * 1000 > Date.now()) {
    const when = clockText(next);
    out.push(
      badgeIco(
        "",
        BF_ICONS.clock,
        tc(`下次 ${when}`, `next ${when}`),
        tc("下次自动搜索时间", "Next automatic search"),
      ),
    );
  }
  out.push(...sceneExtraMarks(scene));
  return out;
}

/** 结果卡（推送/待确认）封面只放 tag；状态由分组标题表达，不再重复状态 pill */
function coverPillOf(scene: BackfillScene): HTMLElement | null {
  const best = bestCandidate(scene)?.candidate;
  if (best?.tag) return pill("or", "", best.tag);
  return null;
}

// ── 订阅子 tab ──────────────────────────────────────────────────────────────

function subCard(scene: BackfillScene, group: SubGroupId): HTMLElement {
  // 只有待推送（matched）有「最佳选择」；待判断/待搜索即使是低置信候选也不当作最佳
  const best = group === "push" ? bestCandidate(scene) : null;
  const cover = coverOf({
    shot: mediaUrl(scene.shot || scene.image),
    placeholder: scene.code ?? "—",
    pillNode: group === "push" ? coverPillOf(scene) : statusPill(scene.status, "captured"),
    term: searchBadge(scene),
    termTitle: scene.query ?? "",
    date: scene.date ?? "",
  });
  const body: Node[] = [];
  const title = el("div", "sb-tile-title ");
  title.textContent = sceneDisplayTitle(scene);
  title.title = sceneDisplayTitle(scene);
  body.push(title, sceneLine(scene, true));
  const counts = group === "push" ? verdictBadges(scene) : pendingBadges(scene);
  if (counts.length > 0) {
    const score = el("div", "sb-score");
    score.append(...counts);
    body.push(score);
  }
  if (best) {
    const bestBox = el("div", "sb-best");
    const bestTitle = el("div", "sb-cand-title ");
    bestTitle.textContent = best.candidate.title ?? "";
    bestTitle.title = best.candidate.title ?? "";
    const badges = el("div", "sb-row-badges");
    badges.style.marginTop = "4px";
    badges.append(...releaseBadges(best.candidate));
    bestBox.append(bestTitle, badges);
    body.push(bestBox);
  }
  if (scene.error) {
    const err = el("div", "sb-meta sb-err");
    err.textContent = bfErrorText(scene.error);
    body.push(err);
  }

  const foot: Node[] = [];
  const bestIndex = best?.index ?? 0;
  if (group === "push") {
    foot.push(
      iconTextBtn(BF_ICONS.upload, tc("推送", "Push"), "primary", () => {
        void runAction(() => pushBackfill(scene.id, bestIndex), tc("已推送", "Pushed"));
      }),
    );
  } else if (group === "judge") {
    // 对齐原版 SF：待判断是「立即搜索」，集成版无搁置，另保留删除
    const pending = searchPending[scene.id] === true;
    foot.push(
      iconTextBtn(
        BF_ICONS.search,
        pending ? tc("搜索中…", "Searching…") : tc("搜索", "Search"),
        "primary",
        () => startBackfillSearch(scene.id),
        pending,
      ),
    );
  }
  if (group === "seek") {
    if (state.pipeline === "whisparr") {
      foot.push(
        iconTextBtn(BF_ICONS.send, tc("Whisparr", "Whisparr"), "primary", () => {
          void runAction(
            () => pushBackfill(scene.id, 0),
            tc("已发送到 Whisparr", "Sent to Whisparr"),
          );
        }),
      );
    } else if (neverSearched(scene)) {
      const pending = searchPending[scene.id] === true;
      foot.push(
        iconTextBtn(
          BF_ICONS.search,
          pending ? tc("搜索中…", "Searching…") : tc("搜索", "Search"),
          "primary",
          () => startBackfillSearch(scene.id),
          pending,
        ),
      );
    } else {
      foot.push(
        iconBtn(BF_ICONS.refresh, tc("重试", "Retry"), () => {
          void runAction(() => retryBackfill(scene.id));
        }),
      );
    }
  }
  foot.push(
    iconBtn(
      BF_ICONS.trash,
      tc("删除", "Delete"),
      () => {
        void confirmDialog(
          tc("删除这条订阅？", "Delete this subscription?"),
          tc("删除后会进入「记录 · 已删除」。", "It will move to History · Deleted."),
          tc("删除", "Delete"),
        ).then((ok) => {
          if (ok) void runAction(() => deleteBackfill([scene.id]), tc("已删除", "Deleted"));
        });
      },
      "hv-warn",
    ),
  );
  return tile(cover, body, foot, pickOpts(`bf:sub:${scene.id}`), () => openSceneDetail(scene.id));
}

function subRow(scene: BackfillScene, group: SubGroupId): HTMLElement {
  const best = group === "push" ? bestCandidate(scene) : null;
  const statusMeta = metaOf(
    scene.status,
    group === "judge" ? "low_confidence" : group === "push" ? "matched" : "captured",
  );
  const badges =
    group === "push" ? (best ? releaseBadges(best.candidate) : []) : pendingBadges(scene);
  const statusNode = pill(statusMeta.hue, statusMeta.icon, tc(statusMeta.zh, statusMeta.en));
  let stateNode: Node = statusNode;
  if (group === "push") {
    const v = verdictBadges(scene);
    if (v.length > 0) {
      const score = el("div", "sb-score sb-score--row");
      score.append(...v);
      stateNode = score;
    }
  }
  const bestIndex = best?.index ?? 0;
  const actions: Node[] = [];
  if (group === "push") {
    actions.push(
      iconBtn(
        BF_ICONS.upload,
        tc("推送", "Push"),
        () => {
          void runAction(() => pushBackfill(scene.id, bestIndex), tc("已推送", "Pushed"));
        },
        "is-acc",
      ),
    );
  } else if (group === "judge") {
    const pending = searchPending[scene.id] === true;
    actions.push(
      iconBtn(
        BF_ICONS.search,
        pending ? tc("搜索中…", "Searching…") : tc("搜索", "Search"),
        () => startBackfillSearch(scene.id),
        "is-acc",
        pending,
      ),
    );
  }
  if (group === "seek") {
    if (state.pipeline === "whisparr") {
      actions.push(
        iconBtn(
          BF_ICONS.send,
          tc("Whisparr", "Whisparr"),
          () => {
            void runAction(
              () => pushBackfill(scene.id, 0),
              tc("已发送到 Whisparr", "Sent to Whisparr"),
            );
          },
          "is-acc",
        ),
      );
    } else if (neverSearched(scene)) {
      const pending = searchPending[scene.id] === true;
      actions.push(
        iconBtn(
          BF_ICONS.search,
          pending ? tc("搜索中…", "Searching…") : tc("搜索", "Search"),
          () => startBackfillSearch(scene.id),
          "is-acc",
          pending,
        ),
      );
    } else {
      actions.push(
        iconBtn(BF_ICONS.refresh, tc("重试", "Retry"), () => {
          void runAction(() => retryBackfill(scene.id));
        }),
      );
    }
  }
  actions.push(
    iconBtn(
      BF_ICONS.trash,
      tc("删除", "Delete"),
      () => {
        void confirmDialog(
          tc("删除这条订阅？", "Delete this subscription?"),
          tc("删除后会进入「记录 · 已删除」。", "It will move to History · Deleted."),
          tc("删除", "Delete"),
        ).then((ok) => {
          if (ok) void runAction(() => deleteBackfill([scene.id]), tc("已删除", "Deleted"));
        });
      },
      "hv-warn",
    ),
  );
  return rowOf({
    shot: mediaUrl(scene.shot || scene.image),
    code: scene.code ?? "",
    title: sceneDisplayTitle(scene),
    sub: sceneSub(scene),
    release: best?.candidate.title ?? (scene.error ? bfErrorText(scene.error) : ""),
    state: stateNode,
    badges,
    actions,
    pick: pickOpts(`bf:sub:${scene.id}`),
    onOpen: () => openSceneDetail(scene.id),
  });
}

async function refreshEmptyScenes(button: HTMLButtonElement): Promise<void> {
  if (button.classList.contains("is-busy")) return;
  button.classList.add("is-busy");
  button.disabled = true;
  try {
    const out = await importBackfillEmpty();
    const added = Number(out.added || 0);
    showToast({
      text:
        added > 0
          ? tc(`已新增 ${added} 条空场景`, `${added} empty scene(s) added`)
          : tc("没有新的空场景", "No new empty scenes"),
      duration: 3500,
    });
    await refreshData(true);
  } catch (error) {
    button.classList.remove("is-busy");
    button.disabled = false;
    toastError(error);
  }
}

function renderSubs(barHost: HTMLElement): HTMLElement {
  const wrap = el("div", "ssd-bf-panel");
  const opts = subsCandidateFilterOptions(state.scenes);
  if (state.subsIndexer && !opts.indexers.includes(state.subsIndexer)) state.subsIndexer = "";
  if (state.subsResolution && !opts.resolutions.includes(state.subsResolution)) {
    state.subsResolution = "";
  }
  const filtered = filterScenesByQuery(state.scenes, state.query);
  const groups = groupSubscriptions(filtered);
  groups.push = filterPushScenes(groups.push, state.subsIndexer, state.subsResolution);
  const total = groups.push.length + groups.judge.length + groups.seek.length;
  const auto = el("div", "sb-auto-flags");
  const isWsp = state.pipeline === "whisparr";
  if (!isWsp)
    auto.appendChild(
      autoFlag(tc("自动搜索", "Auto search"), state.control.autoSearch === true, BF_ICONS.search),
    );
  auto.appendChild(
    autoFlag(
      isWsp ? tc("自动加片", "Auto add") : tc("自动推送", "Auto push"),
      state.control.autoPush === true,
      BF_ICONS.upload,
    ),
  );
  auto.appendChild(
    autoFlag(tc("自动入库", "Auto import"), state.control.autoImport === true, BF_ICONS.link),
  );
  const importActions: HTMLElement[] = [];
  if (state.control.autoImportEmpty === true) {
    const refresh = iconBtn(BF_ICONS.refresh, tc("刷新空场景", "Refresh empty scenes"), () => {
      void refreshEmptyScenes(refresh);
    });
    refresh.classList.add("ssd-bf-refresh");
    importActions.push(refresh);
  } else {
    importActions.push(
      btn("+ " + tc("导入", "Import"), "primary", () => {
        void openImportDialog();
      }),
    );
  }
  barHost.appendChild(
    listBar(auto, [
      ...importActions,
      iconBtn(BF_ICONS.gear, tc("自动化开关与筛选", "Automation & filters"), () =>
        openBackfillConfigDialog(() => void refreshData()),
      ),
    ]),
  );
  if (total === 0) {
    const empty = el("div", "sb-empty");
    empty.textContent =
      state.query.trim() !== "" || state.subsIndexer !== "" || state.subsResolution !== ""
        ? tc("没有匹配的条目", "No matching items")
        : tc("还没有订阅", "No subscriptions yet");
    wrap.appendChild(empty);
    return wrap;
  }
  for (const group of SUB_GROUPS) {
    const items = groups[group.id];
    if (items.length === 0) continue;
    const section = el("section", "sb-group");
    const seekWsp = isWsp && group.id === "seek";
    section.appendChild(
      groupHead(
        `subs:${group.id}`,
        seekWsp ? "tx3" : SUB_HUE[group.id],
        seekWsp ? BF_ICONS.send : SUB_ICON[group.id],
        seekWsp ? tc("待加片", "To add") : tc(group.zh, group.en),
        items.length,
      ),
    );
    if (state.folded[`subs:${group.id}`] !== true) {
      if (state.mode === "list") {
        const list = rowsContainer();
        for (const scene of items) list.appendChild(subRow(scene, group.id));
        section.appendChild(list);
      } else {
        const list = cardsContainer();
        for (const scene of items) list.appendChild(subCard(scene, group.id));
        section.appendChild(list);
      }
    }
    wrap.appendChild(section);
  }
  return wrap;
}

async function openImportDialog(): Promise<void> {
  const body = el("div", "ssd-bf-import");

  const head = el("div", "ssd-bf-import-head");
  const badge = el("div", "ssd-bf-import-badge");
  badge.appendChild(iconSpan(BF_ICONS.download));
  const heading = el("div", "ssd-bf-import-heading");
  const title = el("div", "ssd-bf-dialog-title");
  title.textContent = tc("导入库内无文件场景", "Import metadata-only scenes");
  const status = el("div", "ssd-bf-import-status");
  status.textContent = tc("正在读取…", "Loading…");
  heading.append(title, status);
  head.append(badge, heading);

  const listWrap = el("div", "ssd-bf-import-listwrap");
  const list = el("div", "ssd-bf-import-list");
  const loading = el("div", "ssd-bf-import-empty");
  loading.textContent = tc("正在读取…", "Loading…");
  list.appendChild(loading);
  listWrap.appendChild(list);

  const toolbar = el("div", "ssd-bf-import-bar");
  const selected = new Set<string>();
  let rows: ImportScanScene[] = [];

  let importing = false;
  const submit = btn(tc("导入选中", "Import selected"), "primary", () => {
    if (selected.size === 0 || importing) return;
    const ids = [...selected];
    importing = true;
    updateBar();
    void (async () => {
      try {
        const res = await pickBackfillImport(ids);
        const added = res.added ?? [];
        const skipped = res.skipped ?? [];
        const done = new Set([...added, ...skipped]);
        const missing = ids.filter((id) => !done.has(id));
        const parts = [tc(`已导入 ${added.length} 条`, `Imported ${added.length}`)];
        if (skipped.length > 0)
          parts.push(tc(`跳过 ${skipped.length} 条`, `${skipped.length} skipped`));
        if (missing.length > 0)
          parts.push(tc(`已失效 ${missing.length} 条`, `${missing.length} missing`));
        showToast({ text: parts.join(tc("，", ", ")), duration: 4500 });
        markImported([...added, ...skipped]);
        for (const id of ids) selected.delete(id);
        await load(true);
        void refreshData(true);
      } catch (error) {
        showToast({
          text: tc("导入失败：", "Import failed: ") + describeError(error),
          duration: 7000,
        });
      } finally {
        importing = false;
        updateBar();
      }
    })();
  });
  submit.disabled = true;
  submit.classList.add("ssd-bf-import-submit");
  const allWrap = el("label", "ssd-bf-imp-all");
  const allBox = document.createElement("input");
  allBox.type = "checkbox";
  allBox.disabled = true;
  allWrap.append(allBox, document.createTextNode(tc("全选", "Select all")));
  const reload = iconTextBtn(BF_ICONS.refresh, tc("刷新", "Refresh"), "", () => void load(true));
  toolbar.append(allWrap, reload, submit);
  body.append(head, listWrap, toolbar);

  const dialog = openDialog({
    label: tc("导入", "Import"),
    className: "ssd-bf-dialog ssd-bf-import-dialog",
    body,
  });

  const selectableRows = (): ImportScanScene[] => rows.filter((r) => r.subscribed !== true);

  function markImported(ids: readonly string[]): void {
    const picked = new Set(ids);
    const mark = (source: ImportScanScene[]): ImportScanScene[] =>
      source.map((row) =>
        picked.has(row.id) ? { ...row, subscribed: true, deleted: false } : row,
      );
    rows = mark(rows);
    if (importScanCache !== null) importScanCache = mark(importScanCache);
  }

  function setSubmitLabel(): void {
    const label =
      selected.size > 0
        ? tc(`导入选中 (${selected.size})`, `Import selected (${selected.size})`)
        : tc("导入选中", "Import selected");
    submit.replaceChildren(iconSpan(BF_ICONS.download), document.createTextNode(label));
  }
  setSubmitLabel();

  function updateBar(): void {
    const selectable = selectableRows();
    allBox.disabled = importing || selectable.length === 0;
    allBox.checked = selectable.length > 0 && selected.size === selectable.length;
    allBox.indeterminate = selected.size > 0 && selected.size < selectable.length;
    submit.disabled = importing || selected.size === 0;
    setSubmitLabel();
  }

  allBox.addEventListener("change", () => {
    selected.clear();
    if (allBox.checked) for (const r of selectableRows()) selected.add(r.id);
    paintRows();
  });

  function paintRows(): void {
    list.replaceChildren();
    if (rows.length === 0) {
      status.textContent = tc("没有可导入的无文件场景。", "No metadata-only scenes to import.");
      const empty = el("div", "ssd-bf-import-empty");
      empty.textContent = status.textContent;
      list.appendChild(empty);
      updateBar();
      return;
    }
    const selectable = selectableRows();
    status.textContent = tc(
      `共 ${rows.length} 条，可选 ${selectable.length} 条`,
      `${rows.length} rows, ${selectable.length} selectable`,
    );
    const ordered = [...rows].sort(
      (a, b) =>
        Number(a.subscribed === true || a.deleted === true) -
        Number(b.subscribed === true || b.deleted === true),
    );
    for (const row of ordered) {
      const disabled = row.subscribed === true;
      const card = el(
        "label",
        "ssd-bf-imp-card" +
          (disabled ? " is-disabled" : "") +
          (selected.has(row.id) ? " is-picked" : ""),
      );
      const cover = el("div", "ssd-bf-imp-cover");
      const ph = el("span", "ssd-bf-imp-ph");
      ph.innerHTML = BF_ICONS.film;
      cover.appendChild(ph);
      const shot = mediaUrl(row.shot);
      if (shot !== "") {
        const img = document.createElement("img");
        img.src = shot;
        img.alt = "";
        img.loading = "lazy";
        img.addEventListener("error", () => img.remove());
        cover.appendChild(img);
      }
      const checkWrap = el("span", "ssd-bf-imp-check");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.disabled = disabled;
      box.checked = selected.has(row.id);
      box.setAttribute("aria-label", [row.code, row.title].filter((x) => x).join(" · ") || row.id);
      box.addEventListener("change", () => {
        if (box.checked) selected.add(row.id);
        else selected.delete(row.id);
        card.classList.toggle("is-picked", box.checked);
        updateBar();
      });
      checkWrap.appendChild(box);
      cover.appendChild(checkWrap);
      if (disabled) {
        const chip = el("span", "ssd-bf-imp-chip");
        chip.textContent = tc("已订阅", "Subscribed");
        cover.appendChild(chip);
      } else if (row.deleted === true) {
        const chip = el("span", "ssd-bf-imp-chip");
        chip.textContent = tc("已删除", "Deleted");
        cover.appendChild(chip);
      }
      if (row.code) {
        const code = el("span", "ssd-bf-imp-code");
        code.textContent = row.code;
        code.title = row.code;
        cover.appendChild(code);
      }
      const info = el("div", "ssd-bf-imp-info");
      const name = el("div", "ssd-bf-imp-title");
      name.textContent = row.title || "";
      name.title = row.title || "";
      const meta = el("div", "ssd-bf-imp-meta");
      meta.textContent =
        [row.date, row.studio].filter((x) => x).join(" · ") || tc("无元数据", "No metadata");
      info.append(name, meta);
      if (row.performers.length > 0) {
        const cast = el("div", "ssd-bf-imp-cast");
        cast.textContent = row.performers.join(" / ");
        cast.title = cast.textContent;
        info.append(cast);
      }
      card.append(cover, info);
      list.appendChild(card);
    }
    updateBar();
  }

  async function load(force = false): Promise<void> {
    if (!force && importScanCache !== null) {
      rows = cloneImportRows(importScanCache);
      selected.clear();
      paintRows();
      return;
    }
    status.textContent = tc("正在读取…", "Loading…");
    reload.disabled = true;
    if (rows.length === 0) {
      list.replaceChildren();
      const busy = el("div", "ssd-bf-import-empty");
      busy.textContent = status.textContent;
      list.appendChild(busy);
    }
    try {
      const out = await scanBackfillImport(1, 200);
      rows = out.scenes ?? [];
      importScanCache = cloneImportRows(rows);
      selected.clear();
      paintRows();
    } catch (error) {
      status.textContent = tc("读取失败：", "Failed: ") + errText(error);
      if (rows.length === 0) {
        list.replaceChildren();
        const fail = el("div", "ssd-bf-import-empty is-error");
        fail.textContent = status.textContent;
        list.appendChild(fail);
      }
      updateBar();
    } finally {
      reload.disabled = false;
    }
  }
  void load();
}

function confirmDialog(title: string, text: string, okLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    const body = el("div", "ssd-bf-confirm");
    const h = el("div", "ssd-bf-confirm-title");
    h.textContent = title;
    const p = el("div", "ssd-bf-confirm-text");
    p.textContent = text;
    const row = el("div", "ssd-bf-confirm-row");
    let done = false;
    const dialog = openDialog({
      label: title,
      className: "ssd-bf-dialog ssd-bf-confirm-dialog",
      body,
      onClose: () => {
        if (!done) resolve(false);
      },
    });
    const finish = (value: boolean): void => {
      done = true;
      dialog.close();
      resolve(value);
    };
    row.append(
      btn(tc("取消", "Cancel"), "", () => finish(false)),
      btn(okLabel, "danger", () => finish(true)),
    );
    body.append(h, p, row);
  });
}

// ── 卡片点击弹窗（移植原版 SceneBackfill 的详情 / 下载 / 记录弹窗）───────────

let activeModalDialog: ReturnType<typeof openDialog> | null = null;
let activeModalClose: (() => void) | null = null;

function showBfModal(opts: {
  label: string;
  className: string;
  body: HTMLElement;
  render: (box: HTMLElement) => void;
  onClose?: () => void;
}): void {
  if (activeModalDialog !== null) {
    activeModalDialog.close();
    activeModalDialog = null;
  }
  let renderProxy: () => void = () => {};
  let dialog: ReturnType<typeof openDialog> | null = null;
  dialog = openDialog({
    label: opts.label,
    className: opts.className,
    body: opts.body,
    onClose: () => {
      if (activeModalRender === renderProxy) activeModalRender = null;
      if (activeModalDialog === dialog) {
        activeModalDialog = null;
        activeModalClose = null;
      }
      opts.onClose?.();
    },
  });
  activeModalDialog = dialog;
  activeModalClose = () => dialog?.close();
  renderProxy = () => {
    if (!opts.body.isConnected) return;
    const scroller = opts.body.closest(".ssd-modal-body") as HTMLElement | null;
    const top = scroller?.scrollTop ?? 0;
    opts.render(opts.body);
    if (scroller) scroller.scrollTop = top;
  };
  activeModalRender = renderProxy;
  renderProxy();
}

function modalIdRow(code: string, bits: (string | undefined)[]): HTMLElement {
  const row = el("div", "sb-modal-code-row");
  const codeEl = el("span", "sb-modal-code");
  codeEl.textContent = code || "—";
  row.appendChild(codeEl);
  for (const bit of bits) {
    const text = (bit ?? "").trim();
    if (text === "") continue;
    const dot = el("span", "sb-modal-dot");
    dot.textContent = "・";
    const sub = el("span", "sb-modal-sub");
    sub.textContent = text;
    sub.title = text;
    row.append(dot, sub);
  }
  return row;
}

function modalChipRow(
  items: readonly string[] | undefined,
  max: number,
  extraClass = "",
): HTMLElement | null {
  const list = (items ?? []).map((x) => String(x ?? "").trim()).filter((x) => x !== "");
  if (list.length === 0) return null;
  const row = el("div", "sb-tags" + (extraClass === "" ? "" : ` ${extraClass}`));
  for (const text of list.slice(0, max)) {
    const chip = el("span", "sb-tag");
    chip.textContent = text;
    chip.title = text;
    row.appendChild(chip);
  }
  const rest = list.length - max;
  if (rest > 0) {
    const more = el("span", "sb-tag sb-tag-more");
    more.textContent = `+${rest}`;
    more.title = list.slice(max).join("、");
    row.appendChild(more);
  }
  return row;
}

function modalShot(shot: string, code: string): HTMLElement {
  const wrap = el("div", "sb-modal-shot");
  if (shot !== "") {
    const img = document.createElement("img");
    img.src = shot;
    img.alt = "";
    img.loading = "lazy";
    // 封面完整显示：宽图跟随自然比例缩短；方图/竖图封顶在 4:3 容器内，用 contain 居中留边
    const fitRatio = (): void => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w <= 0 || h <= 0) return;
      wrap.style.aspectRatio = w / h > 4 / 3 ? `${w} / ${h}` : "4 / 3";
    };
    img.addEventListener("load", fitRatio);
    if (img.complete) fitRatio();
    img.addEventListener("error", () => {
      img.remove();
      wrap.style.aspectRatio = "";
      const ph = el("span", "sb-shot-ph");
      ph.textContent = code || "—";
      wrap.appendChild(ph);
    });
    wrap.appendChild(img);
  } else {
    const ph = el("span", "sb-shot-ph");
    ph.textContent = code || "—";
    wrap.appendChild(ph);
  }
  return wrap;
}

function modalLinkBtn(icon: string, label: string, href: string): HTMLAnchorElement {
  const a = el("a", "sb-btn sb-btn-md sb-btn-ghost sb-btn-link");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.append(iconSpan(icon), document.createTextNode(label));
  return a;
}

function reasonChip(kind: "ok" | "no" | "na", text: string): HTMLElement {
  const chip = el("span", `sb-rc is-${kind}`);
  chip.textContent = text;
  return chip;
}

function reasonChips(scene: BackfillScene, candidate: BackfillCandidate): HTMLElement[] {
  const out: HTMLElement[] = [];
  const title = String(candidate.title ?? "").toLowerCase();
  const flat = title.replace(/[^a-z0-9]/g, "");
  if (scene.code) {
    const code = String(scene.code)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    out.push(
      flat.includes(code)
        ? reasonChip("ok", tc("番号命中", "code matched"))
        : reasonChip("no", tc("标题无番号", "no code in name")),
    );
  }
  if (scene.date) {
    const digits = String(scene.date).replace(/[^0-9]/g, "");
    out.push(
      flat.includes(digits) || title.includes(String(scene.date))
        ? reasonChip("ok", tc("日期命中", "date matched"))
        : reasonChip("na", tc("标题无日期", "no date in name")),
    );
  }
  if (candidate.prefetched) out.push(reasonChip("ok", tc("已预取", "prefetched")));
  else if (candidate.overQuota) out.push(reasonChip("na", tc("未筛选", "not queued")));
  else if (candidate.isMagnet) out.push(reasonChip("na", tc("缺清单", "no list")));
  else if (candidate.hasContent === false) {
    out.push(reasonChip("na", tc("未取到清单", "list not fetched")));
  }
  return out;
}

function reasonRow(scene: BackfillScene, candidate: BackfillCandidate): HTMLElement | null {
  const chips = reasonChips(scene, candidate);
  if (chips.length === 0) return null;
  const row = el("div", "sb-rcs");
  row.append(...chips);
  return row;
}

function modalCandRow(
  scene: BackfillScene,
  candidate: BackfillCandidate,
  index: number,
  opts: { best: boolean },
): HTMLElement {
  const pass = candidate.verdict === "pass" || candidate.verdict === "pending";
  const row = el(
    "div",
    "sb-cand" + (candidate.verdict === "fail" ? " is-off" : "") + (opts.best ? " is-best" : ""),
  );
  const main = el("div", "sb-cand-main");
  const title = el("div", "sb-cand-title");
  title.textContent = candidate.title || "—";
  title.title = candidate.title || "";
  const badges = el("div", "sb-row-badges");
  badges.append(...releaseBadges(candidate, true));
  main.append(title, badges);
  if (candidate.failed && candidate.failed.length > 0) {
    const rcs = el("div", "sb-rcs");
    rcs.appendChild(reasonChip("no", tc("卡在 ", "failed ") + candidate.failed.join(" / ")));
    main.appendChild(rcs);
  } else {
    const reasons = reasonRow(scene, candidate);
    if (reasons) main.appendChild(reasons);
  }
  const side = el("div", "sb-cand-side");
  const pushLabel = pass ? tc("推送", "Push") : tc("强推", "Push anyway");
  const push = el("button", "sb-btn sb-btn-sm" + (pass ? "" : " sb-btn-ghost"));
  push.type = "button";
  push.disabled = state.busy;
  push.textContent = pushLabel;
  push.addEventListener("click", () => {
    void runAction(() => pushBackfill(scene.id, index), tc("已推送", "Pushed"));
  });
  side.appendChild(push);
  row.append(main, side);
  return row;
}

function modalGroup(
  label: string,
  hue: string,
  icon: string,
  items: { candidate: BackfillCandidate; index: number }[],
  scene: BackfillScene,
  bestIndex: number,
  fold?: { folded: boolean; onToggle: () => void },
): HTMLElement | null {
  if (items.length === 0) return null;
  const folded = fold?.folded === true;
  const section = el("div", "sb-group");
  let head: HTMLElement;
  if (fold) {
    const button = el("button", `sb-gh is-h-${hue}${folded ? " is-fold" : ""}`);
    button.type = "button";
    button.setAttribute("aria-expanded", folded ? "false" : "true");
    button.append(iconSpan(icon), el("span", "sb-gh-name"), el("span", "sb-gn"));
    const name = button.querySelector(".sb-gh-name");
    if (name) name.textContent = label;
    const count = button.querySelector(".sb-gn");
    if (count) count.textContent = String(items.length);
    button.append(el("span", "sb-gh-tail"), iconSpan(BF_ICONS.chevron, "sb-ico sb-gh-caret"));
    button.addEventListener("click", fold.onToggle);
    head = button;
  } else {
    head = el("div", `sb-gh is-h-${hue}`);
    head.append(iconSpan(icon), el("span", "sb-gh-name"), el("span", "sb-gn"));
    const name = head.querySelector(".sb-gh-name");
    if (name) name.textContent = label;
    const count = head.querySelector(".sb-gn");
    if (count) count.textContent = String(items.length);
  }
  section.appendChild(head);
  if (!folded) {
    const cands = el("div", "sb-cands");
    for (const item of items) {
      cands.appendChild(
        modalCandRow(scene, item.candidate, item.index, {
          best: item.index === bestIndex,
        }),
      );
    }
    section.appendChild(cands);
  }
  return section;
}

function sceneSearchBox(progress: {
  phase: "search" | "prefetch";
  done: number;
  total: number;
}): HTMLElement {
  const prefetch = progress.phase === "prefetch";
  const box = el("div", "sb-pick sb-pick--pf" + (prefetch ? "" : " is-searching"));
  const headRow = el("div", "sb-pick-head");
  const tag = el("span", "sb-pick-tag");
  tag.textContent = prefetch ? tc("取清单中…", "Fetching lists…") : tc("搜索中…", "Searching…");
  headRow.appendChild(tag);
  if (prefetch) {
    const n = el("span", "sb-pick-n");
    n.textContent = tc(
      `${progress.done}/${progress.total} 份`,
      `${progress.done}/${progress.total}`,
    );
    headRow.appendChild(n);
  }
  const note = el("div", "sb-pick-note");
  note.textContent = prefetch
    ? tc(
        "规则要判大小和文件数，得先拿到每个种子的清单。取完这里会给出最佳候选。",
        "Rules check size and file count, so each torrent's list is fetched first. The best pick appears when done.",
      )
    : tc(
        "正在向索引器请求资源，完成后会补取清单并重新筛选。",
        "Querying the indexers; lists will be prefetched and screened afterwards.",
      );
  const bar = el("div", "sb-pf-bar");
  bar.setAttribute("role", "progressbar");
  const fill = el("i");
  if (prefetch) {
    const pct =
      progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
    fill.style.width = `${pct}%`;
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(progress.total));
    bar.setAttribute("aria-valuenow", String(progress.done));
  } else {
    bar.setAttribute("aria-label", tc("搜索中", "Searching"));
  }
  bar.appendChild(fill);
  box.append(headRow, note, bar);
  return box;
}

function fillSceneDetail(
  box: HTMLElement,
  scene: BackfillScene,
  rejFolded: boolean,
  deleteUi: { armed: boolean; onDelete: () => void },
): void {
  const cands = scene.candidates ?? [];
  const entries = cands.map((candidate, index) => ({ candidate, index }));
  const pass = entries.filter((e) => e.candidate.verdict === "pass");
  const wait = entries.filter((e) => e.candidate.verdict === "pending");
  const unk = entries.filter(
    (e) =>
      e.candidate.verdict !== "pass" &&
      e.candidate.verdict !== "pending" &&
      e.candidate.verdict !== "fail",
  );
  const bad = entries.filter((e) => e.candidate.verdict === "fail");
  const progress = searchProgressOf(scene.id);
  const searchActive = progress !== null;
  // 只有待推送（matched）才有最佳选择；待判断（low_confidence）和搜索/取清单期间都不显示
  const bestInfo = scene.status === "matched" && !searchActive ? bestCandidate(scene) : null;
  const best = bestInfo ? entries.find((e) => e.index === bestInfo.index) : undefined;
  const bestIndex = best?.index ?? -1;
  const isWsp = state.pipeline === "whisparr";

  const actions: Node[] = [];
  if (isWsp) {
    actions.push(
      iconTextBtn(
        BF_ICONS.send,
        tc("Whisparr", "Whisparr"),
        "primary",
        () => {
          void runAction(
            () => pushBackfill(scene.id, 0),
            tc("已发送到 Whisparr", "Sent to Whisparr"),
          );
        },
        state.busy,
      ),
    );
  } else {
    const searching = progress?.phase === "search";
    actions.push(
      iconTextBtn(
        BF_ICONS.search,
        searching ? tc("搜索中…", "Searching…") : tc("重新搜索", "Search again"),
        "primary",
        () => {
          startBackfillSearch(scene.id);
        },
        state.busy || searching,
      ),
    );
  }
  if (!scene.id.startsWith("src:")) {
    actions.push(
      modalLinkBtn(
        BF_ICONS.external,
        tc("打开场景", "Open scene"),
        "/scenes/" + encodeURIComponent(scene.id),
      ),
    );
  }
  if (scene.status === "ignored") {
    actions.push(
      iconTextBtn(
        BF_ICONS.plus,
        tc("恢复", "Restore"),
        "acc",
        () => {
          void runAction(() => ignoreBackfill([scene.id], true), tc("已恢复", "Restored"));
        },
        state.busy,
      ),
    );
  } else {
    const delBtn = iconTextBtn(
      BF_ICONS.trash,
      deleteUi.armed ? tc("确认删除", "Confirm delete") : tc("删除", "Delete"),
      deleteUi.armed ? "danger" : "warn",
      deleteUi.onDelete,
      state.busy,
    );
    if (deleteUi.armed) {
      delBtn.classList.add("is-armed");
      delBtn.title = tc("再点一次将删除这条订阅", "Click again to delete this subscription");
    }
    actions.push(delBtn);
  }

  const head = el("div", "sb-modal-head");
  const shot = mediaUrl(scene.shot || scene.image);
  head.appendChild(modalShot(shot, scene.code ?? ""));
  const info = el("div", "sb-modal-info");
  info.appendChild(modalIdRow(scene.code ?? "", [scene.date, scene.studio]));
  const title = el("h2", "sb-modal-title");
  title.textContent = sceneDisplayTitle(scene);
  title.title = scene.title ?? "";
  info.appendChild(title);
  const perf = modalChipRow(scene.performers, 7, "sb-tags--perf");
  if (perf) info.appendChild(perf);
  const score = el("div", "sb-score");
  score.appendChild(
    pill(
      metaOf(scene.status, "captured").hue,
      metaOf(scene.status, "captured").icon,
      tc(metaOf(scene.status, "captured").zh, metaOf(scene.status, "captured").en),
    ),
  );
  if (cands.length > 0) {
    score.appendChild(
      countBadge(
        "",
        BF_ICONS.search,
        cands.length,
        tc(`搜到 ${cands.length} 个候选`, `${cands.length} candidates`),
      ),
    );
    score.appendChild(
      countBadge(
        "gr",
        BF_ICONS.check,
        pass.length,
        tc(`通过筛选 ${pass.length} 个`, `${pass.length} passed`),
      ),
    );
  }
  if (wait.length > 0) {
    score.appendChild(
      countBadge(
        "cy",
        BF_ICONS.magnet,
        wait.length,
        tc(`${wait.length} 个缺清单`, `${wait.length} without list`),
      ),
    );
  }
  if (scene.reject) score.appendChild(rejectBadge(scene));
  if (scene.hold) score.appendChild(lockMark());
  if (scene.rating) {
    const rating = el("span", "sb-meta");
    rating.textContent = "★ " + (scene.rating / 20).toFixed(1);
    score.appendChild(rating);
  }
  info.appendChild(score);
  const tags = modalChipRow(scene.tags, 7);
  if (tags) info.appendChild(tags);
  if (scene.details) {
    const details = el("p", "sb-modal-details");
    details.textContent = scene.details;
    info.appendChild(details);
  }
  const actRow = el("div", "sb-modal-actions");
  actRow.append(...actions);
  info.appendChild(actRow);
  head.appendChild(info);

  const bodyWrap = el("div", "sb-modal-body");
  if (cands.length === 0 && progress === null) {
    const empty = el("div", "sb-empty");
    const toWhisparr = state.pipeline === "whisparr" && (scene.status ?? "captured") === "captured";
    empty.textContent = toWhisparr
      ? tc("尚未发送到 Whisparr。", "Not sent to Whisparr yet.")
      : tc(
          "这个场景还没有搜到资源。点「重新搜索」或等后台自动跑。",
          "No releases yet. Search now, or wait for the background pass.",
        );
    bodyWrap.appendChild(empty);
  } else {
    if (scene.reject) {
      const rejectBox = el("div", "sb-pick sb-pick--rej");
      const headRow = el("div", "sb-pick-head");
      const tag = el("span", "sb-pick-tag");
      tag.textContent = tc("已否决", "VETOED");
      headRow.append(tag, pill("re", "", tc("推送后复核不通过", "failed the post-push check")));
      const name = el("div", "sb-pick-name");
      name.textContent = scene.reject.title ?? "";
      name.title = scene.reject.title ?? "";
      const rules = el("div", "sb-meta sb-err");
      rules.textContent = tc("命中：", "hit: ") + ((scene.reject.rules ?? []).join(" / ") || "—");
      const note = el("div", "sb-meta");
      note.textContent = tc(
        "任务已从下载器删除，场景退回待推送并锁住；要哪一条请你手动重选。",
        "Removed from the downloader. The scene is back in Results and locked; pick another one yourself.",
      );
      rejectBox.append(headRow, name, rules, note);
      bodyWrap.appendChild(rejectBox);
    }
    if (progress !== null) {
      bodyWrap.appendChild(sceneSearchBox(progress));
    } else if (best) {
      const pick = el("div", "sb-pick");
      const headRow = el("div", "sb-pick-head");
      const tag = el("span", "sb-pick-tag");
      tag.textContent = tc("最佳选择", "BEST PICK");
      headRow.append(tag, pill("gr", "", tc("通过全部规则", "passed every rule")));
      const name = el("div", "sb-pick-name");
      name.textContent = best.candidate.title ?? "";
      name.title = best.candidate.title ?? "";
      const badges = el("div", "sb-row-badges");
      badges.append(...releaseBadges(best.candidate, true));
      const reasons = reasonRow(scene, best.candidate);
      const foot = el("div", "sb-pick-foot");
      const push = iconTextBtn(
        BF_ICONS.upload,
        state.busy ? tc("推送中…", "Pushing…") : tc("推送这条", "Push this one"),
        "primary",
        () => {
          void runAction(() => pushBackfill(scene.id, best.index), tc("已推送", "Pushed"));
        },
        state.busy,
      );
      const hint = el("span", "sb-meta");
      hint.textContent = tc(
        "同组内按番号 / 日期 / 标题重合度排序",
        "Ranked by code, date and title overlap",
      );
      foot.append(push, hint);
      pick.append(headRow, name, badges);
      if (reasons) pick.appendChild(reasons);
      pick.appendChild(foot);
      bodyWrap.appendChild(pick);
    }
    const groups = [
      modalGroup(tc("通过", "Passed"), "gr", BF_ICONS.check, pass, scene, bestIndex),
      modalGroup(
        tc("缺清单（磁力）", "No list (magnet)"),
        "cy",
        BF_ICONS.magnet,
        wait,
        scene,
        bestIndex,
      ),
      modalGroup(tc("待确认", "Needs a call"), "ye", BF_ICONS.alert, unk, scene, bestIndex),
      modalGroup(tc("已淘汰", "Rejected"), "tx3", BF_ICONS.x, bad, scene, bestIndex, {
        folded: rejFolded,
        onToggle: () => {
          modalFoldToggle?.();
        },
      }),
    ];
    for (const g of groups) if (g) bodyWrap.appendChild(g);
  }
  box.replaceChildren(head, bodyWrap);
}

let modalFoldToggle: (() => void) | null = null;

function openSceneDetail(sceneId: string): void {
  let rejFolded = true;
  let deleteArmed = false;
  let deleteTimer = 0;
  const disarmDelete = () => {
    deleteArmed = false;
    if (deleteTimer) {
      window.clearTimeout(deleteTimer);
      deleteTimer = 0;
    }
  };
  const body = el("div", "ssd-bf sb-modal sb-modal--detail");
  modalFoldToggle = () => {
    rejFolded = !rejFolded;
    activeModalRender?.();
  };
  showBfModal({
    label: tc("场景详情", "Scene details"),
    className: "ssd-bf-dialog ssd-bf-detail-dialog",
    body,
    onClose: disarmDelete,
    render: (box) => {
      const found = state.scenes.find((s) => s.id === sceneId);
      let scene: BackfillScene;
      if (found) {
        scene = found;
      } else {
        const row = state.progress.find((p) => p.sceneId === sceneId);
        if (!row) {
          const empty = el("div", "sb-empty");
          empty.textContent = tc("场景已不在此列表中", "This scene is no longer in the list");
          box.replaceChildren(empty);
          return;
        }
        scene = { id: sceneId };
        if (row.code !== undefined) scene.code = row.code;
        if (row.name !== undefined) scene.title = row.name;
        if (row.shot !== undefined) scene.shot = row.shot;
        if (row.status !== undefined) scene.status = row.status;
      }
      fillSceneDetail(box, scene, rejFolded, {
        armed: deleteArmed,
        onDelete: () => {
          if (!deleteArmed) {
            deleteArmed = true;
            if (deleteTimer) window.clearTimeout(deleteTimer);
            deleteTimer = window.setTimeout(() => {
              deleteTimer = 0;
              deleteArmed = false;
              if (body.isConnected) activeModalRender?.();
            }, 4000);
            activeModalRender?.();
            return;
          }
          disarmDelete();
          activeModalClose?.();
          void runAction(() => deleteBackfill([scene.id]), tc("已删除", "Deleted"));
        },
      });
    },
  });
}

function fillDownloadDetail(box: HTMLElement, row: BackfillProgressRow): void {
  const scene = state.scenes.find((s) => s.id === row.sceneId);
  const bucket = downloadBucketOf(row);
  const paused = PAUSED_STATES.has(row.state ?? "");
  const isWsp = state.pipeline === "whisparr";
  const done = bucket === "awaiting" ? 100 : pctOf(row);
  const shot = mediaUrl(row.shot || scene?.shot || scene?.image);

  const head = el("div", "sb-modal-head");
  head.appendChild(modalShot(shot, row.code || scene?.code || ""));
  const info = el("div", "sb-modal-info");
  info.appendChild(modalIdRow(row.code || scene?.code || "", [scene?.date, scene?.studio]));
  const title = el("h2", "sb-modal-title");
  const titleText = scene?.title || row.code || row.name || row.sceneId;
  title.textContent = titleText;
  title.title = titleText;
  info.appendChild(title);
  const perf = modalChipRow(scene?.performers, 7, "sb-tags--perf");
  if (perf) info.appendChild(perf);
  if (row.release) {
    const releaseLine = el("div", "sb-release-line");
    releaseLine.textContent = row.release;
    releaseLine.title = row.release;
    info.appendChild(releaseLine);
  }
  const score = el("div", "sb-score");
  score.appendChild(dlStatePill(row, bucket));
  info.appendChild(score);
  head.appendChild(info);

  const dlBody = el("div", "sb-dl-body");
  const stateRow = el("div", "sb-dl-state");
  const pctNode = el("span", "sb-dl-pct");
  pctNode.textContent = `${done}%`;
  stateRow.appendChild(pctNode);
  if (!paused) stateRow.appendChild(dlStatePill(row, bucket));
  if (row.state === "missing") {
    stateRow.appendChild(
      pill(
        "re",
        BF_ICONS.x,
        isWsp
          ? tc("Whisparr 里没有这个场景", "not in Whisparr")
          : tc("下载器里没有这个任务", "not in the downloader"),
      ),
    );
  }
  const bar = el("div", "sb-bar sb-bar--lg");
  const fill = el("i");
  fill.style.width = `${done}%`;
  bar.appendChild(fill);
  const nums = el("div", "sb-dl-nums");
  nums.append(...dlBadgeList(row, bucket, { pct: false, both: true }));
  const name = el("div", "sb-dl-name");
  name.textContent = row.name || "—";
  name.title = row.name || "";
  dlBody.append(stateRow, bar, nums, name);

  const foot = el("div", "sb-dl-foot");
  if (!isWsp && bucket !== "awaiting" && row.state !== "missing") {
    foot.append(
      iconTextBtn(
        paused ? BF_ICONS.play : BF_ICONS.pause,
        paused ? tc("继续", "Resume") : tc("暂停", "Pause"),
        paused ? "primary" : "risk",
        () => {
          void runAction(
            () => torrentBackfill(paused ? "resume" : "pause", [row.sceneId]),
            paused ? tc("已继续", "Resumed") : tc("已暂停", "Paused"),
          );
        },
        state.busy,
      ),
    );
  }
  if (bucket === "awaiting") {
    const retryLink = Boolean(row.importError);
    foot.append(
      iconTextBtn(
        retryLink ? BF_ICONS.refresh : BF_ICONS.link,
        retryLink ? tc("重试关联", "Retry link") : tc("关联", "Link"),
        "primary",
        () => {
          void runAction(() => importBackfillScene(row.sceneId), tc("已关联", "Linked"));
        },
        state.busy,
      ),
    );
  }
  if (bucket === "failed") {
    foot.append(
      iconTextBtn(
        BF_ICONS.refresh,
        tc("重试", "Retry"),
        "",
        () => {
          void runAction(() => retryBackfill(row.sceneId), tc("已重试", "Retried"));
        },
        state.busy,
      ),
    );
  }
  foot.append(
    iconTextBtn(
      BF_ICONS.trash,
      tc("删除", "Delete"),
      "warn",
      downloadDelete(row, () => activeModalClose?.()),
      state.busy,
    ),
  );
  if (!row.sceneId.startsWith("src:")) {
    foot.appendChild(
      modalLinkBtn(
        BF_ICONS.external,
        tc("打开场景", "Open scene"),
        "/scenes/" + encodeURIComponent(row.sceneId),
      ),
    );
  }

  box.replaceChildren(head, dlBody, foot);
}

function openDownloadDetail(sceneId: string): void {
  const body = el("div", "ssd-bf sb-modal sb-modal--dl");
  showBfModal({
    label: tc("下载详情", "Download details"),
    className: "ssd-bf-dialog ssd-bf-download-dialog",
    body,
    render: (box) => {
      const row = state.progress.find((p) => p.sceneId === sceneId);
      if (!row) {
        const empty = el("div", "sb-empty");
        empty.textContent = tc("下载任务已不存在", "This download task no longer exists");
        box.replaceChildren(empty);
        return;
      }
      fillDownloadDetail(box, row);
    },
  });
}

function fillHistoryDetail(box: HTMLElement, entry: BackfillHistoryEntry): void {
  const meta = metaOf(entry.kind === "linked" ? "linked" : "deleted");
  const head = el("div", "sb-modal-head");
  head.appendChild(modalShot(mediaUrl(entry.image), entry.code ?? ""));
  const info = el("div", "sb-modal-info");
  info.appendChild(modalIdRow(entry.code ?? "", [entry.date, entry.studio]));
  const title = el("h2", "sb-modal-title");
  const titleText = historyTitle(entry);
  title.textContent = titleText;
  title.title = titleText;
  info.appendChild(title);
  const perf = modalChipRow(entry.performers, 7, "sb-tags--perf");
  if (perf) info.appendChild(perf);
  const score = el("div", "sb-score");
  score.appendChild(pill(meta.hue, meta.icon, tc(meta.zh, meta.en)));
  const mediaPill = historyMediaPill(entry);
  if (mediaPill) score.appendChild(mediaPill);
  info.appendChild(score);
  head.appendChild(info);

  const bodyWrap = el("div", "sb-dl-body");
  const nums = el("div", "sb-dl-nums");
  nums.append(...historyBadges(entry));
  const time = el("div", "sb-meta");
  time.textContent = tc("记录时间：", "Recorded: ") + fmtAt(Number(entry.at) || 0);
  const mediaLines = historyMediaLines(entry);
  if (entry.release) {
    const release = el("div", "sb-dl-name");
    release.textContent = entry.release;
    release.title = entry.release;
    bodyWrap.append(nums, release, time, ...mediaLines);
  } else {
    bodyWrap.append(nums, time, ...mediaLines);
  }

  const foot = el("div", "sb-dl-foot");
  if (entry.sceneId && !entry.sceneId.startsWith("src:")) {
    foot.appendChild(
      modalLinkBtn(
        BF_ICONS.external,
        tc("打开场景", "Open scene"),
        "/scenes/" + encodeURIComponent(entry.sceneId),
      ),
    );
  }
  if (entry.kind === "deleted") {
    const dup = isAlreadySubscribed(entry, state.scenes);
    const again = iconTextBtn(
      BF_ICONS.plus,
      tc("重新订阅", "Resubscribe"),
      "primary",
      () => {
        if (dup) return;
        void runAction(() => resubscribeBackfill(entry), tc("已重新订阅", "Resubscribed"));
      },
      state.busy || dup,
    );
    again.title = dup ? tc("已在订阅中", "Already subscribed") : "";
    foot.appendChild(again);
  }
  foot.appendChild(
    iconTextBtn(
      BF_ICONS.trash,
      tc("删除记录", "Delete record"),
      "warn",
      historyDelete(entry, () => activeModalClose?.()),
      state.busy,
    ),
  );

  box.replaceChildren(head, bodyWrap, foot);
}

function openHistoryDetail(entry: BackfillHistoryEntry): void {
  const body = el("div", "ssd-bf sb-modal sb-modal--dl sb-modal--history");
  const key =
    entry.kind === "linked" && entry.sceneId
      ? "linked:" + entry.sceneId
      : "deleted:" + String(entry.at) + ":" + (entry.sceneId ?? historyKeyOf(entry));
  showBfModal({
    label: tc("记录详情", "Record details"),
    className: "ssd-bf-dialog ssd-bf-download-dialog",
    body,
    render: (box) => {
      const fresh =
        state.history.find((h) => {
          const k =
            h.kind === "linked" && h.sceneId
              ? "linked:" + h.sceneId
              : "deleted:" + String(h.at) + ":" + (h.sceneId ?? historyKeyOf(h));
          return k === key;
        }) ?? entry;
      fillHistoryDetail(box, fresh);
    },
  });
}

// ── 下载子 tab ──────────────────────────────────────────────────────────────

const DL_GROUPS: readonly {
  id: string;
  hue: string;
  icon: string;
  zh: string;
  en: string;
}[] = [
  { id: "downloading", hue: "cy", icon: BF_ICONS.download, zh: "下载中", en: "Downloading" },
  { id: "paused", hue: "or", icon: BF_ICONS.pause, zh: "暂停", en: "Paused" },
  { id: "awaiting", hue: "bl", icon: BF_ICONS.link, zh: "待关联", en: "To link" },
  { id: "failed", hue: "re", icon: BF_ICONS.alert, zh: "失败 / 任务丢失", en: "Failed / lost" },
];

const PAUSED_STATES = new Set(["pausedDL", "pausedUP", "stoppedDL", "stoppedUP"]);

function pctOf(row: BackfillProgressRow): number {
  const pct = Math.round((Number(row.progress) || 0) * 100);
  return Math.max(0, Math.min(100, pct));
}

function fmtEta(eta: number | undefined): string {
  const seconds = Number(eta) || 0;
  if (seconds <= 0) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)}h`;
  return `${(seconds / 86400).toFixed(1)}d`;
}

function epochMs(value: number | undefined): number {
  const n = Number(value) || 0;
  return n > 0 && n < 1e12 ? n * 1000 : n;
}

function fmtAt(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dlStatePill(row: BackfillProgressRow, bucket: string): HTMLElement {
  // 自动入库/手动关联失败优先于下载器状态展示（待关联组也适用），用红色关联图标
  if (row.importError || row.importFails) {
    return pill("re", BF_ICONS.link, tc("关联失败", "Link failed"));
  }
  if (bucket === "failed") {
    if (row.state === "missing") {
      const meta = metaOf("missing");
      return pill(meta.hue, meta.icon, tc("任务丢失", "Lost"));
    }
    return pill("re", BF_ICONS.alert, tc("失败", "Failed"));
  }
  if (bucket === "awaiting") return pill("bl", BF_ICONS.link, tc("待关联", "To link"));
  if (bucket === "paused") return pill("ye", BF_ICONS.pause, tc("已暂停", "Paused"));
  switch (row.state) {
    case "queuedDL":
      return pill("cy", BF_ICONS.clock, tc("排队中", "Queued"));
    case "forcedMetaDL":
    case "metaDL":
      return pill("cy", BF_ICONS.magnet, tc("取元数据", "Metadata"));
    case "checkingDL":
    case "checkingResumeData":
    case "allocating":
    case "moving":
      return pill("tx2", BF_ICONS.refresh, tc("校验中", "Checking"));
    case "stalledDL":
      return pill("or", BF_ICONS.heartbeat, tc("无进度", "No progress"));
    default:
      return pill("cy", BF_ICONS.download, tc("下载中", "Downloading"));
  }
}

interface DlBadgeOpts {
  /** 是否显示百分比徽章（卡片封面已有百分比，不重复） */
  pct?: boolean;
  /** 文件大小显示「已下载 / 总大小」（下载弹窗） */
  both?: boolean;
  /** 列表行/卡片是否带分辨率徽章 */
  resolution?: boolean;
  /** 列表行顺序：百分比、分辨率前置 */
  row?: boolean;
}

/** 下载徽章与原版 SF dlBadges 同源：大小 / 速度 / 剩余 / 日期 + 百分比 / 做种 */
function dlBadgeList(
  row: BackfillProgressRow,
  bucket: string,
  opts: DlBadgeOpts = {},
): HTMLElement[] {
  const out: HTMLElement[] = [];
  const ready = bucket === "awaiting";
  const showPct = opts.pct !== false;
  if (opts.row) {
    if (!ready && showPct) {
      out.push(
        badge("cy", `${pctOf(row)}%`, tc(`已下载 ${pctOf(row)}%`, `${pctOf(row)}% downloaded`)),
      );
    }
    if (row.resolution) out.push(resBadgeNode(row.resolution, false));
  }
  if (row.size) {
    const sizeText =
      opts.both && !ready && Number(row.downloaded) > 0
        ? `${formatSize(Number(row.downloaded))} / ${formatSize(row.size)}`
        : formatSize(row.size);
    out.push(badge("", sizeText, tc("文件大小", "Size")));
  }
  if (!ready && (Number(row.dlspeed) || 0) > 0) {
    out.push(badgeIco("", BF_ICONS.download, formatSpeed(row.dlspeed), tc("下载速度", "Speed")));
  }
  if (!ready && (Number(row.eta) || 0) > 0) {
    out.push(badgeIco("", BF_ICONS.hourglass, fmtEta(row.eta), tc("预计剩余", "Time left")));
  }
  const at = epochMs(ready ? row.readyAt || row.pushedAt : row.pushedAt);
  const db = dateBadge(at, ready ? "进入待关联：" : "进入下载：", ready ? "Ready: " : "Added: ");
  if (db) out.push(db);
  if (!opts.row && !ready && showPct) {
    out.push(
      badge("cy", `${pctOf(row)}%`, tc(`已下载 ${pctOf(row)}%`, `${pctOf(row)}% downloaded`)),
    );
  }
  if (row.seeders !== undefined) {
    out.push(
      badgeIco(
        "",
        BF_ICONS.seed,
        String(row.seeders),
        tc(`做种 ${row.seeders} 个`, `${row.seeders} seeders`),
      ),
    );
  }
  return out;
}

function downloadDelete(row: BackfillProgressRow, onDone?: () => void): () => void {
  return () => {
    const bucket = downloadBucketOf(row);
    const live = bucket === "downloading" || bucket === "paused";
    const missing = row.state === "missing";
    const linkFailed = Boolean(row.importError || row.importFails);
    const title = live
      ? tc("删除任务并删除文件？", "Delete task and files?")
      : tc("删除这个任务？", "Delete this task?");
    const body = live
      ? tc(
          "会删除插件任务和下载器任务，并同时删除磁盘文件，然后移入「记录 · 已删除」。",
          "The plugin task and downloader task are removed together with the files on disk, then moved to History · Deleted.",
        )
      : missing
        ? tc(
            "下载器里已经没有这个任务：只删除插件任务，不会删除磁盘文件，然后移入「记录 · 已删除」。",
            "The task is already gone from the downloader: only the plugin record is removed, files on disk are kept, and it moves to History · Deleted.",
          )
        : linkFailed
          ? tc(
              "只会删除插件任务和下载器任务，不会删除磁盘文件，然后移入「记录 · 已删除」。",
              "Only the plugin task and downloader task are removed; files on disk are kept. It moves to History · Deleted.",
            )
          : tc(
              "只删除插件任务（及仍在的下载器任务），不会删除磁盘文件，然后移入「记录 · 已删除」。",
              "Only the plugin task (and the downloader task if still present) is removed; files on disk are kept. It moves to History · Deleted.",
            );
    void confirmDialog(title, body, tc("删除", "Delete")).then((ok) => {
      if (!ok) return;
      onDone?.();
      void runAction(() => deleteBackfill([row.sceneId]), tc("已删除", "Deleted"));
    });
  };
}

function downloadCard(
  row: BackfillProgressRow,
  bucket: string,
  scene: BackfillScene | undefined,
): HTMLElement {
  const pct = pctOf(row);
  const cover = coverOf({
    shot: mediaUrl(row.shot || scene?.shot || scene?.image),
    placeholder: row.code ?? "—",
    pillNode: dlStatePill(row, bucket),
    term: searchBadge(scene ?? { id: row.sceneId }),
    termTitle: row.name ?? "",
    prog: bucket === "awaiting" ? null : pct,
    date: scene?.date ?? "",
  });
  const body: Node[] = [];
  const title = el("div", "sb-tile-title ");
  const head = scene?.title || row.code || row.name || row.sceneId;
  title.textContent = head;
  title.title = head;
  body.push(title);
  if (row.name) {
    const name = el("div", "sb-meta ");
    name.textContent = row.name;
    name.title = row.name;
    body.push(name);
  }
  const badges = el("div", "sb-score");
  badges.append(...dlBadgeList(row, bucket, { pct: false }));
  body.push(badges);
  if (row.error || row.importError) {
    const failText = bfErrorText(row.importError || row.error);
    const fail = el("div", "sb-fail");
    fail.textContent = failText;
    fail.title = failText;
    body.push(fail);
  }
  const foot: Node[] = [];
  const isWsp = state.pipeline === "whisparr";
  if (!isWsp && (bucket === "downloading" || bucket === "paused")) {
    const paused = bucket === "paused";
    foot.push(
      iconBtn(
        paused ? BF_ICONS.play : BF_ICONS.pause,
        paused ? tc("继续", "Resume") : tc("暂停", "Pause"),
        () => {
          void runAction(
            () => torrentBackfill(paused ? "resume" : "pause", [row.sceneId]),
            paused ? tc("已继续", "Resumed") : tc("已暂停", "Paused"),
          );
        },
        paused ? "hv-acc" : "hv-risk",
      ),
    );
  }
  if (bucket === "awaiting") {
    const retryLink = Boolean(row.importError);
    foot.push(
      iconTextBtn(
        retryLink ? BF_ICONS.refresh : BF_ICONS.link,
        retryLink ? tc("重试关联", "Retry link") : tc("关联", "Link"),
        "primary",
        () => {
          void runAction(() => importBackfillScene(row.sceneId), tc("已关联", "Linked"));
        },
      ),
    );
  }
  if (bucket === "failed") {
    foot.push(
      iconBtn(BF_ICONS.refresh, tc("重试", "Retry"), () => {
        void runAction(() => retryBackfill(row.sceneId));
      }),
    );
  }
  foot.push(iconBtn(BF_ICONS.trash, tc("删除", "Delete"), downloadDelete(row), "hv-warn"));
  return tile(cover, body, foot, pickOpts(`bf:dl:${row.sceneId}`), () =>
    openDownloadDetail(row.sceneId),
  );
}

function downloadRow(
  row: BackfillProgressRow,
  bucket: string,
  scene: BackfillScene | undefined,
): HTMLElement {
  const pct = pctOf(row);
  const titleText = scene?.title || row.code || row.name || row.sceneId;
  const actions: Node[] = [];
  const isWsp = state.pipeline === "whisparr";
  if (!isWsp && (bucket === "downloading" || bucket === "paused")) {
    const paused = bucket === "paused";
    actions.push(
      iconBtn(
        paused ? BF_ICONS.play : BF_ICONS.pause,
        paused ? tc("继续", "Resume") : tc("暂停", "Pause"),
        () => {
          void runAction(
            () => torrentBackfill(paused ? "resume" : "pause", [row.sceneId]),
            paused ? tc("已继续", "Resumed") : tc("已暂停", "Paused"),
          );
        },
        paused ? "hv-acc" : "hv-risk",
      ),
    );
  }
  if (bucket === "awaiting") {
    const retryLink = Boolean(row.importError);
    actions.push(
      iconBtn(
        retryLink ? BF_ICONS.refresh : BF_ICONS.link,
        retryLink ? tc("重试关联", "Retry link") : tc("关联", "Link"),
        () => {
          void runAction(() => importBackfillScene(row.sceneId), tc("已关联", "Linked"));
        },
        "is-acc",
      ),
    );
  }
  if (bucket === "failed") {
    actions.push(
      iconBtn(BF_ICONS.refresh, tc("重试", "Retry"), () => {
        void runAction(() => retryBackfill(row.sceneId));
      }),
    );
  }
  actions.push(iconBtn(BF_ICONS.trash, tc("删除", "Delete"), downloadDelete(row), "hv-warn"));
  return rowOf({
    shot: mediaUrl(row.shot || scene?.shot || scene?.image),
    code: row.code ?? "",
    title: titleText,
    sub: "",
    release:
      row.importError || row.error
        ? bfErrorText(row.importError || row.error)
        : row.release || row.name || "",
    prog: bucket === "awaiting" ? null : pct,
    state: dlStatePill(row, bucket),
    badges: dlBadgeList(row, bucket, { row: true, resolution: true }),
    actions,
    pick: pickOpts(`bf:dl:${row.sceneId}`),
    onOpen: () => openDownloadDetail(row.sceneId),
  });
}

function renderDownloads(barHost: HTMLElement): HTMLElement {
  const wrap = el("div", "ssd-bf-panel");
  const sceneById: Record<string, BackfillScene> = {};
  for (const scene of state.scenes) sceneById[scene.id] = scene;
  const rows = filterProgressByQuery(state.progress, sceneById, state.query);
  const buckets: Record<string, BackfillProgressRow[]> = {
    downloading: [],
    paused: [],
    awaiting: [],
    failed: [],
  };
  for (const row of rows) {
    const bucket = downloadBucketOf(row);
    if (bucket === "missing" || bucket === "failed") buckets.failed?.push(row);
    else buckets[bucket]?.push(row);
  }
  const conn = el("span", "sb-conn" + (state.connOk ? " is-ok" : " is-bad"));
  conn.appendChild(el("span", "sb-dot"));
  const connText = el("span", "sb-conn-text");
  const dlName = state.downloader || "qBittorrent";
  if (state.connOk) {
    const full = el("span", "sb-conn-full");
    full.textContent = tc(`${dlName} 已连接`, `${dlName} connected`);
    const short = el("span", "sb-conn-short");
    short.textContent = tc("已连接", "Connected");
    connText.append(full, short);
  } else {
    connText.textContent =
      tc(`${dlName} 连接失败：`, `${dlName} connection failed: `) +
      (bfErrorText(state.connError, true) || "—");
  }
  conn.appendChild(connText);

  const liveRows = state.progress.filter((row) => {
    const bucket = downloadBucketOf(row);
    return bucket === "downloading" || bucket === "paused";
  });
  const liveIds = liveRows.map((row) => row.sceneId);
  const anyMissing = state.progress.some((row) => row.ready !== true && row.state === "missing");
  const isWsp = state.pipeline === "whisparr";
  const bulkActions: Node[] = [];
  if (!isWsp) {
    bulkActions.push(
      iconTextBtn(
        BF_ICONS.play,
        tc("启动", "Start"),
        "primary",
        () => {
          void runAction(
            () => torrentBackfill("resume", liveIds),
            tc(`已继续 ${liveIds.length} 个任务`, `Resumed ${liveIds.length} task(s)`),
          );
        },
        liveIds.length === 0,
      ),
    );
    bulkActions.push(
      iconTextBtn(
        BF_ICONS.pause,
        tc("暂停", "Pause"),
        "",
        () => {
          void runAction(
            () => torrentBackfill("pause", liveIds),
            tc(`已暂停 ${liveIds.length} 个任务`, `Paused ${liveIds.length} task(s)`),
          );
        },
        liveIds.length === 0,
      ),
    );
  }
  bulkActions.push(
    iconTextBtn(
      BF_ICONS.trash,
      tc("移除", "Remove"),
      "danger",
      () => {
        void confirmDialog(
          tc("移除任务丢失？", "Remove lost tasks?"),
          tc(
            "会清理下载器里已不存在的任务记录，并把对应场景放回候选。不会删除磁盘文件。",
            "Records whose torrent is gone from the downloader are cleared and their scenes return to picking. No files are deleted.",
          ),
          tc("移除", "Remove"),
        ).then((ok) => {
          if (ok) {
            void runAction(
              () => torrentBackfill("remove_missing"),
              tc("已移除任务丢失", "Lost tasks removed"),
            );
          }
        });
      },
      !anyMissing,
    ),
  );
  barHost.appendChild(listBar(conn, bulkActions));

  const total = rows.length;
  if (total === 0) {
    const empty = el("div", "sb-empty");
    empty.textContent =
      state.query.trim() !== ""
        ? tc("没有匹配的条目", "No matching items")
        : tc("没有下载任务", "No downloads");
    wrap.appendChild(empty);
    return wrap;
  }
  for (const group of DL_GROUPS) {
    const items = buckets[group.id] ?? [];
    if (items.length === 0) continue;
    const section = el("section", "sb-group");
    section.appendChild(
      groupHead(
        `downloads:${group.id}`,
        group.hue,
        group.icon,
        tc(group.zh, group.en),
        items.length,
      ),
    );
    if (state.folded[`downloads:${group.id}`] === true) {
      wrap.appendChild(section);
      continue;
    }
    if (state.mode === "list") {
      const list = rowsContainer();
      for (const row of items) list.appendChild(downloadRow(row, group.id, sceneById[row.sceneId]));
      section.appendChild(list);
    } else {
      const list = cardsContainer();
      for (const row of items)
        list.appendChild(downloadCard(row, group.id, sceneById[row.sceneId]));
      section.appendChild(list);
    }
    wrap.appendChild(section);
  }
  return wrap;
}

function textMeta(text: string): HTMLElement {
  const node = el("span", "sb-meta");
  node.textContent = text;
  return node;
}

// ── 记录子 tab ──────────────────────────────────────────────────────────────

function historyTitle(entry: BackfillHistoryEntry): string {
  return sceneDisplayTitle({
    code: entry.code,
    title: entry.title,
    id: entry.sceneId || historyKeyOf(entry),
  });
}

function historySub(entry: BackfillHistoryEntry): string {
  return (
    [(entry.performers ?? []).join(" / "), entry.date, entry.studio]
      .filter((x) => typeof x === "string" && x !== "")
      .join(" · ") || "—"
  );
}

function historyBadges(entry: BackfillHistoryEntry): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (entry.resolution) out.push(resBadgeNode(entry.resolution, false));
  if (entry.size) out.push(badge("", formatSize(entry.size), tc("文件大小", "Size")));
  const at = epochMs(entry.at);
  const db = dateBadge(at, "记录时间：", "Recorded: ");
  if (db) out.push(db);
  if (entry.deletedFrom) {
    out.push(badge("tx3", tc("删除前：", "From: ") + entry.deletedFrom));
  }
  if (entry.reason) {
    out.push(badge("tx3", tc("原因：", "Reason: ") + entry.reason));
  }
  return out;
}

function mediaOptionOn(
  m: BackfillLinkMedia,
  key: "cover" | "shots" | "gallery" | "group",
): boolean {
  return m.options ? m.options[key] === true : true;
}

function mediaTooltip(m: BackfillLinkMedia | undefined): string {
  if (!m) return "";
  if (m.status === "failed") return m.error || tc("媒体保存失败", "Media save failed");
  if (m.status === "skipped") return m.error || tc("没有可保存的媒体", "No media to save");
  if (m.status !== "done") return "";
  const parts: string[] = [];
  const n = Number(m.shots?.done) || 0;
  if (mediaOptionOn(m, "shots") && n > 0) parts.push(tc(`剧照 ${n} 张`, `${n} shots`));
  if (mediaOptionOn(m, "cover") && m.cover === "ok") parts.push(tc("海报", "cover"));
  if (mediaOptionOn(m, "gallery") && m.gallery === "ok") parts.push(tc("图库", "gallery"));
  if (mediaOptionOn(m, "group") && m.group === "ok") parts.push(tc("合集", "group"));
  return parts.join("·");
}

/** 记录卡片 / 列表行 / 详情弹窗上的媒体任务状态徽章（只挂 linked 记录） */
function historyMediaPill(entry: BackfillHistoryEntry): HTMLElement | null {
  if (entry.kind !== "linked" || !entry.media) return null;
  const meta = linkMediaBadge(entry.media.status);
  if (!meta) return null;
  const icon =
    meta.status === "queued"
      ? BF_ICONS.clock
      : meta.status === "running"
        ? BF_ICONS.refresh
        : meta.status === "done"
          ? BF_ICONS.check
          : meta.status === "failed"
            ? BF_ICONS.alert
            : "";
  return pill(meta.hue, icon, tc(meta.zh, meta.en), mediaTooltip(entry.media));
}

/** 记录详情里的媒体任务明细（只展示入队时开启的保存项与失败原因） */
function historyMediaLines(entry: BackfillHistoryEntry): HTMLElement[] {
  if (entry.kind !== "linked" || !entry.media) return [];
  const m = entry.media;
  if (linkMediaBadge(m.status) === null) return [];
  const done = Number(m.shots?.done) || 0;
  const total = Number(m.shots?.total) || 0;
  const parts: string[] = [];
  if (mediaOptionOn(m, "shots")) {
    let shotsText: string;
    if (m.status === "queued") shotsText = tc("剧照：排队中", "Shots: queued");
    else if (m.status === "running") {
      shotsText = tc("剧照：保存中", "Shots: saving") + (total > 0 ? `（${done}/${total}）` : "");
    } else if (m.status === "done") shotsText = tc(`剧照：${done} 张`, `Shots: ${done}`);
    else if (m.status === "skipped") shotsText = tc("剧照：无来源", "Shots: no source");
    else
      shotsText = tc("剧照：保存失败", "Shots: failed") + (total > 0 ? `（${done}/${total}）` : "");
    parts.push(shotsText);
  } else if (m.status === "queued") parts.push(tc("媒体：排队中", "Media: queued"));
  else if (m.status === "running") parts.push(tc("媒体：保存中", "Media: saving"));
  else if (m.status === "failed") parts.push(tc("媒体：保存失败", "Media: failed"));
  if (mediaOptionOn(m, "cover")) {
    if (m.cover === "ok") parts.push(tc("海报：已保存", "Cover: saved"));
    else if (m.cover === "failed") parts.push(tc("海报：失败", "Cover: failed"));
    else if (m.cover === "none") parts.push(tc("海报：无来源", "Cover: no source"));
  }
  if (mediaOptionOn(m, "gallery")) {
    if (m.gallery === "ok") parts.push(tc("图库：已建", "Gallery: created"));
    else if (m.gallery === "skipped") parts.push(tc("图库：已跳过", "Gallery: skipped"));
    else if (m.gallery === "failed") parts.push(tc("图库：失败", "Gallery: failed"));
  }
  if (mediaOptionOn(m, "group")) {
    if (m.group === "ok") parts.push(tc("合集：已关联", "Group: linked"));
    else if (m.group === "skipped") parts.push(tc("合集：已存在", "Group: existing"));
    else if (m.group === "failed") parts.push(tc("合集：失败", "Group: failed"));
    else if (m.group === "none") parts.push(tc("合集：无系列", "Group: no series"));
  }
  const out: HTMLElement[] = [];
  if (parts.length > 0) {
    const line = el("div", "sb-meta");
    line.textContent = parts.join(" · ");
    out.push(line);
  }
  if (m.error && (m.status === "failed" || m.status === "skipped")) {
    const err = el("div", "sb-fail");
    err.textContent = m.error;
    err.title = m.error;
    out.push(err);
  }
  return out;
}

function historyDelete(entry: BackfillHistoryEntry, onDone?: () => void): () => void {
  return () => {
    void confirmDialog(
      tc("删除这条记录？", "Delete this record?"),
      tc(
        "只从「记录」里移除，不会删除场景、订阅或磁盘文件。",
        "Removed from History only; scenes, subscriptions, and disk files are kept.",
      ),
      tc("删除", "Delete"),
    ).then((ok) => {
      if (!ok) return;
      onDone?.();
      void runAction(() => deleteBackfillHistory(entry), tc("记录已删除", "Record deleted"));
    });
  };
}

function historyActions(entry: BackfillHistoryEntry): Node[] {
  const actions: Node[] = [];
  if (entry.kind === "linked" && entry.sceneId && !entry.sceneId.startsWith("src:")) {
    actions.push(
      iconLinkBtn(
        BF_ICONS.external,
        tc("打开场景", "Open scene"),
        "/scenes/" + encodeURIComponent(entry.sceneId),
      ),
    );
  } else if (entry.kind === "deleted") {
    const dup = isAlreadySubscribed(entry, state.scenes);
    const again = iconBtn(
      BF_ICONS.refresh,
      dup ? tc("已在订阅中", "Already subscribed") : tc("重新订阅", "Resubscribe"),
      () => {
        if (dup) return;
        void runAction(() => resubscribeBackfill(entry), tc("已重新订阅", "Resubscribed"));
      },
      "",
      dup,
    );
    actions.push(again);
  }
  actions.push(
    iconBtn(BF_ICONS.trash, tc("删除记录", "Delete record"), historyDelete(entry), "hv-warn"),
  );
  return actions;
}

function historyCover(entry: BackfillHistoryEntry): HTMLElement {
  const kind = entry.kind === "linked" ? "linked" : "deleted";
  const meta = metaOf(kind);
  return coverOf({
    shot: mediaUrl(entry.image),
    placeholder: entry.code ?? "—",
    pillNode: pill(meta.hue, meta.icon, tc(meta.zh, meta.en)),
    term: entry.code ?? "",
    date: entry.date ?? "",
  });
}

function historyPick(entry: BackfillHistoryEntry) {
  return pickOpts(`bf:hist:${historySelectId(entry)}`);
}

function historyCard(entry: BackfillHistoryEntry): HTMLElement {
  const body: Node[] = [];
  const title = el("div", "sb-tile-title ");
  title.textContent = historyTitle(entry);
  title.title = historyTitle(entry);
  body.push(title, textMeta(historySub(entry)));
  if (entry.release) {
    const release = el("div", "sb-meta ");
    release.textContent = entry.release;
    release.title = entry.release;
    body.push(release);
  }
  const badges = historyBadges(entry);
  const mediaPill = historyMediaPill(entry);
  const allBadges = mediaPill ? [mediaPill, ...badges] : badges;
  if (allBadges.length > 0) {
    const score = el("div", "sb-score");
    score.append(...allBadges);
    body.push(score);
  }
  return tile(historyCover(entry), body, historyActions(entry), historyPick(entry), () =>
    openHistoryDetail(entry),
  );
}

function historyRowBase(entry: BackfillHistoryEntry): HTMLElement {
  const kind = entry.kind === "linked" ? "linked" : "deleted";
  const meta = metaOf(kind);
  const mediaPill = historyMediaPill(entry);
  const badges = historyBadges(entry);
  return rowOf({
    shot: mediaUrl(entry.image),
    code: entry.code ?? "",
    title: historyTitle(entry),
    sub: historySub(entry),
    release: entry.release ?? "",
    state: pill(meta.hue, meta.icon, tc(meta.zh, meta.en)),
    badges: mediaPill ? [mediaPill, ...badges] : badges,
    actions: historyActions(entry),
    pick: historyPick(entry),
    onOpen: () => openHistoryDetail(entry),
  });
}

function historyRow(entry: BackfillHistoryEntry): HTMLElement {
  const row = historyRowBase(entry);
  row.classList.add("sb-row--hist");
  return row;
}

function renderHistory(barHost: HTMLElement): HTMLElement {
  const wrap = el("div", "ssd-bf-panel");
  const counts = historyCounts(state.history);
  const seg = el("div", "sb-seg");
  const segments: [string, "all" | "linked" | "deleted", string, number][] = [
    ["all", "all", tc("全部", "All"), counts.all],
    ["linked", "linked", tc("已关联", "Linked"), counts.linked],
    ["deleted", "deleted", tc("已删除", "Deleted"), counts.deleted],
  ];
  for (const [key, kind, label, n] of segments) {
    const b = el("button", "sb-segb" + (state.historyKind === kind ? " is-on" : ""));
    b.type = "button";
    b.dataset.kind = key;
    b.append(document.createTextNode(label + " "), el("b"));
    const strong = b.querySelector("b");
    if (strong) strong.textContent = String(n);
    b.addEventListener("click", () => {
      if (viewOpts.selecting === true) viewOpts.onExitSelect?.();
      state.historyKind = kind;
      state.historyShown = HISTORY_PAGE;
      paint();
    });
    seg.appendChild(b);
  }
  barHost.appendChild(listBar(seg));

  const filtered = filterHistory(state.history, state.historyKind, state.query);
  if (filtered.length === 0) {
    const empty = el("div", "sb-empty");
    empty.textContent =
      state.history.length === 0
        ? tc("还没有记录", "No history yet")
        : tc("没有匹配的条目", "No matching items");
    wrap.appendChild(empty);
    return wrap;
  }
  const shown = filtered.slice(0, state.historyShown);
  for (const group of groupHistoryByDate(shown)) {
    const section = el("section", "sb-group");
    const groupLabel =
      group.label === "今天"
        ? tc("今天", "Today")
        : group.label === "昨天"
          ? tc("昨天", "Yesterday")
          : group.label === "近 7 天"
            ? tc("近 7 天", "Last 7 days")
            : group.label;
    section.appendChild(
      groupHead(`history:${group.label}`, "tx3", BF_ICONS.calendar, groupLabel, group.items.length),
    );
    if (state.folded[`history:${group.label}`] === true) {
      wrap.appendChild(section);
      continue;
    }
    if (state.mode === "list") {
      const list = rowsContainer();
      for (const entry of group.items) list.appendChild(historyRow(entry));
      section.appendChild(list);
    } else {
      const list = cardsContainer();
      for (const entry of group.items) list.appendChild(historyCard(entry));
      section.appendChild(list);
    }
    wrap.appendChild(section);
  }
  if (filtered.length > shown.length) {
    const moreWrap = el("div", "ssd-bf-more");
    moreWrap.appendChild(
      btn(
        tc(
          `显示更多（还有 ${filtered.length - shown.length} 条）`,
          `Show more (${filtered.length - shown.length} left)`,
        ),
        "",
        () => {
          state.historyShown += HISTORY_PAGE;
          paint();
        },
      ),
    );
    wrap.appendChild(moreWrap);
  }
  return wrap;
}

// ── 多选动作（对齐 SB 原版）──────────────────────────────────────────────

function selectionKeysOf(keys: readonly string[], prefix: string): string[] {
  return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
}

export function backfillSelectionActions(keys: readonly string[]): BackfillSelectionAction[] {
  const actions: BackfillSelectionAction[] = [];
  if (state.tab === "subs") {
    const ids = selectionKeysOf(keys, "bf:sub:");
    const byId = new Map(state.scenes.map((scene) => [scene.id, scene]));
    const scenes = ids.map((id) => byId.get(id)).filter((s): s is BackfillScene => s !== undefined);
    const allMatched = scenes.length > 0 && scenes.every((scene) => scene.status === "matched");
    const allOther = scenes.length > 0 && scenes.every((scene) => scene.status !== "matched");
    const isWsp = state.pipeline === "whisparr";
    if (allMatched) {
      actions.push({
        key: "push",
        label: tc("推送", "Push"),
        icon: BF_ICONS.upload,
        variant: "primary",
        disabled: state.busy,
        run: () =>
          runAction(
            async () => {
              for (const scene of scenes) {
                await pushBackfill(scene.id, bestCandidate(scene)?.index ?? 0);
              }
            },
            tc(`已推送 ${scenes.length} 条`, `Pushed ${scenes.length} item(s)`),
          ),
      });
    } else if (allOther && !isWsp) {
      actions.push({
        key: "search",
        label: tc("搜索", "Search"),
        icon: BF_ICONS.search,
        variant: "primary",
        disabled: state.busy,
        run: () =>
          runAction(
            async () => {
              for (const scene of scenes) await searchBackfill(scene.id);
            },
            tc(`已搜索 ${scenes.length} 条`, `Searched ${scenes.length} item(s)`),
          ),
      });
    }
    actions.push({
      key: "delete",
      label: tc("删除", "Delete"),
      icon: BF_ICONS.trash,
      variant: "danger",
      disabled: state.busy || ids.length === 0,
      run: () => {
        if (ids.length === 0) return Promise.resolve(false);
        return runAction(
          () => deleteBackfill(ids),
          tc(`已删除 ${ids.length} 条`, `Deleted ${ids.length} item(s)`),
        );
      },
    });
    return actions;
  }
  if (state.tab === "history") {
    const ids = selectionKeysOf(keys, "bf:hist:");
    const wanted = new Set(ids);
    const entries = state.history.filter((entry) => wanted.has(historySelectId(entry)));
    const allDeleted = entries.length > 0 && entries.every((entry) => entry.kind === "deleted");
    if (allDeleted) {
      const actionable = entries.filter((entry) => !isAlreadySubscribed(entry, state.scenes));
      actions.push({
        key: "resubscribe",
        label: tc("重新订阅", "Resubscribe"),
        icon: BF_ICONS.refresh,
        variant: "primary",
        disabled: state.busy || actionable.length === 0,
        run: () => {
          if (actionable.length === 0) return Promise.resolve(false);
          return runAction(
            async () => {
              for (const entry of actionable) await resubscribeBackfill(entry);
            },
            tc(`已重新订阅 ${actionable.length} 条`, `Resubscribed ${actionable.length} item(s)`),
          );
        },
      });
    }
    actions.push({
      key: "delete",
      label: tc("删除", "Delete"),
      icon: BF_ICONS.trash,
      variant: "danger",
      disabled: state.busy || entries.length === 0,
      run: async () => {
        if (entries.length === 0) return false;
        const ok = await confirmDialog(
          entries.length === 1
            ? tc("删除这条记录？", "Delete this record?")
            : tc(
                `删除选中的 ${entries.length} 条记录？`,
                `Delete ${entries.length} selected records?`,
              ),
          tc(
            "只从「记录」里移除，不会删除场景、订阅或磁盘文件。",
            "Removed from History only; scenes, subscriptions, and disk files are kept.",
          ),
          tc("删除", "Delete"),
        );
        if (!ok) return false;
        return runAction(
          async () => {
            for (const entry of entries) await deleteBackfillHistory(entry);
          },
          tc(`已删除 ${entries.length} 条记录`, `Deleted ${entries.length} record(s)`),
        );
      },
    });
    return actions;
  }
  if (state.tab === "downloads") {
    const ids = selectionKeysOf(keys, "bf:dl:");
    const wanted = new Set(ids);
    const rows = state.progress.filter((row) => wanted.has(row.sceneId));
    const validIds = rows.map((row) => row.sceneId);
    const buckets = new Set(rows.map((row) => downloadBucketOf(row)));
    if (rows.length > 0 && buckets.size === 1) {
      const bucket = [...buckets][0];
      const isWsp = state.pipeline === "whisparr";
      if (bucket === "downloading" && !isWsp) {
        actions.push({
          key: "pause",
          label: tc("暂停", "Pause"),
          icon: BF_ICONS.pause,
          variant: "ghost",
          disabled: state.busy,
          run: () =>
            runAction(
              () => torrentBackfill("pause", validIds),
              tc(`已暂停 ${validIds.length} 个任务`, `Paused ${validIds.length} task(s)`),
            ),
        });
      } else if (bucket === "paused" && !isWsp) {
        actions.push({
          key: "resume",
          label: tc("启动", "Start"),
          icon: BF_ICONS.play,
          variant: "primary",
          disabled: state.busy,
          run: () =>
            runAction(
              () => torrentBackfill("resume", validIds),
              tc(`已继续 ${validIds.length} 个任务`, `Resumed ${validIds.length} task(s)`),
            ),
        });
      } else if (bucket === "awaiting") {
        const retryLink = rows.every((row) => Boolean(row.importError || row.importFails));
        actions.push({
          key: "link",
          label: retryLink ? tc("重试关联", "Retry link") : tc("关联", "Link"),
          icon: retryLink ? BF_ICONS.refresh : BF_ICONS.link,
          variant: "primary",
          disabled: state.busy,
          run: () =>
            runAction(
              async () => {
                for (const id of validIds) await importBackfillScene(id);
              },
              tc(`已关联 ${validIds.length} 个任务`, `Linked ${validIds.length} task(s)`),
            ),
        });
      } else if (bucket === "failed") {
        actions.push({
          key: "retry",
          label: tc("重试", "Retry"),
          icon: BF_ICONS.refresh,
          variant: "primary",
          disabled: state.busy,
          run: () =>
            runAction(
              async () => {
                for (const id of validIds) await retryBackfill(id);
              },
              tc(`已重试 ${validIds.length} 个任务`, `Retried ${validIds.length} task(s)`),
            ),
        });
      }
    }
    actions.push({
      key: "delete",
      label: tc("删除", "Delete"),
      icon: BF_ICONS.trash,
      variant: "danger",
      disabled: state.busy || rows.length === 0,
      run: async () => {
        if (rows.length === 0) return false;
        const liveCount = rows.filter((row) => {
          const bucket = downloadBucketOf(row);
          return bucket === "downloading" || bucket === "paused";
        }).length;
        const otherCount = rows.length - liveCount;
        const detail =
          liveCount > 0 && otherCount === 0
            ? tc(
                "会删除插件任务和下载器任务，并同时删除磁盘文件，然后移入「记录 · 已删除」。",
                "Plugin tasks and downloader tasks are removed together with the files on disk, then moved to History · Deleted.",
              )
            : liveCount === 0
              ? tc(
                  "只会删除插件任务和下载器任务，不会删除磁盘文件，然后移入「记录 · 已删除」。",
                  "Only plugin tasks and downloader tasks are removed; files on disk are kept. They move to History · Deleted.",
                )
              : tc(
                  "下载中 / 已暂停的任务会同时删除磁盘文件；待关联 / 失败 / 丢失任务不删文件。所选任务都会移入「记录 · 已删除」。",
                  "Downloading / paused tasks also delete files on disk; awaiting / failed / lost tasks keep files. Everything selected moves to History · Deleted.",
                );
        const ok = await confirmDialog(
          tc(`删除选中的 ${rows.length} 个任务？`, `Delete ${rows.length} selected task(s)?`),
          detail,
          tc("删除", "Delete"),
        );
        if (!ok) return false;
        return runAction(
          () => deleteBackfill(validIds),
          tc(`已删除 ${validIds.length} 个任务`, `Deleted ${validIds.length} task(s)`),
        );
      },
    });
  }
  return actions;
}

// ── 总渲染 ──────────────────────────────────────────────────────────────────

function paint(): void {
  let seen = Number(readRaw("SSD:backfillHistSeen")) || 0;
  if (state.tab === "history" && state.history.length > 0) {
    let maxAt = 0;
    for (const row of state.history) {
      if (row.kind === "linked") maxAt = Math.max(maxAt, Number(row.at) || 0);
    }
    if (maxAt > seen) {
      writeRaw("SSD:backfillHistSeen", String(maxAt));
      seen = maxAt;
      window.dispatchEvent(new Event("ssd:backfill-changed"));
    }
  }
  const host = viewHost;
  if (host === null) return;
  host.replaceChildren();

  const head = el("div", "ssd-dp-headrow ssd-bf-headrow");
  const subGroups = groupSubscriptions(state.scenes);
  const subTotal = subGroups.push.length + subGroups.judge.length + subGroups.seek.length;
  // 下载子 tab：该页下除「待关联」外全部结果（下载中/暂停/失败丢失）；待关联只打蓝点不计数
  let dlTotal = 0;
  let hasAwaiting = false;
  let hasDlFail = false;
  for (const row of state.progress) {
    const bucket = downloadBucketOf(row);
    if (bucket === "awaiting") {
      hasAwaiting = true;
      continue;
    }
    dlTotal += 1;
    if (bucket === "failed" || bucket === "missing") hasDlFail = true;
  }
  // 记录子 tab 与胶囊第 3 组同口径：只统计本次看记录后新增的已关联增量
  const linkedInc = state.history.filter(
    (row) => row.kind === "linked" && (Number(row.at) || 0) > seen,
  ).length;
  head.appendChild(
    subtabs<BackfillSubTab>(
      [
        { id: "subs", label: tc("订阅", "Subscriptions") },
        { id: "downloads", label: tc("下载", "Downloads") },
        { id: "history", label: tc("记录", "History") },
      ],
      state.tab,
      setTab,
      { subs: subTotal, downloads: dlTotal, history: linkedInc },
      { downloads: { warn: hasDlFail, dot: hasAwaiting } },
    ),
  );
  if (state.error !== "") {
    host.appendChild(head);
    const err = el("div", "sb-empty sb-err");
    err.textContent = tc("读取失败：", "Load failed: ") + bfErrorText(state.error);
    const retryWrap = el("div", "ssd-bf-more");
    retryWrap.appendChild(
      btn(tc("重试", "Retry"), "", () => {
        void refreshData();
      }),
    );
    err.appendChild(retryWrap);
    host.appendChild(err);
    return;
  }
  if (state.loading) {
    host.appendChild(head);
    const loading = el("div", "ssd-bf-empty");
    loading.textContent = tc("正在读取…", "Loading…");
    host.appendChild(loading);
    return;
  }
  const panel =
    state.tab === "subs"
      ? renderSubs(head)
      : state.tab === "downloads"
        ? renderDownloads(head)
        : renderHistory(head);
  host.append(head, panel);
}

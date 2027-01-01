/**
 * 详情页 tab 的内容：原版 v2.10.1 的工具栏 / 加载态 / 提示框 / 网格 / 列表 / 分页。
 *
 * 内容只在 tab 第一次被点开时才挂载（见 panel/tab.ts），所以打开演员页不会自动扫源。
 * 关联流程是两步弹窗：先在源站按名字找候选，再确认把哪个编号写到哪个源。
 */
import { AppError, describeError } from "../../core/errors";
import { boxBrandName, boxPerformerUrl, boxSceneUrl } from "../../core/endpoints";
import { sourceKind } from "../../core/capabilities";
import { tc } from "../../core/i18n";
import { appUrl } from "../../core/url";
import { ageFromBirth } from "../../domain/format";
import type { PanelWindow } from "../../domain/panel-window";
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
import { addSceneSourceId, findExistingScene, localPerformerRows } from "../../api/stash";
import { readSettings } from "../../api/settings";
import { readBackfillEnabled, readBackfillPipeline } from "../../store/backfill-switch";
import { readPagePrefs } from "../../store/page-prefs";
import { readRaw } from "../../store/prefs-local";
import {
  bootstrapIgnore,
  ignoreKey,
  ignoreScene,
  isSceneIgnored,
  sceneIgnoreRecord,
  unignore,
} from "../../store/ignore";
import { panelCardGrid } from "../components/tab-cards";
import { confirmLinkSourceId } from "../components/link-source";
import { createImportBtn, subscribeBtnTitle } from "../components/import-btn";
import { showPerformerCard } from "../cards/performer-card";
import { mountDateRangePicker, type RangeOption } from "../components/date-range";
import { openDialog } from "../dialogs/base";
import { mountFindSection } from "../dialogs/find-dialog";
import { openSceneDialog, type SceneDialogActions } from "../dialogs/scene-dialog";
import { openSceneImportConfirm } from "../dialogs/import-confirm";
import { ICONS } from "../icons";
import { markIfSubscribed, subscribeItemNow, subscribeSceneIdNow } from "../scene-subscribe";
import { syncStickyEnv } from "../sticky-env";
import { createWhisparrAction } from "../whisparr-action";
import { isSubscribedItem, onSubscribedChange, refreshSubscribedKeys } from "../subscribed";
import { showToast } from "../toast";
import { clear, el } from "../dom";
import { mountTagFilter, type TagFilterHandle } from "../toolbar/tag-filter";
import { type BatchSceneImportResult, importScenesBatch } from "../page/batch-import";
import { planSceneImport, submitSceneImport } from "../page/scene-import";
import { inLibraryRow, loadingBox, sceneRows, stateBox, titleMatchedCount } from "../views/shared";
import {
  findPerformerCandidates,
  linkPerformerToSource,
  loadPanel,
  panelTagSearchSource,
  searchPanelTag,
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

function statusItem(text: string, tone: "warn" | "error" | "" = ""): HTMLElement {
  const item = el("span", "ssd-panel-status-item" + (tone === "" ? "" : " is-" + tone));
  item.textContent = text;
  return item;
}

const SVG_WARN =
  '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M256 32c14.2 0 27.3 7.5 34.5 19.8l216 368c7.3 12.4 7.3 27.7 .2 40.1S486.3 480 472 480L40 480c-14.3 0-27.6-7.7-34.7-20.1s-7-27.8 .2-40.1l216-368C228.7 39.5 241.8 32 256 32zm0 128c-13.3 0-24 10.7-24 24l0 112c0 13.3 10.7 24 24 24s24-10.7 24-24l0-112c0-13.3-10.7-24-24-24zm32 224a32 32 0 1 0 -64 0 32 32 0 1 0 64 0z"></path></svg>';
const SVG_INFO =
  '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M256 512A256 256 0 1 0 256 0a256 256 0 1 0 0 512zM216 336l24 0 0-64-24 0c-13.3 0-24-10.7-24-24s10.7-24 24-24l48 0c13.3 0 24 10.7 24 24l0 88 8 0c13.3 0 24 10.7 24 24s-10.7 24-24 24l-80 0c-13.3 0-24-10.7-24-24s10.7-24 24-24zm40-208a32 32 0 1 1 0 64 32 32 0 1 1 0-64z"></path></svg>';
const SVG_DANGER =
  '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M256 512A256 256 0 1 0 256 0a256 256 0 1 0 0 512zm0-384c13.3 0 24 10.7 24 24l0 112c0 13.3-10.7 24-24 24s-24-10.7-24-24l0-112c0-13.3 10.7-24 24-24zM224 352a32 32 0 1 1 64 0 32 32 0 1 1 -64 0z"></path></svg>';
const SVG_CARET =
  '<svg class="svg-inline--fa fa-caret-down fa-icon" role="img" viewBox="0 0 16 16" aria-hidden="true"><g class="fx-ic" fill="currentColor" stroke="none"><path d="M4.5 6.2h7L8 10.2z"></path></g></svg>';
const SVG_XMARK_FA =
  '<svg data-prefix="fas" data-icon="xmark" class="svg-inline--fa fa-xmark fa-icon" role="img" viewBox="0 0 384 512" aria-hidden="true"><path fill="currentColor" d="M55.1 73.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3L147.2 256 9.9 393.4c-12.5 12.5-12.5 32.8 0 45.3s32.8 12.5 45.3 0L192.5 301.3 329.9 438.6c12.5 12.5 32.8 12.5 45.3 0s12.5-32.8 0-45.3L237.8 256 375.1 118.6c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L192.5 210.7 55.1 73.4z"/></svg>';
const SVG_CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"></path></svg>';
const SVG_BOX =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3.5"></rect></svg>';
const SVG_BOX_ON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3.5"></rect><path d="M7.5 12.3l3.2 3.2 5.8-6.4"></path></svg>';
const SVG_EXT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>';

const BOX_ERR_LABELS: Record<string, [string, string]> = {
  请求超时: ["请求超时", "Timed out"],
  无法连接: ["无法连接", "Unreachable"],
  鉴权失败: ["鉴权失败", "Auth failed"],
  源正在限流: ["源正在限流", "Rate limited"],
  请求被拒绝: ["请求被拒绝", "Rejected"],
  接口报错: ["接口报错", "API error"],
  响应异常: ["响应异常", "Bad response"],
  未知错误: ["未知错误", "Unknown error"],
};

function sourceErrText(error: string): string {
  const known = BOX_ERR_LABELS[error];
  if (known !== undefined) return tc(known[0], known[1]);
  if (
    /failed to fetch|networkerror|无法连接|network request|load failed|fetch failed/i.test(error)
  ) {
    return tc("无法连接", "unreachable");
  }
  return error;
}

function buildSourceRow(
  name: string,
  dotKind: "ok" | "warn" | "pending",
  status: string,
  statusWarn = false,
  pending = false,
): HTMLElement {
  const row = el("div", "ssd-src-row");
  row.appendChild(el("span", "ssd-src-dot ssd-src-dot--" + dotKind));
  row.appendChild(el("span", "ssd-src-name", name));
  const st = el("span", "ssd-src-status" + (statusWarn ? " ssd-src-status--warn" : ""), status);
  if (pending) st.setAttribute("data-pending", "1");
  row.appendChild(st);
  return row;
}

interface StateAction {
  label: string;
  kind: "primary" | "secondary" | "info";
  title?: string;
  ext?: boolean;
  onClick?: () => void;
}

interface StatePanelSpec {
  variant: "loading" | "warn" | "danger" | "neutral";
  icon?: "warn" | "info" | "danger";
  title: string;
  desc?: string;
  progress?: boolean;
  rows?: readonly HTMLElement[];
  actions?: readonly StateAction[];
}

/** 原版 .ssd-panel 状态框：head(title/icon) + body(desc/progress/src-list) + actions */
function buildStatePanel(spec: StatePanelSpec): HTMLElement {
  const panel = el("div", "ssd-panel ssd-panel--" + spec.variant);
  const head = el("div", "ssd-panel-head");
  if (spec.variant === "loading") {
    head.appendChild(el("div", "ssd-spinner ssd-spinner-sm"));
  } else {
    const kind =
      spec.icon ??
      (spec.variant === "danger" ? "danger" : spec.variant === "warn" ? "warn" : "info");
    const icon = el("span", "ssd-panel-icon ssd-panel-icon--" + kind);
    icon.innerHTML = kind === "danger" ? SVG_DANGER : kind === "warn" ? SVG_WARN : SVG_INFO;
    head.appendChild(icon);
  }
  head.appendChild(el("div", "ssd-panel-title", spec.title));
  panel.appendChild(head);

  const body = el("div", "ssd-panel-body");
  if (spec.progress === true) {
    const bar = el("div", "ssd-progress");
    bar.appendChild(document.createElement("i"));
    body.appendChild(bar);
  }
  if (spec.desc !== undefined && spec.desc !== "") {
    body.appendChild(el("div", "ssd-panel-desc", spec.desc));
  }
  if (spec.rows !== undefined && spec.rows.length > 0) {
    const list = el("div", "ssd-src-list");
    for (const row of spec.rows) list.appendChild(row);
    body.appendChild(list);
  }
  panel.appendChild(body);

  if (spec.actions !== undefined && spec.actions.length > 0) {
    const actions = el("div", "ssd-actions");
    for (const action of spec.actions) {
      const btn = el("button", "ssd-btn ssd-btn-lg ssd-btn-" + action.kind);
      btn.type = "button";
      btn.textContent = action.label;
      if (action.title !== undefined) btn.title = action.title;
      if (action.ext === true) {
        const icon = el("span", "ssd-btn-icon");
        icon.innerHTML = SVG_EXT;
        btn.appendChild(icon);
      }
      if (action.onClick !== undefined) btn.addEventListener("click", action.onClick);
      actions.appendChild(btn);
    }
    panel.appendChild(actions);
  }
  return panel;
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

const SORT_FIELDS: {
  field: "DATE" | "TITLE" | "DURATION" | "PERFORMERS" | "POPULARITY";
  zh: string;
  en: string;
  titleZh?: string;
  titleEn?: string;
}[] = [
  { field: "DATE", zh: "日期", en: "Date" },
  { field: "TITLE", zh: "标题", en: "Title" },
  { field: "DURATION", zh: "时长", en: "Duration" },
  { field: "PERFORMERS", zh: "演员数", en: "Performers" },
  {
    field: "POPULARITY",
    zh: "热度",
    en: "Popularity",
    titleZh: "按 stash-box 上匹配过该场景的用户数排序",
    titleEn: "By users who matched this scene on stash-box",
  },
];

const ZOOM_WIDTHS = [280, 340, 480, 640];

export function mountPanel(pane: HTMLElement, kind: PanelKind, id: string): () => void {
  // 与原版同口径：打开详情页「发现」tab 时才对齐忽略名单（5 分钟节流 + rev 检查）
  void bootstrapIgnore();
  let seq = 0;
  let destroyed = false;
  let result: PanelResult | null = null;
  let loading = true;
  let error: string | null = null;

  // 加载态逐源行（原版 buildScanProgress：pending / 成功 / 失败）
  interface LoadingRow {
    index: number;
    name: string;
    status: "pending" | "ok" | "warn";
    detail: string;
  }
  let loadingRows: LoadingRow[] = [];
  let loadingStartedAt = Date.now();
  let loadingTimer = 0;

  // 工具栏状态（原版 .filtered-list-toolbar 同口径）：搜索 / 排序 / 每页 / 发行时间范围 / 分页
  let search = "";
  let searchTimer = 0;
  let page = 1;
  let perPage = 40;
  type SortField = "DATE" | "TITLE" | "DURATION" | "PERFORMERS" | "POPULARITY";
  let sortField: SortField = "DATE";
  let sortDir: "ASC" | "DESC" = "DESC";
  let rangeKey: "" | "7" | "30" | "365" | "all" | "since" = "";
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
  let showIgnored = false;
  let showInLib = false;

  // 本地演员索引：源站演员 id（小写）→ 本地演员档案（回形针 / 头像卡 / 浮窗用）
  interface PanelLocalPerformer {
    id: string;
    birthdate: string;
    country: string;
  }
  let localByEndpoint: Map<string, Map<string, PanelLocalPerformer>> | null = null;
  let localTask: Promise<void> | null = null;

  const normEndpoint = (value: string): string => value.trim().replace(/\/+$/, "").toLowerCase();

  function loadLocalPerformers(): Promise<void> {
    if (localTask !== null) return localTask;
    localTask = localPerformerRows()
      .then((rows) => {
        const byEndpoint = new Map<string, Map<string, PanelLocalPerformer>>();
        for (const row of rows) {
          const info: PanelLocalPerformer = {
            id: row.id,
            birthdate: row.birthdate,
            country: row.country,
          };
          for (const link of row.stashIds) {
            const ep = normEndpoint(link.endpoint);
            let map = byEndpoint.get(ep);
            if (map === undefined) {
              map = new Map();
              byEndpoint.set(ep, map);
            }
            map.set(link.stashId.toLowerCase(), info);
          }
        }
        localByEndpoint = byEndpoint;
      })
      .catch(() => {
        localByEndpoint = new Map();
      });
    return localTask;
  }

  function localPerformerFor(host: string, performerId: string): PanelLocalPerformer | undefined {
    const endpoint = endpointOf(host);
    if (endpoint === "") return undefined;
    return localByEndpoint?.get(normEndpoint(endpoint))?.get(performerId.toLowerCase());
  }

  function localIdsFor(item: SceneItem): ReadonlyMap<string, string> | undefined {
    const endpoint = endpointOf(item.host);
    if (endpoint === "") return undefined;
    const map = localByEndpoint?.get(normEndpoint(endpoint));
    if (map === undefined || map.size === 0) return undefined;
    const out = new Map<string, string>();
    for (const [stashId, info] of map) out.set(stashId, info.id);
    return out;
  }

  function openLocalPerformer(item: SceneItem, performerId: string): void {
    const local = localPerformerFor(item.host, performerId);
    if (local === undefined) return;
    window.open(
      appUrl("/performer/" + encodeURIComponent(local.id)),
      "_blank",
      "noopener,noreferrer",
    );
  }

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

  let bar: HTMLElement | null = null;
  let activeSearchInput: HTMLInputElement | null = null;
  let activeSortGroup: HTMLElement | null = null;
  let sortDocOff: ((e: Event) => void) | null = null;

  const tagFilter: TagFilterHandle | null = tagButtonOn
    ? mountTagFilter({
        native: true,
        onRules: (next) => {
          rules = next;
          page = 1;
          refreshTagFilterOptions();
          renderBody({ keepToolbar: true });
          scheduleTagReload();
        },
      })
    : null;

  const stopSearchTimer = (): void => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
  };

  function refreshTagFilterOptions(): void {
    if (tagFilter === null || result === null) return;
    const current = result;
    const needle = search.trim().toLowerCase();
    const searched = hostFiltered().filter(
      (item) => needle === "" || matchesPanelQuery(item, needle, current.sources),
    );
    const remoteSource = askTagsOn ? panelTagSearchSource(current) : null;
    tagFilter.update({
      rules,
      options: collectTags(
        searched.map((item) => item.tags),
        rules,
      ),
      ...(remoteSource === null
        ? {}
        : {
            remote: {
              label: remoteSource.name,
              search: (term: string) => searchPanelTag(current, term),
            },
          }),
    });
  }

  function applySearch(): void {
    stopSearchTimer();
    search = activeSearchInput?.value ?? "";
    page = 1;
    refreshTagFilterOptions();
    renderBody({ keepToolbar: true });
  }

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

  function tabSelPaint(): void {
    const pageN = lastPageItems.length;
    pane
      .querySelectorAll<HTMLElement>(".ssd-scene-card, .ssd-scene-table tbody tr")
      .forEach((host) => {
        const item = (host as HTMLElement & { __ssdItem?: SceneItem }).__ssdItem;
        if (item === undefined) return;
        const on = tabSelKeys.has(panelKey(item));
        host.classList.toggle("is-sel", on);
        host.classList.toggle("is-selected", on);
        const checkbox = host.querySelector<HTMLElement>(".ssd-scene-card-check");
        if (checkbox !== null) checkbox.setAttribute("aria-checked", on ? "true" : "false");
        const selbox = host.querySelector<HTMLElement>(".ssd-dp-selbox");
        if (selbox !== null) selbox.innerHTML = on ? SVG_CHECK : "";
      });
    const count = pane.querySelector<HTMLElement>(".ssd-tabsel-count");
    if (count !== null) {
      count.textContent = tabSelBusy ? tabSelProg || "…" : String(tabSelKeys.size);
      count.title = tc(
        "已选 " + tabSelKeys.size + " 部 · 本页 " + pageN + " 部",
        tabSelKeys.size + " selected · " + pageN + " on page",
      );
    }
    const all = pane.querySelector<HTMLElement>(".ssd-tabsel-all");
    if (all !== null) {
      const pageKeys = lastPageItems.map((item) => panelKey(item));
      const allOn = pageKeys.length > 0 && pageKeys.every((key) => tabSelKeys.has(key));
      all.classList.toggle("on", allOn);
      all.innerHTML = allOn ? SVG_BOX_ON : SVG_BOX;
      all.title = allOn ? tc("取消全选", "Deselect this page") : tc("全选本页", "Select this page");
    }
    const ignoreBtn = pane.querySelector<HTMLButtonElement>(".ssd-tabsel-ignore");
    if (ignoreBtn !== null) ignoreBtn.disabled = tabSelKeys.size === 0 || tabSelBusy;
    const importBtn = pane.querySelector<HTMLButtonElement>(".ssd-tabsel-import");
    if (importBtn !== null) importBtn.disabled = tabSelKeys.size === 0 || tabSelBusy;
  }

  function togglePanelSel(item: SceneItem): void {
    const key = panelKey(item);
    if (tabSelKeys.has(key)) tabSelKeys.delete(key);
    else tabSelKeys.add(key);
    tabSelPaint();
  }

  function paintPanelSelecting(): void {
    pane.classList.toggle("is-selecting", tabSelOn);
    pane
      .querySelectorAll<HTMLElement>(".ssd-scene-card, .ssd-scene-table tbody tr")
      .forEach((host) => {
        host.classList.toggle("is-selecting", tabSelOn);
      });
    tabSelPaint();
  }

  function exitTabSel(): void {
    if (!tabSelOn || tabSelBusy) return;
    tabSelOn = false;
    tabSelKeys.clear();
    tabSelProg = "";
    renderToolbar();
    paintPanelSelecting();
  }

  function enterTabSel(): void {
    if (tabSelOn) return;
    tabSelOn = true;
    renderToolbar();
    paintPanelSelecting();
  }

  function selectAllPage(): void {
    if (lastPageItems.length === 0) return;
    const keys = lastPageItems.map((item) => panelKey(item));
    if (keys.every((key) => tabSelKeys.has(key))) {
      for (const key of keys) tabSelKeys.delete(key);
    } else {
      for (const key of keys) tabSelKeys.add(key);
    }
    tabSelPaint();
  }

  async function importSelectedPanel(): Promise<void> {
    if (tabSelBusy) return;
    const items = selectedPanelItems();
    if (items.length === 0) return;
    tabSelBusy = true;
    tabSelProg = tc("准备中…", "Preparing…");
    tabSelPaint();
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
          tabSelPaint();
        },
        onImported: (item, localId) => {
          item.inLib = localId === "" ? {} : { id: localId };
        },
      });
    } catch (cause) {
      tabSelBusy = false;
      tabSelProg = "";
      tabSelPaint();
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
    renderBody();
  }

  function refreshPanel(): void {
    stopSearchTimer();
    search = "";
    if (activeSearchInput !== null) activeSearchInput.value = "";
    page = 1;
    rules = newTagRules();
    tagFilter?.close();
    showIgnored = false;
    showInLib = false;
    tabSelKeys.clear();
    void load(true);
  }

  /** 卡片列宽：原版 layoutCardGrid 公式（本 tab 的网格是 flex 行，不是 CSS grid） */
  function layoutGrid(): void {
    const grid = pane.querySelector<HTMLElement>(".ssd-card-grid");
    if (grid === null) return;
    const cards = Array.from(grid.querySelectorAll<HTMLElement>(".scene-card"));
    if (window.getComputedStyle(grid).display === "grid") {
      for (const card of cards) card.style.width = "";
      return;
    }
    if (grid.clientWidth < 200) return;
    const narrowNative =
      window.innerWidth <= 576 &&
      grid.closest(".ssd-dp-page") === null &&
      grid.closest(".ssd-dp-modal-scenes") === null;
    let cardW: number;
    if (narrowNative) {
      cardW = Math.max(120, grid.clientWidth - 10);
    } else {
      const maxUsable = Math.max(120, grid.clientWidth - 30);
      const cols = Math.max(1, Math.ceil(maxUsable / (ZOOM_WIDTHS[zoom] ?? 340)));
      cardW = maxUsable / cols - 10;
    }
    for (const card of cards) card.style.width = cardW + "px";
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

  function stopLoadingClock(): void {
    if (loadingTimer !== 0) {
      window.clearInterval(loadingTimer);
      loadingTimer = 0;
    }
  }

  function startLoadingClock(): void {
    stopLoadingClock();
    loadingTimer = window.setInterval(() => {
      if (!loading || !pane.isConnected) return;
      const sec = Math.max(0, Math.round((Date.now() - loadingStartedAt) / 1000));
      pane.querySelectorAll<HTMLElement>('.ssd-src-status[data-pending="1"]').forEach((node) => {
        node.textContent = tc("正在查询… 已等 " + sec + "s", "Querying… " + sec + "s");
      });
    }, 1000);
  }

  function buildLoadingPanel(): HTMLElement {
    const sec = Math.max(0, Math.round((Date.now() - loadingStartedAt) / 1000));
    const rows = loadingRows.map((row) => {
      if (row.status === "pending") {
        return buildSourceRow(
          row.name,
          "pending",
          tc("正在查询… 已等 " + sec + "s", "Querying… " + sec + "s"),
          false,
          true,
        );
      }
      if (row.status === "warn") {
        return buildSourceRow(row.name, "warn", tc("失败 · ", "Failed · ") + row.detail, true);
      }
      return buildSourceRow(row.name, "ok", row.detail);
    });
    return buildStatePanel({
      variant: "loading",
      title: tc("正在扫描源…", "Scanning sources…"),
      progress: true,
      rows,
    });
  }

  /** 当前源过滤之后的场景（标签筛选之前，标签面板的计数取这一层） */
  function hostFiltered(): SceneItem[] {
    if (result === null) return [];
    return result.items.filter((item) => {
      const titleMatched = item.inLib?.how === "title";
      if (item.inLib !== undefined && !titleMatched) return false;
      if (titleMatched && !showInLib) return false;
      return showIgnored || !isSceneIgnored(endpointOf(item.host), item.id);
    });
  }

  function tagFiltering(): boolean {
    return tagFilter !== null && isTagActive(rules);
  }

  function inLibHiddenCount(): number {
    if (result === null) return 0;
    return titleMatchedCount(
      result.items,
      {
        isOwnedScene: () => false,
        isIgnoredScene: (item) => isSceneIgnored(endpointOf(item.host), item.id),
      },
      showIgnored ? { showIgnored: true } : {},
    );
  }

  function toggleInLib(): void {
    showInLib = !showInLib;
    page = 1;
    renderBody();
  }

  function appendInLibRow(): void {
    const row = inLibraryRow(inLibHiddenCount(), showInLib, toggleInLib);
    if (row === null) return;
    const metaRow = el("div", "ssd-window-row");
    metaRow.appendChild(row);
    pane.appendChild(metaRow);
  }

  function openPanelLocal(item: SceneItem): void {
    const known = item.inLib?.id ?? "";
    if (known !== "") {
      window.open(appUrl("/scenes/" + encodeURIComponent(known)), "_blank", "noopener,noreferrer");
      return;
    }
    const endpoint = endpointOf(item.host);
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

  async function addPanelSourceId(item: SceneItem): Promise<void> {
    const localId = item.inLib?.id ?? "";
    if (localId === "") throw new Error("missing local scene id");
    const endpoint = endpointOf(item.host);
    await addSceneSourceId(localId, endpoint, item.id);
    item.inLib = { id: localId, how: "id" };
  }

  function canAddPanelSourceId(item: SceneItem): boolean {
    return sourceKind(endpointOf(item.host)) !== "tpdb";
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
      void load();
    }, 600);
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

  function goPage(next: number, pages: number): void {
    page = Math.max(1, Math.min(next, pages));
    renderBody();
    // 翻页后回到发现 tab 列表顶部，避让吸顶栏 / 吸顶工具栏
    let off = 0;
    try {
      off =
        Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--ssd-stick-top"),
        ) || 0;
    } catch {
      off = 0;
    }
    for (const bar of document.querySelectorAll<HTMLElement>(
      ".ssd-dp-toolbar, .ssd-tab-pane .filtered-list-toolbar",
    )) {
      if (pane.contains(bar)) continue;
      const cs = getComputedStyle(bar);
      if (cs.position !== "sticky" && cs.position !== "fixed") continue;
      const br = bar.getBoundingClientRect();
      if (br.height > 0 && br.top <= off + 4) off = Math.max(off, br.bottom);
    }
    const top = pane.getBoundingClientRect().top;
    if (top >= off) return;
    window.scrollTo(0, Math.max(0, window.scrollY + top - off - 8));
  }

  /** 详情页发现 tab 的场景详情弹窗：原版动作（忽略 / 入库 / 找资源）就地接到当前 tab */
  function openPanelScene(item: SceneItem, anchor?: HTMLElement): void {
    const endpoint = endpointOf(item.host);
    const sourceName =
      result?.sources.find((state) => state.host === item.host)?.name || boxBrandName(endpoint);
    const titleMatched = item.inLib?.how === "title";
    const subscribeMode = readRaw("SSD:discoverOn") !== "0" && readBackfillEnabled();
    const whisparrMode = subscribeMode && readBackfillPipeline() === "whisparr";
    const regularSubscribe = subscribeMode && !whisparrMode;
    let dialog: ReturnType<typeof openSceneDialog> | null = null;
    let addBusy = false;

    const showSubscribeResult = (out: Awaited<ReturnType<typeof subscribeItemNow>>): void => {
      if ((out.added ?? []).length > 0) {
        showToast({ text: tc("已订阅", "Subscribed") });
      } else if ((out.skipped ?? []).some((s) => s.reason === "already")) {
        showToast({ text: tc("已在订阅中", "Already subscribed") });
      } else {
        showToast({ text: tc("订阅失败", "Subscribe failed"), duration: 6000 });
      }
      renderBody();
    };

    const importPanelScene = async (subscribeAfter: boolean): Promise<void> => {
      if (endpoint === "" || addBusy) return;
      addBusy = true;
      const node = addNode;
      if (node !== null) node.disabled = true;
      const codeDedupe = await readSettings()
        .then((settings) => settings.codeDedupe)
        .catch(() => false);
      try {
        // 与发现页单条入库同路径：先判重 + 生成入库预览，
        // 用户确认后 sceneCreate（不连文件，建的是空文件场景）。
        const plan = await planSceneImport(item, endpoint, {
          codeDedupe,
          ownedKeys: new Set<string>(),
        });
        if (plan.existingId !== null) {
          item.inLib = plan.existingId === "" ? {} : { id: plan.existingId };
          if (subscribeAfter && node !== null && plan.existingId !== "") {
            showSubscribeResult(await subscribeSceneIdNow(plan.existingId, node));
            dialog?.close();
            return;
          }
          showToast({
            text: tc("该场景已在库中，未重复创建", "Already in library — nothing created"),
          });
          renderBody();
          if (node !== null) node.disabled = false;
          return;
        }
        openSceneImportConfirm({
          plan,
          codeLocked: codeDedupe,
          onSubmit: async (pick) => {
            const result = await submitSceneImport(plan, pick);
            item.inLib = { id: result.id };
            if (subscribeAfter && node !== null) {
              showSubscribeResult(await subscribeSceneIdNow(result.id, node));
            } else {
              renderBody();
              showToast({ text: tc("已加入库", "Added to library") });
            }
            dialog?.close();
          },
        });
      } catch (cause) {
        if (node !== null) node.disabled = false;
        showToast({
          text:
            tc("入库失败：", "Import failed: ") +
            (cause instanceof AppError ? cause.message : describeError(cause)),
          duration: 7000,
        });
      } finally {
        addBusy = false;
      }
    };

    const whisperMain =
      !titleMatched && whisparrMode
        ? createWhisparrAction(item, endpoint, undefined, {
            primary: true,
            recordTask: true,
            onImported: (localId) => {
              item.inLib = { id: localId, how: "id" };
              renderBody();
            },
          })
        : null;
    let addNode: HTMLButtonElement | null = null;
    if (!titleMatched) {
      if (whisperMain !== null) {
        addNode = whisperMain;
      } else {
        addNode = createImportBtn({
          owned: regularSubscribe && isSubscribedItem(item),
          variant: regularSubscribe ? "subscribe" : "import",
          onImport: () => {
            if (regularSubscribe) {
              void (async () => {
                try {
                  const settings = await readSettings();
                  if (settings.saveBackfillMeta) {
                    await importPanelScene(true);
                    return;
                  }
                  const out = await subscribeItemNow(item, addNode as HTMLButtonElement);
                  showSubscribeResult(out);
                } catch (cause) {
                  showToast({
                    text:
                      tc("订阅失败：", "Subscribe failed: ") +
                      (cause instanceof AppError ? cause.message : describeError(cause)),
                    duration: 7000,
                  });
                }
              })();
              return;
            }
            void importPanelScene(false);
          },
        });
        if (regularSubscribe) {
          const node = addNode;
          void readSettings()
            .then((settings) => {
              if (!node.isConnected) return;
              node.title = subscribeBtnTitle(settings.saveBackfillMeta);
            })
            .catch(() => {});
          void markIfSubscribed(item, node);
        }
      }
    }

    const actions: SceneDialogActions = {
      ignore: () => {
        if (endpoint === "" || item.id === "") return;
        if (!isSceneIgnored(endpoint, item.id)) {
          ignoreScene(endpoint, item.id, sceneIgnoreRecord(item));
        }
        renderBody();
        showToast({ text: tc("已忽略 1 部场景", "1 scene ignored") });
      },
      ...(titleMatched
        ? {
            link: () => {
              if (!confirmLinkSourceId(item, sourceName)) return;
              void (async () => {
                try {
                  await addPanelSourceId(item);
                  dialog?.close();
                  renderBody();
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
              const id = item.inLib?.id ?? "";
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
                scene: item,
                ...(onBusy === undefined ? {} : { onBusy }),
              }),
          }),
    };
    const whisperNode =
      whisperMain === null
        ? createWhisparrAction(item, endpoint, undefined, { recordTask: whisparrMode })
        : null;
    const source =
      endpoint !== "" && item.id !== ""
        ? { url: boxSceneUrl(endpoint, item.id), label: sourceName }
        : undefined;
    dialog = openSceneDialog(item, {
      ...(anchor === undefined ? {} : { anchor }),
      onNavigate: (nextItem, nextAnchor) => {
        dialog?.close(true);
        openPanelScene(nextItem, nextAnchor);
      },
      actions,
      ...(addNode === null ? {} : { addNode }),
      ...(whisperNode === null ? {} : { whisperNode }),
      surface: "tab",
      ...(source === undefined ? {} : { source }),
      isLocalPerformer: (performer) =>
        performer.localId !== undefined || localPerformerFor(item.host, performer.id) !== undefined,
      onPerformer: (performer, pill) => {
        const meta = localPerformerFor(item.host, performer.id);
        const localId = performer.localId ?? meta?.id;
        const image =
          localId === undefined
            ? ""
            : appUrl("/performer/" + encodeURIComponent(localId) + "/image");
        showPerformerCard(pill, {
          image,
          url: boxPerformerUrl(endpoint, performer.id),
          loadInfo: async () => {
            if (meta === undefined) return { age: "", country: "", image: "" };
            const age = ageFromBirth(meta.birthdate);
            return {
              age: age === null ? "" : tc(age + " 岁", age + "yo"),
              country: meta.country,
              image: "",
            };
          },
        });
      },
    });
  }

  /** 底部翻页：原版 .ssd-pager > .pagination.btn-group（上一页 / 5 个页号 / 下一页） */
  function panelPager(pages: number): HTMLElement {
    const wrap = el("div", "ssd-pager");
    const group = el("div", "pagination btn-group");
    group.setAttribute("role", "group");

    const prev = el("button", "btn btn-secondary");
    prev.type = "button";
    prev.title = tc("上一页", "Previous");
    prev.setAttribute("aria-label", prev.title);
    prev.innerHTML = "&lt;";
    prev.disabled = page <= 1;
    prev.addEventListener("click", () => goPage(page - 1, pages));
    group.appendChild(prev);

    let startPage = Math.max(1, page - 2);
    let endPage = Math.min(pages, startPage + 4);
    if (endPage - startPage < 4) startPage = Math.max(1, endPage - 4);
    for (let pn = startPage; pn <= endPage; pn += 1) {
      const button = el("button", "page-count btn btn-secondary" + (pn === page ? " active" : ""));
      button.type = "button";
      button.textContent = String(pn);
      button.title = tc("第 " + pn + " 页", "Page " + pn);
      button.setAttribute("aria-label", button.title);
      if (pn === page) {
        // 当前页按钮加 .active 而不禁用：禁用态会被主题 / 全局 .btn:disabled
        // 规则压成透明底，压在封面上露出底图。
        button.setAttribute("aria-current", "page");
        button.addEventListener("click", () => goPage(pn, pages));
      } else {
        button.addEventListener("click", () => goPage(pn, pages));
      }
      group.appendChild(button);
    }

    const next = el("button", "btn btn-secondary");
    next.type = "button";
    next.title = tc("下一页", "Next");
    next.setAttribute("aria-label", next.title);
    next.innerHTML = "&gt;";
    next.disabled = page >= pages;
    next.addEventListener("click", () => goPage(page + 1, pages));
    group.appendChild(next);

    wrap.appendChild(group);
    return wrap;
  }

  /** 这一轮要用的窗口：默认返回 undefined（沿用设置里的默认窗口） */
  function rangeWindow(): PanelWindow | undefined {
    if (baseWindow === null || rangeKey === "") return undefined;
    if (rangeKey === "all") return { ...baseWindow, since: null, recentDays: 0 };
    if (rangeKey === "7" || rangeKey === "30" || rangeKey === "365") {
      // 原版 drCutoff：按天数算本地日历日的起点（近一周 = today-7）
      const days = Number.parseInt(rangeKey, 10);
      const since = windowStart(days, baseWindow.today);
      if (since === null) return undefined;
      return { ...baseWindow, since, recentDays: days };
    }
    if (rangeKey === "since" && rangeSince !== "") {
      return { ...baseWindow, since: rangeSince, recentDays: 0 };
    }
    return undefined;
  }

  function sourcePageUrl(source: PanelSourceState): string {
    const link = result?.links.find(
      (entry) => entry.endpoint.trim().toLowerCase() === source.endpoint.trim().toLowerCase(),
    );
    const id = link?.stashId ?? source.ids[0] ?? "";
    if (id === "") return "";
    const base = source.endpoint.replace(/\/graphql\/?$/i, "").replace(/\/+$/, "");
    if (base === "") return "";
    return (
      base + "/" + (kind === "studio" ? "studios" : "performers") + "/" + encodeURIComponent(id)
    );
  }

  function openSettings(): void {
    window.open(window.location.origin + "/settings", "_blank", "noopener,noreferrer");
  }

  function openPerformerEditor(): void {
    const button = document.querySelector<HTMLElement>(
      ".detail-header button.edit, button.edit.btn-primary, a[href$='/edit']",
    );
    if (button === null) {
      showToast({
        text: tc(
          "找不到编辑按钮，请手动点右上角的铅笔图标。",
          "Edit button not found — click the pencil icon at the top right.",
        ),
        duration: 6000,
      });
      return;
    }
    button.click();
  }

  function openFindPanel(): void {
    if (result !== null) openCandidates(result);
  }

  interface PanelView {
    kind: "no-supported" | "net-fail" | "empty" | "ignored-hidden" | "no-match" | "content";
    wanted: SceneItem[];
    shown: SceneItem[];
    pages: number;
    pageItems: SceneItem[];
    totalIgnored?: number;
  }

  const querySources = (current: PanelResult): PanelSourceState[] =>
    current.sources.filter((source) => source.queried && !source.unsupported);

  function preferredFallbackText(current: PanelResult): string {
    if (!current.preferredFallback) return "";
    const entityZh = kind === "studio" ? "该工作室" : "该演员";
    const entityEn = kind === "studio" ? "studio" : "performer";
    return tc(
      "首选源 " + current.preferredBoxLabel + " 没有" + entityZh + "的编号，已改查其他有编号的源。",
      "The preferred source " +
        current.preferredBoxLabel +
        " has no ID for this " +
        entityEn +
        ", so the other sources that did were queried.",
    );
  }
  const failedSources = (current: PanelResult): PanelSourceState[] =>
    current.sources.filter((source) => source.error !== null);

  function computeView(current: PanelResult): PanelView {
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

    if (wanted.length === 0) {
      const allUnowned = current.items.filter((item) => item.inLib === undefined);
      const ignored = allUnowned.filter((item) =>
        isSceneIgnored(endpointOf(item.host), item.id),
      ).length;
      if (!showIgnored && ignored > 0) {
        return {
          kind: "ignored-hidden",
          wanted,
          shown,
          pages: 1,
          pageItems: [],
          totalIgnored: ignored,
        };
      }
      return { kind: "empty", wanted, shown, pages: 1, pageItems: [] };
    }
    if (shown.length === 0) {
      return { kind: "no-match", wanted, shown, pages: 0, pageItems: [] };
    }
    const pages = Math.max(1, Math.ceil(shown.length / perPage));
    if (page > pages) page = pages;
    const start = (page - 1) * perPage;
    return {
      kind: "content",
      wanted,
      shown,
      pages,
      pageItems: shown.slice(start, start + perPage),
    };
  }

  function viewKind(
    current: PanelResult,
  ):
    | "unlinked"
    | "no-sources"
    | "no-supported"
    | "net-fail"
    | "ignored-hidden"
    | "empty"
    | "no-match"
    | "content" {
    if (current.sources.length === 0) return "no-sources";
    if (current.unlinked) return "unlinked";
    const queried = querySources(current);
    const failed = failedSources(current);
    if (queried.length === 0) {
      if (current.sources.some((source) => source.unsupported)) return "no-supported";
      return "empty";
    }
    if (failed.length > 0 && failed.length === queried.length) return "net-fail";
    return computeView(current).kind;
  }

  function stateForEmpty(current: PanelResult, ignoredView?: { total: number }): HTMLElement {
    const failed = failedSources(current);
    const actions: StateAction[] = [];
    for (const source of querySources(current)) {
      actions.push({
        label: source.name,
        kind: actions.length === 0 ? "primary" : "secondary",
        title: tc("在源上打开该演员页面", "Open this performer on the source"),
        ext: true,
        onClick: () => {
          const url = sourcePageUrl(source);
          if (url !== "") window.open(url, "_blank", "noopener,noreferrer");
        },
      });
    }
    const winCut =
      current.window.recentDays > 0 || (current.defaultWindow.recentDays > 0 && rangeKey === "");
    if (rangeKey === "all") {
      actions.push({
        label: tc("恢复默认时间范围", "Reset release range"),
        kind: "secondary",
        onClick: () => {
          rangeKey = "";
          rangeSince = "";
          page = 1;
          void load();
        },
      });
    } else if (rangeKey === "" && winCut) {
      actions.push({
        label: tc("不限时间（本次）", "Unlimited time (this session)"),
        kind: "primary",
        title: tc(
          "当前只查近期窗口，点这里改查全时段",
          "Only the recent window is queried — load all time here",
        ),
        onClick: () => {
          rangeKey = "all";
          rangeSince = "";
          page = 1;
          void load();
        },
      });
    } else if (rangeKey !== "") {
      actions.push({
        label: tc("恢复默认时间范围", "Reset release range"),
        kind: "secondary",
        onClick: () => {
          rangeKey = "";
          rangeSince = "";
          page = 1;
          void load();
        },
      });
      actions.push({
        label: tc("不限时间", "All time"),
        kind: "primary",
        onClick: () => {
          rangeKey = "all";
          rangeSince = "";
          page = 1;
          void load();
        },
      });
    }
    actions.push({
      label: tc("重试", "Retry"),
      kind: "secondary",
      onClick: () => void load(true),
    });
    if (kind === "performer") {
      actions.push({
        label: tc("在源上查找 TA", "Find them on sources"),
        title: tc("按名字在各源搜索该演员", "Search this performer by name on the sources"),
        kind: "info",
        onClick: openFindPanel,
      });
    }

    if (ignoredView !== undefined) {
      const anyF = search.trim() !== "" || tagFiltering();
      return buildStatePanel({
        variant: "neutral",
        icon: "info",
        title: anyF
          ? tc("没有匹配的场景", "No matching scenes")
          : tc("场景都已被忽略", "All scenes are ignored"),
        desc: anyF
          ? tc(
              "当前筛选没有匹配的场景；另有 " + ignoredView.total + " 个已发现的场景被忽略了。",
              "No scene matches the filters; " +
                ignoredView.total +
                " discovered scene(s) are ignored.",
            )
          : tc(
              "已发现的 " + ignoredView.total + " 个场景都被忽略了。",
              "All " + ignoredView.total + " discovered scene(s) are ignored.",
            ),
        actions: [
          {
            label: anyF
              ? tc("清除筛选并查看已忽略", "Clear filters & show ignored")
              : tc("查看已忽略的场景", "Show ignored scenes"),
            kind: "primary",
            title: tc(
              "临时显示已忽略的场景，不改忽略记录",
              "Temporarily show ignored scenes; the ignore list stays untouched",
            ),
            onClick: () => {
              if (anyF) {
                search = "";
                if (activeSearchInput !== null) activeSearchInput.value = "";
                if (tagFiltering()) rules = newTagRules();
              }
              showIgnored = true;
              page = 1;
              renderBody();
            },
          },
          ...(kind === "performer"
            ? [
                {
                  label: tc("在源上查找 TA", "Find them on sources"),
                  title: tc(
                    "按名字在各源搜索该演员",
                    "Search this performer by name on the sources",
                  ),
                  kind: "info" as const,
                  onClick: openFindPanel,
                },
              ]
            : []),
        ],
      });
    }

    const lines: string[] = [];
    if (rangeKey === "all") {
      lines.push(tc("当前不限发行时间。", "Release time is unrestricted."));
    } else if (rangeKey === "since") {
      lines.push(
        tc(
          "当前只查 " + rangeSince + " 及之后发行的场景。",
          "Only scenes released on or after " + rangeSince + " are queried.",
        ),
      );
    } else if (rangeKey === "7" || rangeKey === "30" || rangeKey === "365") {
      lines.push(
        tc(
          "当前只查近 " + rangeKey + " 天发行的场景。",
          "Only scenes released in the past " + rangeKey + " days are queried.",
        ),
      );
    } else if (current.window.recentDays > 0) {
      lines.push(
        tc(
          "当前只查近 " + current.window.recentDays + " 天发行的场景。",
          "Only scenes released in the past " + current.window.recentDays + " days are queried.",
        ),
      );
    }
    if (winCut || rangeKey === "all") {
      lines.push(
        tc(
          "窗口外的作品没有查询，可以点「不限时间（本次）」看全部。",
          'Older scenes were not queried — use "Unlimited time (this session)" to see them all.',
        ),
      );
    } else {
      lines.push(
        tc(
          "该演员在源上的场景都已在本库中。",
          "Every scene this performer has on the sources is already in your library.",
        ),
      );
    }
    if (failed.length > 0) {
      lines.push(
        tc(
          "部分源查询失败，结果可能不完整。",
          "Some sources failed — the result may be incomplete.",
        ),
      );
    }
    const fallbackLine = preferredFallbackText(current);
    if (fallbackLine !== "") lines.push(fallbackLine);
    const missing = current.sources.find((source) => source.missingTags.length > 0);
    if (missing !== undefined) {
      lines.push(
        tc(
          missing.name + " 缺少标签「" + missing.missingTags.join("、") + "」，已跳过。",
          missing.name + " has no tag " + missing.missingTags.join(", ") + " — skipped.",
        ),
      );
    }
    const failedRows = failed.map((source) =>
      buildSourceRow(source.name, "warn", sourceErrText(source.error ?? ""), true),
    );
    const dropped = kind === "performer" ? "" : "";
    void dropped;
    return buildStatePanel({
      variant: "neutral",
      icon: "info",
      title: tc("源上没有待发现的场景", "Nothing left to discover on the source"),
      desc: lines.join(" "),
      rows: failedRows,
      actions,
    });
  }

  function buildNoMatchPanel(current: PanelResult, view: PanelView): HTMLElement {
    const found = view.wanted.length;
    const hasTagNm = tagFiltering();
    const hasQueryNm = search.trim() !== "";
    const desc =
      hasQueryNm && hasTagNm
        ? tc(
            "清除搜索与标签筛选可查看已发现的全部场景（共 " + found + " 个）。",
            "Clear the search and tag filter to see all " + found + " discovered scene(s).",
          )
        : hasTagNm
          ? tc(
              "清除标签筛选可查看已发现的全部场景（共 " + found + " 个）。",
              "Clear the tag filter to see all " + found + " discovered scene(s).",
            )
          : tc(
              "清除搜索可查看已发现的全部场景（共 " + found + " 个）。",
              "Clear the search to see all " + found + " discovered scene(s).",
            );
    const actions: StateAction[] = [
      {
        label:
          hasQueryNm && hasTagNm
            ? tc("清除筛选", "Clear filters")
            : hasTagNm
              ? tc("清除标签筛选", "Clear tag filter")
              : tc("清除搜索", "Clear search"),
        kind: "primary",
        onClick: () => {
          if (hasQueryNm) {
            search = "";
            if (activeSearchInput !== null) activeSearchInput.value = "";
          }
          if (hasTagNm) {
            rules = newTagRules();
            tagFilter?.close();
          }
          page = 1;
          renderBody();
          if (hasTagNm) scheduleTagReload();
        },
      },
    ];
    if (kind === "performer") {
      actions.push({
        label: tc("在源上查找 TA", "Find them on sources"),
        title: tc("按名字在各源搜索该演员", "Search this performer by name on the sources"),
        kind: "info",
        onClick: () => openFindPanel(),
      });
    }
    const fallbackNote = preferredFallbackText(current);
    return buildStatePanel({
      variant: "neutral",
      icon: "info",
      title: tc("没有匹配的场景", "No matching scenes"),
      desc: fallbackNote === "" ? desc : desc + " " + fallbackNote,
      actions,
    });
  }

  function buildIgnoredHiddenPanel(view: PanelView): HTMLElement {
    const panel = stateForEmpty(result as PanelResult, { total: view.totalIgnored ?? 0 });
    return panel;
  }

  // ── 工具栏 ──────────────────────────────────────────────────────────────
  function closeSortMenu(): void {
    if (activeSortGroup !== null) {
      activeSortGroup.classList.remove("show");
      const menu = activeSortGroup.querySelector<HTMLElement>(".dropdown-menu");
      if (menu !== null) menu.classList.remove("show");
      const toggle = activeSortGroup.querySelector<HTMLElement>(".dropdown-toggle");
      if (toggle !== null) toggle.setAttribute("aria-expanded", "false");
    }
  }

  function buildSelbar(): HTMLElement {
    const selbar = el("div", "ssd-tabsel");
    const core = el("div", "btn-group");
    core.setAttribute("role", "group");
    const xBtn = el("button", "btn btn-secondary ssd-tabsel-x");
    xBtn.type = "button";
    xBtn.innerHTML = ICONS.xmark;
    xBtn.title = tc("退出多选（Esc）", "Exit selection (Esc)");
    xBtn.setAttribute("aria-label", xBtn.title);
    xBtn.addEventListener("click", exitTabSel);
    core.appendChild(xBtn);

    const cnt = el("span", "btn btn-secondary ssd-tabsel-count");
    cnt.setAttribute("aria-live", "polite");
    core.appendChild(cnt);

    const all = el("button", "btn btn-secondary ssd-tabsel-all");
    all.type = "button";
    all.innerHTML = SVG_BOX;
    all.title = tc("全选本页", "Select this page");
    all.addEventListener("click", selectAllPage);
    core.appendChild(all);
    selbar.appendChild(core);

    const ign = el("button", "btn btn-secondary ssd-tabsel-ignore");
    ign.type = "button";
    ign.textContent = tc("忽略", "Ignore");
    ign.addEventListener("click", ignoreSelectedPanel);
    selbar.appendChild(ign);

    const imp = el("button", "btn btn-primary ssd-tabsel-import");
    imp.type = "button";
    imp.textContent = tc("入库", "Add");
    imp.addEventListener("click", () => void importSelectedPanel());
    selbar.appendChild(imp);
    return selbar;
  }

  function sortLabel(field: SortField): string {
    const item = SORT_FIELDS.find((row) => row.field === field);
    return item === undefined ? field : tc(item.zh, item.en);
  }

  function renderToolbar(): void {
    // 只有 content / no-match 才渲染工具栏
    const current = result;
    const visible =
      !loading &&
      error === null &&
      current !== null &&
      (viewKind(current) === "content" || viewKind(current) === "no-match");
    const previous = bar;
    closeSortMenu();
    if (sortDocOff !== null) {
      document.removeEventListener("click", sortDocOff, true);
      sortDocOff = null;
    }
    if (!visible) {
      if (previous !== null) previous.remove();
      bar = null;
      activeSearchInput = null;
      activeSortGroup = null;
      return;
    }

    const newBar = el("div", "filtered-list-toolbar btn-toolbar");
    newBar.setAttribute("role", "search");

    // 搜索：clearable-input-group.search-term-input（clear 按钮只在有内容时存在）
    const searchWrap = el("div", "clearable-input-group search-term-input");
    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.className = "clearable-text-field form-control";
    searchInput.placeholder = tc("搜索…", "Search…");
    searchInput.setAttribute("aria-label", tc("搜索场景", "Search scenes"));
    searchInput.value = search;
    activeSearchInput = searchInput;
    const syncClear = (): void => {
      const old = searchWrap.querySelector<HTMLElement>(".clearable-text-field-clear");
      if (searchInput.value !== "") {
        if (old === null) {
          const btn = el("button", "clearable-text-field-clear btn btn-secondary");
          btn.type = "button";
          btn.innerHTML = SVG_XMARK_FA;
          btn.title = tc("清除搜索", "Clear search");
          btn.setAttribute("aria-label", btn.title);
          btn.addEventListener("click", (event) => {
            event.preventDefault();
            searchInput.value = "";
            syncClear();
            applySearch();
            searchInput.focus();
          });
          searchWrap.appendChild(btn);
        }
      } else if (old !== null) {
        old.remove();
      }
    };
    searchWrap.appendChild(searchInput);
    syncClear();
    let composing = false;
    searchInput.addEventListener("compositionstart", () => {
      composing = true;
      stopSearchTimer();
    });
    searchInput.addEventListener("input", (event) => {
      if (composing || (event as InputEvent).isComposing === true) return;
      syncClear();
      stopSearchTimer();
      searchTimer = window.setTimeout(applySearch, 280);
    });
    searchInput.addEventListener("compositionend", () => {
      composing = false;
      syncClear();
      stopSearchTimer();
      searchTimer = window.setTimeout(applySearch, 0);
    });
    newBar.appendChild(searchWrap);

    if (tagFilter !== null) {
      refreshTagFilterOptions();
      newBar.appendChild(tagFilter.el);
    }

    // 发行时间：原版 native .ssd-range 下拉 / 自某日起
    const defaultDays = current?.defaultWindow.recentDays ?? baseWindow?.recentDays ?? 0;
    const rangeOptions: RangeOption[] = [
      {
        key: "",
        days: defaultDays,
        zh: defaultDays > 0 ? "近 " + defaultDays + " 天" : "不限时间（默认）",
        en: defaultDays > 0 ? "Past " + defaultDays + " days" : "All time (default)",
      },
      { key: "7", days: 7, zh: "近一周", en: "Past week" },
      { key: "30", days: 30, zh: "近一个月", en: "Past month" },
      { key: "365", days: 365, zh: "近一年", en: "Past year" },
      { key: "all", days: 0, zh: "不限时间", en: "All time" },
    ];
    const rangePicker = mountDateRangePicker({
      range: rangeKey,
      since: rangeSince,
      options: rangeOptions,
      variant: "native",
      onPick: (key, since) => {
        const nextKey = key as typeof rangeKey;
        const nextSince = nextKey === "since" ? since : "";
        if (nextKey === rangeKey && nextSince === rangeSince) return;
        const oldCut = (rangeWindow() ?? result?.window ?? baseWindow)?.since ?? null;
        rangeKey = nextKey;
        rangeSince = nextSince;
        page = 1;
        renderToolbar();
        const nextCut = (rangeWindow() ?? baseWindow)?.since ?? null;
        // 复刻原版 setTabRange：窗口起点没变（例如默认「近 N 天」切到
        // 「自某日起…」且预填的就是同一天）不重扫源站，只重绘
        if (baseWindow !== null && oldCut === nextCut) {
          renderBody();
          return;
        }
        if (nextKey === "since" && rangeSince === "") return;
        void load();
      },
    });
    newBar.appendChild(rangePicker);

    // 排序：原版 div.sort-by-select.dropdown.btn-group + 字段下拉 + 方向按钮
    const sortGroup = el("div", "sort-by-select dropdown btn-group");
    sortGroup.setAttribute("role", "group");
    const prepend = el("div", "input-group-prepend");
    const toggle = el("button", "dropdown-toggle btn btn-secondary");
    toggle.type = "button";
    toggle.setAttribute("aria-haspopup", "true");
    toggle.setAttribute("aria-expanded", "false");
    toggle.title = tc("排序字段：" + sortLabel(sortField), "Sort field: " + sortLabel(sortField));
    toggle.textContent = sortLabel(sortField);
    const menu = el("div", "dropdown-menu");
    for (const row of SORT_FIELDS) {
      const item = document.createElement("a");
      item.href = "javascript:void(0)";
      item.className = "dropdown-item" + (sortField === row.field ? " active" : "");
      item.textContent = tc(row.zh, row.en);
      if (row.titleZh !== undefined) item.title = tc(row.titleZh, row.titleEn ?? row.zh);
      item.addEventListener("click", (event) => {
        event.preventDefault();
        closeSortMenu();
        if (row.field === sortField) return;
        const wasPopularity = sortField === "POPULARITY";
        sortField = row.field;
        if (sortField === "POPULARITY") sortDir = "DESC";
        else if (sortField === "PERFORMERS" && sortDir !== "ASC") sortDir = "ASC";
        page = 1;
        renderToolbar();
        if (sortField === "POPULARITY" || wasPopularity) void load();
        else renderBody();
      });
      menu.appendChild(item);
    }
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      const open = sortGroup.classList.contains("show");
      closeSortMenu();
      if (!open) {
        sortGroup.classList.add("show");
        menu.classList.add("show");
        toggle.setAttribute("aria-expanded", "true");
        const rect = sortGroup.getBoundingClientRect();
        if (rect.left + 220 > window.innerWidth) menu.classList.add("ssd-pop-end");
      }
    });
    prepend.appendChild(toggle);
    sortGroup.appendChild(prepend);
    sortGroup.appendChild(menu);
    activeSortGroup = sortGroup;
    sortDocOff = (event) => {
      if (activeSortGroup !== null && activeSortGroup.contains(event.target as Node)) return;
      closeSortMenu();
    };
    document.addEventListener("click", sortDocOff, true);

    const dirBtn = el("button", "btn btn-secondary");
    dirBtn.type = "button";
    const popularity = sortField === "POPULARITY";
    dirBtn.disabled = popularity;
    dirBtn.title = popularity
      ? tc("热度只有「多→少」", "Popularity is always highest-first")
      : sortDir === "ASC"
        ? tc("升序", "Ascending")
        : tc("降序", "Descending");
    dirBtn.setAttribute("aria-label", dirBtn.title);
    dirBtn.innerHTML =
      sortDir === "ASC"
        ? SVG_CARET.replace("<svg ", '<svg style="transform:rotate(180deg)" ')
        : SVG_CARET;
    dirBtn.addEventListener("click", () => {
      if (sortField === "POPULARITY") return;
      sortDir = sortDir === "ASC" ? "DESC" : "ASC";
      page = 1;
      renderToolbar();
      renderBody();
    });
    sortGroup.appendChild(dirBtn);
    newBar.appendChild(sortGroup);

    const perPageWrap = el("div", "page-size-selector");
    const perPageSelect = document.createElement("select");
    perPageSelect.className = "btn-secondary form-control";
    perPageSelect.title = tc("每页数量", "Per page");
    perPageSelect.setAttribute("aria-label", perPageSelect.title);
    for (const size of [20, 40, 80]) {
      const option = document.createElement("option");
      option.value = String(size);
      option.textContent = String(size);
      perPageSelect.appendChild(option);
    }
    perPageSelect.value = String(perPage);
    perPageSelect.addEventListener("change", () => {
      perPage = Number.parseInt(perPageSelect.value, 10) || 40;
      page = 1;
      renderBody();
    });
    perPageWrap.appendChild(perPageSelect);
    newBar.appendChild(perPageWrap);

    // 多选入口（原版 .ssd-tabsel-btn；多选栏只在选择态插入）
    const selBtn = el("button", "btn btn-secondary ssd-tabsel-btn");
    selBtn.type = "button";
    selBtn.innerHTML = ICONS.edit;
    selBtn.title = tabSelOn ? tc("退出多选（Esc）", "Exit selection (Esc)") : tc("多选", "Select");
    selBtn.setAttribute("aria-label", selBtn.title);
    selBtn.addEventListener("click", () => (tabSelOn ? exitTabSel() : enterTabSel()));
    // CSS 用 .active 表示按钮激活态
    if (tabSelOn) selBtn.classList.add("active");
    newBar.appendChild(selBtn);

    // 视图切换（原版 .btn-group，网格/列表）
    const displayGroup = el("div", "btn-group");
    const gridBtn = el("button", "btn btn-secondary" + (displayMode === "grid" ? " active" : ""));
    gridBtn.type = "button";
    gridBtn.innerHTML = ICONS.gridLarge;
    gridBtn.title = tc("网格显示", "Grid view");
    gridBtn.setAttribute("aria-label", gridBtn.title);
    gridBtn.setAttribute("aria-pressed", displayMode === "grid" ? "true" : "false");
    gridBtn.addEventListener("click", () => setDisplayMode("grid"));
    displayGroup.appendChild(gridBtn);
    const listBtn = el("button", "btn btn-secondary" + (displayMode === "list" ? " active" : ""));
    listBtn.type = "button";
    listBtn.innerHTML = ICONS.listFilled;
    listBtn.title = tc("列表显示", "List view");
    listBtn.setAttribute("aria-label", listBtn.title);
    listBtn.setAttribute("aria-pressed", displayMode === "list" ? "true" : "false");
    listBtn.addEventListener("click", () => setDisplayMode("list"));
    displayGroup.appendChild(listBtn);
    newBar.appendChild(displayGroup);

    if (tabSelOn) {
      newBar.classList.add("is-selecting");
      newBar.insertBefore(buildSelbar(), displayGroup);
    }

    const refreshBtn = el("button", "btn btn-secondary ssd-tab-refresh");
    refreshBtn.type = "button";
    refreshBtn.innerHTML = ICONS.refreshAlt;
    refreshBtn.title = tc("重新查询 stash-box", "Re-query stash-box");
    refreshBtn.setAttribute("aria-label", tc("刷新", "Refresh"));
    refreshBtn.addEventListener("click", refreshPanel);
    newBar.appendChild(refreshBtn);

    if (displayMode !== "list") {
      const zoomWrap = el("div", "zoom-slider-container");
      const zoomInput = document.createElement("input");
      zoomInput.type = "range";
      zoomInput.className = "zoom-slider form-control-range";
      zoomInput.min = "0";
      zoomInput.max = "3";
      zoomInput.step = "1";
      zoomInput.value = String(zoom);
      zoomInput.title = tc("卡片大小", "Card size");
      zoomInput.setAttribute("aria-label", zoomInput.title);
      zoomInput.addEventListener("input", () => {
        zoom = Number.parseInt(zoomInput.value, 10) || 0;
        pane.querySelectorAll<HTMLElement>(".ssd-card-grid").forEach((grid) => {
          grid.setAttribute("data-zoom", String(zoom));
        });
        layoutGrid();
      });
      zoomWrap.appendChild(zoomInput);
      newBar.appendChild(zoomWrap);
    }

    if (previous !== null && previous.isConnected) previous.replaceWith(newBar);
    else pane.appendChild(newBar);
    bar = newBar;
    // 工具栏重建时 tagFilter.update() 发生在挂载前；挂载完成后再按新位置摆一次面板，
    // 否则窄屏点击标签触发重绘后仍沿用脱离文档时的 0 坐标（面板错位）。
    if (tagFilter !== null && tagFilter.isOpen()) {
      tagFilter.reposition();
      requestAnimationFrame(() => {
        if (tagFilter !== null && tagFilter.isOpen()) tagFilter.reposition();
      });
    }
    requestAnimationFrame(() => layoutGrid());
  }

  function renderBody(options: { keepToolbar?: boolean } = {}): void {
    stopLoadingClock();
    const keepToolbar =
      options.keepToolbar === true &&
      bar !== null &&
      bar.isConnected &&
      !loading &&
      result !== null &&
      (viewKind(result) === "content" || viewKind(result) === "no-match");
    if (keepToolbar) {
      // 搜索 / 标签筛选只更新工具栏以下的内容：保留输入框与标签面板本身，
      // 避免正在输入的光标被重建打断，也避免窄屏点标签时整块工具栏重挂导致页面回顶。
      for (const child of Array.from(pane.children)) {
        if (child !== bar) child.remove();
      }
    } else {
      clear(pane);
      bar = null;
      activeSearchInput = null;
      activeSortGroup = null;
    }
    lastPageItems = [];
    pane.classList.toggle("is-selecting", tabSelOn);

    if (loading) {
      loadingStartedAt = loadingStartedAt || Date.now();
      pane.appendChild(buildLoadingPanel());
      startLoadingClock();
      return;
    }

    if (result === null) {
      pane.appendChild(
        buildStatePanel({
          variant: "danger",
          icon: "danger",
          title: tc("加载失败", "Loading failed"),
          desc: error ?? tc("未知错误", "Unknown error"),
          actions: [
            { label: tc("重试", "Retry"), kind: "primary", onClick: () => void load(true) },
          ],
        }),
      );
      return;
    }

    const current = result;
    const kindNow = viewKind(current);
    if ((kindNow === "content" || kindNow === "no-match") && !keepToolbar) renderToolbar();

    if (kindNow === "no-sources") {
      pane.appendChild(
        buildStatePanel({
          variant: "warn",
          icon: "warn",
          title: tc("未配置 stash-box", "No stash-box configured"),
          desc: tc(
            "未配置 stash-box：请在 设置 → 元数据提供者 添加一个实例，然后重试。",
            "No stash-box configured — add one in Settings → Metadata Providers, then retry.",
          ),
          actions: [
            { label: tc("重试", "Retry"), kind: "primary", onClick: () => void load(true) },
            { label: tc("打开设置", "Open settings"), kind: "secondary", onClick: openSettings },
          ],
        }),
      );
      return;
    }

    if (kindNow === "unlinked") {
      const desc =
        kind === "performer"
          ? tc(
              "场景按 stash-box 编号查询。在演员编辑面板「Stash IDs」里为下列源各填一个编号，保存后自动重新查询。",
              'Scenes are queried by stash-box ID. Fill in one ID per source in the performer\'s "Stash IDs" section — it re-queries once saved.',
            )
          : tc(
              "场景按 stash-box 编号查询。在工作室编辑面板「Stash IDs」里为下列源各填一个编号，保存后自动重新查询。",
              'Scenes are queried by stash-box ID. Fill in one ID per source in the studio\'s "Stash IDs" section — it re-queries once saved.',
            );
      const rows = current.sources.length
        ? current.sources.map((source) =>
            buildSourceRow(source.name, "warn", tc("未关联", "Not linked"), true),
          )
        : [];
      const actions: StateAction[] = [];
      if (kind === "performer") {
        actions.push({
          label: tc("在源上查找 TA", "Find them on sources"),
          title: tc("按名字在各源搜索该演员", "Search this performer by name on the sources"),
          kind: "primary",
          onClick: () => openFindPanel(),
        });
      }
      actions.push(
        {
          label: tc("打开编辑面板", "Open edit panel"),
          kind: "secondary",
          onClick: openPerformerEditor,
        },
        { label: tc("重试", "Retry"), kind: "secondary", onClick: () => void load(true) },
      );
      pane.appendChild(
        buildStatePanel({
          variant: "warn",
          icon: "warn",
          title:
            kind === "performer"
              ? tc("该演员未关联 stash-box ID", "This performer has no stash-box ID")
              : tc("该工作室未关联 stash-box ID", "This studio has no stash-box ID"),
          desc,
          rows,
          actions,
        }),
      );
      return;
    }

    if (kindNow === "no-supported") {
      const anyUnsupported = current.sources.some((source) => source.unsupported);
      pane.appendChild(
        buildStatePanel({
          variant: "warn",
          icon: "warn",
          title: tc("无法查询已关联的源", "Can't query the linked sources"),
          desc: anyUnsupported
            ? tc(
                "已关联的源暂不支持这类查询",
                "The linked sources don't support this kind of query yet",
              )
            : tc("已关联的源上都没有这个工作室", "None of the linked sources has this studio"),
          actions: [
            { label: tc("重试", "Retry"), kind: "primary", onClick: () => void load(true) },
            { label: tc("打开设置", "Open settings"), kind: "secondary", onClick: openSettings },
          ],
        }),
      );
      return;
    }

    if (kindNow === "net-fail") {
      const failed = failedSources(current);
      pane.appendChild(
        buildStatePanel({
          variant: "warn",
          icon: "warn",
          title: tc("无法访问 stash-box", "Cannot reach stash-box"),
          desc: tc(
            "请求失败，没取到场景。检查网络或代理后重试。",
            "Request failed — no scenes fetched. Check your connection or proxy, then retry.",
          ),
          rows: failed.map((source) =>
            buildSourceRow(source.name, "warn", sourceErrText(source.error ?? ""), true),
          ),
          actions: [
            { label: tc("重试", "Retry"), kind: "primary", onClick: () => void load(true) },
            { label: tc("打开设置", "Open settings"), kind: "secondary", onClick: openSettings },
          ],
        }),
      );
      return;
    }

    if (kindNow === "ignored-hidden") {
      const v = computeView(current);
      appendInLibRow();
      pane.appendChild(buildIgnoredHiddenPanel(v));
      return;
    }

    if (kindNow === "empty") {
      if (inLibHiddenCount() > 0) {
        appendInLibRow();
        pane.appendChild(stateBox(tc("没有匹配的场景", "No matching scenes")));
        return;
      }
      pane.appendChild(stateForEmpty(current));
      return;
    }

    if (kindNow === "no-match") {
      appendInLibRow();
      pane.appendChild(buildNoMatchPanel(current, computeView(current)));
      return;
    }

    const view = computeView(current);
    lastPageItems = view.pageItems;
    const tagOn = tagFiltering();
    const needle = search.trim().toLowerCase();
    const hasFilter = needle !== "" || tagOn;

    // meta row（原版顺序：时间窗口 / 已忽略组 → 已在库中组 → 回退源 / 缺标签组）
    const winChips: HTMLElement[] = [];
    const fallbackChips: HTMLElement[] = [];
    if (rangeKey === "all") {
      const chip = el(
        "span",
        "ssd-chip ssd-chip--muted",
        tc("时间范围：不限 · 本次", "Time range: unlimited · this session"),
      );
      winChips.push(chip);
    }
    if (showIgnored) {
      winChips.push(
        el(
          "span",
          "ssd-chip ssd-chip--muted",
          tc("已忽略：临时显示 · 本次", "Ignored: shown · this session"),
        ),
      );
      const hideBtn = el(
        "button",
        "ssd-btn ssd-btn-sm ssd-btn-secondary",
        tc("恢复隐藏", "Hide again"),
      );
      hideBtn.type = "button";
      hideBtn.addEventListener("click", () => {
        showIgnored = false;
        renderBody();
      });
      winChips.push(hideBtn);
    }
    if (current.preferredFallback) {
      const fbChip = el(
        "span",
        "ssd-chip ssd-chip--muted",
        tc(
          current.preferredBoxLabel + " 无编号 · 已改查其他源",
          current.preferredBoxLabel + " has no ID · queried other sources",
        ),
      );
      fbChip.title = tc(
        "首选源没有编号，改查其他有编号的源。可在插件设置里改「首选源」。",
        "No ID on the preferred source, so sources that have one were queried. Change it in the plugin settings.",
      );
      fallbackChips.push(fbChip);
    }
    const missingSource = current.sources.find((source) => source.missingTags.length > 0);
    if (missingSource !== undefined) {
      const chip = el(
        "span",
        "ssd-chip ssd-chip--muted",
        tc(
          missingSource.name + " 缺少标签「" + missingSource.missingTags.join("、") + "」· 已跳过",
          missingSource.name + ": no tag " + missingSource.missingTags.join(", ") + " · skipped",
        ),
      );
      chip.title = tc(
        "这个源上找不到这些「必须有」的标签，所以没有查它。换一个源、或去掉这个标签就会照常查。",
        "This source has no such must-have tag, so it was skipped. Another source, or dropping that tag, queries it again.",
      );
      fallbackChips.push(chip);
    }
    const inLibGroup = inLibraryRow(inLibHiddenCount(), showInLib, toggleInLib);
    if (winChips.length > 0 || inLibGroup !== null || fallbackChips.length > 0) {
      const metaRow = el("div", "ssd-window-row");
      if (winChips.length > 0) {
        const group = el("div", "ssd-window-group");
        group.append(...winChips);
        metaRow.appendChild(group);
      }
      if (inLibGroup !== null) metaRow.appendChild(inLibGroup);
      if (fallbackChips.length > 0) {
        const group = el("div", "ssd-window-group");
        group.append(...fallbackChips);
        metaRow.appendChild(group);
      }
      pane.appendChild(metaRow);
    }

    const failed = failedSources(current);
    if (failed.length > 0) {
      const noticeBar = el("div", "ssd-notice-bar");
      const text = el(
        "span",
        "ssd-notice-text",
        tc(
          failed
            .map((source) => source.name + " 查询失败（" + sourceErrText(source.error ?? "") + "）")
            .join("；") + " · 结果可能不完整",
          failed
            .map((source) => source.name + " failed (" + sourceErrText(source.error ?? "") + ")")
            .join("; ") + " — the result may be incomplete",
        ),
      );
      noticeBar.appendChild(text);
      const retry = el("button", "ssd-btn ssd-btn-sm ssd-btn-secondary", tc("重试", "Retry"));
      retry.type = "button";
      retry.addEventListener("click", () => void load(true));
      noticeBar.appendChild(retry);
      pane.appendChild(noticeBar);
    }

    const countInfo = el(
      "div",
      "ssd-count-info ssd-count-line filter-container paginationIndex center-text text-muted",
    );
    countInfo.textContent = hasFilter
      ? tc(
          "第 " +
            page +
            " / " +
            view.pages +
            " 页 · 匹配 " +
            view.shown.length +
            " / " +
            view.wanted.length +
            " 个",
          "Page " +
            page +
            " of " +
            view.pages +
            " · " +
            view.shown.length +
            " matched / " +
            view.wanted.length +
            " found",
        )
      : tc(
          "第 " + page + " / " + view.pages + " 页 · 共 " + view.shown.length + " 个",
          "Page " + page + " of " + view.pages + " · " + view.shown.length + " total",
        );
    pane.appendChild(countInfo);

    if (current.stopped !== null) {
      const stopped = stopText(current.stopped);
      if (stopped !== null) {
        const slowInfo = el(
          "div",
          "ssd-count-info ssd-count-line filter-container paginationIndex center-text text-muted",
          stopped,
        );
        pane.appendChild(slowInfo);
      }
    }

    const sourceNameOf =
      querySources(current).length > 1
        ? (host: string): string =>
            current.sources.find((source) => source.host === host)?.name ?? host
        : undefined;
    const selectionOptions = {
      selecting: tabSelOn,
      isSelected: (item: SceneItem) => tabSelKeys.has(panelKey(item)),
      onToggleSelect: togglePanelSel,
    };
    if (displayMode === "list") {
      pane.appendChild(
        sceneRows(
          view.pageItems,
          {
            csize: 1,
            selecting: tabSelOn,
            isSelected: (item) => tabSelKeys.has(panelKey(item)),
            onToggleSelect: togglePanelSel,
            today: current.today,
            isReadScene: () => true,
            isFollowUnread: () => false,
            isSubscribedScene: (item) => isSubscribedItem(item),
            onOpen: (item, options) => openPanelScene(item, options?.anchor),
            onOpenLocal: openPanelLocal,
            onAddSourceId: addPanelSourceId,
            canAddSourceId: canAddPanelSourceId,
          },
          false,
          { unread: false },
        ),
      );
    } else {
      pane.appendChild(
        panelCardGrid(view.pageItems, current.today, {
          ...selectionOptions,
          zoom,
          onOpen: openPanelScene,
          onOpenLocal: openPanelLocal,
          onAddSourceId: addPanelSourceId,
          canAddSourceId: canAddPanelSourceId,
          localIdsOf: localIdsFor,
          onPerformer: openLocalPerformer,
          isSubscribed: isSubscribedItem,
          ...(sourceNameOf === undefined ? {} : { sourceNameOf }),
        }),
      );
    }
    if (view.pages > 1) pane.appendChild(panelPager(view.pages));
    requestAnimationFrame(() => layoutGrid());
    if (tabSelOn) requestAnimationFrame(() => tabSelPaint());
  }

  async function load(force = false): Promise<void> {
    const current = ++seq;
    // 窗口范围要按「上一轮结果」算：下面会把 result 清空
    const windowOverride = rangeWindow();
    loading = true;
    error = null;
    result = null;
    loadingRows = [];
    loadingStartedAt = Date.now();
    renderBody();

    try {
      const [next] = await Promise.all([
        loadPanel(
          kind,
          id,
          {
            onSources: (sources) => {
              if (current !== seq) return;
              loadingStartedAt = Date.now();
              loadingRows = sources.map((source) => ({
                index: source.index,
                name: source.name,
                status: "pending",
                detail: "",
              }));
              if (loading) renderBody();
            },
            onSourceDone: (index, outcome) => {
              if (current !== seq) return;
              const row = loadingRows.find((entry) => entry.index === index);
              if (row !== undefined) {
                if (outcome.error !== null) {
                  row.status = "warn";
                  row.detail = sourceErrText(outcome.error);
                } else {
                  row.status = "ok";
                  row.detail = tc("已获取 " + outcome.count + " 条", outcome.count + " fetched");
                }
              }
              if (loading) renderBody();
            },
          },
          tagFilter === null ? null : { rules, askTags: askTagsOn },
          {
            ...(windowOverride === undefined ? {} : { window: windowOverride }),
            sort: sortField,
            direction: sortDir,
            ...(force ? { force: true } : {}),
          },
        ),
        loadLocalPerformers(),
      ]);
      if (current !== seq || destroyed) return;
      result = next;
      baseWindow = next.defaultWindow;
      loading = false;
      stopLoadingClock();
      loadedSig = includeSig();
    } catch (cause) {
      if (current !== seq || destroyed) return;
      loading = false;
      stopLoadingClock();
      error = cause instanceof AppError ? cause.message : describeError(cause);
    }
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
    renderBody();
  };
  window.addEventListener("ssd:locale-changed", relabel);
  const offSubscribed = onSubscribedChange(() => {
    if (!destroyed) renderBody();
  });
  if (readBackfillEnabled()) {
    void refreshSubscribedKeys().then((changed) => {
      if (changed && !destroyed) renderBody();
    });
  }

  renderBody();
  void load();

  return () => {
    destroyed = true;
    offSubscribed();
    seq += 1;
    stopLoadingClock();
    window.clearTimeout(reloadTimer);
    window.clearTimeout(searchTimer);
    closeSortMenu();
    if (sortDocOff !== null) {
      document.removeEventListener("click", sortDocOff, true);
      sortDocOff = null;
    }
    window.removeEventListener("ssd:locale-changed", relabel);
    window.removeEventListener("resize", onResize);
    document.removeEventListener("keydown", onTabKey);
    tagFilter?.destroy();
    clear(pane);
  };
}

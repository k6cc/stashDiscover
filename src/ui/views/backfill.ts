/**
 * 补档视图（SceneBackfill 并入 3.0）：订阅 / 下载 / 记录 三个子 tab。
 *
 * 自包含：自己取数（api/backfill.ts）、自己轮询（可见 15s，不可见停，
 * 结果连续相同降到 60s）、自己记忆上次停留的子 tab（SSD:backfillSub）。
 * 外壳只负责把本视图挂进 content（P3 再加胶囊与入口）。
 */
import {
  confirmBackfill,
  deleteBackfill,
  fetchBackfillHistory,
  fetchBackfillList,
  fetchBackfillProgress,
  fetchBackfillStatus,
  pickBackfillImport,
  pushBackfill,
  resubscribeBackfill,
  retryBackfill,
  scanBackfillImport,
  type ImportScanScene,
} from "../../api/backfill";
import { tc } from "../../core/i18n";
import {
  SUB_GROUPS,
  capsuleCounts,
  downloadBucketOf,
  filterHistory,
  formatSize,
  formatSpeed,
  groupHistoryByDate,
  groupSubscriptions,
  historyCounts,
  isAlreadySubscribed,
  sceneDisplayTitle,
  type BackfillControl,
  type BackfillHistoryEntry,
  type BackfillProgressRow,
  type BackfillScene,
  type BackfillSubTab,
  type SubGroupId,
} from "../../domain/backfill";
import { readRaw, writeRaw } from "../../store/prefs-local";
import { el } from "../dom";
import { openDialog } from "../dialogs/base";
import { showToast } from "../toast";

const SUBTAB_KEY = "SSD:backfillSub";
const HISTORY_PAGE = 50;

interface BfState {
  tab: BackfillSubTab;
  scenes: BackfillScene[];
  subs: Record<string, unknown>;
  control: BackfillControl;
  progress: BackfillProgressRow[];
  connError: string;
  history: BackfillHistoryEntry[];
  historyKind: "all" | "linked" | "deleted";
  historyQuery: string;
  historyShown: number;
  capsule: { sub: number; dl: number; warn: boolean };
  loading: boolean;
  error: string;
  busy: boolean;
}

const state: BfState = {
  tab: readTab(),
  scenes: [],
  subs: {},
  control: {},
  progress: [],
  connError: "",
  history: [],
  historyKind: "all",
  historyQuery: "",
  historyShown: HISTORY_PAGE,
  capsule: { sub: 0, dl: 0, warn: false },
  loading: true,
  error: "",
  busy: false,
};

function readTab(): BackfillSubTab {
  const raw = readRaw(SUBTAB_KEY);
  return raw === "downloads" || raw === "history" || raw === "subs" ? raw : "subs";
}

let pollTimer = 0;
let pollSig = "";
let pollSame = 0;
let viewHost: HTMLElement | null = null;
let mounted = false;

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function refreshData(): Promise<void> {
  try {
    const [list, status, progress, history] = await Promise.all([
      fetchBackfillList(),
      fetchBackfillStatus(),
      fetchBackfillProgress(),
      fetchBackfillHistory(),
    ]);
    state.scenes = list.scenes ?? [];
    state.subs = list.subs ?? {};
    state.control = list.control ?? {};
    state.progress = progress.torrents ?? [];
    state.connError =
      progress.conn && progress.conn.ok === false ? (progress.conn.error ?? "") : "";
    state.history = history.items ?? [];
    const counts = status.counts ?? {};
    const cap = capsuleCounts(counts);
    state.capsule = {
      sub: status.capsule?.sub ?? cap.sub,
      dl: status.capsule?.dl ?? cap.dl,
      warn: Boolean(status.capsule?.warn),
    };
    state.loading = false;
    state.error = "";
  } catch (error) {
    state.loading = false;
    state.error = errText(error);
  }
  const sig = JSON.stringify([
    state.scenes.map((s) => [s.id, s.status, s.error]),
    state.progress.map((p) => [p.sceneId, p.state, p.progress, p.ready]),
    state.history.length,
    state.capsule,
  ]);
  pollSame = sig === pollSig ? pollSame + 1 : 0;
  pollSig = sig;
  paint();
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
  }
}

/** 视图入口：外壳每次重绘都会调用；旧轮询自动收掉 */
export function renderBackfillView(): HTMLElement {
  if (viewHost !== null && viewHost.isConnected) {
    viewHost.replaceChildren();
  } else {
    viewHost = el("div", "ssd-bf");
  }
  mounted = true;
  window.clearTimeout(pollTimer);
  paint();
  if (state.loading) void refreshData().then(schedulePoll);
  else {
    void refreshData().then(schedulePoll);
  }
  window.removeEventListener("visibilitychange", onVisibility);
  window.addEventListener("visibilitychange", onVisibility);
  return viewHost;
}

function setTab(tab: BackfillSubTab): void {
  state.tab = tab;
  writeRaw(SUBTAB_KEY, tab);
  // 看过「记录」后把新增基线推到最新已关联时间（胶囊记录数据此归零）
  if (tab === "history") {
    let maxAt = 0;
    for (const row of state.history) {
      if (row.kind === "linked") maxAt = Math.max(maxAt, Number(row.at) || 0);
    }
    if (maxAt > 0) writeRaw("SSD:backfillHistSeen", String(maxAt));
  }
  state.historyShown = HISTORY_PAGE;
  paint();
}

function toastError(error: unknown): void {
  showToast({ text: tc("操作失败：", "Failed: ") + errText(error), duration: 6000 });
}

async function runAction(fn: () => Promise<unknown>, okText?: string): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  paint();
  try {
    await fn();
    if (okText !== undefined) showToast({ text: okText, duration: 3000 });
  } catch (error) {
    toastError(error);
  } finally {
    state.busy = false;
    await refreshData();
  }
}

function btn(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", "ssd-bf-btn " + className);
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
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
      className: "ssd-bf-dialog",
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

// ── 订阅子 tab ──────────────────────────────────────────────────────────────

function subCard(scene: BackfillScene, group: SubGroupId): HTMLElement {
  const card = el("div", "ssd-bf-card");
  const title = el("div", "ssd-bf-card-title");
  title.textContent = sceneDisplayTitle(scene);
  const meta = el("div", "ssd-bf-card-meta");
  meta.textContent = [
    scene.code,
    scene.studio,
    scene.date,
    (scene.performers ?? []).slice(0, 2).join(", "),
  ]
    .filter((x) => typeof x === "string" && x !== "")
    .join(" · ");
  card.append(title, meta);
  if (scene.error) {
    const err = el("div", "ssd-bf-card-err");
    err.textContent = scene.error;
    card.appendChild(err);
  }
  const actions = el("div", "ssd-bf-card-actions");
  if (group === "push") {
    actions.appendChild(
      btn(tc("推送", "Push"), "primary", () => {
        void runAction(() => pushBackfill(scene.id, 0), tc("已推送", "Pushed"));
      }),
    );
  } else if (group === "judge") {
    actions.appendChild(
      btn(tc("确认", "Confirm"), "primary", () => {
        void runAction(() => confirmBackfill(scene.id, 0), tc("已确认", "Confirmed"));
      }),
    );
  }
  actions.appendChild(
    btn(tc("重试", "Retry"), "", () => {
      void runAction(() => retryBackfill(scene.id));
    }),
  );
  actions.appendChild(
    btn(tc("删除", "Delete"), "danger", () => {
      void confirmDialog(
        tc("删除这条订阅？", "Delete this subscription?"),
        tc("删除后会进入「记录 · 已删除」。", "It will move to History · Deleted."),
        tc("删除", "Delete"),
      ).then((ok) => {
        if (ok) void runAction(() => deleteBackfill([scene.id]), tc("已删除", "Deleted"));
      });
    }),
  );
  card.appendChild(actions);
  return card;
}

function renderSubs(): HTMLElement {
  const wrap = el("div", "ssd-bf-panel");
  const head = el("div", "ssd-bf-subhead");
  const groups = groupSubscriptions(state.scenes);
  const counts: Record<SubGroupId, number> = {
    push: groups.push.length,
    judge: groups.judge.length,
    seek: groups.seek.length,
  };
  const summary = el("div", "ssd-bf-summary");
  summary.textContent = SUB_GROUPS.map((g) => `${tc(g.zh, g.en)} ${counts[g.id]}`).join(" · ");
  head.append(
    summary,
    btn(tc("导入", "Import"), "primary", () => {
      void openImportDialog();
    }),
  );
  wrap.appendChild(head);
  for (const group of SUB_GROUPS) {
    const items = groups[group.id];
    const section = el("section", "ssd-bf-group");
    const h = el("div", "ssd-bf-group-head");
    h.textContent = `${tc(group.zh, group.en)} · ${items.length}`;
    section.appendChild(h);
    if (items.length === 0) {
      const empty = el("div", "ssd-bf-empty");
      empty.textContent = tc("暂无", "Nothing here");
      section.appendChild(empty);
    } else {
      const list = el("div", "ssd-bf-cards");
      for (const scene of items) list.appendChild(subCard(scene, group.id));
      section.appendChild(list);
    }
    wrap.appendChild(section);
  }
  return wrap;
}

async function openImportDialog(): Promise<void> {
  const body = el("div", "ssd-bf-import");
  const title = el("div", "ssd-bf-dialog-title");
  title.textContent = tc("导入库内无文件场景", "Import metadata-only scenes");
  const hint = el("div", "ssd-bf-dialog-hint");
  hint.textContent = tc(
    "只列出当前库里没有文件的场景；已订阅的会置灰。",
    "Only scenes without files are listed; already subscribed ones are disabled.",
  );
  const toolbar = el("div", "ssd-bf-import-bar");
  const list = el("div", "ssd-bf-import-list");
  const status = el("div", "ssd-bf-dialog-hint");
  status.textContent = tc("正在读取…", "Loading…");
  const selected = new Set<string>();
  let rows: ImportScanScene[] = [];
  let allBox: HTMLInputElement | null = null;

  const submit = btn(tc("导入选中", "Import selected"), "primary", () => {
    if (selected.size === 0) return;
    const ids = [...selected];
    void runAction(
      () => pickBackfillImport(ids),
      tc(`已导入 ${ids.length} 条`, `Imported ${ids.length}`),
    ).then(() => dialog.close());
  });
  submit.disabled = true;
  const reload = btn(tc("刷新", "Refresh"), "", () => void load());
  toolbar.append(submit, reload);
  body.append(title, hint, toolbar, status, list);

  const dialog = openDialog({ label: tc("导入", "Import"), className: "ssd-bf-dialog", body });

  function paintRows(): void {
    list.replaceChildren();
    if (rows.length === 0) {
      status.textContent = tc("没有可导入的无文件场景。", "No metadata-only scenes to import.");
      return;
    }
    const selectable = rows.filter((r) => r.subscribed !== true);
    status.textContent = tc(
      `共 ${rows.length} 条，可选 ${selectable.length} 条`,
      `${rows.length} rows, ${selectable.length} selectable`,
    );
    allBox = document.createElement("input");
    allBox.type = "checkbox";
    allBox.checked = selectable.length > 0 && selected.size === selectable.length;
    allBox.addEventListener("change", () => {
      selected.clear();
      if (allBox?.checked === true) for (const r of selectable) selected.add(r.id);
      submit.disabled = selected.size === 0;
      paintRows();
    });
    const allRow = el("label", "ssd-bf-import-row");
    allRow.append(allBox, document.createTextNode(tc(" 全选", " Select all")));
    list.appendChild(allRow);
    for (const row of rows) {
      const line = el("label", "ssd-bf-import-row");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.disabled = row.subscribed === true;
      box.checked = selected.has(row.id);
      box.addEventListener("change", () => {
        if (box.checked) selected.add(row.id);
        else selected.delete(row.id);
        submit.disabled = selected.size === 0;
      });
      const text = document.createElement("span");
      text.textContent =
        [row.code, row.title].filter((x) => x).join(" · ") +
        (row.subscribed === true ? tc("（已订阅）", " (subscribed)") : "");
      line.append(box, text);
      list.appendChild(line);
    }
  }

  async function load(): Promise<void> {
    status.textContent = tc("正在读取…", "Loading…");
    try {
      const out = await scanBackfillImport(1, 200);
      rows = out.scenes ?? [];
      selected.clear();
      submit.disabled = true;
      paintRows();
    } catch (error) {
      status.textContent = tc("读取失败：", "Failed: ") + errText(error);
    }
  }
  void load();
}

// ── 下载子 tab ──────────────────────────────────────────────────────────────

function renderDownloads(): HTMLElement {
  const wrap = el("div", "ssd-bf-panel");
  if (state.connError !== "") {
    const err = el("div", "ssd-bf-empty ssd-bf-err");
    err.textContent = tc("下载器连接失败：", "Downloader error: ") + state.connError;
    wrap.appendChild(err);
  }
  const buckets: {
    downloading: BackfillProgressRow[];
    paused: BackfillProgressRow[];
    awaiting: BackfillProgressRow[];
    failed: BackfillProgressRow[];
  } = { downloading: [], paused: [], awaiting: [], failed: [] };
  let totalSpeed = 0;
  for (const row of state.progress) {
    totalSpeed += Number(row.dlspeed) || 0;
    const bucket = downloadBucketOf(row);
    if (bucket === "paused") buckets.paused.push(row);
    else if (bucket === "awaiting") buckets.awaiting.push(row);
    else if (bucket === "failed" || bucket === "missing") buckets.failed.push(row);
    else buckets.downloading.push(row);
  }
  const summary = el("div", "ssd-bf-summary");
  summary.textContent = tc(
    `下载中 ${buckets.downloading.length} · 暂停 ${buckets.paused.length} · 待关联 ${buckets.awaiting.length} · 失败 ${buckets.failed.length}`,
    `Downloading ${buckets.downloading.length} · Paused ${buckets.paused.length} · To link ${buckets.awaiting.length} · Failed ${buckets.failed.length}`,
  );
  const speed = el("div", "ssd-bf-speed");
  speed.textContent = tc("总速度 ", "Speed ") + formatSpeed(totalSpeed);
  wrap.append(summary, speed);
  const groups: [string, string, BackfillProgressRow[]][] = [
    ["downloading", tc("下载中", "Downloading"), buckets.downloading],
    ["paused", tc("暂停", "Paused"), buckets.paused],
    ["awaiting", tc("待关联", "To link"), buckets.awaiting],
    ["failed", tc("失败 / 任务丢失", "Failed / lost"), buckets.failed],
  ];
  for (const [id, label, rows] of groups) {
    const section = el("section", "ssd-bf-group");
    const h = el("div", "ssd-bf-group-head");
    h.textContent = `${label} · ${rows.length}`;
    section.appendChild(h);
    if (rows.length === 0) {
      const empty = el("div", "ssd-bf-empty");
      empty.textContent = tc("暂无", "Nothing here");
      section.appendChild(empty);
    } else {
      const list = el("div", "ssd-bf-cards");
      for (const row of rows) list.appendChild(downloadCard(id, row));
      section.appendChild(list);
    }
    wrap.appendChild(section);
  }
  return wrap;
}

function downloadCard(bucket: string, row: BackfillProgressRow): HTMLElement {
  const card = el("div", "ssd-bf-card");
  const title = el("div", "ssd-bf-card-title");
  title.textContent = row.name || row.code || row.sceneId;
  const pct = Math.round((Number(row.progress) || 0) * 100);
  const meta = el("div", "ssd-bf-card-meta");
  meta.textContent = [
    row.code,
    row.resolution,
    formatSize(row.size),
    bucket === "downloading" ? `${pct}% · ${formatSpeed(row.dlspeed)}` : "",
    row.importError || row.error || "",
  ]
    .filter((x) => x !== "")
    .join(" · ");
  card.append(title, meta);
  const actions = el("div", "ssd-bf-card-actions");
  if (bucket === "failed") {
    actions.appendChild(
      btn(tc("重试", "Retry"), "", () => {
        void runAction(() => retryBackfill(row.sceneId));
      }),
    );
  }
  actions.appendChild(
    btn(tc("删除", "Delete"), "danger", () => {
      void confirmDialog(
        tc("删除并移除种子？", "Delete and remove torrent?"),
        tc(
          "确认后会同时从下载器移除这个种子，并写入「记录 · 已删除」。",
          "The torrent is removed from the downloader and the row moves to History · Deleted.",
        ),
        tc("删除", "Delete"),
      ).then((ok) => {
        if (ok) void runAction(() => deleteBackfill([row.sceneId]), tc("已删除", "Deleted"));
      });
    }),
  );
  card.appendChild(actions);
  return card;
}

// ── 记录子 tab ──────────────────────────────────────────────────────────────

function fmtAt(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function historyRow(entry: BackfillHistoryEntry): HTMLElement {
  const row = el("div", "ssd-bf-hist" + (entry.kind === "deleted" ? " deleted" : ""));
  const main = el("div", "ssd-bf-hist-main");
  const title = el("div", "ssd-bf-hist-title");
  title.textContent = sceneDisplayTitle({
    code: entry.code,
    title: entry.title,
    id: entry.sceneId,
  });
  const meta = el("div", "ssd-bf-hist-meta");
  meta.textContent = [
    entry.kind === "linked" ? tc("已关联", "Linked") : tc("已删除", "Deleted"),
    entry.code,
    entry.studio,
    (entry.performers ?? []).join(", "),
    formatSize(entry.size),
    entry.resolution,
    entry.release,
    fmtAt(entry.at),
    entry.deletedFrom ? tc("删除前：", "From: ") + entry.deletedFrom : "",
  ]
    .filter((x) => typeof x === "string" && x !== "")
    .join(" · ");
  main.append(title, meta);
  row.appendChild(main);
  const actions = el("div", "ssd-bf-hist-actions");
  if (entry.kind === "linked" && entry.sceneId) {
    const link = el("a", "ssd-bf-btn");
    link.href = "/scene/" + encodeURIComponent(entry.sceneId);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = tc("打开场景", "Open scene");
    actions.appendChild(link);
  } else if (entry.kind === "deleted") {
    const dup = isAlreadySubscribed(entry, state.scenes);
    const again = btn(tc("重新订阅", "Resubscribe"), "primary", () => {
      if (dup) return;
      void runAction(() => resubscribeBackfill(entry), tc("已重新订阅", "Resubscribed"));
    });
    again.disabled = dup;
    again.title = dup ? tc("已在订阅中", "Already subscribed") : "";
    actions.appendChild(again);
  }
  row.appendChild(actions);
  return row;
}

function renderHistory(): HTMLElement {
  const wrap = el("div", "ssd-bf-panel");
  const counts = historyCounts(state.history);
  const bar = el("div", "ssd-bf-hist-bar");
  const segments: [string, "all" | "linked" | "deleted", string, number][] = [
    ["all", "all", tc("全部", "All"), counts.all],
    ["linked", "linked", tc("已关联", "Linked"), counts.linked],
    ["deleted", "deleted", tc("已删除", "Deleted"), counts.deleted],
  ];
  for (const [key, kind, label, n] of segments) {
    const b = btn(`${label} ${n}`, state.historyKind === kind ? "on" : "", () => {
      state.historyKind = kind;
      state.historyShown = HISTORY_PAGE;
      paint();
    });
    b.dataset.kind = key;
    bar.appendChild(b);
  }
  if (state.history.length >= 6) {
    const input = document.createElement("input");
    input.type = "search";
    input.className = "ssd-bf-search";
    input.placeholder = tc(
      "搜索番号 / 标题 / 演员 / 工作室",
      "Search code / title / performer / studio",
    );
    input.value = state.historyQuery;
    input.addEventListener("input", () => {
      state.historyQuery = input.value;
      state.historyShown = HISTORY_PAGE;
      paint();
    });
    bar.appendChild(input);
  }
  wrap.appendChild(bar);
  const filtered = filterHistory(state.history, state.historyKind, state.historyQuery);
  if (filtered.length === 0) {
    const empty = el("div", "ssd-bf-empty");
    empty.textContent = tc("还没有记录", "No history yet");
    wrap.appendChild(empty);
    return wrap;
  }
  const shown = filtered.slice(0, state.historyShown);
  for (const group of groupHistoryByDate(shown)) {
    const section = el("section", "ssd-bf-group");
    const h = el("div", "ssd-bf-group-head");
    h.textContent = group.label;
    section.appendChild(h);
    const list = el("div", "ssd-bf-hist-list");
    for (const entry of group.items) list.appendChild(historyRow(entry));
    section.appendChild(list);
    wrap.appendChild(section);
  }
  if (filtered.length > shown.length) {
    const more = btn(
      tc(
        `显示更多（还有 ${filtered.length - shown.length} 条）`,
        `Show more (${filtered.length - shown.length} left)`,
      ),
      "",
      () => {
        state.historyShown += HISTORY_PAGE;
        paint();
      },
    );
    wrap.appendChild(more);
  }
  return wrap;
}

// ── 总渲染 ──────────────────────────────────────────────────────────────────

function paint(): void {
  if (state.tab === "history" && state.history.length > 0) {
    let maxAt = 0;
    for (const row of state.history) {
      if (row.kind === "linked") maxAt = Math.max(maxAt, Number(row.at) || 0);
    }
    const seen = Number(readRaw("SSD:backfillHistSeen")) || 0;
    if (maxAt > seen) writeRaw("SSD:backfillHistSeen", String(maxAt));
  }
  const host = viewHost;
  if (host === null) return;
  host.replaceChildren();
  const head = el("div", "ssd-bf-head");
  const h1 = el("div", "ssd-bf-title");
  h1.textContent = tc("补档", "Backfill");
  const capsule = el("div", "ssd-bf-capsule");
  const parts: string[] = [];
  if (state.capsule.sub > 0) parts.push(tc("订阅 ", "Subs ") + state.capsule.sub);
  if (state.capsule.dl > 0) parts.push(tc("下载 ", "DL ") + state.capsule.dl);
  if (parts.length > 0) capsule.textContent = parts.join(" · ");
  capsule.hidden = parts.length === 0;
  head.append(h1, capsule);
  const tabs = el("div", "ssd-bf-tabs");
  const tabDefs: [BackfillSubTab, string][] = [
    ["subs", tc("订阅", "Subscriptions")],
    ["downloads", tc("下载", "Downloads")],
    ["history", tc("记录", "History")],
  ];
  for (const [id, label] of tabDefs) {
    const b = btn(label, state.tab === id ? "on" : "", () => setTab(id));
    b.dataset.tab = id;
    tabs.appendChild(b);
  }
  host.append(head, tabs);
  if (state.error !== "") {
    const err = el("div", "ssd-bf-empty ssd-bf-err");
    err.textContent = tc("读取失败：", "Load failed: ") + state.error;
    err.appendChild(
      btn(tc("重试", "Retry"), "", () => {
        void refreshData();
      }),
    );
    host.appendChild(err);
    return;
  }
  if (state.loading) {
    const loading = el("div", "ssd-bf-empty");
    loading.textContent = tc("正在读取…", "Loading…");
    host.appendChild(loading);
    return;
  }
  if (state.tab === "subs") host.appendChild(renderSubs());
  else if (state.tab === "downloads") host.appendChild(renderDownloads());
  else host.appendChild(renderHistory());
}

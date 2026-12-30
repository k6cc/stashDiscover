/**
 * 补档（SceneBackfill 并入）领域纯函数：分组、记录筛选/日期分组、防重、速度格式化。
 * 不碰 DOM、不发请求，便于单测。
 */

export type BackfillSubTab = "subs" | "downloads" | "history";
export type SubGroupId = "push" | "judge" | "seek";
export type HistoryKind = "linked" | "deleted";

export interface BackfillCandidate {
  title?: string;
  resolution?: string;
  size?: number;
  seeders?: number;
  indexer?: string;
  freeleech?: boolean;
  tag?: string;
  verdict?: string;
  score?: number;
  infohash?: string;
  isMagnet?: boolean;
  prefetched?: boolean;
  overQuota?: boolean;
  hasContent?: boolean;
  failed?: string[];
}

export interface BackfillScene {
  id: string;
  status?: string;
  src?: string;
  host?: string;
  remoteId?: string;
  code?: string;
  title?: string;
  studio?: string;
  performers?: string[];
  date?: string;
  image?: string;
  shot?: string;
  query?: string;
  queryKind?: string;
  error?: string;
  importError?: string;
  importFails?: number;
  details?: string;
  rating?: number;
  tags?: string[];
  reject?: { title?: string; rules?: string[] } | null;
  hold?: boolean;
  parkedAt?: number;
  attempts?: number;
  nextSearchAt?: number;
  screen?: { pass?: number; pending?: number; unknown?: number; fail?: number } | null;
  topup?: { reason?: string; why?: string; tries?: number } | null;
  candidates?: BackfillCandidate[];
  chosen?: {
    hash?: string;
    title?: string;
    size?: number;
    resolution?: string;
    seeders?: number;
    freeleech?: boolean;
  };
  subscribedAt?: number;
  searchedAt?: number;
  readyAt?: number;
  pushedAt?: number;
}

/** 关联后媒体任务状态（后端 link_media 队列按 sceneId 记录） */
export interface BackfillLinkMedia {
  status?: string;
  shots?: { done?: number; total?: number };
  cover?: string;
  gallery?: string;
  group?: string;
  error?: string;
  updatedAt?: number;
  /** 入队时快照的保存项；旧记录缺省时按四项全开启展示 */
  options?: { cover?: boolean; shots?: boolean; gallery?: boolean; group?: boolean };
}

export interface BackfillHistoryEntry {
  kind: HistoryKind | string;
  at: number;
  media?: BackfillLinkMedia;
  host?: string;
  remoteId?: string;
  sceneId?: string;
  code?: string;
  title?: string;
  studio?: string;
  performers?: string[];
  date?: string;
  image?: string;
  links?: string[];
  size?: number;
  resolution?: string;
  release?: string;
  subscribedAt?: number;
  readyAt?: number;
  linkedAt?: number;
  deletedFrom?: string;
  reason?: string;
  torrentRemoved?: boolean;
}

export interface BackfillProgressRow {
  sceneId: string;
  code?: string;
  hash?: string;
  name?: string;
  state?: string;
  progress?: number;
  size?: number;
  downloaded?: number;
  dlspeed?: number;
  eta?: number;
  seeders?: number;
  ready?: boolean;
  status?: string;
  resolution?: string;
  release?: string;
  importError?: string;
  importFails?: number;
  error?: string;
  pushedAt?: number;
  readyAt?: number;
  shot?: string;
}

export interface BackfillStatusResult {
  ok?: boolean;
  counts?: {
    push?: number;
    judge?: number;
    seek?: number;
    downloading?: number;
    awaitLink?: number;
    subs?: number;
  };
  capsule?: { sub?: number; dl?: number; warn?: boolean };
  control?: BackfillControl;
  pipeline?: string;
}

export const LINK_SHOT_DIR_DEFAULT = "extrafanart";
export const LINK_SHOT_LIMIT_DEFAULT = 30;
export const LINK_SHOT_LIMIT_MAX = 100;

/** 剧照文件夹只收场景目录下的相对单层目录名；空值/非法回退 extrafanart（与后端同口径） */
export function normalizeLinkShotDir(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return LINK_SHOT_DIR_DEFAULT;
  if (text === "." || text === ".." || text.includes("..") || text.endsWith(".")) {
    return LINK_SHOT_DIR_DEFAULT;
  }
  const bad = '<>:"/\\|?*';
  for (const ch of text) {
    if (ch.charCodeAt(0) < 0x20 || bad.includes(ch)) return LINK_SHOT_DIR_DEFAULT;
  }
  return text;
}

/** 最大剧照数：1–100；0/非法回退 30，超过 100 截到 100（与后端同口径） */
export function normalizeLinkShotLimit(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return LINK_SHOT_LIMIT_DEFAULT;
  const n = Math.trunc(num);
  if (n < 1) return LINK_SHOT_LIMIT_DEFAULT;
  return Math.min(n, LINK_SHOT_LIMIT_MAX);
}

/** 图库必须有海报或剧照作为素材 */
export function linkGalleryAllowed(control: { linkCover?: boolean; linkShots?: boolean }): boolean {
  return control.linkCover === true || control.linkShots === true;
}

export interface BackfillControl {
  /** 补档总开关；缺省 / true = 开启 */
  enabled?: boolean;
  autoSearch?: boolean;
  autoPush?: boolean;
  autoImport?: boolean;
  /** 空场景自动导入订阅（总控；两模式共享） */
  autoImportEmpty?: boolean;
  /** 关联后保存：海报 / 剧照 / 图库 / 合集（补档配置，默认关） */
  linkCover?: boolean;
  linkShots?: boolean;
  /** 需要 linkCover 或 linkShots 至少一项开启才生效 */
  linkGallery?: boolean;
  linkGroup?: boolean;
  /** 剧照文件夹，默认 extrafanart */
  linkShotDir?: string;
  /** 最大剧照数，默认 30，范围 1–100 */
  linkShotLimit?: number;
  maxTotalGB?: number;
  maxPerDay?: number;
  searchGap?: number;
  searchPerHour?: number;
}

export interface BackfillListResult {
  ok?: boolean;
  scenes?: BackfillScene[];
  subs?: Record<string, unknown>;
  control?: BackfillControl;
  rules?: { text?: string } | null;
}

export interface BackfillProgressResult {
  ok?: boolean;
  torrents?: BackfillProgressRow[];
  conn?: { ok?: boolean; error?: string; qbVersion?: string };
  control?: BackfillControl;
  pipeline?: string;
  downloader?: string;
}

export interface BackfillHistoryResult {
  ok?: boolean;
  items?: BackfillHistoryEntry[];
  total?: number;
}

export const SUB_GROUPS: readonly { id: SubGroupId; zh: string; en: string }[] = [
  { id: "push", zh: "待推送", en: "Ready to push" },
  { id: "judge", zh: "待判断", en: "Needs review" },
  { id: "seek", zh: "待搜索", en: "To search" },
];

/** 订阅子 tab 的三组：按引擎状态归类；下载/忽略等状态返回 null */
export function subGroupOf(status: string | undefined): SubGroupId | null {
  switch (status) {
    case "matched":
      return "push";
    case "low_confidence":
      return "judge";
    case "captured":
    case "no_result":
    case "searching":
      return "seek";
    default:
      return null;
  }
}

export function groupSubscriptions(
  scenes: readonly BackfillScene[],
): Record<SubGroupId, BackfillScene[]> {
  const out: Record<SubGroupId, BackfillScene[]> = { push: [], judge: [], seek: [] };
  for (const scene of scenes) {
    const group = subGroupOf(scene.status);
    if (group !== null) out[group].push(scene);
  }
  return out;
}

/** 候选判定计数（SB 卡片 / 列表的判定徽章：通过 / 待定 / 未知 / 淘汰） */
export function verdictCounts(scene: BackfillScene): {
  pass: number;
  pending: number;
  unknown: number;
  fail: number;
} {
  const out = { pass: 0, pending: 0, unknown: 0, fail: 0 };
  for (const candidate of scene.candidates ?? []) {
    if (candidate.verdict === "pass") out.pass += 1;
    else if (candidate.verdict === "pending") out.pending += 1;
    else if (candidate.verdict === "fail") out.fail += 1;
    else out.unknown += 1;
  }
  return out;
}

export interface SubsCandidateFilterOptions {
  indexers: string[];
  resolutions: string[];
}

/** 订阅页「待推送」组最佳候选里真实出现过的索引器 / 分辨率（原版 pending 筛选同口径） */
export function subsCandidateFilterOptions(
  scenes: readonly BackfillScene[],
): SubsCandidateFilterOptions {
  const indexers = new Set<string>();
  const resolutions = new Set<string>();
  for (const scene of groupSubscriptions(scenes).push) {
    const candidate = bestCandidate(scene)?.candidate;
    if (candidate?.indexer) indexers.add(candidate.indexer);
    if (candidate?.resolution) resolutions.add(candidate.resolution);
  }
  return {
    indexers: [...indexers].sort(),
    resolutions: [...resolutions].sort(),
  };
}

/** 订阅页工具栏视图筛选：只作用于待推送组，按最佳候选的索引器 / 分辨率过滤 */
export function filterPushScenes(
  scenes: readonly BackfillScene[],
  indexer: string,
  resolution: string,
): BackfillScene[] {
  if (indexer === "" && resolution === "") return scenes.slice();
  return scenes.filter((scene) => {
    const candidate = bestCandidate(scene)?.candidate;
    if (!candidate) return false;
    return (
      (indexer === "" || (candidate.indexer ?? "") === indexer) &&
      (resolution === "" || (candidate.resolution ?? "") === resolution)
    );
  });
}

/** 最佳候选：与 SB 同口径（pass + pending，按分数、做种倒序） */
export function bestCandidate(
  scene: BackfillScene,
): { candidate: BackfillCandidate; index: number } | null {
  const all = scene.candidates ?? [];
  let bestIndex = -1;
  let best: BackfillCandidate | null = null;
  for (let index = 0; index < all.length; index += 1) {
    const candidate = all[index];
    if (!candidate) continue;
    if (candidate.verdict !== "pass" && candidate.verdict !== "pending") continue;
    if (
      best === null ||
      (candidate.score ?? 0) > (best.score ?? 0) ||
      ((candidate.score ?? 0) === (best.score ?? 0) &&
        (candidate.seeders ?? 0) > (best.seeders ?? 0))
    ) {
      best = candidate;
      bestIndex = index;
    }
  }
  return best === null ? null : { candidate: best, index: bestIndex };
}

function hasQuery(fields: readonly (string | undefined)[], q: string): boolean {
  if (q === "") return true;
  return fields.some((field) => typeof field === "string" && field.toLowerCase().includes(q));
}

/** 订阅子 tab 搜索：番号 / 标题 / 演员 / 工作室 / 日期 / 搜索词 / 候选标题 */
export function filterScenesByQuery(
  scenes: readonly BackfillScene[],
  query: string,
): BackfillScene[] {
  const q = query.trim().toLowerCase();
  if (q === "") return scenes.slice();
  return scenes.filter((scene) =>
    hasQuery(
      [
        scene.code,
        scene.title,
        scene.studio,
        scene.date,
        scene.query,
        (scene.performers ?? []).join(" "),
        scene.error,
        scene.importError,
        ...(scene.candidates ?? []).map((candidate) => candidate.title),
      ],
      q,
    ),
  );
}

/** 下载子 tab 搜索：种子名 / 解析标题 / 番号与关联的场景元数据 */
export function filterProgressByQuery(
  rows: readonly BackfillProgressRow[],
  sceneById: Readonly<Record<string, BackfillScene>>,
  query: string,
): BackfillProgressRow[] {
  const q = query.trim().toLowerCase();
  if (q === "") return rows.slice();
  return rows.filter((row) => {
    const scene = sceneById[row.sceneId];
    return hasQuery(
      [
        row.sceneId,
        row.code,
        row.name,
        row.release,
        row.resolution,
        row.error,
        row.importError,
        scene?.code,
        scene?.title,
        scene?.studio,
        (scene?.performers ?? []).join(" "),
      ],
      q,
    );
  });
}

export function sceneDisplayTitle(scene: {
  code?: string | undefined;
  title?: string | undefined;
  id?: string | undefined;
}): string {
  const title = (scene.title ?? "").trim();
  const code = (scene.code ?? "").trim();
  if (title !== "") return title;
  if (code !== "") return code;
  return scene.id ?? "";
}

export function historyCounts(items: readonly BackfillHistoryEntry[]): {
  all: number;
  linked: number;
  deleted: number;
} {
  let linked = 0;
  let deleted = 0;
  for (const item of items) {
    if (item.kind === "linked") linked += 1;
    else if (item.kind === "deleted") deleted += 1;
  }
  return { all: items.length, linked, deleted };
}

export function filterHistory(
  items: readonly BackfillHistoryEntry[],
  kind: "all" | HistoryKind,
  query: string,
): BackfillHistoryEntry[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (kind !== "all" && item.kind !== kind) return false;
    if (q === "") return true;
    const hay = [
      item.code,
      item.title,
      item.studio,
      item.release,
      (item.performers ?? []).join(" "),
    ]
      .filter((x) => typeof x === "string")
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 记录按日期分组：今天 / 昨天 / 近 7 天 / 月份（YYYY-MM） */
export function historyDateBucket(at: number, now: number): string {
  const day = 86400000;
  const today = dayStart(now);
  const target = dayStart(at);
  if (target >= today) return "今天";
  if (target >= today - day) return "昨天";
  if (target >= today - 6 * day) return "近 7 天";
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function groupHistoryByDate(
  items: readonly BackfillHistoryEntry[],
  now = Date.now(),
): { label: string; items: BackfillHistoryEntry[] }[] {
  const groups: { label: string; items: BackfillHistoryEntry[] }[] = [];
  const index = new Map<string, number>();
  for (const item of items) {
    const label = historyDateBucket(Number(item.at) || 0, now);
    let at = index.get(label);
    if (at === undefined) {
      at = groups.length;
      index.set(label, at);
      groups.push({ label, items: [] });
    }
    const group = groups[at];
    if (group) group.items.push(item);
  }
  return groups;
}

export function historyKeyOf(entry: { host?: string; remoteId?: string }): string {
  const host = (entry.host ?? "").trim();
  const remote = (entry.remoteId ?? "").trim();
  return host !== "" && remote !== "" ? `src:${host}:${remote}` : "";
}

/** 记录条目的多选键：与后端 history.remove_history 的判定字段保持一致 */
export function historySelectId(entry: BackfillHistoryEntry): string {
  return [
    entry.kind ?? "",
    String(entry.at ?? ""),
    entry.host ?? "",
    entry.remoteId ?? "",
    entry.sceneId ?? "",
    entry.code ?? "",
  ]
    .map((part) => encodeURIComponent(part))
    .join("|");
}

/** 重新订阅防重：host+remoteId 键或 sceneId 已在订阅/下载中 */
export function isAlreadySubscribed(
  entry: BackfillHistoryEntry,
  scenes: readonly BackfillScene[],
): boolean {
  const key = historyKeyOf(entry);
  const sceneId = (entry.sceneId ?? "").trim();
  return scenes.some(
    (scene) => (key !== "" && scene.id === key) || (sceneId !== "" && scene.id === sceneId),
  );
}

/** 记录卡片/详情上的媒体任务状态徽章文案与色档；未知状态不显示徽章。 */
export interface LinkMediaBadgeMeta {
  status: string;
  hue: string;
  zh: string;
  en: string;
}

export function linkMediaBadge(status: string | undefined): LinkMediaBadgeMeta | null {
  switch (status ?? "") {
    case "queued":
      return { status: "queued", hue: "cy", zh: "媒体排队", en: "Media queued" };
    case "running":
      return { status: "running", hue: "cy", zh: "媒体保存中", en: "Saving media" };
    case "done":
      return { status: "done", hue: "gr", zh: "媒体已保存", en: "Media saved" };
    case "skipped":
      return { status: "skipped", hue: "tx3", zh: "无可保存媒体", en: "No saveable media" };
    case "failed":
      return { status: "failed", hue: "re", zh: "媒体保存失败", en: "Media save failed" };
    default:
      return null;
  }
}

export type DownloadBucket = "downloading" | "paused" | "awaiting" | "failed" | "missing";

const PAUSED_STATES = new Set(["pausedDL", "pausedUP", "stoppedDL", "stoppedUP"]);

export function downloadBucketOf(row: BackfillProgressRow): DownloadBucket {
  if (row.status === "downloaded" || row.ready === true) return "awaiting";
  if (row.state === "missing") return "failed";
  if (row.importError || row.importFails) return "failed";
  if (row.state !== undefined && PAUSED_STATES.has(row.state)) return "paused";
  return "downloading";
}

export function formatSpeed(bytesPerSecond: number | undefined): string {
  const speed = Number(bytesPerSecond) || 0;
  if (speed <= 0) return "0 B/s";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  let value = speed;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatSize(bytes: number | undefined): string {
  const size = Number(bytes) || 0;
  if (size <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export interface BackfillCapsulePending {
  n: number;
  zh: string;
  en: string;
}

/** 胶囊第一组：沿用原版统计栏待处理卡的动态标签口径；全 0 时默认「待搜索」。 */
export function pendingCapsule(counts: {
  push?: number;
  judge?: number;
  seek?: number;
}): BackfillCapsulePending {
  const push = counts.push || 0;
  if (push > 0) return { n: push, zh: "待推送", en: "To push" };
  const judge = counts.judge || 0;
  if (judge > 0) return { n: judge, zh: "待判断", en: "To review" };
  const seek = counts.seek || 0;
  if (seek > 0) return { n: seek, zh: "待搜索", en: "To search" };
  return { n: 0, zh: "待搜索", en: "To search" };
}

export type BackfillBadgeTone = "gr" | "bl" | "cy" | "ye";

export interface BackfillBadge {
  n: number;
  tone: BackfillBadgeTone;
  plus?: boolean;
}

/** 原版导航角标优先级：有结果 → 待入库 → 下载中 → 已关联增量(+) → 待处理。 */
export function pickBackfillBadge(
  counts: {
    found?: number;
    ready?: number;
    active?: number;
    pending?: number;
  },
  doneInc = 0,
): BackfillBadge | null {
  if (counts === null || counts === undefined) return null;
  if ((counts.found || 0) > 0) return { n: counts.found || 0, tone: "gr" };
  if ((counts.ready || 0) > 0) return { n: counts.ready || 0, tone: "bl" };
  if ((counts.active || 0) > 0) return { n: counts.active || 0, tone: "cy" };
  if (doneInc > 0) return { n: doneInc, tone: "bl", plus: true };
  if ((counts.pending || 0) > 0) return { n: counts.pending || 0, tone: "ye" };
  return null;
}

export function backfillBadgeText(badge: BackfillBadge): string {
  if (badge.plus) return badge.n > 99 ? "+99" : `+${badge.n}`;
  return badge.n > 99 ? "99+" : String(badge.n);
}

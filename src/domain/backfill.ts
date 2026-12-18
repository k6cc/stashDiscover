/**
 * 补档（SceneBackfill 并入）领域纯函数：分组、记录筛选/日期分组、防重、速度格式化。
 * 不碰 DOM、不发请求，便于单测。
 */

export type BackfillSubTab = "subs" | "downloads" | "history";
export type SubGroupId = "push" | "judge" | "seek";
export type HistoryKind = "linked" | "deleted";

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
  links?: string[];
  query?: string;
  error?: string;
  importError?: string;
  importFails?: number;
  candidates?: unknown[];
  chosen?: { hash?: string; title?: string; size?: number; resolution?: string };
  subscribedAt?: number;
  searchedAt?: number;
  readyAt?: number;
  pushedAt?: number;
}

export interface BackfillHistoryEntry {
  kind: HistoryKind | string;
  at: number;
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

export interface BackfillControl {
  autoSearch?: boolean;
  autoPush?: boolean;
  autoImport?: boolean;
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
}

export interface BackfillProgressResult {
  ok?: boolean;
  torrents?: BackfillProgressRow[];
  conn?: { ok?: boolean; error?: string; qbVersion?: string };
  control?: BackfillControl;
  pipeline?: string;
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

export function groupSubscriptionsForDisplay(scenes: readonly BackfillScene[]): BackfillScene[] {
  return scenes.filter((scene) => subGroupOf(scene.status) !== null);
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

/** 胶囊口径（与后端 ops.do_status 一致，纯函数版便于前端单测） */
export function capsuleCounts(counts: {
  push?: number;
  judge?: number;
  seek?: number;
  downloading?: number;
  awaitLink?: number;
}): { sub: number; dl: number } {
  const sub = counts.push || counts.judge || counts.seek || 0;
  const dl = counts.awaitLink || counts.downloading || 0;
  return { sub, dl };
}

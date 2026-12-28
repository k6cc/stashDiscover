/**
 * 共演名单的服务端缓存结构（纯逻辑）。
 *
 * 浏览器只保存固定前 96 位：rank 顺序 + 每位资料；服务端最多缓存 1024 位，
 * 增量只回新增/变化/移除和默认名单变化。排序仍由视图层在这 96 位内本地完成。
 */
import type { CoStarAnchor, CoStarGroup } from "./performers";
import type { SceneItem } from "./scene";

export const COSTAR_CACHE_FM = 3;
export const COSTAR_SHOW_CAP = 96;
export const COSTAR_SYNC_MS = 12 * 3600 * 1000;

/** 共演榜单在界面上的同步状态：区分没缓存、正在同步、就绪、失败 */
export type CoStarStatus = "uncached" | "syncing" | "ready" | "failed";

export function coStarStatusOf(args: {
  hasCache: boolean;
  inFlight: boolean;
  failed: boolean;
  degraded: boolean;
}): CoStarStatus {
  if (args.inFlight) return "syncing";
  if (args.failed || args.degraded) return "failed";
  if (!args.hasCache) return "uncached";
  return "ready";
}

export interface CoStarActorEntry {
  id: string;
  name: string;
  gender: string;
  count: number;
  newest: string;
  coWith: CoStarAnchor[];
  followScenes: number;
  strongScenes: number;
  weakScenes: number;
  weakSmallScenes: number;
  multiScenes: number;
  fallback: boolean;
  image: string;
  images: string[];
  aliases: string[];
  birthdate: string;
  country: string;
  /** 服务端按显示字段算的版本；只用于判断资料是否变化 */
  ver: string;
}

export interface CoStarCache {
  fm: typeof COSTAR_CACHE_FM;
  host: string;
  /** 服务端上次健康核对时间（毫秒）；降级核对不推进 */
  at: number;
  /** 最近一次核对是降级结果：仍可展示已合并数据，但视为不新鲜、稍后重试 */
  degraded: boolean;
  /** 发起同步时的本地权威状态签名 */
  sig: string;
  ranks: string[];
  entries: Record<string, CoStarActorEntry>;
}

export interface CoStarSyncResult {
  host: string;
  rev: number;
  at: number;
  changed?: CoStarActorEntry[];
  removed?: string[];
  ranks?: string[];
  ranksHash?: string;
  /** 服务端降级原因（已拥有扫描/配置/box/资料查询失败等） */
  degraded?: string[];
  /** 本次同步实际向源站补查演员资料的耗时；未补查时不返回 */
  profileMs?: number;
  profileOk?: boolean;
}

function fnv32(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function coStarRanksHash(ranks: readonly string[]): string {
  return fnv32(ranks.join("|"));
}

/** 集合内容指纹：顺序无关、忽略空串/重复项，用来发现“数量没变但换了成员”。 */
export function coStarSetFingerprint(values: Iterable<string>): string {
  const seen = new Set<string>();
  let lo = 0;
  let hi = 0;
  for (const raw of values) {
    const value = String(raw ?? "")
      .trim()
      .toLowerCase();
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    const hash = Number.parseInt(fnv32(value), 16) >>> 0;
    lo = (lo + hash) >>> 0;
    hi = (hi + Math.imul(hash, 0x9e3779b1)) >>> 0;
  }
  return `${seen.size}:${lo.toString(16).padStart(8, "0")}:${hi.toString(16).padStart(8, "0")}`;
}

export function coStarKnown(cache: CoStarCache | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (cache === null) return out;
  for (const id of cache.ranks) {
    const entry = cache.entries[id];
    if (entry !== undefined) out[id] = entry.ver;
  }
  return out;
}

export function emptyCoStarCache(host: string): CoStarCache {
  return { fm: COSTAR_CACHE_FM, host, at: 0, degraded: false, sig: "", ranks: [], entries: {} };
}

export function normalizeCoStarCache(raw: unknown, host: string): CoStarCache {
  const empty = emptyCoStarCache(host);
  if (typeof raw !== "object" || raw === null) return empty;
  const rec = raw as Partial<Omit<CoStarCache, "fm">> & { fm?: number };
  if (rec.fm !== 1 && rec.fm !== COSTAR_CACHE_FM) return empty;
  if (rec.host !== host) return empty;
  const legacy = rec.fm === 1;
  const entries: Record<string, CoStarActorEntry> = {};
  const sourceEntries = typeof rec.entries === "object" && rec.entries !== null ? rec.entries : {};
  for (const [id, value] of Object.entries(sourceEntries)) {
    if (typeof value !== "object" || value === null) continue;
    const entry = value as Partial<CoStarActorEntry>;
    if (entry.id !== id) continue;
    entries[id] = {
      id,
      name: String(entry.name ?? ""),
      gender: String(entry.gender ?? "").toUpperCase(),
      count: Number(entry.count ?? 0),
      newest: String(entry.newest ?? ""),
      coWith: Array.isArray(entry.coWith) ? entry.coWith : [],
      followScenes: Number(entry.followScenes ?? 0),
      strongScenes: Number(entry.strongScenes ?? 0),
      weakScenes: Number(entry.weakScenes ?? 0),
      weakSmallScenes: Number(entry.weakSmallScenes ?? 0),
      multiScenes: Number(entry.multiScenes ?? 0),
      fallback: entry.fallback === true,
      image: String(entry.image ?? ""),
      images: Array.isArray(entry.images) ? entry.images.map(String).filter(Boolean) : [],
      aliases: Array.isArray(entry.aliases) ? entry.aliases.map(String) : [],
      birthdate: String(entry.birthdate ?? ""),
      country: String(entry.country ?? ""),
      ver: String(entry.ver ?? ""),
    };
  }
  const rawRanks = Array.isArray(rec.ranks) ? rec.ranks.map(String) : [];
  const ranks: string[] = [];
  for (const id of rawRanks) {
    if (entries[id] === undefined) continue;
    if (!ranks.includes(id)) ranks.push(id);
    if (ranks.length >= COSTAR_SHOW_CAP) break;
  }
  return {
    fm: COSTAR_CACHE_FM,
    host,
    // 旧版缓存缺多图字段：保留列表但标成未核对，打开页面立即补一次
    at: legacy ? 0 : Number(rec.at ?? 0),
    degraded: rec.degraded === true,
    sig: String(rec.sig ?? ""),
    ranks,
    entries,
  };
}

export function mergeCoStarResult(
  cache: CoStarCache,
  result: CoStarSyncResult,
  host: string,
  sig: string,
): { cache: CoStarCache; changed: boolean } {
  if (result.host !== host) return { cache, changed: false };
  const entries = { ...cache.entries };
  for (const id of result.removed ?? []) {
    if (id !== "") delete entries[id];
  }
  for (const entry of result.changed ?? []) {
    if (entry === null || typeof entry !== "object" || entry.id === "") continue;
    entries[entry.id] = {
      ...entry,
      images: Array.isArray(entry.images)
        ? entry.images.map(String).filter(Boolean)
        : (entries[entry.id]?.images ?? []),
    };
  }
  const rawRanks = Array.isArray(result.ranks) ? result.ranks : cache.ranks;
  const ranks: string[] = [];
  const seen = new Set<string>();
  for (const id of rawRanks) {
    if (id === "" || seen.has(id) || entries[id] === undefined) continue;
    seen.add(id);
    ranks.push(id);
    if (ranks.length >= COSTAR_SHOW_CAP) break;
  }
  // 只保留当前榜单内的 96 位，避免旧条目残留
  for (const id of Object.keys(entries)) {
    if (!seen.has(id)) delete entries[id];
  }
  const degraded = (result.degraded?.length ?? 0) > 0;
  const at = degraded ? cache.at : Number(result.at ?? cache.at);
  const changed =
    (result.changed?.length ?? 0) > 0 ||
    (result.removed?.length ?? 0) > 0 ||
    result.ranks !== undefined ||
    cache.at !== at ||
    cache.degraded !== degraded;
  return {
    cache: {
      fm: COSTAR_CACHE_FM,
      host,
      at,
      degraded,
      sig,
      ranks,
      entries,
    },
    changed,
  };
}

export function coStarGroupsFromCache(
  cache: CoStarCache | null,
  scenesFor: (id: string) => SceneItem[],
): CoStarGroup[] | null {
  if (cache === null) return null;
  const out: CoStarGroup[] = [];
  for (const id of cache.ranks) {
    const entry = cache.entries[id];
    if (entry === undefined) continue;
    out.push({
      id: entry.id,
      name: entry.name,
      gender: entry.gender,
      scenes: scenesFor(id),
      count: entry.count,
      newest: entry.newest,
      coWith: entry.coWith,
      followScenes: entry.followScenes,
      strongScenes: entry.strongScenes,
      weakScenes: entry.weakScenes,
      weakSmallScenes: entry.weakSmallScenes,
      multiScenes: entry.multiScenes,
      fallback: entry.fallback,
      image: entry.image,
      images: entry.images,
      aliases: entry.aliases,
      birthdate: entry.birthdate,
      country: entry.country,
    });
  }
  return out;
}

export function filterCoStarGroups<T extends { id: string }>(
  groups: readonly T[],
  anchorIds: ReadonlySet<string>,
): T[] {
  if (anchorIds.size === 0) return [...groups];
  const anchors = new Set([...anchorIds].map((id) => id.toLowerCase()));
  return groups.filter((group) => !anchors.has(group.id.toLowerCase()));
}

/**
 * 外部演员侧信息缓存（头像 + 别名）：同一条 findPerformer 批查获得的数据，
 * 统一上限 / 新鲜度 / 单条合并口径。纯逻辑，可脱离浏览器单测。
 */
export const PERFORMER_SIDE_CAP = 200;
export const PERFORMER_SIDE_FRESH_MS = 12 * 60 * 60 * 1000;

export interface PerformerSideEntry {
  image: string;
  aliases: string[];
  /** 该条最近一次校验源站的时间（毫秒）；超过 12h 触发后台复核 */
  at: number;
}

export interface PerformerSideFetch {
  image: string;
  aliases: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry !== "");
}

function sameAliases(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** 超过 12h（或缺失 / 坏时间戳）才需要向源站复核 */
export function performerSideNeedsRefresh(
  entry: PerformerSideEntry | undefined,
  now: number,
): boolean {
  if (entry === undefined) return true;
  if (!Number.isFinite(entry.at) || entry.at <= 0) return true;
  return now - entry.at > PERFORMER_SIDE_FRESH_MS;
}

/**
 * 合并一次源站校验结果：
 * - 有旧值：空头像 / 空别名不覆盖旧值，只把校验时间推进到 now；
 * - 无旧值：即使源站两项都为空也落一条负缓存（12h 内不重复问），价值由调用方决定是否写盘；
 * - `changed` 表示内容（头像或别名）发生变化，不含时间推进。
 */
export function mergePerformerSideEntry(
  previous: PerformerSideEntry | undefined,
  fetched: PerformerSideFetch,
  now: number,
): { entry: PerformerSideEntry; changed: boolean } {
  const image = fetched.image !== "" ? fetched.image : (previous?.image ?? "");
  const aliases =
    fetched.aliases.length > 0 ? [...fetched.aliases] : [...(previous?.aliases ?? [])];
  const changed =
    previous === undefined || image !== previous.image || !sameAliases(aliases, previous.aliases);
  return { entry: { image, aliases, at: now }, changed };
}

/** 解析新缓存记录里的一条；坏数据返回 null */
export function parsePerformerSideEntry(raw: unknown): PerformerSideEntry | null {
  if (!isRecord(raw)) return null;
  const at = typeof raw.at === "number" && Number.isFinite(raw.at) && raw.at > 0 ? raw.at : 0;
  if (at <= 0) return null;
  return {
    image: typeof raw.image === "string" ? raw.image : "",
    aliases: cleanAliases(raw.aliases),
    at,
  };
}

/**
 * 旧缓存迁移：头像（`coAvatar` / `portraits`，Record<id, url>）+
 * 别名（`performerAliases`，Record<id, string[]>）合成统一条目。
 * 同一 id 两边都有时校验时间取较早者（任一过期即复核）；坏值丢弃。
 */
export function mergeLegacyPerformerSide(
  portraits: unknown,
  portraitAt: number,
  aliases: unknown,
  aliasesAt: number,
): Record<string, PerformerSideEntry> {
  const portraitMap = isRecord(portraits) ? portraits : {};
  const aliasMap = isRecord(aliases) ? aliases : {};
  const ids = new Set([...Object.keys(portraitMap), ...Object.keys(aliasMap)]);
  const out: Record<string, PerformerSideEntry> = {};
  for (const id of ids) {
    if (id === "") continue;
    const hasPortrait =
      Object.prototype.hasOwnProperty.call(portraitMap, id) &&
      typeof portraitMap[id] === "string" &&
      portraitMap[id] !== "";
    const hasAlias =
      Object.prototype.hasOwnProperty.call(aliasMap, id) && Array.isArray(aliasMap[id]);
    if (!hasPortrait && !hasAlias) continue;
    const times: number[] = [];
    if (hasPortrait && Number.isFinite(portraitAt) && portraitAt > 0) times.push(portraitAt);
    if (hasAlias && Number.isFinite(aliasesAt) && aliasesAt > 0) times.push(aliasesAt);
    if (times.length === 0) continue;
    out[id] = {
      image: hasPortrait ? (portraitMap[id] as string) : "",
      aliases: hasAlias ? cleanAliases(aliasMap[id]) : [],
      at: Math.min(...times),
    };
  }
  return out;
}

/** 超过单源上限时返回应淘汰的最旧键（按校验时间升序） */
export function oldestPerformerSideKeys(
  entries: ReadonlyArray<readonly [string, PerformerSideEntry]>,
  cap: number = PERFORMER_SIDE_CAP,
): string[] {
  if (entries.length <= cap) return [];
  const sorted = [...entries].sort((a, b) => a[1].at - b[1].at);
  return sorted.slice(0, entries.length - cap).map(([key]) => key);
}

/**
 * 封面候选与失败负缓存规则（V2 原版同口径）。
 *
 * TPDB 会返回多张图，且首图常是外站直链（manyvids / phncdn / iwantclips）：
 * - 首图是动图（gif/webp）或与后备图不同域时，先显示后备图，后台再探测首图；
 * - 失败候选记入会话级负缓存（12 小时有效、10 分钟内不重试、超时不记失败）；
 * - StashDB / JAVStash 一般只有一张图，走单图直出，不受多图逻辑影响。
 */
export const COVER_FAIL_KEY = "SSD:imgfail.v1";
export const COVER_FAIL_TTL_MS = 12 * 60 * 60 * 1000;
export const COVER_FAIL_RETRY_MS = 10 * 60 * 1000;
export const COVER_PROBE_TIMEOUT_MS = 15_000;

export interface CoverFailMap {
  [url: string]: number;
}

export function coverCandidates(images: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of images ?? []) {
    const url = typeof raw === "string" ? raw.trim() : "";
    if (url === "" || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export function isAnimatedCover(url: string): boolean {
  return /\.gif(?:$|[?#])/i.test(url) || /\.webp(?:$|[?#])/i.test(url);
}

export function coverHost(url: string): string {
  try {
    return new URL(url, "https://ssd.invalid").host.toLowerCase();
  } catch {
    return "";
  }
}

/** 首图需要「静态图先行 + 后台探测」：动图，或与后备图不同域 */
export function riskyCoverFirst(images: readonly string[]): boolean {
  const list = coverCandidates(images);
  const first = list[0];
  const second = list[1];
  if (first === undefined || second === undefined) return false;
  const host = coverHost(first);
  return isAnimatedCover(first) || (host !== "" && host !== coverHost(second));
}

/** 负缓存里仍有效的失败时间戳；过期或无效返回 0 */
export function coverFailAt(failMap: Readonly<CoverFailMap>, url: string, now: number): number {
  const timestamp = Number(failMap[url]);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 0;
  return now - timestamp <= COVER_FAIL_TTL_MS ? timestamp : 0;
}

/** 最近 10 分钟内确认失败：本次直接跳过，不重复等待/重探 */
export function recentlyCoverFailed(
  url: string,
  failMap: Readonly<CoverFailMap>,
  now: number,
): boolean {
  const timestamp = coverFailAt(failMap, url, now);
  return timestamp > 0 && now - timestamp < COVER_FAIL_RETRY_MS;
}

export interface CoverPlan {
  list: string[];
  /** 需要后台探测的首图；最近 10 分钟失败过或不是风险首图时为空串 */
  risky: string;
  /** 主路径候选：首图有风险时为第 2 张起的后备列表，否则为全部列表 */
  rest: string[];
  /** 详情弹窗首帧显示用：按负缓存挑出第一张可尝试的图 */
  initial: string;
}

export function planCover(
  images: readonly string[],
  failMap: Readonly<CoverFailMap>,
  now: number,
): CoverPlan {
  const list = coverCandidates(images);
  if (list.length === 0) return { list, risky: "", rest: [], initial: "" };
  const first = list[0] ?? "";
  let risky = riskyCoverFirst(list) ? first : "";
  const rest = list.slice(risky === "" ? 0 : 1);
  if (risky !== "" && recentlyCoverFailed(risky, failMap, now)) risky = "";
  let initial = "";
  for (const url of rest) {
    if (!recentlyCoverFailed(url, failMap, now)) {
      initial = url;
      break;
    }
  }
  if (initial === "" && rest.length > 0) initial = rest[0] ?? "";
  return { list, risky, rest, initial };
}

export function normalizeCoverFailMap(raw: unknown, now: number): CoverFailMap {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: CoverFailMap = {};
  for (const [url, value] of Object.entries(raw as Record<string, unknown>)) {
    const timestamp = Number(value);
    if (url === "" || !Number.isFinite(timestamp) || timestamp <= 0) continue;
    if (now - timestamp > COVER_FAIL_TTL_MS) continue;
    out[url] = timestamp;
  }
  return out;
}

export function withCoverFailure(raw: unknown, url: string, now: number): CoverFailMap {
  const next = normalizeCoverFailMap(raw, now);
  if (url !== "") next[url] = now;
  return next;
}

export function withoutCoverFailure(raw: unknown, url: string, now: number): CoverFailMap {
  const next = normalizeCoverFailMap(raw, now);
  delete next[url];
  return next;
}

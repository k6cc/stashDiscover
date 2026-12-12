/**
 * 搜索结果重排 + 低匹配折叠（纯字符串计算，不发请求）。
 *
 * 索引器的 q 常是词 OR 匹配：只沾一个词的条目也会全量返回。这里按「标题命中了
 * query 的百分之多少」重排；低匹配不删、只折叠，用户可能拿标题里没写的一个词在搜。
 * 规则与旧实现逐字一致（含日期三元组加权），便于日后差分。
 */

export interface MatchResult {
  title?: string;
}

export interface RankedResults<T extends MatchResult> {
  primary: T[];
  low: T[];
}

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "with",
  "by",
  "from",
  "is",
  "it",
  "as",
  "be",
  "vol",
  "part",
  "full",
]);

export function normSearchText(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(
      /[^a-z0-9\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

export function searchQueryTokens(query: string): string[] {
  return normSearchText(query)
    .split(" ")
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word));
}

export function titleMatchScore(
  queryNorm: string,
  tokens: readonly string[],
  title: string,
): number {
  const text = normSearchText(title);
  if (text === "") return 0;
  if (queryNorm !== "" && text.includes(queryNorm)) return 1;
  if (tokens.length === 0) return 0;
  let hit = 0;
  for (const token of tokens) if (text.includes(token)) hit++;
  return hit / tokens.length;
}

/** 场景自身发行日期的常见写法（前后各一天，部分 tracker 差一天） */
export function sceneDateForms(iso: string): string[] {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (matched === null) return [];
  const base = Date.UTC(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]));
  const out: string[] = [];
  for (const offset of [-1, 0, 1]) {
    const day = new Date(base + offset * 86_400_000);
    const year = String(day.getUTCFullYear());
    const month = String(day.getUTCMonth() + 1).padStart(2, "0");
    const date = String(day.getUTCDate()).padStart(2, "0");
    out.push(
      `${year.slice(2)} ${month} ${date}`,
      `${year} ${month} ${date}`,
      `${date} ${month} ${year}`,
      `${date} ${month} ${year.slice(2)}`,
    );
  }
  return out;
}

const ANY_DATE_RX =
  /(^| )((19|20)\d{2} [01]\d [0-3]\d|[0-3]\d [01]\d (19|20)\d{2}|\d{2} [01]\d [0-3]\d)( |$)/;

export function rankSearchResults<T extends MatchResult>(
  list: readonly T[],
  query: string,
  sceneDate = "",
): RankedResults<T> {
  const dateForms = sceneDateForms(sceneDate);
  const queryNorm = normSearchText(query);
  const tokens = searchQueryTokens(query);
  const queryDate = /^\d{2} \d{2} \d{2}( |$)/.test(queryNorm) ? queryNorm.slice(0, 8) : "";

  const scored = list.map((result, index) => {
    const base = titleMatchScore(queryNorm, tokens, result.title ?? "");
    let score = base;
    if (queryDate !== "" && base > 0) {
      const title = " " + normSearchText(result.title ?? "") + " ";
      score = title.includes(` ${queryDate} `) ? Math.min(1, base + 0.34) : base * 0.85;
    } else if (dateForms.length > 0 && base > 0) {
      const title = " " + normSearchText(result.title ?? "") + " ";
      const hit = dateForms.some((form) => title.includes(` ${form} `));
      if (hit) score = Math.min(1, base + 0.34);
      else if (ANY_DATE_RX.test(title.trim())) score = base * 0.6;
    }
    return { result, index, score };
  });

  if (!scored.some((entry) => entry.score > 0)) {
    return { primary: list.slice(), low: [] };
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  const fold = scored.length >= 8; // 结果本来就少就别藏，藏了像「没搜到」
  const primary: T[] = [];
  const low: T[] = [];
  for (const entry of scored) {
    if (fold && entry.score < 0.5) low.push(entry.result);
    else primary.push(entry.result);
  }
  const minPrimary = Math.max(3, Math.ceil(scored.length * 0.2));
  while (primary.length < minPrimary && low.length > 0) {
    const next = low.shift();
    if (next !== undefined) primary.push(next);
  }
  return { primary, low };
}

/** 搜索历史纯逻辑：最短 2 字、忽略大小写去重、最近在前、最多 12 条。 */

export const SEARCH_HISTORY_MAX = 12;
export const SEARCH_HISTORY_MIN_LENGTH = 2;

/** 清洗读到的历史值（坏数据 / 脏数组静默兜底） */
export function normalizeSearchHistory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const term = item.trim();
    if (term.length < SEARCH_HISTORY_MIN_LENGTH) continue;
    if (out.some((entry) => entry.toLowerCase() === term.toLowerCase())) continue;
    out.push(term);
    if (out.length >= SEARCH_HISTORY_MAX) break;
  }
  return out;
}

/** 追加 / 置顶一个搜索词；太短或为空时原样返回清洗后的列表 */
export function addSearchHistoryTerm(list: readonly string[], term: string): string[] {
  const current = normalizeSearchHistory(list);
  const value = term.trim();
  if (value.length < SEARCH_HISTORY_MIN_LENGTH) return current;
  const lower = value.toLowerCase();
  return [value, ...current.filter((entry) => entry.toLowerCase() !== lower)].slice(
    0,
    SEARCH_HISTORY_MAX,
  );
}

export function removeSearchHistoryTerm(list: readonly string[], term: string): string[] {
  const lower = term.trim().toLowerCase();
  return normalizeSearchHistory(list).filter((entry) => entry.toLowerCase() !== lower);
}

/** 历史下拉过滤：空查询显示全部，否则按子串忽略大小写过滤 */
export function filterSearchHistory(list: readonly string[], query: string): string[] {
  const current = normalizeSearchHistory(list);
  const lower = query.trim().toLowerCase();
  if (lower === "") return current;
  return current.filter((entry) => entry.toLowerCase().includes(lower));
}

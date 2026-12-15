/**
 * 搜索：多字段匹配 + 高亮片段（纯函数）。
 *
 * 字段口径与原版发现页 `itemHaystack` 一致：标题 / 番号 / 简介 / 工作室 / 演员 / 标签 /
 * 源名（同一部片在不同源上的叫法可能不同，原版也比 `item.boxName`）。全部小写后做子串
 * 匹配 —— 不做分词：中文、日文、带连字符的番号都靠子串就能命中，分词反而会漏。
 *
 * 注意 tab 页另有一套（`panel/view.ts` 的 `matchesPanelQuery`）：它在上面 7 段之外还比
 * `director`，与原版 tab 的 8 段口径对齐。
 */
import type { SceneItem } from "./scene";

export type SearchField =
  | "title"
  | "code"
  | "details"
  | "studio"
  | "performers"
  | "tags"
  | "source";

export interface SearchHit {
  field: SearchField;
  text: string;
}

function joinPerformers(item: SceneItem): string {
  return item.performers.map((performer) => performer.name).join(" ");
}

/** 一个字段一段文本：高亮用它，匹配也用它，两处口径不会漂 */
export function fieldTexts(item: SceneItem): SearchHit[] {
  return [
    { field: "title", text: item.title },
    { field: "code", text: item.code },
    { field: "details", text: item.details },
    { field: "studio", text: item.studio },
    { field: "performers", text: joinPerformers(item) },
    { field: "tags", text: item.tags.join(" ") },
    // 原版第 7 段是 `item.boxName`；拿不到源名时退回域名，保证老数据也能按源搜到
    { field: "source", text: item.sourceName ?? item.host },
  ];
}

export function normalizeQuery(query: string): string {
  return String(query ?? "")
    .trim()
    .toLowerCase();
}

export function itemHaystack(item: SceneItem): string {
  return fieldTexts(item)
    .map((hit) => hit.text)
    .filter((text) => text !== "")
    .join(" ")
    .toLowerCase();
}

export function matchesQuery(item: SceneItem, query: string): boolean {
  const needle = normalizeQuery(query);
  if (needle === "") return true;
  return itemHaystack(item).includes(needle);
}

export function filterByQuery(items: readonly SceneItem[], query: string): SceneItem[] {
  const needle = normalizeQuery(query);
  if (needle === "") return items.slice();
  return items.filter((item) => itemHaystack(item).includes(needle));
}

export interface HighlightPart {
  text: string;
  hit: boolean;
}

/**
 * 把文本按查询切成「命中 / 未命中」片段。大小写无关，命中所有出现位置；
 * 查询为空或没命中时返回整段未命中（调用方直接拼回去即可）。
 */
export function highlight(text: string, query: string): HighlightPart[] {
  const source = String(text ?? "");
  const needle = normalizeQuery(query);
  if (source === "" || needle === "") return source === "" ? [] : [{ text: source, hit: false }];

  const lower = source.toLowerCase();
  const parts: HighlightPart[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    const at = lower.indexOf(needle, cursor);
    if (at < 0) break;
    if (at > cursor) parts.push({ text: source.slice(cursor, at), hit: false });
    parts.push({ text: source.slice(at, at + needle.length), hit: true });
    cursor = at + needle.length;
  }
  if (cursor < source.length) parts.push({ text: source.slice(cursor), hit: false });
  return parts;
}

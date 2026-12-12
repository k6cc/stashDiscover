/**
 * 场景链接的去重与命名（纯函数）。
 *
 * 口径（旧实现 2026-12-10 定稿）：只有「trim + 去尾斜杠 + 小写」后**全等**才合并。
 * 曾经按标签去重，会把 DMM 的 `mono/dvd` 与 `digital/videoa` 并成一个，
 * 等于少给用户一个入口 —— 别走回头路。
 *
 * 同站多条时补一段差异（`DMM · mono/dvd`），差异段取两条地址「第一处不同」起的两段；
 * 连差异段都取不到（同路径同参数）就补序号，绝不吞入口。
 */

export interface LinkEntry {
  url: string;
  /** 源站给的站点名（`site.name`） */
  site?: string;
}

export interface LinkRow {
  url: string;
  label: string;
}

/** 只在解析相对地址时用：真实页面里由浏览器按当前站点解析 */
const BASE = "http://ssd.invalid";

export function linkKey(url: string): string {
  return String(url ?? "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** 站点名缺失时的兜底：域名去 www；解析不出来就原样返回 */
export function urlHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, "");
  } catch {
    return String(url ?? "");
  }
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 同站多条链接的区分段：第一处不同起最多两段；路径一致就看 query */
export function urlDiffTail(url: string, reference: string): string {
  let a: URL;
  let b: URL;
  try {
    a = new URL(String(url), BASE);
    b = new URL(String(reference), BASE);
  } catch {
    return "";
  }
  const left = a.pathname.split("/").filter(Boolean);
  const right = b.pathname.split("/").filter(Boolean);
  let shared = 0;
  while (shared < left.length && shared < right.length && left[shared] === right[shared]) {
    shared += 1;
  }
  if (shared < left.length) {
    return left
      .slice(shared, shared + 2)
      .map(decodeSegment)
      .join("/");
  }
  if (shared < right.length) {
    return right
      .slice(shared, shared + 2)
      .map(decodeSegment)
      .join("/");
  }
  if (a.search !== "" && a.search !== b.search) return a.search.slice(0, 16);
  return "";
}

export function dedupeLinks(entries: readonly LinkEntry[]): LinkRow[] {
  const seen = new Set<string>();
  const rows: { url: string; label: string }[] = [];

  for (const entry of entries) {
    const url = String(entry?.url ?? "");
    if (url.trim() === "") continue;
    const key = linkKey(url);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    const label = String(entry.site ?? "").trim() || urlHost(url);
    if (label === "") continue;
    rows.push({ url, label });
  }

  const byLabel = new Map<string, string[]>();
  for (const row of rows) {
    const group = byLabel.get(row.label) ?? [];
    group.push(row.url);
    byLabel.set(row.label, group);
  }

  const used = new Map<string, number>();
  return rows.map((row) => {
    let label = row.label;
    const group = byLabel.get(row.label) ?? [];
    if (group.length > 1) {
      const reference = (group[0] === row.url ? group[1] : group[0]) ?? row.url;
      const tail = urlDiffTail(row.url, reference);
      if (tail !== "") label = label + " · " + tail;
    }
    const seenLabel = (used.get(label) ?? 0) + 1;
    used.set(label, seenLabel);
    if (seenLabel > 1) label = label + " (" + seenLabel + ")";
    return { url: row.url, label };
  });
}

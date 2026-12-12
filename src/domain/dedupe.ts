/**
 * 去重与合并（纯函数）。
 *
 * 三条互不相干的规则：
 *   · 同番号合并：只在设置 `codeDedupe` 打开时生效（欧美站的 code 多为站内编号或哈希，
 *     打开会把不同片并成一条，所以默认关）；
 *   · 多源合并：同一部片在多个 stash-box 上都有，按「源内 id」去重、先到先得；
 *   · 在库过滤：把已入库的条目剔掉（最新列表用；榜单不剔 —— 榜单位次本身有参考价值）。
 */

export function dedupeByCode<T>(
  items: readonly T[],
  codeOf: (item: T) => string,
  enabled: boolean,
): T[] {
  if (!enabled) return items.slice();
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = String(codeOf(item) ?? "")
      .trim()
      .toLowerCase();
    if (key !== "") {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(item);
  }
  return out;
}

/** 多源合并：按 id 去重，保留先出现的那条（源顺序即优先级） */
export function mergeById<T>(lists: readonly (readonly T[])[], idOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const list of lists) {
    for (const item of list) {
      const id = String(idOf(item) ?? "");
      if (id === "" || seen.has(id)) continue;
      seen.add(id);
      out.push(item);
    }
  }
  return out;
}

/** 在库过滤：只留 `isOwned` 返回 false 的条目 */
export function filterOwned<T>(items: readonly T[], isOwned: (item: T) => boolean): T[] {
  return items.filter((item) => !isOwned(item));
}

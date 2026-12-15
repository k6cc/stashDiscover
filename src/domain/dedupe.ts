/**
 * 同番号去重（纯函数）。
 *
 * 只在设置 `codeDedupe` 打开时生效（欧美站的 code 多为站内编号或哈希，
 * 打开会把不同片并成一条，所以默认关）。
 * 在库 / 忽略过滤由视图层各自内联（`ui/views/shared.ts` 的 `filterScenes` 等），
 * 多源合并在 3.0 没有入口（视图始终单源）。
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

/**
 * 五项显示上限（纯函数）。
 *
 * 口径沿用旧实现（2026-12-03 拆成五个）：
 *   · 总览：同一演员最多 2 条、同一工作室最多 2 条、同一共演源头最多 2 位；
 *   · 最新列表：同一演员最多 6 条（让一行里多出现几个人）；
 *   · 工作室视图：每个工作室最多 6 条（硬上限）。
 * 旧键 `capPerActor` / `capPerStudio` 只作读取兜底，新键各自独立。
 */
import type { SceneItem } from "./scene";

export const OVERVIEW_CAP_PER_ACTOR = 2;
export const OVERVIEW_CAP_COSTAR = 2;
export const OVERVIEW_CAP_PER_STUDIO = 2;
export const LATEST_CAP_PER_ACTOR = 6;
export const STUDIO_LIST_CAP = 6;

/**
 * 通用「每键最多 N 条」：按传入顺序扫描，超额的条目直接跳过，直到凑满 limit。
 *
 * `soft` 只对「一条有多个键」的场合有意义：
 *   · 硬上限（默认，工作室用）：任一键满额就整条跳过；
 *   · 软上限（演员用，原版 capByActor）：只要**任一键还有名额**就保留整条、全员 +1，
 *     所以单人实际条数可能超过 N。改成硬上限会把多人共演整片砍掉。
 */
export function capPerKeys<T>(
  items: readonly T[],
  keysOf: (item: T) => readonly string[],
  cap: number,
  limit = Number.POSITIVE_INFINITY,
  soft = false,
): T[] {
  const counts = new Map<string, number>();
  const out: T[] = [];
  for (const item of items) {
    if (out.length >= limit) break;
    const keys = keysOf(item).filter((key) => key !== "");
    if (keys.length === 0) {
      out.push(item);
      continue;
    }
    const under = keys.map((key) => (counts.get(key) ?? 0) < cap);
    const keep = soft ? under.some(Boolean) : under.every(Boolean);
    if (!keep) continue;
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    out.push(item);
  }
  return out;
}

export function capPerPerformer(
  items: readonly SceneItem[],
  cap: number,
  limit = Number.POSITIVE_INFINITY,
): SceneItem[] {
  return capPerKeys(
    items,
    (item) => item.performers.map((performer) => performer.id),
    cap,
    limit,
    true,
  );
}

export function capPerStudio(
  items: readonly SceneItem[],
  cap: number,
  limit = Number.POSITIVE_INFINITY,
): SceneItem[] {
  return capPerKeys(items, (item) => [item.studio.trim().toLowerCase()], cap, limit);
}

/**
 * 只按**库内关联**演员计名额的上限（原版 capByActor 口径）：
 * 没关联到库的演员不占名额；一条片里没有任何库内演员时直接放行。
 * `linked === null`（库内列表还没读到）时退回「所有演员都算」的旧口径。
 */
export function capPerLinkedPerformer(
  items: readonly SceneItem[],
  cap: number,
  linked: ReadonlySet<string> | null,
  limit = Number.POSITIVE_INFINITY,
): SceneItem[] {
  if (linked === null) return capPerPerformer(items, cap, limit);
  return capPerKeys(
    items,
    (item) =>
      item.performers
        .filter((performer) => linked.has(performer.id))
        .map((performer) => performer.id),
    cap,
    limit,
    true,
  );
}

/** 旧键兜底：新键缺失时读 `capPerActor` / `capPerStudio`，再缺省用默认值 */
export function capPref(
  prefs: Record<string, unknown>,
  key: string,
  legacyKey: string | null,
  fallback: number,
): number {
  const read = (name: string): number | null => {
    const value = Number(prefs[name]);
    return Number.isFinite(value) && value >= 1 ? Math.trunc(value) : null;
  };
  return read(key) ?? (legacyKey === null ? null : read(legacyKey)) ?? fallback;
}

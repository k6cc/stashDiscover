/**
 * 设置页的设备偏好（纯逻辑）：回看窗口、五项上限、角标位置、总览模块顺序。
 *
 * 只做「读出来的值怎么归一化」，不碰 localStorage；写回走 store/page-prefs。
 * 键名固定，`capPerActor` / `capPerStudio` 只作读取兜底。
 */
import {
  capPref,
  LATEST_CAP_PER_ACTOR,
  OVERVIEW_CAP_COSTAR,
  OVERVIEW_CAP_PER_ACTOR,
  OVERVIEW_CAP_PER_STUDIO,
  STUDIO_LIST_CAP,
} from "./caps";
import { OVERVIEW_MODULES, type OverviewModule } from "./datasets";
import { DEFAULT_MIRROR_WINDOW_DAYS, normalizeWindowDays, windowStart } from "./window";

export type BadgePos = "tl" | "bl";

export interface Caps {
  overviewCapPerActor: number;
  overviewCoStarPerSource: number;
  overviewCapPerStudio: number;
  latestCapPerActor: number;
  studioListCapPerStudio: number;
}

export const DEFAULT_CAPS: Caps = {
  overviewCapPerActor: OVERVIEW_CAP_PER_ACTOR,
  overviewCoStarPerSource: OVERVIEW_CAP_COSTAR,
  overviewCapPerStudio: OVERVIEW_CAP_PER_STUDIO,
  latestCapPerActor: LATEST_CAP_PER_ACTOR,
  studioListCapPerStudio: STUDIO_LIST_CAP,
};

/** 设置页只给 1–10；越界时夹住，避免旧值/手改 localStorage 把页面撑爆 */
export function normalizeCap(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(10, Math.max(1, Math.trunc(parsed)));
}

export function capsFromPrefs(prefs: Record<string, unknown>): Caps {
  return {
    overviewCapPerActor: normalizeCap(
      capPref(prefs, "overviewCapPerActor", "capPerActor", DEFAULT_CAPS.overviewCapPerActor),
      DEFAULT_CAPS.overviewCapPerActor,
    ),
    overviewCoStarPerSource: normalizeCap(
      capPref(prefs, "overviewCoStarPerSource", null, DEFAULT_CAPS.overviewCoStarPerSource),
      DEFAULT_CAPS.overviewCoStarPerSource,
    ),
    overviewCapPerStudio: normalizeCap(
      capPref(prefs, "overviewCapPerStudio", "capPerStudio", DEFAULT_CAPS.overviewCapPerStudio),
      DEFAULT_CAPS.overviewCapPerStudio,
    ),
    latestCapPerActor: normalizeCap(
      capPref(prefs, "latestCapPerActor", null, DEFAULT_CAPS.latestCapPerActor),
      DEFAULT_CAPS.latestCapPerActor,
    ),
    studioListCapPerStudio: normalizeCap(
      capPref(prefs, "studioListCapPerStudio", null, DEFAULT_CAPS.studioListCapPerStudio),
      DEFAULT_CAPS.studioListCapPerStudio,
    ),
  };
}

/** 0 = 不限；空/非法回落 30；负数按 0 */
export function normalizeLookbackDays(value: unknown): number {
  return normalizeWindowDays(value, DEFAULT_MIRROR_WINDOW_DAYS);
}

/** 回看窗口的起点（ISO 日期）；0 = 不限 → null */
export function lookbackStart(days: number, today: string): string | null {
  return windowStart(days, today);
}

export function normalizeBadgePos(value: unknown): BadgePos {
  return value === "bl" ? "bl" : "tl";
}

/** 工作室角标：隐藏 / 右上（默认）/ 左上 / 左下 */
export type StudioBadge = "none" | "tr" | "tl" | "bl";

export function normalizeStudioBadge(value: unknown): StudioBadge {
  return value === "none" || value === "tl" || value === "bl" ? value : "tr";
}

/** 时长角标：隐藏 / 文字（默认）/ 徽章 */
export type DurationBadge = "none" | "text" | "badge";

export function normalizeDurationBadge(value: unknown): DurationBadge {
  return value === "none" || value === "badge" ? value : "text";
}

export interface OverviewLayout {
  order: OverviewModule[];
  enabled: Record<OverviewModule, boolean>;
  /** 热门 ∥ 即将发布相邻时并排一行（原版 mergeTrendPreview，默认开） */
  merge: boolean;
  /** 每个模块展示几行（原版 DEFAULT_ROWS，1–3） */
  rows: Record<OverviewModule, number>;
}

/** 宽屏布局 + 最小档卡片时单行最多铺 14 列，总览预取上限与渲染截断共用 */
export const OVERVIEW_ROW_MAX_COLS = 14;

/** 原版 DEFAULT_ROWS：有新发布的演员 1 / 最新发布 2 / 其余 1 */
export const DEFAULT_OVERVIEW_ROWS: Record<OverviewModule, number> = {
  actors: 1,
  latest: 2,
  trending: 1,
  preview: 1,
  studios: 1,
  performers: 1,
};

function normalizeRows(value: unknown): Record<OverviewModule, number> {
  const rows = { ...DEFAULT_OVERVIEW_ROWS };
  if (typeof value !== "object" || value === null) return rows;
  const raw = value as Record<string, unknown>;
  for (const id of OVERVIEW_MODULES) {
    const n = Number.parseInt(String(raw[id] ?? ""), 10);
    if (n >= 1 && n <= 3) rows[id] = n;
  }
  return rows;
}

function isModule(value: unknown): value is OverviewModule {
  return typeof value === "string" && (OVERVIEW_MODULES as readonly string[]).includes(value);
}

/** 兼容更早的默认顺序：命中就迁到新默认 */
const LEGACY_OVERVIEW_ORDER: readonly OverviewModule[] = [
  "latest",
  "trending",
  "preview",
  "performers",
  "studios",
];

/**
 * 归一化顺序：滤未知 / 去重，缺失的模块按默认顺序插回相对位置。
 * 老偏好的值恰好是旧默认时直接换成新默认 —— 否则「发现演员」会继续排在
 * 「工作室新发布」前面，看起来还是错的。
 */
function normalizeOrder(value: unknown): OverviewModule[] {
  const out: OverviewModule[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isModule(item) && !out.includes(item)) out.push(item);
    }
  }
  const legacy =
    out.length === LEGACY_OVERVIEW_ORDER.length &&
    LEGACY_OVERVIEW_ORDER.every((id, index) => out[index] === id);
  if (legacy) return [...OVERVIEW_MODULES];
  OVERVIEW_MODULES.forEach((id, index) => {
    if (out.includes(id)) return;
    // 插到「默认顺序里排在它后面、且已经存在」的第一个模块之前
    const later = OVERVIEW_MODULES.slice(index + 1).find((next) => out.includes(next));
    if (later === undefined) out.push(id);
    else out.splice(out.indexOf(later), 0, id);
  });
  return out;
}

export function overviewLayoutFromPrefs(prefs: {
  overviewOrder?: unknown;
  overviewModules?: unknown;
  mergeTrendPreview?: unknown;
  overviewRows?: unknown;
}): OverviewLayout {
  const enabled = Object.fromEntries(OVERVIEW_MODULES.map((id) => [id, true])) as Record<
    OverviewModule,
    boolean
  >;
  if (typeof prefs.overviewModules === "object" && prefs.overviewModules !== null) {
    const raw = prefs.overviewModules as Record<string, unknown>;
    for (const id of OVERVIEW_MODULES) {
      if (typeof raw[id] === "boolean") enabled[id] = raw[id];
    }
  }
  return {
    order: normalizeOrder(prefs.overviewOrder),
    enabled,
    merge: prefs.mergeTrendPreview !== false,
    rows: normalizeRows(prefs.overviewRows),
  };
}

/** 改一个模块的行数（1–3）；并排的「即将发布」由调用方一起改 */
export function setOverviewRows(
  layout: OverviewLayout,
  rows: Partial<Record<OverviewModule, number>>,
): OverviewLayout {
  const next = { ...layout.rows };
  for (const [id, n] of Object.entries(rows)) {
    if (!isModule(id) || typeof n !== "number" || !Number.isFinite(n)) continue;
    next[id] = Math.min(3, Math.max(1, Math.trunc(n)));
  }
  return { ...layout, rows: next, order: layout.order.slice(), enabled: { ...layout.enabled } };
}

/** 把两个模块挪成相邻（保留它们原有的先后），顺序里缺一个就原样返回 */
function pairAdjacent(
  order: readonly OverviewModule[],
  a: OverviewModule,
  b: OverviewModule,
): OverviewModule[] {
  const out = order.slice();
  const ia = out.indexOf(a);
  const ib = out.indexOf(b);
  if (ia < 0 || ib < 0 || Math.abs(ia - ib) === 1) return out;
  const first = ia < ib ? a : b;
  const second = first === a ? b : a;
  out.splice(out.indexOf(second), 1);
  out.splice(out.indexOf(first) + 1, 0, second);
  return out;
}

/** 并排开关：打开时先把热门 / 即将发布挪成相邻，并让两块行数一致（原版同口径） */
export function setOverviewMerge(layout: OverviewLayout, on: boolean): OverviewLayout {
  const rows = { ...layout.rows };
  if (on) rows.preview = rows.trending;
  return {
    ...layout,
    order: on ? pairAdjacent(layout.order, "trending", "preview") : layout.order.slice(),
    enabled: { ...layout.enabled },
    rows,
    merge: on,
  };
}

/** 并排时「上移 / 下移」整对一起动，越界原样返回 */
export function moveOverviewPair(
  layout: OverviewLayout,
  a: OverviewModule,
  b: OverviewModule,
  delta: number,
): OverviewLayout {
  const order = pairAdjacent(layout.order, a, b);
  const ia = order.indexOf(a);
  const ib = order.indexOf(b);
  if (ia < 0 || ib < 0) return layout;
  const start = Math.min(ia, ib);
  const end = Math.max(ia, ib);
  const target = delta < 0 ? start - 1 : end + 1;
  if (target < 0 || target >= order.length) return layout;
  if (delta < 0) {
    const prev = order.splice(start - 1, 1)[0];
    if (prev === undefined) return layout;
    order.splice(end, 0, prev);
  } else {
    const next = order.splice(end + 1, 1)[0];
    if (next === undefined) return layout;
    order.splice(start, 0, next);
  }
  return { ...layout, order, enabled: { ...layout.enabled } };
}

/** 上移 / 下移一位；越界原样返回 */
export function moveOverviewModule(
  layout: OverviewLayout,
  id: OverviewModule,
  delta: number,
): OverviewLayout {
  const order = layout.order.slice();
  const index = order.indexOf(id);
  if (index < 0) return layout;
  const target = index + delta;
  if (target < 0 || target >= order.length) return layout;
  order.splice(index, 1);
  order.splice(target, 0, id);
  return { ...layout, order, enabled: { ...layout.enabled } };
}

/** 只保留启用模块，按用户顺序 */
export function enabledOverviewModules(layout: OverviewLayout): OverviewModule[] {
  return layout.order.filter((id) => layout.enabled[id] !== false);
}

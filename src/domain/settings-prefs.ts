/**
 * 设置页的设备偏好（纯逻辑）：回看窗口、五项上限、角标位置、总览模块顺序。
 *
 * 只做「读出来的值怎么归一化」，不碰 localStorage；写回走 store/page-prefs。
 * 键名与旧实现一致，旧 `capPerActor` / `capPerStudio` 只作读取兜底。
 */
import { capPref } from "./caps";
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
  overviewCapPerActor: 2,
  overviewCoStarPerSource: 2,
  overviewCapPerStudio: 2,
  latestCapPerActor: 6,
  studioListCapPerStudio: 6,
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

/** 0 = 不限；空/非法回落 30；负数按 0（与旧实现同一套窗口归一化） */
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

export interface OverviewLayout {
  order: OverviewModule[];
  enabled: Record<OverviewModule, boolean>;
}

function isModule(value: unknown): value is OverviewModule {
  return typeof value === "string" && (OVERVIEW_MODULES as readonly string[]).includes(value);
}

function normalizeOrder(value: unknown): OverviewModule[] {
  const out: OverviewModule[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isModule(item) && !out.includes(item)) out.push(item);
    }
  }
  for (const id of OVERVIEW_MODULES) {
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export function overviewLayoutFromPrefs(prefs: {
  overviewOrder?: unknown;
  overviewModules?: unknown;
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
  return { order: normalizeOrder(prefs.overviewOrder), enabled };
}

export function toggleOverviewModule(
  layout: OverviewLayout,
  id: OverviewModule,
  on: boolean,
): OverviewLayout {
  return { order: layout.order.slice(), enabled: { ...layout.enabled, [id]: on } };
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
  return { order, enabled: { ...layout.enabled } };
}

/** 只保留启用模块，按用户顺序 */
export function enabledOverviewModules(layout: OverviewLayout): OverviewModule[] {
  return layout.order.filter((id) => layout.enabled[id] !== false);
}

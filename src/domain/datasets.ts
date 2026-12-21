/**
 * 数据集与视图的依赖表。
 *
 * 一个视图 = 若干数据集的并集；每个数据集**独立成功/失败**，一个模块挂了不能把整页
 * 顶成错误页（旧实现踩过）。总览先轻后重：演员榜 → 热门 → 工作室 → 最新。
 */
export type DatasetKey = "latest" | "trending" | "popular" | "performers" | "studios";

export type ViewKey =
  | "overview"
  | "follow"
  | "latest"
  | "trending"
  | "performers"
  | "studios"
  | "settings";

export const VIEW_DATA: Record<ViewKey, readonly DatasetKey[]> = {
  overview: ["performers", "trending", "studios", "latest"],
  // 关注页的数据来自 latest 的过滤（未读判据由视图注入）
  follow: ["latest"],
  latest: ["latest"],
  trending: ["trending", "popular"],
  performers: ["performers"],
  studios: ["studios"],
  // 设置页不拉任何数据集（避免重建后打开设置页又查一轮源站）
  settings: [],
};

export function datasetsFor(view: string): readonly DatasetKey[] {
  return VIEW_DATA[view as ViewKey] ?? ["latest"];
}

/** 总览里每个模块用哪份数据（顺序即默认模块顺序，与原版 MODULE_DEFS 一致） */
export const OVERVIEW_MODULES = [
  "actors",
  "latest",
  "trending",
  "preview",
  "studios",
  "performers",
] as const;
export type OverviewModule = (typeof OVERVIEW_MODULES)[number];

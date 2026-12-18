/**
 * 六个一级视图的定义与空态。
 *
 * id 与旧实现一致（overview/follow/latest/trending/performers/studios），
 * 方便后续与新实现做差分对比；`?view=` 深链也按这套 id 解析。
 * P1 只出空态，不请求任何源站。
 */
import { tc } from "../../core/i18n";
import { clear, el } from "../dom";

export type ViewId =
  | "overview"
  | "follow"
  | "latest"
  | "trending"
  | "backfill"
  | "performers"
  | "studios"
  | "settings"
  | "ignored";

export type TabViewId = Exclude<ViewId, "ignored">;

export interface ViewDef {
  id: TabViewId;
  zh: string;
  en: string;
}

export const VIEWS: readonly ViewDef[] = [
  { id: "overview", zh: "总览", en: "Overview" },
  { id: "follow", zh: "关注", en: "Following" },
  { id: "latest", zh: "最新", en: "Latest" },
  { id: "trending", zh: "热门", en: "Trending" },
  { id: "backfill", zh: "补档", en: "Backfill" },
  { id: "performers", zh: "发现演员", en: "Performers" },
  { id: "studios", zh: "工作室", en: "Studios" },
  { id: "settings", zh: "设置", en: "Settings" },
];

export const DEFAULT_VIEW: ViewId = "overview";

export function isViewId(value: string): value is ViewId {
  return VIEWS.some((view) => view.id === value);
}

export function viewLabel(view: ViewDef): string {
  return tc(view.zh, view.en);
}

/** 空态：数据接入在 P2/P3 之后，这里不发起任何请求 */
export function renderView(host: HTMLElement, view: ViewDef): void {
  clear(host);
  const state = el("div", "ssd-dp-state", tc("还没有数据", "No data yet"));
  state.dataset.view = view.id;
  host.appendChild(state);
}

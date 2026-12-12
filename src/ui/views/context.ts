/**
 * 视图渲染上下文：外壳把「数据 + 交互」打包给各视图，视图只画、不改状态。
 * 每个数据集都可能独立失败（`errors`）或还在路上（`loading`）。
 */
import type { DatasetKey } from "../../domain/datasets";
import type { CardSize, SortKey, ViewMode } from "../../domain/list";
import type { PerformerItem, StudioGroup } from "../page/view-data";
import type { SceneItem } from "../../domain/scene";
import type { TagRules } from "../../domain/tags";
import type { ViewId } from "../page/views";

export interface DegradedFlags {
  trending: boolean;
  popular: boolean;
  performers: boolean;
}

export interface ViewContext {
  view: ViewId;
  today: string;
  /** 当前源是否 TPDB（热度/演员榜的空态文案要分开说） */
  tpdb: boolean;
  multiSource: boolean;
  boxName: string;

  search: string;
  tags: TagRules;
  /** 当前视图的排序（每个视图各自记忆） */
  sort: SortKey;
  perPage: number;
  page: number;
  mode: ViewMode;
  csize: CardSize;

  latest: SceneItem[] | null;
  trending: SceneItem[] | null;
  popular: SceneItem[] | null;
  performers: PerformerItem[] | null;
  studios: StudioGroup[] | null;

  degraded: DegradedFlags;
  errors: Partial<Record<DatasetKey, string>>;
  loading: ReadonlySet<DatasetKey>;

  /** 热门视图的子 tab：近期 / 累计 */
  trendingTab: "recent" | "popular";
  /** 最新视图的子 tab：已发布 / 预告 */
  latestTab: "published" | "preview";
  /** 累计热度的时间范围（天；0 = 不限） */
  popRange: number;

  selecting: boolean;
  isSelected(item: SceneItem): boolean;

  onOpen(item: SceneItem): void;
  onPerformer(item: SceneItem, performerId: string): void;
  onToggleSelect(item: SceneItem): void;
  onPage(page: number): void;
  onNavigate(view: ViewId): void;
  onOpenStudio(group: StudioGroup): void;
  onOpenPerformer(performer: PerformerItem): void;
  onRetry(key: DatasetKey): void;
  onTrendingTab(tab: "recent" | "popular"): void;
  onLatestTab(tab: "published" | "preview"): void;
  onPopRange(days: number): void;
}

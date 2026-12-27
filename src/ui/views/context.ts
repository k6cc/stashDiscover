/**
 * 视图渲染上下文：外壳把「数据 + 交互」打包给各视图，视图只画、不改状态。
 * 每个数据集都可能独立失败（`errors`）或还在路上（`loading`）。
 */
import type { DatasetKey, OverviewModule } from "../../domain/datasets";
import type { CoStarStatus } from "../../domain/costars";
import type { CardSize, SortKey, ViewMode } from "../../domain/list";
import type {
  CoStarGroup,
  PerformerSceneGroup,
  PerformerSortKey,
  PerformerTab,
} from "../../domain/performers";
import type { PerformerRef, SceneItem } from "../../domain/scene";
import type {
  BadgePos,
  Caps,
  DurationBadge,
  OverviewLayout,
  StudioBadge,
} from "../../domain/settings-prefs";
import type { TagRules } from "../../domain/tags";
import type { FollowGroup } from "../../domain/unread";
import type {
  LocalPerformerMeta,
  PerformerItem,
  PerformerSideInfo,
  StudioEmptyReason,
  StudioGroup,
} from "../page/view-data";
import type { ViewId } from "../page/views";

export interface SettingsSource {
  host: string;
  name: string;
  endpoint: string;
}

export interface SettingsViewState {
  sources: readonly SettingsSource[];
  host: string | null;
  lookbackDays: number;
  badgePos: BadgePos;
  studioBadge: StudioBadge;
  durationBadge: DurationBadge;
  genders: readonly string[];
  caps: Caps;
  overview: OverviewLayout;
  wideLayout: boolean;
  notifyOn: boolean;
  previewCounted: boolean;
  /** 标签筛选按钮是否显示（发现页工具栏与「发现」tab） */
  tagButton: boolean;
  /** 「发现」tab 是否把「必须有」的标签交给源站筛选 */
  askTags: boolean;
  /** 番号去重（决定场景入库弹窗里番号是否锁定为必填） */
  codeDedupe: boolean;
  ignored: { scenes: number; performers: number };
  /** 「恢复默认布局」点击后的瞬时反馈态（绿色实心「已恢复」） */
  uiResetFace: "ok" | null;
}

export interface SettingsPatch {
  lookbackDays?: number;
  badgePos?: BadgePos;
  studioBadge?: StudioBadge;
  durationBadge?: DurationBadge;
  genders?: string[];
  caps?: Partial<Caps>;
  overview?: OverviewLayout;
  wideLayout?: boolean;
  /** 恢复界面默认布局（角标 / 上限 / 总览模块 / 宽屏布局），不动其他设置 */
  resetUiLayout?: boolean;
  notifyOn?: boolean;
  previewCounted?: boolean;
  tagButton?: boolean;
  askTags?: boolean;
}

export interface MirrorInfo {
  chunks: number;
  rows: number;
  bytes: number;
}

export interface DegradedFlags {
  trending: boolean;
  popular: boolean;
  performers: boolean;
}

/** 已忽略管理页的一行（服务端记录 + key） */
export interface IgnoredRow {
  key: string;
  at?: number;
  title?: string;
  code?: string;
  studio?: string;
  date?: string;
  p?: string[];
  /** 演员总数（p 只存前 4 个） */
  pn?: number;
  cover?: string;
  name?: string;
  alias_list?: string[];
  /** 别名总数（alias_list 最多 12 个） */
  an?: number;
  image?: string;
  birthdate?: string;
  country?: string;
  gender?: string;
}

export interface IgnoredViewState {
  kind: "scenes" | "performers";
  q: string;
  /** 当前页所在的 96 行块（分块读；view 按 page 切片） */
  rows: IgnoredRow[];
  total: number;
  trimmed: number;
  loading: boolean;
  error: string | null;
  /** 两个 tab 的计数（本机 id 集，与原版同口径） */
  counts: { scenes: number; performers: number };
  page: number;
  perPage: number;
  /** 已取到的块号；-1 = 还没取 */
  chunk: number;
}

/** 关注页状态：分组 / 展开态 / 未读合计 / 导入中 / 上一次导入结果 */
export interface FollowViewState {
  groups: FollowGroup[];
  openKey: string | null;
  unread: number;
  busy: boolean;
  note: string | null;
  /** 「从收藏导入」按钮的瞬时反馈态（原版 busy / ok / err）与文案 */
  importFace: "busy" | "ok" | "err" | null;
  importLabel: string | null;
  /** 全部关注数（含别的源）：空态文案区分「一位都没关注」与「当前源没有」 */
  allCount: number;
  /** 预告是否计入统计 / 未读（设备偏好 notifyPreviewScenes） */
  previewCounted: boolean;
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
  /** 当前源没有已关联演员：镜像旧缓存不展示，走专门空态 */
  noLinkedPerformers: boolean;
  trending: SceneItem[] | null;
  popular: SceneItem[] | null;
  performers: PerformerItem[] | null;
  studios: StudioGroup[] | null;
  /** 工作室列表为空的原因；null = 非空或旧缓存未带原因 */
  studioEmptyReason: StudioEmptyReason | null;

  /** 发现演员当前子源：本地有更新 / 共同出演 / 热门榜 */
  perfSrc: PerformerTab;
  /** 发现演员专属排序（当前子源） */
  perfSort: PerformerSortKey;
  /** 本地有更新分组；null = 库内映射或 latest 还没就绪 */
  performerGroups: PerformerSceneGroup[] | null;
  /** 共同出演候选；null = 未就绪 */
  coStars: CoStarGroup[] | null;
  /** 共演名单同步状态；有旧缓存时仍为 ready/syncing/failed 兼展示旧列表 */
  coStarStatus: CoStarStatus;
  /** 本地有更新里全是预告（未计入统计）时的空态 */
  performerPreviewOnly: boolean;

  degraded: DegradedFlags;
  errors: Partial<Record<DatasetKey, string>>;
  loading: ReadonlySet<DatasetKey>;
  /** 总览当前正在加载/后台刷新的模块：标题图标换成旋转圈、内容降半透明 */
  busyModules: ReadonlySet<OverviewModule>;

  /** 热门视图的子 tab：近期 / 累计 */
  trendingTab: "recent" | "popular";
  /** 最新视图的子 tab：已发布 / 预告 */
  latestTab: "published" | "preview";
  /** 两个子 tab 各自的排序键：子 tab 计数不随当前激活 tab 的排序变化 */
  latestPublishedSort: SortKey;
  latestPreviewSort: SortKey;
  /** 累计热度的时间范围（天；0 = 不限） */
  popRange: number;
  /** 累计热度选「自某日起…」时的起始日（YYYY-MM-DD；空 = 用 popRange） */
  popSince: string;
  /** 累计热度这份数据的取数时间（0 = 还没取到）：子 tab 行右侧的「N 小时前更新」 */
  popularFetchedAt: number;

  selecting: boolean;
  isSelected(item: SceneItem): boolean;
  /** 演员卡多选（仅「发现演员」视图的卡可点选） */
  isSelectedPerformer(item: PerformerItem): boolean;
  onToggleSelectPerformer(item: PerformerItem): void;
  /** 关注演员的未读（卡片红框） */
  isFollowUnread(item: SceneItem): boolean;
  /** 场景级已读（「未读」排序用） */
  isReadScene(item: SceneItem): boolean;
  isFollowed(performer: PerformerRef): boolean;
  /** 库内已拥有 / 已忽略：都要从发现列表里摘掉 */
  isOwnedScene(item: SceneItem): boolean;
  /** 已入库场景对应的本地场景 id（热门保留已入库时补可点蓝标） */
  ownedInLib(item: SceneItem): { id?: string; how: "id" | "code" } | null;
  isIgnoredScene(item: SceneItem): boolean;
  /** 已加入补档订阅：卡片 / 列表显示「已订阅」角标 */
  isSubscribedScene(item: SceneItem): boolean;
  /** 打开库内副本（蓝标点击） */
  onOpenLocal(item: SceneItem): void;
  /** 按标题认领场景：把当前源编号补写进本地场景 */
  onAddSourceId(item: SceneItem): Promise<void>;
  /** 是否允许给该卡片补编号（TPDB 编号不是 stash-box 编号，不提供） */
  canAddSourceId(item: SceneItem): boolean;
  /** 演员已忽略（热门榜补位要把它摘掉，原版 `isPerformerIgnored` 同处） */
  isIgnoredPerformer(id: string): boolean;

  follow: FollowViewState;
  ignored: IgnoredViewState;
  ignoredCount: number;

  /** 当前回看窗口（发现页口径）与起点；最新/总览据此过滤 */
  lookbackDays: number;
  lookbackStart: string | null;
  badgePos: BadgePos;
  /** 场景卡工作室角标位置 / 时长角标样式 */
  studioBadge: StudioBadge;
  durationBadge: DurationBadge;
  /** 性别偏好（至少一项）：数据层按它取数与过滤 */
  genders: readonly string[];
  /** 「预告计入统计」开关（原版 notifyPreviewScenes）；模块人次/新作计数按它决定预告算不算 */
  previewCounted: boolean;
  /** 库内已关联演员 id（原版 capByActor 只给这些人计名额）；未读到时为 null */
  libIds: ReadonlySet<string> | null;
  /** 源站演员 id（小写）→ 本地演员 id（卡片浮窗头像/跳转） */
  libLocalIds: ReadonlyMap<string, string> | null;
  /** 源站演员 id（小写）→ 本地库别名（演员列表别名列复用本地库读取结果） */
  libAliases: ReadonlyMap<string, readonly string[]> | null;
  /** 源站演员 id（小写）→ 本地演员详情（列表更多字段复用本地库读取结果） */
  libMeta: ReadonlyMap<string, LocalPerformerMeta> | null;
  caps: Caps;
  /** 总览模块顺序 + 开关 */
  overview: OverviewLayout;
  settings: SettingsViewState;
  onSettings(patch: SettingsPatch): void;
  onSource(host: string): void;
  onRebuildMirror(): Promise<MirrorInfo | null>;
  onInitPlugin(): Promise<void>;
  mirrorInfo(): Promise<MirrorInfo | null>;

  onOpen(item: SceneItem, options?: { readable?: boolean; anchor?: HTMLElement }): void;
  onPerformer(item: SceneItem, performerId: string): void;
  onToggleSelect(item: SceneItem): void;
  onPage(page: number): void;
  onNavigate(view: ViewId): void;
  /** 总览「查看更多」：跳目标视图并选中对应子 tab */
  onOverviewMore(
    target:
      | "latest-published"
      | "latest-preview"
      | "performers-local"
      | "performers-co"
      | "trending-recent",
  ): void;
  onOpenStudio(group: StudioGroup): void;
  onOpenPerformer(performer: PerformerItem): void;
  /** 用已在内存的场景直接开演员钻取（本地有更新 / 共同出演） */
  onOpenPerformerScenes(performer: PerformerItem, items: SceneItem[]): void;
  /** 演员详情弹窗（共同出演 / 热门榜 / 总览发现演员）：items 为空时按 id 问源站 */
  onOpenPerformerModal(performer: PerformerItem, items: SceneItem[] | null): void;
  onPerfSrc(tab: PerformerTab): void;
  /** 批量补演员头像与别名（同一条源站 findPerformer 批查）；先返回缓存，陈旧条目后台复核后回调 onUpdate */
  performerSideInfo(
    ids: readonly string[],
    onUpdate?: (map: Record<string, PerformerSideInfo>) => void,
  ): Promise<Record<string, PerformerSideInfo>>;
  onRetry(key: DatasetKey): void;
  /** 手动重试共演名单同步 */
  onRetryCoStars(): void;
  onTrendingTab(tab: "recent" | "popular"): void;
  onLatestTab(tab: "published" | "preview"): void;
  onPopRange(days: number): void;
  /** 累计热度选「自某日起…」：date 为空表示退回天数窗口 */
  onPopSince(date: string): void;
  /** 演员卡快捷关注（库内演员）：按当前源 endpoint 直接关注 / 取关 */
  onToggleFollowPerformer?(performer: PerformerItem): Promise<boolean>;
  onFollowToggleGroup(stashId: string): void;
  onFollowMarkAll(): void;
  /** 取关；返回 false（已不再关注） */
  onFollowUnfollow(stashId: string): Promise<boolean>;
  onImportFollow(): void;

  /** 卡片 / 弹窗动作 */
  onImport(item: SceneItem): void;

  /** 已忽略管理页 */
  onOpenIgnored(): void;
  onBack(): void;
  onIgnoredTab(kind: "scenes" | "performers"): void;
  onIgnoredSearch(q: string): void;
  onIgnoredPage(page: number): void;
  onIgnoredPageSize(perPage: number): void;
  onIgnoredRestoreAll(kind: "scenes" | "performers"): void;
  onIgnoredRestore(kind: "scenes" | "performers", key: string): void;
  onIgnoredExport(): void;
  onIgnoredImportFile(file: File): void;
}

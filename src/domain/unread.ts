/**
 * 未读判定（纯逻辑）：关注 + 已发布 + 未读 + 在回看窗口内。
 *
 * 口径：
 *   · 预告默认不计入统计 / 未读（设备偏好 `notifyPreviewScenes` 打开后等同已发布）；
 *   · 未关注演员的未读不参与关注页与角标，但点开仍会记已读（记录本身由 store 负责）；
 *   · 角标数字「按演员分组逐条累加」——同一部片有两位关注演员会算两次；
 *     卡片红框用去重集合（`followUnreadKeys`），两处不互相顶替。
 */
import type { SceneItem } from "./scene";

export interface FollowedPerformer {
  stashId: string;
  endpoint: string;
  name: string;
  image?: string | null;
  localId?: string | null;
  addedAt?: number;
}

export interface UnreadOptions {
  /** ISO 日期（`YYYY-MM-DD`） */
  today: string;
  /** 回看窗口起点；null = 不限 */
  windowStart: string | null;
  /** 已读判定（调用方按当前源的 endpoint 闭合） */
  isRead(sceneId: string): boolean;
  /** 预告是否计入统计 / 未读 */
  previewCounted: boolean;
}

export interface FollowGroup {
  performer: FollowedPerformer;
  /** 组内显示顺序（全量，含预告） */
  items: SceneItem[];
  /** 统计口径条数（预告不计入时 = 已发布数） */
  published: number;
  /** 预告条数（全量） */
  preview: number;
  unread: number;
  /** 组内最新发布日期（排序与展示用） */
  newest: string;
}

export function sceneIsPreview(item: SceneItem, today: string): boolean {
  return item.releaseDate !== "" && item.releaseDate > today;
}

/** 窗口内：日期缺失的条目放行（证明不了它在窗口外） */
export function sceneInWindow(item: SceneItem, windowStart: string | null): boolean {
  if (windowStart === null) return true;
  if (item.releaseDate === "") return true;
  return item.releaseDate >= windowStart;
}

export function sceneIsUnread(item: SceneItem, options: UnreadOptions): boolean {
  if (!sceneInWindow(item, options.windowStart)) return false;
  if (sceneIsPreview(item, options.today) && !options.previewCounted) return false;
  return !options.isRead(item.id);
}

function hasPerformer(item: SceneItem, stashId: string): boolean {
  const wanted = stashId.toLowerCase();
  return item.performers.some((performer) => performer.id.toLowerCase() === wanted);
}

function byDateAsc(a: SceneItem, b: SceneItem): number {
  if (a.releaseDate === b.releaseDate) return 0;
  return a.releaseDate < b.releaseDate ? -1 : 1;
}

function byDateDesc(a: SceneItem, b: SceneItem): number {
  if (a.releaseDate === b.releaseDate) return 0;
  if (a.releaseDate === "") return 1;
  if (b.releaseDate === "") return -1;
  return a.releaseDate < b.releaseDate ? 1 : -1;
}

/** 未读优先；同档按发布日期倒序（稳定分区，不重排预告块内部） */
function orderUnreadFirst(items: SceneItem[], options: UnreadOptions): SceneItem[] {
  return items
    .slice()
    .sort(
      (a, b) =>
        Number(options.isRead(a.id)) - Number(options.isRead(b.id)) ||
        byDateAsc(b, a) ||
        (a.id < b.id ? -1 : 1),
    );
}

export type FollowGroupSort = "published" | "unread" | "date-desc";

function orderGroupItems(
  published: SceneItem[],
  preview: SceneItem[],
  options: UnreadOptions,
  sort: FollowGroupSort,
): SceneItem[] {
  if (sort === "date-desc") {
    return [...published, ...preview].sort(byDateDesc);
  }
  if (sort === "unread") {
    if (options.previewCounted) return orderUnreadFirst([...published, ...preview], options);
    return [...orderUnreadFirst(published, options), ...preview.slice().sort(byDateAsc)];
  }
  // 已发布：沿用原版默认（未开启预告统计时已发布在前、预告沉底；开启时并集保持取数序）
  if (options.previewCounted) return [...published, ...preview];
  return [...published, ...preview.slice().sort(byDateAsc)];
}

function groupTier(group: FollowGroup): number {
  if (group.unread > 0) return 0;
  if (group.published > 0) return 1;
  return 2;
}

export function groupFollowedScenes(
  items: readonly SceneItem[],
  followed: readonly FollowedPerformer[],
  options: UnreadOptions,
  sort: FollowGroupSort = "published",
): FollowGroup[] {
  const groups: FollowGroup[] = [];
  for (const performer of followed) {
    const all = items.filter(
      (item) => sceneInWindow(item, options.windowStart) && hasPerformer(item, performer.stashId),
    );
    const preview: SceneItem[] = [];
    const published: SceneItem[] = [];
    for (const item of all) {
      (sceneIsPreview(item, options.today) ? preview : published).push(item);
    }
    const stat = options.previewCounted ? all : published;
    const unread = stat.filter((item) => !options.isRead(item.id)).length;
    const ordered = orderGroupItems(published, preview, options, sort);
    groups.push({
      performer,
      items: ordered,
      published: stat.length,
      preview: preview.length,
      unread,
      newest: ordered[0]?.releaseDate ?? "",
    });
  }
  groups.sort((a, b) => {
    const tierDiff = groupTier(a) - groupTier(b);
    if (tierDiff !== 0) return tierDiff;
    return a.performer.name.localeCompare(b.performer.name, "ja", { numeric: true });
  });
  return groups;
}

/** 角标数字：按组累加（同一部片两位关注演员算两次） */
export function totalUnread(groups: readonly FollowGroup[]): number {
  return groups.reduce((sum, group) => sum + group.unread, 0);
}

/** 卡片红框用的去重集合：键与卡片一致（`host:sceneId`） */
export function followUnreadKeys(
  groups: readonly FollowGroup[],
  options: UnreadOptions,
): Set<string> {
  const keys = new Set<string>();
  for (const group of groups) {
    for (const item of group.items) {
      if (sceneIsUnread(item, options)) keys.add(`${item.host}:${item.id}`);
    }
  }
  return keys;
}

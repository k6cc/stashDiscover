/**
 * 发现演员的本地有更新分组。
 *
 * 数据来自发现页 latest（镜像里已按「库内关联演员」取回的源站新作）：
 * 本地有更新 = 库内演员（有 stash-box 关联）在这些新作里出现的分组。
 * 预览是否计入统计由调用方按设备偏好传入（与关注页 / 统计同一口径）。
 */
import { isPreview, type SceneItem } from "./scene";
import { normalizeQuery } from "./search";

export const PERFORMER_TABS = ["local", "co", "hot"] as const;
export type PerformerTab = (typeof PERFORMER_TABS)[number];

/** 发现演员专属排序键：按子 tab 可用字段给出，不沿用场景排序 */
export type PerformerSortKey =
  | "default"
  | "name"
  | "age-asc"
  | "new-desc"
  | "latest-desc"
  | "works-desc"
  | "count-desc"
  | "co-desc"
  | "followed"
  | "country-asc"
  | "inlib"
  | "not-inlib";

export const PERFORMER_SORT_KEYS: Record<PerformerTab, readonly PerformerSortKey[]> = {
  local: ["new-desc", "name", "country-asc", "age-asc", "latest-desc", "works-desc", "followed"],
  co: ["default", "name", "country-asc", "age-asc", "count-desc", "latest-desc", "co-desc"],
  hot: ["default", "name", "country-asc", "age-asc", "works-desc", "inlib", "not-inlib"],
};

/** 演员搜索：名称与别名都参与子串匹配（大小写不敏感，空查询命中全部） */
export function matchesPerformerQuery(
  name: string,
  aliases: readonly string[] | null | undefined,
  query: string,
): boolean {
  const needle = normalizeQuery(query);
  if (needle === "") return true;
  if (name.trim().toLowerCase().includes(needle)) return true;
  return (aliases ?? []).some((alias) => alias.trim().toLowerCase().includes(needle));
}

export function normalizePerformerSort(value: unknown, tab: PerformerTab): PerformerSortKey {
  const keys = PERFORMER_SORT_KEYS[tab];
  return typeof value === "string" && (keys as readonly string[]).includes(value)
    ? (value as PerformerSortKey)
    : tab === "local"
      ? "new-desc"
      : "default";
}

/** 缺省 / 脏值 → 共同出演（原版默认子源） */
export function normalizePerformerTab(value: unknown): PerformerTab {
  return typeof value === "string" && (PERFORMER_TABS as readonly string[]).includes(value)
    ? (value as PerformerTab)
    : "co";
}

export interface PerformerSceneGroup {
  id: string;
  name: string;
  gender: string;
  /** 钻取 / 展示场景（含预告；count / newest 仍按「预告计入统计」开关统计） */
  scenes: SceneItem[];
  count: number;
  newest: string;
}

export interface CoStarAnchor {
  id: string;
  name: string;
  /** 同一场出现的次数 */
  count: number;
  followed: boolean;
}

export interface CoStarGroup extends PerformerSceneGroup {
  /** 服务端演员资料（浏览器只读缓存） */
  image?: string;
  /** 全部头像 URL（多图翻页靠它，不再回源详情） */
  images?: string[];
  aliases?: string[];
  birthdate?: string;
  country?: string;
  /** 和谁同场：按同场部数排，关注演员优先 */
  coWith: CoStarAnchor[];
  followScenes: number;
  strongScenes: number;
  weakScenes: number;
  weakSmallScenes: number;
  multiScenes: number;
  /** 没有关注源头、也没有同场 ≥2 位库内演员：低数据量补位 */
  fallback: boolean;
}

export interface PerformerBuildOptions {
  today: string;
  /** 预告是否计入统计（设备偏好 notifyPreviewScenes） */
  previewCounted: boolean;
  isIgnored?(id: string): boolean;
}

function byDateDesc(a: SceneItem, b: SceneItem): number {
  if (a.releaseDate === b.releaseDate) return 0;
  return a.releaseDate < b.releaseDate ? 1 : -1;
}

function newestFirst(a: { newest: string }, b: { newest: string }): number {
  return b.newest.localeCompare(a.newest);
}

/**
 * 本地有更新：库内演员按新作分组。
 * `previewOnly` = 有库内演员的新作，但全被预告口径挡掉（空态要换文案）。
 */
export function buildLocalPerformers(
  items: readonly SceneItem[],
  libraryIds: ReadonlySet<string>,
  options: PerformerBuildOptions,
): { groups: PerformerSceneGroup[]; previewOnly: boolean } {
  const groups = new Map<string, PerformerSceneGroup>();
  const seen = new Set<string>();
  // 预告不计入统计时，仍保留给已有演员组的钻取场景集，只是不进 count / newest
  const previewScenes = new Map<string, SceneItem[]>();

  for (const item of items) {
    if (item.performers.length === 0) continue;
    if (!options.previewCounted && isPreview(item, options.today)) {
      for (const performer of item.performers) {
        if (performer.id === "" || !libraryIds.has(performer.id)) continue;
        seen.add(performer.id);
        if (options.isIgnored?.(performer.id) === true) continue;
        const list = previewScenes.get(performer.id);
        if (list === undefined) previewScenes.set(performer.id, [item]);
        else list.push(item);
      }
      continue;
    }
    for (const performer of item.performers) {
      if (performer.id === "" || !libraryIds.has(performer.id)) continue;
      if (options.isIgnored?.(performer.id) === true) continue;
      seen.add(performer.id);
      let group = groups.get(performer.id);
      if (group === undefined) {
        group = {
          id: performer.id,
          name: performer.name,
          gender: performer.gender,
          scenes: [],
          count: 0,
          newest: "",
        };
        groups.set(performer.id, group);
      }
      group.scenes.push(item);
      group.count += 1;
      if (item.releaseDate > group.newest) group.newest = item.releaseDate;
    }
  }

  const list = [...groups.values()];
  for (const group of list) {
    const extra = previewScenes.get(group.id);
    if (extra !== undefined) group.scenes.push(...extra);
    group.scenes.sort(byDateDesc);
  }
  // 原版 sortActorGroupsByStats：新作数降序 → 最新日期降序 → 原插入顺序。
  // 别改成日期优先：开关打开后预告把日期抬高，首屏顺序就和原版对不上。
  list.sort((a, b) => b.count - a.count || newestFirst(a, b));
  return { groups: list, previewOnly: list.length === 0 && seen.size > 0 };
}

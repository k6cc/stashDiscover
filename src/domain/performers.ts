/**
 * 发现演员的两个派生列表（本地有更新 / 共同出演）。
 *
 * 数据都来自发现页 latest（镜像里已按「库内关联演员」取回的源站新作）：
 *   · 本地有更新 = 库内演员（有 stash-box 关联）在这些新作里出现的分组；
 *   · 共同出演 = 同场但不在库里的演员，按「和库内 / 关注演员同场」的次数排序。
 *
 * 预览是否计入统计由调用方按设备偏好传入（与关注页 / 统计同一口径）；
 * 候选性别的判据与原版一致：已知不符才剔除，未知保留（stash-box 常不填性别）。
 */
import { isPreview, type SceneItem } from "./scene";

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
  | "co-desc";

export const PERFORMER_SORT_KEYS: Record<PerformerTab, readonly PerformerSortKey[]> = {
  local: ["new-desc", "name", "age-asc", "latest-desc", "works-desc"],
  co: ["default", "name", "count-desc", "latest-desc", "co-desc"],
  hot: ["default", "name", "works-desc"],
};

export function normalizePerformerSort(value: unknown, tab: PerformerTab): PerformerSortKey {
  const keys = PERFORMER_SORT_KEYS[tab];
  return typeof value === "string" && (keys as readonly string[]).includes(value)
    ? (value as PerformerSortKey)
    : tab === "local"
      ? "new-desc"
      : "default";
}

/**
 * 热门演员榜的两个数（原版 `trendingPerfMinis` 的 TRENDING_SHOW / TRENDING_POOL）：
 *   · 展示位 24：一屏铺满；
 *   · 榜单池 30：已在库 / 已忽略的从榜上摘掉后，后面的从这 30 位里补上来。
 * 取数也只要 30 个榜位（取数层再 ×3 请求并本地过滤交错）。
 */
export const TRENDING_SHOW = 24;
export const TRENDING_POOL = 30;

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
  /** 性别偏好（空 = 不限） */
  genders: readonly string[];
  /** 当前源上已关注（且未忽略）的演员 id */
  followedIds: ReadonlySet<string>;
  isIgnored?(id: string): boolean;
}

export interface CoStarBuildOptions extends PerformerBuildOptions {
  /** 同一位第一共演源头最多贡献几位主候选（总览传 2，原版 overviewCoStarPerSource） */
  perSource?: number;
}

/** 主候选不足这个数时补弱候选（原版 CO_STAR_MAIN_MIN） */
const CO_STAR_MAIN_MIN = 12;
/** 补位后的总上限（原版 CO_STAR_FALLBACK_MAX） */
const CO_STAR_FALLBACK_MAX = 24;
/** 同一个源头最多补几位（原版 CO_STAR_FALLBACK_PER_SOURCE） */
const CO_STAR_FALLBACK_PER_SOURCE = 4;
/** 视图层总量上限（原版 CO_STAR_CAP） */
const CO_STAR_CAP = 96;
/** 卡片点开后的场景数上限（原版 items ≤ 12） */
const CO_STAR_SCENE_LIMIT = 12;

function byDateDesc(a: SceneItem, b: SceneItem): number {
  if (a.releaseDate === b.releaseDate) return 0;
  return a.releaseDate < b.releaseDate ? 1 : -1;
}

function newestFirst(a: { newest: string }, b: { newest: string }): number {
  return b.newest.localeCompare(a.newest);
}

/** 已知性别不符才剔除；没填性别保留（证明不了不符） */
export function coStarGenderAllowed(gender: string, allowed: readonly string[]): boolean {
  if (allowed.length === 0) return true;
  const value = String(gender ?? "")
    .trim()
    .toUpperCase();
  if (value === "") return true;
  return allowed.some((entry) => entry.trim().toUpperCase() === value);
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

interface CoStarAcc {
  group: CoStarGroup;
  coWith: Map<string, CoStarAnchor>;
}

/** 共同出演：同场非库内演员，按同场次数 / 关注源头排序 */
export function buildCoStars(
  items: readonly SceneItem[],
  libraryIds: ReadonlySet<string>,
  options: CoStarBuildOptions,
): CoStarGroup[] {
  const acc = new Map<string, CoStarAcc>();

  for (const item of items) {
    if (!options.previewCounted && isPreview(item, options.today)) continue;
    if (item.performers.length === 0) continue;
    const anchors = item.performers.filter(
      (performer) =>
        performer.id !== "" &&
        libraryIds.has(performer.id) &&
        options.isIgnored?.(performer.id) !== true,
    );
    if (anchors.length === 0) continue;
    const libN = anchors.length;
    const followedHere = anchors.some((anchor) => options.followedIds.has(anchor.id));

    for (const performer of item.performers) {
      if (performer.id === "" || libraryIds.has(performer.id)) continue;
      if (options.isIgnored?.(performer.id) === true) continue;
      if (!coStarGenderAllowed(performer.gender, options.genders)) continue;

      let entry = acc.get(performer.id);
      if (entry === undefined) {
        entry = {
          group: {
            id: performer.id,
            name: performer.name,
            gender: performer.gender,
            scenes: [],
            count: 0,
            newest: "",
            coWith: [],
            followScenes: 0,
            strongScenes: 0,
            weakScenes: 0,
            weakSmallScenes: 0,
            multiScenes: 0,
            fallback: false,
          },
          coWith: new Map(),
        };
        acc.set(performer.id, entry);
      }
      const group = entry.group;
      group.count += 1;
      if (group.scenes.length < CO_STAR_SCENE_LIMIT) group.scenes.push(item);
      if (item.releaseDate > group.newest) group.newest = item.releaseDate;
      if (libN >= 2) {
        group.multiScenes += 1;
        if (libN <= 3) group.strongScenes += 1;
      } else {
        group.weakScenes += 1;
        if (item.performers.length <= 3) group.weakSmallScenes += 1;
      }
      if (followedHere) group.followScenes += 1;

      for (const anchor of anchors) {
        const existing = entry.coWith.get(anchor.id);
        if (existing === undefined) {
          entry.coWith.set(anchor.id, {
            id: anchor.id,
            name: anchor.name,
            count: 1,
            followed: options.followedIds.has(anchor.id),
          });
        } else {
          existing.count += 1;
        }
      }
    }
  }

  const all = [...acc.values()].map((entry) => {
    const group = entry.group;
    group.coWith = [...entry.coWith.values()].sort(
      (a, b) =>
        b.count - a.count ||
        Number(b.followed) - Number(a.followed) ||
        a.name.localeCompare(b.name),
    );
    group.scenes.sort(byDateDesc);
    group.fallback = group.followScenes === 0 && group.multiScenes === 0;
    return group;
  });

  let main = all
    .filter((group) => !group.fallback)
    .sort(
      (a, b) =>
        b.followScenes - a.followScenes ||
        b.strongScenes - a.strongScenes ||
        b.count - a.count ||
        newestFirst(a, b) ||
        a.name.localeCompare(b.name),
    );

  // 总览一行最多 14 格要覆盖更多人，限制同一第一共演源头的主候选数（原版 opts.perSource）；
  // 兜底弱候选仍走自己的每源上限（CO_STAR_FALLBACK_PER_SOURCE）。
  const perSource = Math.max(0, Math.trunc(options.perSource ?? 0));
  if (perSource > 0) {
    const usedMain = new Map<string, number>();
    main = main.filter((group) => {
      const source = group.coWith[0]?.id ?? "";
      if (source === "") return true;
      const used = usedMain.get(source) ?? 0;
      if (used >= perSource) return false;
      usedMain.set(source, used + 1);
      return true;
    });
  }

  const out = [...main];
  if (out.length < CO_STAR_MAIN_MIN) {
    const used = new Map<string, number>();
    const fallback = all
      .filter((group) => group.fallback)
      .sort(
        (a, b) =>
          b.weakSmallScenes - a.weakSmallScenes ||
          b.weakScenes - a.weakScenes ||
          b.count - a.count ||
          newestFirst(a, b) ||
          a.name.localeCompare(b.name),
      );
    let room = CO_STAR_FALLBACK_MAX - out.length;
    for (const group of fallback) {
      if (room <= 0) break;
      const source = group.coWith[0]?.id ?? "";
      if (source !== "" && (used.get(source) ?? 0) >= CO_STAR_FALLBACK_PER_SOURCE) continue;
      if (source !== "") used.set(source, (used.get(source) ?? 0) + 1);
      out.push(group);
      room -= 1;
    }
  }
  return out.slice(0, CO_STAR_CAP);
}

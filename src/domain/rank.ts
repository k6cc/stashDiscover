/**
 * 榜单名次（纯函数）。
 *
 * 名次取**源站列表里的原始下标（1 起）**，在性别偏好与番号去重**之前**确定：
 * 被本地规则剔掉的条目会让编号跳号（`#1 #3 #4`），这是「有内容被藏了」的证据。
 * 之后的排序（改排序下拉）不重编号 —— 名次属于数据，不属于展示顺序。
 */
import { scenePassesGender } from "./gender";

export interface Ranked<T> {
  item: T;
  /** 1 起；源站位次 */
  rank: number;
}

export interface RankOptions<T> {
  /** 返回 false 的条目不收（性别偏好等）；名次照常在它身上消耗掉 */
  keep?: (item: T) => boolean;
  /** 去重键（如番号）：同键只留先出现的那条，后续条目也消耗名次 */
  keyOf?: (item: T) => string;
}

export function rankScenes<T>(scenes: readonly T[], options: RankOptions<T> = {}): Ranked<T>[] {
  const { keep, keyOf } = options;
  const seen = new Set<string>();
  const out: Ranked<T>[] = [];

  scenes.forEach((item, index) => {
    const rank = index + 1;
    if (keep !== undefined && !keep(item)) return;
    if (keyOf !== undefined) {
      const key = keyOf(item);
      if (key !== "") {
        if (seen.has(key)) return;
        seen.add(key);
      }
    }
    out.push({ item, rank });
  });

  return out;
}

/** 番号去重键：去空白 + 小写（空串表示没有番号，不参与去重） */
export function normalizeCodeKey(code: string): string {
  return String(code ?? "")
    .trim()
    .toLowerCase();
}

export interface SceneRankLike {
  performers?: readonly { gender?: string }[];
  code?: string;
}

/**
 * 榜单场景按本地偏好（性别 + 番号去重）筛选并保留源站原始名次。
 * 缓存里存的是源站原榜；读取 / 换偏好时只重算这一步，不重查源站（原版 buildTrending 口径）。
 */
export function rankScenePreferences<T extends SceneRankLike>(
  scenes: readonly T[],
  options: { genders: readonly string[]; codeDedupe: boolean; allowUnknown?: boolean },
): Ranked<T>[] {
  const allowed = new Set(options.genders.map((gender) => gender.toUpperCase()));
  const keep =
    allowed.size === 0
      ? undefined
      : (item: T): boolean =>
          scenePassesGender(
            (item.performers ?? []).map((performer) => ({
              gender: String(performer?.gender ?? ""),
            })),
            options.genders,
            options.allowUnknown === true,
          );
  return rankScenes(scenes, {
    ...(keep === undefined ? {} : { keep }),
    ...(options.codeDedupe ? { keyOf: (item: T) => normalizeCodeKey(item.code ?? "") } : {}),
  });
}

/**
 * 收藏工作室与当前源的匹配：展示名 / 头像 / 本地 id 映射 + 与后端同算法的收藏指纹。
 * 指纹只覆盖当前源关联的收藏 id，收藏新增 / 取消都会改变它。
 */
import { sameBoxEndpoint } from "../core/endpoints";

export interface FavoriteStudioRowLike {
  id: string;
  name: string;
  imagePath: string;
  stashIds: readonly { endpoint: string; stashId: string }[];
}

export interface FavoriteStudioMeta {
  name: string;
  image: string;
  localId: string;
}

export interface FavoriteStudioMatch {
  /** stashId 小写 → 本地展示信息 */
  meta: Map<string, FavoriteStudioMeta>;
  /** 当前源关联的收藏工作室数量 */
  linkedCount: number;
  /** 当前源关联的全部收藏 stashId（小写去重） */
  ids: string[];
  /** 与后端 `_fav_sig` 同算法的指纹 */
  sig: string;
}

export function favoriteStudioSig(ids: readonly string[]): string {
  const str = [
    ...new Set(
      ids
        .map((id) =>
          String(id ?? "")
            .trim()
            .toLowerCase(),
        )
        .filter(Boolean),
    ),
  ]
    .sort()
    .join("|");
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash ^ str.charCodeAt(i)) >>> 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return ("00000000" + hash.toString(16)).slice(-8);
}

export function matchFavoriteStudios(
  rows: readonly FavoriteStudioRowLike[],
  endpoint: string,
): FavoriteStudioMatch {
  const meta = new Map<string, FavoriteStudioMeta>();
  const ids = new Set<string>();
  let linkedCount = 0;
  for (const row of rows) {
    let hasLocalMeta = false;
    for (const link of row.stashIds) {
      if (!sameBoxEndpoint(link.endpoint, endpoint)) continue;
      const stashId = String(link.stashId ?? "").trim();
      if (stashId === "") continue;
      const key = stashId.toLowerCase();
      ids.add(key);
      if (!hasLocalMeta) {
        hasLocalMeta = true;
        linkedCount += 1;
        meta.set(key, {
          name: row.name.trim(),
          image: row.imagePath,
          localId: /^\d+$/.test(row.id) ? row.id : "",
        });
      }
    }
  }
  const sortedIds = [...ids].sort();
  return { meta, linkedCount, ids: sortedIds, sig: favoriteStudioSig(sortedIds) };
}

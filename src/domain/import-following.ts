/**
 * 从库内收藏导入关注（纯逻辑）：库内 favorite 演员 → 关注名单。
 *
 * 关注页是单源口径，所以只取**当前数据源**的 stash-box 关联；没关联当前源的
 * 计入 `noId`，已关注的计入 `skipped`（保留原 addedAt）。
 * 写入由调用方（store/follow）走服务端 meta，成功后才落本地。
 */
import { sameBoxEndpoint } from "../core/endpoints";

export interface FavoritePerformer {
  /** 库内演员 id */
  id: string;
  name: string;
  image: string | null;
  /** 演员身上的 stash-box 关联 */
  stashIds: { endpoint: string; stashId: string }[];
}

export interface FollowRecordLike {
  stashId: string;
  endpoint: string;
  name: string;
  image: string | null;
  localId: string | null;
  addedAt: number;
}

export interface ImportPlan {
  performers: Record<string, FollowRecordLike>;
  imported: number;
  skipped: number;
  noId: number;
}

export function planImport(
  favorites: readonly FavoritePerformer[],
  current: Readonly<Record<string, FollowRecordLike>>,
  endpoint: string,
  now = Date.now(),
): ImportPlan {
  const canonicalEndpoint = String(endpoint).trim();
  const performers: Record<string, FollowRecordLike> = { ...current };
  let imported = 0;
  let skipped = 0;
  let noId = 0;

  for (const favorite of favorites) {
    let hit: { endpoint: string; stashId: string } | null = null;
    for (const link of favorite.stashIds) {
      if (sameBoxEndpoint(link.endpoint, canonicalEndpoint) && String(link.stashId) !== "") {
        hit = link;
        break;
      }
    }
    if (hit === null) {
      noId++;
      continue;
    }
    const stashId = String(hit.stashId);
    if (performers[stashId] !== undefined) {
      skipped++;
      continue;
    }
    performers[stashId] = {
      stashId,
      endpoint: canonicalEndpoint,
      name: favorite.name,
      image: favorite.image,
      localId: favorite.id === "" ? null : favorite.id,
      addedAt: now,
    };
    imported++;
  }

  return { performers, imported, skipped, noId };
}

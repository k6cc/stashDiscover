import { sameBoxEndpoint } from "../core/endpoints";

export interface FollowPruneRecord {
  stashId: string;
  endpoint: string;
}

/**
 * 当前源已不再关联本地演员的关注记录：只保留其它源，以及仍在本源演员库里的 stashId。
 */
export function pruneFollowPerformers<T extends FollowPruneRecord>(
  performers: Record<string, T>,
  endpoint: string,
  hasLocal: (stashId: string) => boolean,
): { performers: Record<string, T>; removed: number } {
  const next: Record<string, T> = {};
  let removed = 0;
  for (const [key, record] of Object.entries(performers)) {
    if (sameBoxEndpoint(record.endpoint, endpoint) && !hasLocal(record.stashId)) {
      removed += 1;
      continue;
    }
    next[key] = record;
  }
  return { performers: next, removed };
}

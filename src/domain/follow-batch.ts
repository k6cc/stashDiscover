/**
 * 场景视图批量关注：把选中场景里的演员去重后变成关注目标（纯逻辑）。
 *
 * 关注名单按 stashId 存（不区分源），所以这里也按 id 去重、跳过已关注的；
 * 同一场景里演员重复出现、跨场景重复都只留一条。
 */
import type { SceneItem } from "./scene";

export interface FollowCandidate {
  id: string;
  name: string;
  endpoint: string;
}

export function sceneFollowCandidates(
  scenes: readonly SceneItem[],
  endpointOf: (host: string) => string,
  followedIds: ReadonlySet<string>,
): FollowCandidate[] {
  const seen = new Set<string>();
  const out: FollowCandidate[] = [];
  for (const scene of scenes) {
    const endpoint = endpointOf(scene.host);
    if (endpoint === "") continue;
    for (const performer of scene.performers) {
      const id = performer.id;
      if (id === "" || followedIds.has(id)) continue;
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id, name: performer.name, endpoint });
    }
  }
  return out;
}

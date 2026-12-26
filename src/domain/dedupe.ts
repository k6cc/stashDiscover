/**
 * 番号判重（纯函数）。
 *
 * `codeDedupe` 决定番号能否作为判重键：关闭（默认）时只认 stash-box 身份，
 * 打开时番号也参与在库判定、列表去重与多源合并。空番号永远不参与去重。
 */
import { sameBoxEndpoint, sourceIdKey } from "../core/endpoints";

/** 番号归一：去首尾空白 + 小写（空串表示没有番号） */
export function normalizeCodeKey(code: string): string {
  return String(code ?? "")
    .trim()
    .toLowerCase();
}

/** 库内已拥有索引：源站身份键与归一后的番号集合 */
export interface OwnedSceneIndex {
  ids: ReadonlySet<string>;
  codes: ReadonlySet<string>;
  /** stash_id（小写）→ 本地 stash_ids 里的源端点列表；用于端点别名等价匹配 */
  sourceEndpoints?: ReadonlyMap<string, readonly string[]>;
  /** `endpoint:stash_id` → 本地场景 id（已入库卡片可直接跳本地详情） */
  sceneIds?: ReadonlyMap<string, string>;
}

/** 源站身份键：`endpoint:stash_id`（小写）；比较时用端点别名等价规则 */
export function ownedSceneIdKey(endpoint: string, sceneId: string): string {
  return sourceIdKey(endpoint, sceneId);
}

/** 源站身份是否命中（含 `javstash` ↔ `javastash.org` 这类端点别名） */
export function isOwnedSceneId(
  index: Pick<OwnedSceneIndex, "ids" | "sourceEndpoints">,
  endpoint: string,
  sceneId: string,
): boolean {
  if (index.ids.has(ownedSceneIdKey(endpoint, sceneId))) return true;
  const endpoints =
    index.sourceEndpoints?.get(
      String(sceneId ?? "")
        .trim()
        .toLowerCase(),
    ) ?? [];
  return endpoints.some((ep) => sameBoxEndpoint(ep, endpoint));
}

/** 已拥有场景对应的本地场景 id（按端点别名匹配） */
export function ownedSceneLocalId(
  index: Pick<OwnedSceneIndex, "sceneIds" | "sourceEndpoints">,
  endpoint: string,
  sceneId: string,
): string | undefined {
  const direct = index.sceneIds?.get(ownedSceneIdKey(endpoint, sceneId));
  if (direct !== undefined && direct !== "") return direct;
  const endpoints =
    index.sourceEndpoints?.get(
      String(sceneId ?? "")
        .trim()
        .toLowerCase(),
    ) ?? [];
  for (const ep of endpoints) {
    if (!sameBoxEndpoint(ep, endpoint)) continue;
    const hit = index.sceneIds?.get(ownedSceneIdKey(ep, sceneId));
    if (hit !== undefined && hit !== "") return hit;
  }
  return undefined;
}

/** 库内是否已拥有：源站身份命中，或开关打开且番号命中 */
export function isOwnedScene(
  index: OwnedSceneIndex,
  endpoint: string,
  sceneId: string,
  code: string,
  codeDedupe: boolean,
): boolean {
  if (isOwnedSceneId(index, endpoint, sceneId)) return true;
  if (!codeDedupe) return false;
  const key = normalizeCodeKey(code);
  return key !== "" && index.codes.has(key);
}

/** 仅按番号判是否已拥有（调用方自行处理源站身份与端点归一） */
export function isOwnedCode(codes: ReadonlySet<string>, code: string, enabled: boolean): boolean {
  if (!enabled) return false;
  const key = normalizeCodeKey(code);
  return key !== "" && codes.has(key);
}

/** 同番号去重：开关打开时同番号（忽略大小写/空白）只留先出现的 */
export function dedupeByCode<T>(
  items: readonly T[],
  codeOf: (item: T) => string,
  enabled: boolean,
): T[] {
  if (!enabled) return items.slice();
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = normalizeCodeKey(codeOf(item));
    if (key !== "") {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(item);
  }
  return out;
}

export interface MergeableScene {
  id: string;
  code?: string;
  host?: string;
}

/**
 * 多源合并键：开关关闭时按源站身份（host:id）去重，不拿番号当键；
 * 开关打开时优先按归一后的番号，没有番号再退回源站身份。
 */
export function mergeSceneKey(item: MergeableScene, codeDedupe: boolean): string {
  if (codeDedupe) {
    const code = normalizeCodeKey(item.code ?? "");
    if (code !== "") return `code:${code}`;
  }
  return `src:${String(item.host ?? "").toLowerCase()}:${String(item.id ?? "")}`;
}

/** 多源合并去重（先到先得） */
export function dedupeMergedScenes<T extends MergeableScene>(
  items: readonly T[],
  codeDedupe: boolean,
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = mergeSceneKey(item, codeDedupe);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

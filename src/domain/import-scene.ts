/**
 * 场景入库计划（纯逻辑）：源站场景 → 可写字段、标签/工作室匹配、判重。
 *
 * 只负责「算什么」，不发起请求；本地索引与写库在 api/stash + ui 里。
 * 判重口径与旧实现一致：`endpoint + stash_id` 是权威键；番号只在 `codeDedupe`
 * 打开时参与（欧美站 code 常常是站内号）。
 */
import type { SceneItem } from "./scene";

export interface SceneImportDraft {
  endpoint: string;
  sceneId: string;
  title: string;
  code: string;
  date: string;
  details: string;
  director: string;
  /** 源站场景页地址（stash-box 的 `/scenes/<id>`） */
  webUrl: string;
  sourceUrls: { url: string; site: string }[];
  covers: string[];
  /** 镜像只带了工作室名，没有 box 的 studio id */
  studio: { name: string; stashId: string };
  performers: { id: string; name: string }[];
  tags: string[];
}

/** `https://stashdb.org/graphql` → `https://stashdb.org/scenes/<id>` */
export function sourceSceneUrl(endpoint: string, sceneId: string): string {
  const base = String(endpoint ?? "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/graphql$/i, "");
  return base === "" || sceneId === "" ? "" : `${base}/scenes/${encodeURIComponent(sceneId)}`;
}

export function buildSceneImportDraft(item: SceneItem, endpoint: string): SceneImportDraft {
  return {
    endpoint,
    sceneId: item.id,
    title: item.title,
    code: item.code,
    date: item.releaseDate,
    details: item.details,
    director: item.director,
    webUrl: sourceSceneUrl(endpoint, item.id),
    sourceUrls: item.urls.map((entry) => ({ url: entry.url, site: entry.site })),
    covers: item.images.filter((url) => url !== "").slice(0, 3),
    studio: { name: item.studio, stashId: "" },
    performers: item.performers.map((performer) => ({ id: performer.id, name: performer.name })),
    tags: item.tags,
  };
}

export interface LocalSceneRef {
  id: string;
  code: string;
  stashIds: { endpoint: string; stashId: string }[];
}

/**
 * 本地是否已有这条场景：先按 endpoint+stash_id 全等，再按番号（开关打开时）。
 * 返回已有场景的 id；没有返回 null。
 */
export function findDuplicateScene(
  local: readonly LocalSceneRef[],
  draft: Pick<SceneImportDraft, "endpoint" | "sceneId" | "code">,
  options: { codeDedupe: boolean },
): string | null {
  const endpoint = String(draft.endpoint).toLowerCase();
  const stashId = String(draft.sceneId).toLowerCase();
  const code = sceneCodeKey(draft.code);
  for (const scene of local) {
    if (
      scene.stashIds.some(
        (link) =>
          String(link.endpoint).toLowerCase() === endpoint &&
          String(link.stashId).toLowerCase() === stashId,
      )
    ) {
      return scene.id;
    }
  }
  if (!options.codeDedupe || code === "") return null;
  for (const scene of local) {
    if (sceneCodeKey(scene.code) === code) return scene.id;
  }
  return null;
}

export function sceneCodeKey(code: string): string {
  return String(code ?? "")
    .trim()
    .toLowerCase();
}

export interface TagIndex {
  /** 小写名字 → tag id */
  byName: Record<string, string>;
}

export interface TagPlan {
  hit: { name: string; id: string }[];
  create: string[];
}

/** 源里 3 个标签、库里有 1 个 → 复用 1 个、新建 2 个；空名不建 */
export function planTags(tags: readonly string[], index: TagIndex): TagPlan {
  const hit: { name: string; id: string }[] = [];
  const create: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const name = String(raw ?? "").trim();
    if (name === "") continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const id = index.byName[key];
    if (id !== undefined && id !== "") {
      if (!hit.some((entry) => entry.id === id)) hit.push({ name: name, id });
    } else {
      create.push(name);
    }
  }
  return { hit, create };
}

export interface StudioIndex {
  byStashId: Record<string, string>;
  byName: Record<string, string>;
}

export interface StudioPlan {
  id: string | null;
  name: string;
  stashId: string;
  create: boolean;
}

export function planStudio(
  studio: { name: string; stashId: string },
  index: StudioIndex,
  endpoint: string,
): StudioPlan | null {
  const name = String(studio.name ?? "").trim();
  const stashId = String(studio.stashId ?? "").trim();
  if (name === "" && stashId === "") return null;
  const byId =
    stashId === ""
      ? undefined
      : index.byStashId[`${String(endpoint).toLowerCase()}:${stashId.toLowerCase()}`];
  const id = byId ?? (name === "" ? undefined : index.byName[name.toLowerCase()]);
  return {
    id: id ?? null,
    name,
    stashId,
    create: id === undefined || id === "",
  };
}

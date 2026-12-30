/**
 * 场景入库编排：本地索引 + 领域计划 + 建库 API。
 *
 * 放在 ui/ 而不是 domain/：必须同时认识 api 与 domain（分层规则不让 api 依赖 domain）。
 * 判定（番号 / 演员三态 / 标签画笔）都在 domain，这里只按顺序执行写入。
 */
import {
  findExistingScene,
  type LocalPerformerRow,
  type LocalStudioRow,
  localPerformerRows,
  localStudioRows,
  localTagIndex,
  performerCreate,
  sceneCreate,
  sceneUpdate,
  studioCreate,
  tagCreate,
} from "../../api/stash";
import { sameBoxEndpoint } from "../../core/endpoints";
import {
  type PerformerPlanEntry,
  type PerformerPlanSummary,
  type PerformerPolicy,
  planPerformers,
  summarizePerformerPlan,
} from "../../domain/import-actor-policy";
import {
  buildSceneImportDraft,
  planStudio,
  planTags,
  type SceneImportDraft,
  type StudioPlan,
  type TagPlan,
} from "../../domain/import-scene";
import type { SceneItem } from "../../domain/scene";
import { ignoreKey, isSceneIgnored, unignore } from "../../store/ignore";
import { type ImportTriState, readSceneImportPrefs } from "../../store/import-prefs";

export interface SceneImportPlan {
  draft: SceneImportDraft;
  existingId: string | null;
  performers: PerformerPlanEntry[];
  performerSummary: PerformerPlanSummary;
  tags: TagPlan;
  studio: StudioPlan | null;
  /** 供「只关联已有」判断用的本地索引（提交时复用，避免再查一次） */
  localPerformers: LocalPerformerRow[];
  localStudios: LocalStudioRow[];
}

export interface SceneImportPick {
  code: string;
  title: string;
  date: string;
  details: string;
  director: string;
  urlsWeb: boolean;
  urlsSrc: boolean;
  performers: PerformerPolicy;
  tags: ImportTriState;
  studio: ImportTriState;
  cover: boolean;
}

export interface SceneImportResult {
  id: string;
  existed: boolean;
}

export interface PlanOptions {
  codeDedupe: boolean;
  /** 已知在库的键（`endpoint:id`）：命中就省掉一次判重查询 */
  ownedKeys?: ReadonlySet<string>;
  /** 已在库的源场景 id（小写）→ 出现过该 id 的端点列表；兼容端点别名（如 javstash） */
  ownedEndpoints?: ReadonlyMap<string, readonly string[]>;
  /** 批量入库时预先读好的本地索引（省掉每条场景各查一次） */
  indexes?: PlanIndexes;
}

function ownedByEndpointAlias(
  endpoints: ReadonlyMap<string, readonly string[]> | undefined,
  endpoint: string,
  id: string,
): boolean {
  if (endpoints === undefined) return false;
  const list = endpoints.get(
    String(id ?? "")
      .trim()
      .toLowerCase(),
  );
  if (list === undefined) return false;
  return list.some((ep) => sameBoxEndpoint(ep, endpoint));
}

/** 本地索引：演员 / 工作室 / 标签（批量入库读一次，逐条 plan 复用） */
export interface PlanIndexes {
  performers: LocalPerformerRow[];
  studios: LocalStudioRow[];
  tags: Record<string, string>;
}

export async function loadPlanIndexes(): Promise<PlanIndexes> {
  const [performers, tags, studios] = await Promise.all([
    localPerformerRows(),
    localTagIndex(),
    localStudioRows(),
  ]);
  return { performers, studios, tags };
}

export async function planSceneImport(
  item: SceneItem,
  endpoint: string,
  options: PlanOptions,
): Promise<SceneImportPlan> {
  const draft = buildSceneImportDraft(item, endpoint);
  const empty: SceneImportPlan = {
    draft,
    existingId: null,
    performers: [],
    performerSummary: { linked: 0, create: 0, ambiguous: 0, skipped: 0 },
    tags: { hit: [], create: [] },
    studio: null,
    localPerformers: [],
    localStudios: [],
  };

  const known =
    options.ownedKeys?.has(ignoreKey(endpoint, item.id)) === true ||
    ownedByEndpointAlias(options.ownedEndpoints, endpoint, item.id);
  if (known) {
    // 空串表示「本地已知在库」，不用再为它发一次判重查询
    return { ...empty, existingId: "" };
  }
  const existingId = await findExistingScene(endpoint, item.id, draft.code, options.codeDedupe);
  if (existingId !== null) return { ...empty, existingId };

  const [performers, tagIndex, studios] =
    options.indexes === undefined
      ? await Promise.all([localPerformerRows(), localTagIndex(), localStudioRows()])
      : [options.indexes.performers, options.indexes.tags, options.indexes.studios];

  const performerPlan = planPerformers(
    endpoint,
    draft.performers,
    performers,
    readSceneImportPrefs().performers,
  );
  const studio = planStudio(draft.studio, studioIndex(studios), endpoint);
  return {
    draft,
    existingId: null,
    performers: performerPlan,
    performerSummary: summarizePerformerPlan(performerPlan),
    tags: planTags(draft.tags, { byName: tagIndex }),
    studio,
    localPerformers: performers,
    localStudios: studios,
  };
}

/**
 * 批量入库用的字段选择：与原版同口径，直接按设置页默认值拼一份 pick，不弹预览。
 * 番号在「番号判重」开着时强制写（判重靠它），关着时看设置。
 */
export function pickFromPrefs(plan: SceneImportPlan, codeDedupe: boolean): SceneImportPick {
  const prefs = readSceneImportPrefs();
  const draft = plan.draft;
  return {
    code: codeDedupe || prefs.code ? draft.code : "",
    title: prefs.title ? draft.title : "",
    date: prefs.date ? draft.date : "",
    details: prefs.details ? draft.details : "",
    director: prefs.director ? draft.director : "",
    urlsWeb: prefs.urlsWeb,
    urlsSrc: prefs.urlsSrc,
    performers: prefs.performers,
    tags: prefs.tags,
    studio: prefs.studio,
    cover: prefs.cover,
  };
}

function studioIndex(rows: readonly LocalStudioRow[]): {
  byStashId: Record<string, string>;
  byName: Record<string, string>;
  stashEntries: Array<{ endpoint: string; stashId: string; id: string }>;
} {
  const byStashId: Record<string, string> = {};
  const byName: Record<string, string> = {};
  const stashEntries: Array<{ endpoint: string; stashId: string; id: string }> = [];
  for (const row of rows) {
    for (const link of row.stashIds) {
      byStashId[`${link.endpoint.toLowerCase()}:${link.stashId.toLowerCase()}`] = row.id;
      stashEntries.push({ endpoint: link.endpoint, stashId: link.stashId, id: row.id });
    }
    if (row.name !== "") byName[row.name.toLowerCase()] = row.id;
  }
  return { byStashId, byName, stashEntries };
}

export interface SubmitOptions {
  /** 批量路径：plan 已经判过重，省掉提交前的重复查询 */
  skipDedupe?: boolean;
}

export async function submitSceneImport(
  plan: SceneImportPlan,
  pick: SceneImportPick,
  options: SubmitOptions = {},
): Promise<SceneImportResult> {
  const { draft } = plan;
  if (options.skipDedupe !== true) {
    const existing = await findExistingScene(draft.endpoint, draft.sceneId, draft.code, false);
    if (existing !== null) return { id: existing, existed: true };
  }

  const performerIds: string[] = [];
  if (pick.performers !== "none") {
    for (const entry of plan.performers) {
      const write = pick.performers === "all" ? true : !entry.create;
      if (!write) continue;
      if (entry.localId !== null) {
        performerIds.push(entry.localId);
        continue;
      }
      try {
        const id = await performerCreate({
          name: entry.name || "Unknown",
          stash_ids: [{ endpoint: draft.endpoint, stash_id: entry.stashId }],
        });
        performerIds.push(id);
      } catch (error) {
        // 单个演员建档失败不中止整条
        console.warn("[SSD] performerCreate failed:", entry.name, error);
      }
    }
  }

  let studioId: string | undefined;
  if (pick.studio !== "none" && plan.studio !== null) {
    if (plan.studio.id !== null) studioId = plan.studio.id;
    else if (pick.studio === "all") {
      try {
        studioId = await studioCreate({
          name: plan.studio.name || "Unknown",
          ...(plan.studio.stashId === ""
            ? {}
            : { stash_ids: [{ endpoint: draft.endpoint, stash_id: plan.studio.stashId }] }),
        });
      } catch (error) {
        console.warn("[SSD] studioCreate failed:", plan.studio.name, error);
      }
    }
  }

  const tagIds: string[] = [];
  if (pick.tags !== "none") {
    for (const tag of plan.tags.hit) tagIds.push(tag.id);
    if (pick.tags === "all") {
      for (const name of plan.tags.create) {
        try {
          tagIds.push(await tagCreate(name));
        } catch (error) {
          console.warn("[SSD] tagCreate failed:", name, error);
        }
      }
    }
  }

  const urls: string[] = [];
  if (pick.urlsWeb && draft.webUrl !== "") urls.push(draft.webUrl);
  if (pick.urlsSrc) {
    for (const entry of draft.sourceUrls) {
      if (entry.url !== "" && !urls.includes(entry.url)) urls.push(entry.url);
    }
  }

  const input: Record<string, unknown> = {
    performer_ids: unique(performerIds),
    tag_ids: unique(tagIds),
    urls,
    stash_ids: [{ endpoint: draft.endpoint, stash_id: draft.sceneId }],
  };
  if (pick.code !== "") input.code = pick.code;
  if (pick.title !== "") input.title = pick.title;
  if (pick.date !== "") input.date = pick.date;
  if (pick.details !== "") input.details = pick.details;
  if (pick.director !== "") input.director = pick.director;
  if (studioId !== undefined) input.studio_id = studioId;

  const id = await sceneCreate(input);
  if (pick.cover && draft.covers[0] !== undefined) {
    // 封面是外链下载，失败只丢封面，不挡入库结果
    void sceneUpdate({ id, cover_image: draft.covers[0] }).catch(() => {});
  }
  if (isSceneIgnored(draft.endpoint, draft.sceneId)) {
    unignore("scenes", ignoreKey(draft.endpoint, draft.sceneId));
  }
  return { id, existed: false };
}

/** Whisparr 直发前静默创建（或复用）无文件库场景，按默认入库偏好落元数据。 */
export async function ensureLocalSceneForWhisparr(
  item: SceneItem,
  endpoint: string,
  codeDedupe: boolean,
): Promise<string> {
  const plan = await planSceneImport(item, endpoint, {
    codeDedupe,
    ownedKeys: new Set<string>(),
  });
  if (plan.existingId !== null) {
    if (plan.existingId === "") throw new Error("scene exists without local id");
    return plan.existingId;
  }
  const result = await submitSceneImport(plan, pickFromPrefs(plan, codeDedupe));
  return result.id;
}

function unique(values: readonly string[]): string[] {
  return values.filter((value, index) => value !== "" && values.indexOf(value) === index);
}

/**
 * Stash GraphQL 客户端（同源、带会话 cookie）。
 *
 * 只用 fetch，不引入任何单例：拿不到 HTTP 层错误也统一包成 AppError，
 * UI 侧按 kind 取文案。
 */
import { AppError, classifyError, parseRetryAfter } from "../core/errors";
import { appUrl } from "../core/url";

interface GraphQLErrorLike {
  message?: string;
}

interface GraphQLBody<T> {
  data?: T;
  errors?: GraphQLErrorLike[];
}

export async function gql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  const payload = variables ? { query, variables } : { query };

  let response: Response;
  try {
    response = await fetch(appUrl("/graphql"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (cause) {
    throw new AppError(classifyError(cause), "graphql: request failed", { cause });
  }

  if (!response.ok) {
    const retryAfterMs =
      response.status === 429
        ? parseRetryAfter(response.headers?.get?.("Retry-After") ?? null)
        : undefined;
    throw new AppError(
      classifyError({ status: response.status }),
      `graphql: HTTP ${response.status}`,
      {
        status: response.status,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      },
    );
  }

  const body = (await response.json()) as GraphQLBody<T>;
  if (body.errors && body.errors.length > 0) {
    const message = body.errors.map((item) => item.message ?? "unknown").join("; ");
    throw new AppError("source", `graphql: ${message}`);
  }
  if (body.data === undefined) throw new AppError("source", "graphql: empty data");

  return body.data;
}

/** 库内收藏演员（含 stash-box 关联）：关注页「从收藏导入」用 */
export interface StashFavoritePerformer {
  id: string;
  name: string;
  image: string | null;
  stashIds: { endpoint: string; stashId: string }[];
}

interface FavoritePerformersQuery {
  findPerformers?: {
    performers?: {
      id?: string;
      name?: string;
      image_path?: string | null;
      stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
    }[];
  };
}

export async function favoritePerformers(): Promise<StashFavoritePerformer[]> {
  const data = await gql<FavoritePerformersQuery>(
    "query{findPerformers(performer_filter:{filter_favorites:true},filter:{per_page:-1})" +
      "{performers{id name image_path stash_ids{endpoint stash_id}}}}",
  );
  const rows = data.findPerformers?.performers ?? [];
  return rows
    .filter(
      (row): row is typeof row & { id: string } => typeof row.id === "string" && row.id !== "",
    )
    .map((row) => ({
      id: row.id,
      name: typeof row.name === "string" ? row.name : "",
      image: typeof row.image_path === "string" && row.image_path !== "" ? row.image_path : null,
      stashIds: (row.stash_ids ?? [])
        .filter(
          (link): link is { endpoint: string; stash_id: string } =>
            typeof link.endpoint === "string" &&
            link.endpoint !== "" &&
            typeof link.stash_id === "string" &&
            link.stash_id !== "",
        )
        .map((link) => ({ endpoint: link.endpoint, stashId: link.stash_id })),
    }));
}

interface OwnedScenesQuery {
  findScenes?: {
    scenes?: {
      code?: string;
      stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
    }[];
  };
}

/**
 * 全库已拥有键：`endpoint:stash_id`（小写）。
 * 发现页用它把已入库的场景从列表里摘掉（与旧实现 §4.3 同口径）。
 */
export async function ownedSceneKeys(): Promise<Set<string>> {
  const data = await gql<OwnedScenesQuery>(
    "query{findScenes(scene_filter:{stash_id_endpoint:{modifier:NOT_NULL}},filter:{per_page:-1})" +
      "{scenes{code stash_ids{endpoint stash_id}}}}",
  );
  const keys = new Set<string>();
  for (const scene of data.findScenes?.scenes ?? []) {
    for (const link of scene.stash_ids ?? []) {
      if (typeof link.endpoint === "string" && typeof link.stash_id === "string") {
        keys.add(`${link.endpoint.toLowerCase()}:${link.stash_id.toLowerCase()}`);
      }
    }
  }
  return keys;
}

/** 入库：本地索引、判重、建库 ──────────────────────────────────────────── */

interface SceneIdQuery {
  bySid?: { scenes?: { id?: string }[] };
  byCode?: { scenes?: { id?: string }[] };
}

/** 库内是否已有这条场景：`endpoint+stash_id` 优先，番号只在开关打开时参与 */
export async function findExistingScene(
  endpoint: string,
  sceneId: string,
  code: string,
  useCode: boolean,
): Promise<string | null> {
  const trimmedCode = String(code ?? "").trim();
  const withCode = useCode && trimmedCode !== "";
  const fields =
    "bySid:findScenes(scene_filter:{stash_id_endpoint:{endpoint:$ep,stash_id:$sid,modifier:EQUALS}},filter:{per_page:1}){scenes{id}}" +
    (withCode
      ? " byCode:findScenes(scene_filter:{code:{value:$code,modifier:EQUALS}},filter:{per_page:1}){scenes{id}}"
      : "");
  const query = `query($ep:String!,$sid:String!${withCode ? ",$code:String!" : ""}){${fields}}`;
  const data = await gql<SceneIdQuery>(
    query,
    withCode
      ? { ep: String(endpoint).toLowerCase(), sid: String(sceneId), code: trimmedCode }
      : { ep: String(endpoint).toLowerCase(), sid: String(sceneId) },
  );
  return data.bySid?.scenes?.[0]?.id ?? (withCode ? (data.byCode?.scenes?.[0]?.id ?? null) : null);
}

export interface LocalPerformerRow {
  id: string;
  name: string;
  aliases: string[];
  gender: string;
  birthdate: string;
  country: string;
  heightCm: number | null;
  sceneTotal: number;
  stashIds: { endpoint: string; stashId: string }[];
}

interface LocalPerformersQuery {
  findPerformers?: {
    performers?: {
      id?: string;
      name?: string;
      alias_list?: string[] | null;
      gender?: string | null;
      birthdate?: string | null;
      country?: string | null;
      height_cm?: number | null;
      scene_count?: number | null;
      stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
    }[];
  };
}

export async function localPerformerRows(): Promise<LocalPerformerRow[]> {
  const data = await gql<LocalPerformersQuery>(
    "query{findPerformers(filter:{per_page:-1})" +
      "{performers{id name alias_list gender birthdate country height_cm scene_count stash_ids{endpoint stash_id}}}}",
  );
  return (data.findPerformers?.performers ?? [])
    .filter(
      (row): row is typeof row & { id: string } => typeof row.id === "string" && row.id !== "",
    )
    .map((row) => ({
      id: row.id,
      name: typeof row.name === "string" ? row.name : "",
      aliases: Array.isArray(row.alias_list) ? row.alias_list : [],
      gender: typeof row.gender === "string" ? row.gender : "",
      birthdate: typeof row.birthdate === "string" ? row.birthdate : "",
      country: typeof row.country === "string" ? row.country : "",
      heightCm:
        typeof row.height_cm === "number" && Number.isFinite(row.height_cm) && row.height_cm > 0
          ? row.height_cm
          : null,
      sceneTotal:
        typeof row.scene_count === "number" && Number.isFinite(row.scene_count)
          ? row.scene_count
          : 0,
      stashIds: (row.stash_ids ?? [])
        .filter(
          (link): link is { endpoint: string; stash_id: string } =>
            typeof link.endpoint === "string" &&
            link.endpoint !== "" &&
            typeof link.stash_id === "string" &&
            link.stash_id !== "",
        )
        .map((link) => ({ endpoint: link.endpoint, stashId: link.stash_id })),
    }));
}

interface TagRowsQuery {
  findTags?: { tags?: { id?: string; name?: string }[] };
}

/** 标签索引：小写名字 → id */
export async function localTagIndex(): Promise<Record<string, string>> {
  const data = await gql<TagRowsQuery>("query{findTags(filter:{per_page:-1}){tags{id name}}}");
  const out: Record<string, string> = {};
  for (const row of data.findTags?.tags ?? []) {
    if (typeof row.id === "string" && typeof row.name === "string" && row.name !== "") {
      out[row.name.toLowerCase()] = row.id;
    }
  }
  return out;
}

export interface LocalStudioRow {
  id: string;
  name: string;
  imagePath: string;
  stashIds: { endpoint: string; stashId: string }[];
}

interface SceneCodesQuery {
  findScenes?: { scenes?: { code?: string | null }[] };
}

/**
 * 库内全部番号（小写去空）。
 * 批量入库先取一次，命中就直接跳过 —— 逐条用 q= 查会把 N 次往返变成更慢的模糊匹配。
 */
export async function localSceneCodes(): Promise<Set<string>> {
  const data = await gql<SceneCodesQuery>("query{findScenes(filter:{per_page:-1}){scenes{code}}}");
  const out = new Set<string>();
  for (const row of data.findScenes?.scenes ?? []) {
    const code = typeof row.code === "string" ? row.code.trim().toLowerCase() : "";
    if (code !== "") out.add(code);
  }
  return out;
}

interface StudioRowsQuery {
  findStudios?: {
    studios?: {
      id?: string;
      name?: string;
      image_path?: string | null;
      stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
    }[];
  };
}

export async function localStudioRows(): Promise<LocalStudioRow[]> {
  const data = await gql<StudioRowsQuery>(
    "query{findStudios(filter:{per_page:-1}){studios{id name image_path stash_ids{endpoint stash_id}}}}",
  );
  return toStudioRows(data);
}

/**
 * 只取「收藏」工作室（原版 loadFavoriteStudios 同一份查询）：
 * 工作室视图 chip 上的显示名、钻取页封面和站内主页都优先取自这里，
 * 镜像里场景自带的 `studio.name` 大小写经常不同（`PRESTIGE` vs `Prestige`），只作兜底。
 */
export async function favoriteStudioRows(): Promise<LocalStudioRow[]> {
  const data = await gql<StudioRowsQuery>(
    "query{findStudios(studio_filter:{favorite:true},filter:{per_page:-1})" +
      "{studios{id name image_path stash_ids{endpoint stash_id}}}}",
  );
  return toStudioRows(data);
}

function toStudioRows(data: StudioRowsQuery): LocalStudioRow[] {
  return (data.findStudios?.studios ?? [])
    .filter(
      (row): row is typeof row & { id: string } => typeof row.id === "string" && row.id !== "",
    )
    .map((row) => ({
      id: row.id,
      name: typeof row.name === "string" ? row.name : "",
      imagePath: typeof row.image_path === "string" ? row.image_path.trim() : "",
      stashIds: (row.stash_ids ?? [])
        .filter(
          (link): link is { endpoint: string; stash_id: string } =>
            typeof link.endpoint === "string" &&
            link.endpoint !== "" &&
            typeof link.stash_id === "string" &&
            link.stash_id !== "",
        )
        .map((link) => ({ endpoint: link.endpoint, stashId: link.stash_id })),
    }));
}

export interface LocalEntityStashId {
  endpoint: string;
  stashId: string;
}

function toStashIds(
  rows: { endpoint?: string; stash_id?: string }[] | null | undefined,
): LocalEntityStashId[] {
  return (rows ?? [])
    .filter(
      (link): link is { endpoint: string; stash_id: string } =>
        typeof link.endpoint === "string" &&
        link.endpoint !== "" &&
        typeof link.stash_id === "string" &&
        link.stash_id !== "",
    )
    .map((link) => ({ endpoint: link.endpoint, stashId: link.stash_id }));
}

export interface LocalPerformerDetail {
  id: string;
  name: string;
  gender: string;
  birthdate: string;
  country: string;
  aliases: string[];
  stashIds: LocalEntityStashId[];
}

interface PerformerDetailQuery {
  findPerformer?: {
    id?: string;
    name?: string;
    gender?: string | null;
    birthdate?: string | null;
    country?: string | null;
    alias_list?: string[] | null;
    stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
  } | null;
}

/** 详情页 tab / 发现页演员头：按本地 id 读演员（含全部 stash-box 关联） */
export async function findPerformerById(id: string): Promise<LocalPerformerDetail | null> {
  const data = await gql<PerformerDetailQuery>(
    "query($id:ID!){findPerformer(id:$id){id name gender birthdate country alias_list " +
      "stash_ids{endpoint stash_id}}}",
    { id },
  );
  const row = data.findPerformer;
  if (!row || typeof row.id !== "string" || row.id === "") return null;
  return {
    id: row.id,
    name: typeof row.name === "string" ? row.name : "",
    gender: typeof row.gender === "string" ? row.gender : "",
    birthdate: typeof row.birthdate === "string" ? row.birthdate : "",
    country: typeof row.country === "string" ? row.country : "",
    aliases: Array.isArray(row.alias_list) ? row.alias_list : [],
    stashIds: toStashIds(row.stash_ids),
  };
}

/** 入库关联时的本地全字段（只补空字段，所以本地有哪些值都要读回来） */
export interface LocalPerformerFull {
  id: string;
  name: string;
  gender: string;
  birthdate: string;
  death_date: string;
  country: string;
  ethnicity: string;
  hair_color: string;
  eye_color: string;
  height_cm: number | null;
  measurements: string;
  career_length: string;
  tattoos: string;
  piercings: string;
  aliases: string[];
  urls: string[];
  image_path: string;
  stashIds: LocalEntityStashId[];
}

interface PerformerFullQuery {
  findPerformer?: {
    id?: string;
    name?: string;
    gender?: string | null;
    birthdate?: string | null;
    death_date?: string | null;
    country?: string | null;
    ethnicity?: string | null;
    hair_color?: string | null;
    eye_color?: string | null;
    height_cm?: number | string | null;
    measurements?: string | null;
    career_length?: string | null;
    tattoos?: string | null;
    piercings?: string | null;
    alias_list?: string[] | null;
    urls?: string[] | null;
    image_path?: string | null;
    stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
  } | null;
}

export async function findPerformerFull(id: string): Promise<LocalPerformerFull | null> {
  const data = await gql<PerformerFullQuery>(
    "query($id:ID!){findPerformer(id:$id){id name gender birthdate death_date country " +
      "ethnicity hair_color eye_color height_cm measurements career_length tattoos piercings " +
      "alias_list urls image_path stash_ids{endpoint stash_id}}}",
    { id },
  );
  const row = data.findPerformer;
  if (!row || typeof row.id !== "string" || row.id === "") return null;
  const str = (value: unknown): string => (typeof value === "string" ? value : "");
  const height =
    row.height_cm === null || row.height_cm === undefined
      ? null
      : Number.parseFloat(String(row.height_cm));
  return {
    id: row.id,
    name: str(row.name),
    gender: str(row.gender),
    birthdate: str(row.birthdate),
    death_date: str(row.death_date),
    country: str(row.country),
    ethnicity: str(row.ethnicity),
    hair_color: str(row.hair_color),
    eye_color: str(row.eye_color),
    height_cm: height !== null && Number.isFinite(height) ? height : null,
    measurements: str(row.measurements),
    career_length: str(row.career_length),
    tattoos: str(row.tattoos),
    piercings: str(row.piercings),
    aliases: Array.isArray(row.alias_list) ? row.alias_list : [],
    urls: Array.isArray(row.urls) ? row.urls.filter((url) => typeof url === "string") : [],
    image_path: str(row.image_path),
    stashIds: toStashIds(row.stash_ids),
  };
}

export interface LocalStudioChildDetail {
  id: string;
  name: string;
  stashIds: LocalEntityStashId[];
}

export interface LocalStudioDetail {
  id: string;
  name: string;
  stashIds: LocalEntityStashId[];
  /** 本地子厂牌：母厂牌页要把它们的源站编号一起查 */
  children: LocalStudioChildDetail[];
}

interface StudioDetailQuery {
  findStudio?: {
    id?: string;
    name?: string;
    stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
    child_studios?:
      | {
          id?: string;
          name?: string;
          stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
        }[]
      | null;
  } | null;
}

/** 详情页 tab：按本地 id 读工作室 + 直接子厂牌 */
export async function findStudioById(id: string): Promise<LocalStudioDetail | null> {
  const data = await gql<StudioDetailQuery>(
    "query($id:ID!){findStudio(id:$id){id name stash_ids{endpoint stash_id}" +
      "child_studios{id name stash_ids{endpoint stash_id}}}}",
    { id },
  );
  const row = data.findStudio;
  if (!row || typeof row.id !== "string" || row.id === "") return null;
  return {
    id: row.id,
    name: typeof row.name === "string" ? row.name : "",
    stashIds: toStashIds(row.stash_ids),
    children: (row.child_studios ?? [])
      .filter(
        (child): child is typeof child & { id: string } =>
          typeof child.id === "string" && child.id !== "",
      )
      .map((child) => ({
        id: child.id,
        name: typeof child.name === "string" ? child.name : "",
        stashIds: toStashIds(child.stash_ids),
      })),
  };
}

/** 把演员在源站找到的编号写回库内（保留原有其它源的关联） */
export async function updatePerformerStashIds(
  performerId: string,
  links: readonly LocalEntityStashId[],
): Promise<void> {
  const data = await gql<{ performerUpdate?: { id?: string } | null }>(
    "mutation($input:PerformerUpdateInput!){performerUpdate(input:$input){id}}",
    {
      input: {
        id: performerId,
        stash_ids: links.map((link) => ({ endpoint: link.endpoint, stash_id: link.stashId })),
      },
    },
  );
  if (typeof data.performerUpdate?.id !== "string" || data.performerUpdate.id === "") {
    throw new AppError("source", "performerUpdate 返回空结果");
  }
}

async function createId(
  mutation: string,
  input: Record<string, unknown>,
  field: string,
): Promise<string> {
  const data = await gql<Record<string, { id?: string } | undefined>>(mutation, { input });
  const id = data[field]?.id;
  if (typeof id !== "string" || id === "") throw new AppError("source", "创建返回空结果");
  return id;
}

export async function performerCreate(input: Record<string, unknown>): Promise<string> {
  return createId(
    "mutation($input:PerformerCreateInput!){performerCreate(input:$input){id}}",
    input,
    "performerCreate",
  );
}

/** 演员补全：只写传入的字段；`stash_ids` 由调用方合并后传入（整体替换） */
export async function performerUpdate(input: Record<string, unknown>): Promise<string> {
  return createId(
    "mutation($input:PerformerUpdateInput!){performerUpdate(input:$input){id}}",
    input,
    "performerUpdate",
  );
}

export async function studioCreate(input: Record<string, unknown>): Promise<string> {
  return createId(
    "mutation($input:StudioCreateInput!){studioCreate(input:$input){id}}",
    input,
    "studioCreate",
  );
}

export async function tagCreate(name: string): Promise<string> {
  return createId(
    "mutation($input:TagCreateInput!){tagCreate(input:$input){id}}",
    { name },
    "tagCreate",
  );
}

export async function sceneCreate(input: Record<string, unknown>): Promise<string> {
  return createId(
    "mutation($input:SceneCreateInput!){sceneCreate(input:$input){id}}",
    input,
    "sceneCreate",
  );
}

export async function sceneUpdate(input: Record<string, unknown>): Promise<string> {
  return createId(
    "mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}",
    input,
    "sceneUpdate",
  );
}

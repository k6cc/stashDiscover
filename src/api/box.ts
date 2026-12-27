/**
 * stash-box 源接入：取数、端点自愈、限流。
 *
 * 这一层只负责「把源站的场景/演员/工作室取回来」，不落盘、不缓存、不排序展示。
 * TPDB 的 stash-box 兼容层有缺口（queryScenes 恒空、无热度榜），按能力表改走 REST。
 */
import { capabilitiesOf } from "../core/capabilities";
import { equivalentEndpoints, hostOf } from "../core/endpoints";
import { AppError } from "../core/errors";
import { info, warn } from "../core/log";
import { discoveryTimeout, ENDPOINT_BAD_TTL_MS, ENDPOINT_PROBE_TIMEOUT_MS } from "../core/timeouts";
import type { SourceBox } from "../domain/source";
import { DEFAULT_GENDERS } from "../domain/gender";
import type { SourceContext } from "./context";
import {
  TPDB_NET_RETRY_MS,
  type TpdbPerformer,
  type TpdbScene,
  tpdbFindPerformer,
  tpdbGlobalScenes,
  tpdbPerformerScenes,
} from "./tpdb";
import { requestJson, type RequestMeter } from "./transport";

export const BOX_SCENE_FIELDS =
  "id title code details release_date production_date duration director " +
  "urls { url site { name } } " +
  "studio { id name } " +
  "performers { as performer { id name gender } } " +
  "tags { id name } " +
  "images { url }";

const PERFORMER_FIELDS = "id name aliases gender birth_date country images{url} scene_count";

export interface SourceScene {
  id: string;
  title: string;
  code: string;
  details: string;
  release_date: string;
  production_date: string;
  duration: number;
  director: string;
  urls: { url: string; site: { name: string } }[];
  studio: { id: string; name: string } | null;
  performers: {
    as: string;
    performer: { id: string; name: string; gender: string | null; images: { url: string }[] };
  }[];
  tags: { id: string; name: string }[];
  images: { url: string }[];
}

export interface ScenePage {
  count: number;
  scenes: SourceScene[];
  hasMore: boolean;
}

export interface SourcePerformer {
  id: string;
  name: string;
  aliases: string[];
  gender: string | null;
  birth_date: string | null;
  country: string | null;
  images: { url: string }[];
  scene_count: number;
}

export interface PerformerPortraitInfo {
  image: string;
  aliases: string[];
}

export interface PerformerPortraitLookup {
  info: Record<string, PerformerPortraitInfo>;
  /** 请求失败的分块里的演员 id（调用方据此撤销「已问过」标记） */
  failed: string[];
}

export interface SideCallOptions {
  timeoutMs?: number;
  budgetMs?: number;
  /**
   * 是否占用常驻频率闸（3 并发 + 300ms）。原版只给批量取数、演员搜索、演员详情过闸，
   * 内部按路径置位，调用方不用管。
   */
  limited?: boolean;
  /** 可选：只累计实际源站 HTTP 请求耗时，供网络状态模块采样 */
  meter?: RequestMeter;
  ctx: SourceContext;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 三围等字段在 stash-box 既可能是数字也可能是字符串；只收这两种标量 */
function scalarText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function normalizeScene(raw: unknown): SourceScene | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const studio = (row.studio ?? null) as Record<string, unknown> | null;
  return {
    id: String(row.id ?? ""),
    title: text(row.title),
    code: text(row.code),
    details: text(row.details),
    release_date: text(row.release_date),
    production_date: text(row.production_date),
    duration: typeof row.duration === "number" ? row.duration : 0,
    director: text(row.director),
    urls: list<{ url?: unknown; site?: { name?: unknown } | null }>(row.urls).map((entry) => ({
      url: text(entry?.url),
      site: { name: text(entry?.site?.name) },
    })),
    studio: studio ? { id: String(studio.id ?? ""), name: text(studio.name) } : null,
    performers: list<{ as?: unknown; performer?: Record<string, unknown> | null }>(
      row.performers,
    ).map((entry) => {
      const performer = (entry?.performer ?? {}) as Record<string, unknown>;
      return {
        as: text(entry?.as),
        performer: {
          id: String(performer.id ?? ""),
          name: text(performer.name),
          gender: typeof performer.gender === "string" ? performer.gender : null,
          images: list<{ url?: unknown }>(performer.images).map((image) => ({
            url: text(image?.url),
          })),
        },
      };
    }),
    tags: list<{ id?: unknown; name?: unknown }>(row.tags).map((tag) => ({
      id: String(tag?.id ?? ""),
      name: text(tag?.name),
    })),
    images: list<{ url?: unknown }>(row.images).map((image) => ({ url: text(image?.url) })),
  };
}

function normalizePerformer(raw: unknown): SourcePerformer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  return {
    id: String(row.id ?? ""),
    name: text(row.name),
    aliases: list<unknown>(row.aliases)
      .map((alias) => text(alias).trim())
      .filter((alias) => alias !== ""),
    gender: typeof row.gender === "string" ? row.gender : null,
    birth_date: typeof row.birth_date === "string" ? row.birth_date : null,
    country: typeof row.country === "string" ? row.country : null,
    images: list<{ url?: unknown }>(row.images).map((image) => ({ url: text(image?.url) })),
    scene_count: typeof row.scene_count === "number" ? row.scene_count : 0,
  };
}

function pageOf(result: unknown, perPage: number, page: number): ScenePage {
  const row = (result ?? {}) as { count?: unknown; scenes?: unknown };
  const scenes = list<unknown>(row.scenes)
    .map((entry) => normalizeScene(entry))
    .filter((entry): entry is SourceScene => entry !== null);
  const count = typeof row.count === "number" ? row.count : scenes.length;
  return { count, scenes, hasMore: page * perPage < count };
}

/** 端点自愈时的单次探测：只试到能连上为止 */
async function callBoxGqlRaw(
  box: SourceBox,
  url: string,
  query: string,
  variables: Record<string, unknown> | undefined,
  options: SideCallOptions,
  timeoutMs: number,
): Promise<unknown> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (box.apiKey) headers.ApiKey = box.apiKey;
  return requestJson(
    url,
    {
      method: "POST",
      headers,
      body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
      timeoutMs,
      softWaitMs: TPDB_NET_RETRY_MS,
      gateKey: box.endpoint,
      ...(options.limited === true ? { limited: true } : {}),
      ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
      ...(options.meter === undefined ? {} : { meter: options.meter }),
    },
    options.ctx,
  );
}

/**
 * 只在网络层失败时试等价写法；试通就记入 ctx.rewrites，试不通 10 分钟内不再试。
 * 鉴权 / 接口报错说明「连上了」——记住改写并把真正的错误交给用户，不继续猜。
 */
async function healEndpoint(
  box: SourceBox,
  query: string,
  variables: Record<string, unknown> | undefined,
  options: SideCallOptions,
  timeoutMs: number,
  lastError: unknown,
): Promise<unknown> {
  const { ctx } = options;
  const endpoint = box.endpoint;
  const until = ctx.badUntil.get(endpoint);
  if (until !== undefined && until > (ctx.now?.() ?? Date.now())) throw lastError;

  const remembered = ctx.rewrites.get(endpoint);
  const candidates = remembered
    ? [remembered, ...equivalentEndpoints(endpoint).filter((url) => url !== remembered)]
    : equivalentEndpoints(endpoint);

  if (candidates.length === 0) {
    ctx.badUntil.set(endpoint, (ctx.now?.() ?? Date.now()) + ENDPOINT_BAD_TTL_MS);
    throw lastError;
  }
  info(`端点可能写错，依次尝试等价写法：${candidates.join(" → ")}`);

  const probeTimeout = Math.min(timeoutMs, ENDPOINT_PROBE_TIMEOUT_MS);
  let current: unknown = lastError;
  for (const candidate of candidates) {
    try {
      const data = await callBoxGqlRaw(box, candidate, query, variables, options, probeTimeout);
      ctx.rewrites.set(endpoint, candidate);
      ctx.badUntil.delete(endpoint);
      info(`端点改写生效：${endpoint} → ${candidate}`);
      return data;
    } catch (error) {
      current = error;
      if (
        !(error instanceof AppError) ||
        (error.kind !== "unreachable" && error.kind !== "timeout")
      ) {
        ctx.rewrites.set(endpoint, candidate);
        ctx.badUntil.delete(endpoint);
        throw error;
      }
    }
  }

  // 全试不通：接下来 10 分钟不再试（也把失效的改写忘掉，下次别先撞它）
  ctx.badUntil.set(endpoint, (ctx.now?.() ?? Date.now()) + ENDPOINT_BAD_TTL_MS);
  ctx.rewrites.delete(endpoint);
  throw current;
}

export async function callBoxGql<T>(
  box: SourceBox,
  query: string,
  variables: Record<string, unknown> | undefined,
  options: SideCallOptions,
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? discoveryTimeout();
  try {
    const body = await callBoxGqlRaw(box, box.endpoint, query, variables, options, timeoutMs);
    return assertNoErrors<T>(body);
  } catch (error) {
    if (!(error instanceof AppError) || error.kind !== "unreachable") throw error;
    warn(`${hostOf(box.endpoint)} 连接失败，尝试等价端点`);
    const body = await healEndpoint(box, query, variables, options, timeoutMs, error);
    return assertNoErrors<T>(body);
  }
}

function assertNoErrors<T>(body: unknown): T {
  const row = (body ?? {}) as { data?: unknown; errors?: { message?: string }[] };
  // 源接口回 errors：原版 `graphql` 类，不重试、不进端点自愈
  if (Array.isArray(row.errors) && row.errors.length > 0) {
    const message = row.errors.map((item) => item?.message ?? "unknown").join("; ");
    throw new AppError("graphql", `graphql: ${message}`);
  }
  if (row.data === undefined || row.data === null)
    throw new AppError("graphql", "graphql: empty data");
  return row.data as T;
}

export function isTpdb(box: SourceBox): boolean {
  return capabilitiesOf(box.endpoint).kind === "tpdb";
}

export interface SceneQueryInput {
  performers?: { value: string[]; modifier: "INCLUDES" };
  studios?: { value: string[]; modifier: "INCLUDES" };
  /** 标签条件：只有非 TPDB 的源认这套（「必须有」才交源站） */
  tags?: { value: string[]; modifier: "INCLUDES" | "INCLUDES_ALL" | "EXCLUDES" };
  date?: { value: string; modifier: "GREATER_THAN" };
  sort?: string;
  direction?: "ASC" | "DESC";
  page?: number;
  per_page?: number;
}

export interface SourceTag {
  id: string;
  name: string;
  aliases: string[];
}

/**
 * 源站标签词典：按名字查 tag id（stash-box 的 `searchTag`）。
 * 词典搜索很宽，调用方要按 name / aliases 再核对一次。
 * TPDB 不认这套，直接返回空表，由调用方继续本地筛。
 */
export async function searchTag(
  box: SourceBox,
  term: string,
  options: SideCallOptions & { limit?: number },
): Promise<SourceTag[]> {
  const wanted = term.trim();
  if (wanted === "" || isTpdb(box)) return [];
  const data = await callBoxGql<{ searchTag?: unknown }>(
    box,
    "query($t:String!,$n:Int){searchTag(term:$t,limit:$n){id name aliases}}",
    { t: wanted, n: options.limit ?? 10 },
    options,
  );
  return list<{ id?: unknown; name?: unknown; aliases?: unknown }>(data.searchTag)
    .map((tag) => ({
      id: String(tag?.id ?? ""),
      name: text(tag?.name),
      aliases: list<unknown>(tag?.aliases)
        .map((alias) => text(alias))
        .filter((x) => x !== ""),
    }))
    .filter((tag) => tag.id !== "");
}

/** 场景列表：非 TPDB 走 GraphQL，TPDB 走 REST（按能力表选路） */
export async function sceneList(
  box: SourceBox,
  input: SceneQueryInput,
  options: SideCallOptions,
): Promise<ScenePage> {
  if (isTpdb(box)) return tpdbSceneList(box, input, options);

  const data = await callBoxGql<{ queryScenes?: unknown }>(
    box,
    `query($input:SceneQueryInput!){queryScenes(input:$input){count scenes{${BOX_SCENE_FIELDS}}}}`,
    { input },
    // 批量取数是原版过闸的第一条路径（callBoxSceneList → submit）
    { ...options, limited: true },
  );
  const perPage = input.per_page ?? 100;
  const page = input.page ?? 1;
  return pageOf(data.queryScenes, perPage, page);
}

async function tpdbSceneList(
  box: SourceBox,
  input: SceneQueryInput,
  options: SideCallOptions,
): Promise<ScenePage> {
  const page = input.page ?? 1;
  const perPage = input.per_page ?? 100;
  const performers = input.performers?.value ?? [];
  const studios = input.studios?.value ?? [];

  const tpdbOptions = {
    timeoutMs: options.timeoutMs ?? discoveryTimeout(),
    ctx: options.ctx,
    ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
    ...(options.meter === undefined ? {} : { meter: options.meter }),
  };

  if (performers.length === 1 && performers[0] !== undefined) {
    const result = await tpdbPerformerScenes(box, performers[0], page, perPage, tpdbOptions);
    const scenes = result.scenes.map(toSourceScene);
    return { count: result.count, scenes, hasMore: result.hasMore };
  }

  // TPDB 的筛选：这里只做「单个演员」与「全站」两种；多演员/按工作室的批量
  // 由镜像同步在服务端按批组装（py `_tpdb_scenes`），浏览器侧不重复实现。
  if (performers.length > 1 || studios.length > 0) {
    throw new AppError("source", "这个源暂不支持同时筛选多个演员或工作室，请逐个查看");
  }

  const result = await tpdbGlobalScenes(box, page, perPage, tpdbOptions);
  return { count: result.count, scenes: result.scenes.map(toSourceScene), hasMore: result.hasMore };
}

function toSourceScene(raw: TpdbScene): SourceScene {
  return {
    ...raw,
    production_date: "",
    director: "",
  };
}

/**
 * 热门场景榜：按源站位次原样返回（**不重排、不重新编号**），rank 即下标。
 * 源不提供热度榜（TPDB）时返回空 + degraded，不发请求、不报错。
 */
export async function trendingScenes(
  box: SourceBox,
  options: SideCallOptions & { perPage?: number },
): Promise<{ scenes: SourceScene[]; degraded: boolean }> {
  const capabilities = capabilitiesOf(box.endpoint);
  if (!capabilities.trendingScenes) return { scenes: [], degraded: true };
  const perPage = options.perPage ?? 100;
  const page = await sceneList(
    box,
    { sort: "TRENDING", direction: "DESC", page: 1, per_page: perPage },
    { ...options, timeoutMs: options.timeoutMs ?? discoveryTimeout() },
  );
  return { scenes: page.scenes, degraded: false };
}

/**
 * 累计热度榜：`POPULARITY` 排序（不看近期热度），同样原样返回位次。
 * `dateAfter` 由调用方算好（源站的 date 条件是「严格大于」，传起始日的前一天）。
 * TPDB 没有热度数据 → 空 + degraded，不发请求。
 */
export async function popularScenes(
  box: SourceBox,
  options: SideCallOptions & { perPage?: number; dateAfter?: string },
): Promise<{ scenes: SourceScene[]; degraded: boolean }> {
  const capabilities = capabilitiesOf(box.endpoint);
  if (!capabilities.trendingScenes) return { scenes: [], degraded: true };

  const input: SceneQueryInput = {
    sort: "POPULARITY",
    direction: "DESC",
    page: 1,
    per_page: options.perPage ?? 100,
  };
  if (options.dateAfter !== undefined && options.dateAfter !== "") {
    input.date = { value: options.dateAfter, modifier: "GREATER_THAN" };
  }
  const page = await sceneList(box, input, {
    ...options,
    timeoutMs: options.timeoutMs ?? discoveryTimeout(),
  });
  return { scenes: page.scenes, degraded: false };
}

/** 按性别分桶轮转交错：避免排头全是多数性别 */
export function interleaveByGender(
  rows: readonly SourcePerformer[],
  limit: number,
): SourcePerformer[] {
  const buckets = new Map<string, SourcePerformer[]>();
  for (const row of rows) {
    const key = row.gender ?? "UNKNOWN";
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }
  const keys = [...buckets.keys()].sort();
  const out: SourcePerformer[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...[...buckets.values()].map((bucket) => bucket.length));
  for (let index = 0; index < longest && out.length < limit; index += 1) {
    for (const key of keys) {
      if (out.length >= limit) break;
      const row = buckets.get(key)?.[index];
      if (!row || seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
}

/**
 * 热门演员榜：源端按 LAST_SCENE 排，客户端按性别偏好过滤并交错。
 * TPDB 没有热门演员榜 → 空 + degraded。
 */
export async function trendingPerformers(
  box: SourceBox,
  options: SideCallOptions & { perPage?: number; genders?: readonly string[] },
): Promise<{ performers: SourcePerformer[]; degraded: boolean }> {
  const capabilities = capabilitiesOf(box.endpoint);
  if (!capabilities.trendingPerformers) return { performers: [], degraded: true };

  const perPage = options.perPage ?? 30;
  // 原版 GENDERS_DEFAULT：调用方没给偏好时按「女 + 跨女」算，而不是不加过滤
  const genders =
    options.genders === undefined || options.genders.length === 0
      ? DEFAULT_GENDERS
      : options.genders;
  const allowed = new Set(genders.map((gender) => gender.toUpperCase()));

  const data = await callBoxGql<{ queryPerformers?: { performers?: unknown } }>(
    box,
    `query($input:PerformerQueryInput!){queryPerformers(input:$input){count performers{${PERFORMER_FIELDS}}}}`,
    {
      input: {
        sort: "LAST_SCENE",
        direction: "DESC",
        page: 1,
        per_page: Math.max(perPage * 3, 90),
      },
    },
    options,
  );

  const rows = list<unknown>(data.queryPerformers?.performers)
    .map((entry) => normalizePerformer(entry))
    .filter((entry): entry is SourcePerformer => entry !== null);
  // 原版口径：`kept = rows.filter(r => r.gender && allowed[r.gender])` —— 性别未知**一律剔除**，
  // 不做「不够就拿未知补位」的兜底（未知档放进来等于无视偏好，BEHAVIOR §9.4）
  const kept = rows.filter((row) => row.gender !== null && allowed.has(row.gender));

  if (kept.length >= Math.min(perPage, 12)) {
    return { performers: interleaveByGender(kept, perPage), degraded: false };
  }

  // 降级：按性别逐个再查一遍（每个 20s 超时兜底），失败的那一档当空
  const perGender = await Promise.all(
    [...allowed].map(async (gender) => {
      try {
        const fallback = await callBoxGql<{ queryPerformers?: { performers?: unknown } }>(
          box,
          `query($input:PerformerQueryInput!){queryPerformers(input:$input){count performers{${PERFORMER_FIELDS}}}}`,
          { input: { gender, sort: "LAST_SCENE", direction: "DESC", page: 1, per_page: perPage } },
          { ...options, timeoutMs: discoveryTimeout() },
        );
        return list<unknown>(fallback.queryPerformers?.performers)
          .map((entry) => normalizePerformer(entry))
          .filter((entry): entry is SourcePerformer => entry !== null);
      } catch {
        return [];
      }
    }),
  );
  return { performers: interleaveByGender(perGender.flat(), perPage), degraded: true };
}

/**
 * 批量补演员头像与别名：`findPerformer(id){images{url} aliases}` 别名拼接，一条查询装 96 位。
 * 本地有更新的镜像 / 外部演员弹窗里只有 id + 名字 + 性别时，头像和别名按需补；
 * 共同出演由服务端 `costars_sync` 下发，不经过这里。
 * 复用同一次批查，不额外增加请求。失败的那一批直接跳过，TPDB 没有 findPerformer 也不发。
 */
export async function performerPortraits(
  box: SourceBox,
  ids: readonly string[],
  options: SideCallOptions,
): Promise<PerformerPortraitLookup> {
  const unique = [...new Set(ids.filter((id) => id !== ""))];
  if (unique.length === 0 || isTpdb(box)) return { info: {}, failed: [] };

  const info: Record<string, PerformerPortraitInfo> = {};
  const failed: string[] = [];
  const chunkSize = 96;
  for (let start = 0; start < unique.length; start += chunkSize) {
    const chunk = unique.slice(start, start + chunkSize);
    const parts = chunk.map(
      (id, index) => `p${index}:findPerformer(id:${JSON.stringify(id)}){id images{url} aliases}`,
    );
    try {
      const data = await callBoxGql<
        Record<string, { images?: { url?: string }[]; aliases?: unknown } | null>
      >(box, `query{${parts.join(" ")}}`, undefined, options);
      chunk.forEach((id, index) => {
        const row = data[`p${index}`];
        const image = row?.images?.[0]?.url ?? "";
        const aliases = list<unknown>(row?.aliases)
          .map((alias) => text(alias).trim())
          .filter((alias) => alias !== "");
        if (image !== "" || aliases.length > 0) info[id] = { image, aliases };
      });
    } catch (error) {
      failed.push(...chunk);
      warn(`补演员头像/别名失败（${chunk.length} 位）:`, error);
    }
  }
  return { info, failed };
}

/** 编号解析不出 stash_id 时按名字找演员（同一份 stash-box 里 name 可能重名，先取精确匹配） */
export async function findPerformer(
  box: SourceBox,
  name: string,
  options: SideCallOptions,
): Promise<SourcePerformer | null> {
  const wanted = name.trim();
  if (wanted === "") return null;

  if (isTpdb(box)) {
    const found = await tpdbFindPerformer(box, wanted, {
      timeoutMs: options.timeoutMs ?? discoveryTimeout(),
      ctx: options.ctx,
    });
    return found === null ? null : toSourcePerformer(found);
  }

  const data = await callBoxGql<{ queryPerformers?: { performers?: unknown } }>(
    box,
    `query($input:PerformerQueryInput!){queryPerformers(input:$input){count performers{${PERFORMER_FIELDS}}}}`,
    // stash-box 的 PerformerQueryInput.name 就是一个字符串（不是 criterion），实测精确匹配
    { input: { name: wanted, per_page: 10 } },
    // 跨源演员搜索是原版过闸的第二条路径（searchPerformer → submit）
    { ...options, limited: true },
  );
  const rows = list<unknown>(data.queryPerformers?.performers)
    .map((entry) => normalizePerformer(entry))
    .filter((entry): entry is SourcePerformer => entry !== null);
  const lowered = wanted.toLowerCase();
  return rows.find((row) => row.name.trim().toLowerCase() === lowered) ?? rows[0] ?? null;
}

/** 源站演员详情：弹窗补全（别名 / 生日 / 国籍 / 头像）与演员入库预览共用一次查询 */
export interface SourcePerformerDetail {
  id: string;
  name: string;
  aliases: string[];
  gender: string;
  birth_date: string;
  death_date: string;
  country: string;
  ethnicity: string;
  hair_color: string;
  eye_color: string;
  height: number | null;
  band_size: string;
  cup_size: string;
  waist_size: string;
  hip_size: string;
  career_start_year: number | null;
  career_end_year: number | null;
  tattoos: { location: string; description: string }[];
  piercings: { location: string; description: string }[];
  urls: { url: string }[];
  images: { url: string }[];
}

const BOX_PERFORMER_DETAIL_QUERY =
  "query($id:ID!){findPerformer(id:$id){id name aliases gender country birth_date death_date " +
  "urls{url} images{url} height cup_size band_size waist_size hip_size " +
  "career_start_year career_end_year ethnicity hair_color eye_color " +
  "tattoos{location description} piercings{location description}}}";

function numberOrNull(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function modsOf(value: unknown): { location: string; description: string }[] {
  return list<{ location?: unknown; description?: unknown }>(value).map((entry) => ({
    location: text(entry?.location),
    description: text(entry?.description),
  }));
}

/** stash-box 的 findPerformer 全字段；TPDB 走自身的 REST，暂不支持（返回 null） */
export async function performerDetail(
  box: SourceBox,
  id: string,
  options: SideCallOptions,
): Promise<SourcePerformerDetail | null> {
  if (isTpdb(box) || id === "") return null;
  const data = await callBoxGql<{ findPerformer?: unknown }>(
    box,
    BOX_PERFORMER_DETAIL_QUERY,
    { id },
    // 演员详情是原版过闸的第三条路径（boxPerfDetail → submit）
    { ...options, limited: true },
  );
  const raw = data.findPerformer as Record<string, unknown> | null | undefined;
  if (!raw) return null;
  return {
    id: String(raw.id ?? ""),
    name: text(raw.name),
    aliases: list<unknown>(raw.aliases)
      .map((alias) => text(alias))
      .filter((alias) => alias !== ""),
    gender: text(raw.gender),
    birth_date: text(raw.birth_date),
    death_date: text(raw.death_date),
    country: text(raw.country),
    ethnicity: text(raw.ethnicity),
    hair_color: text(raw.hair_color),
    eye_color: text(raw.eye_color),
    height: numberOrNull(raw.height),
    band_size: scalarText(raw.band_size),
    cup_size: scalarText(raw.cup_size),
    waist_size: scalarText(raw.waist_size),
    hip_size: scalarText(raw.hip_size),
    career_start_year: numberOrNull(raw.career_start_year),
    career_end_year: numberOrNull(raw.career_end_year),
    tattoos: modsOf(raw.tattoos),
    piercings: modsOf(raw.piercings),
    urls: list<{ url?: unknown }>(raw.urls).map((entry) => ({ url: text(entry?.url) })),
    images: list<{ url?: unknown }>(raw.images).map((entry) => ({ url: text(entry?.url) })),
  };
}

function toSourcePerformer(raw: TpdbPerformer): SourcePerformer {
  return {
    id: raw.id,
    name: raw.name,
    aliases: [],
    gender: raw.gender,
    birth_date: raw.birth_date,
    country: null,
    images: raw.images,
    scene_count: raw.scene_count,
  };
}

/** 某个演员在某个窗口内的场景（DESC 按日期） */
export function performerScenes(
  box: SourceBox,
  performerId: string,
  options: SideCallOptions & { since?: string; page?: number; perPage?: number },
): Promise<ScenePage> {
  const input: SceneQueryInput = {
    performers: { value: [performerId], modifier: "INCLUDES" },
    sort: "DATE",
    direction: "DESC",
    page: options.page ?? 1,
    per_page: options.perPage ?? 100,
  };
  if (options.since) input.date = { value: options.since, modifier: "GREATER_THAN" };
  return sceneList(box, input, options);
}

export interface StudioNode {
  id: string;
  name: string;
  parent: { id: string; name: string } | null;
}

/** 母厂牌层级：stash-box 的 findStudio 带 parent；TPDB 无此能力（返回 null） */
export async function studioTree(
  box: SourceBox,
  id: string,
  options: SideCallOptions,
): Promise<StudioNode | null> {
  if (!capabilitiesOf(box.endpoint).studioTree) return null;

  const data = await callBoxGql<{ findStudio?: unknown }>(
    box,
    "query($id:ID!){findStudio(id:$id){id name parent{id name}}}",
    { id },
    options,
  );
  const raw = data.findStudio as
    | { id?: unknown; name?: unknown; parent?: { id?: unknown; name?: unknown } | null }
    | null
    | undefined;
  if (!raw) return null;
  return {
    id: String(raw.id ?? ""),
    name: text(raw.name),
    parent: raw.parent ? { id: String(raw.parent.id ?? ""), name: text(raw.parent.name) } : null,
  };
}

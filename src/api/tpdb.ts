/**
 * ThePornDB REST 适配器。
 *
 * 为什么不走它的 stash-box 兼容层：`queryScenes` / `queryStudios` 在服务端故障期间
 * 恒返回空（HTTP 200 + scenes: null），单条 findScene / findPerformer 才正常。
 * 返回里的 `site.uuid` 与 stash-box 的 studio id 一致，所以两边的场景能对上。
 *
 * per_page 自学习：源站会把上限压到 25（超了回 422 "must not be greater than 25"）。
 * 不写死——先用 100 探一次，从 422 正文里学，学到值按 TTL 过期后重新探。
 */
import { AppError } from "../core/errors";
import { type SourceBox } from "../domain/source";
import { type SourceContext } from "./context";
import { requestJson } from "./transport";

export const TPDB_BASE = "https://api.theporndb.net";
/** TPDB 单独降速：实测桶约「10 条 / 10 秒」，900ms 一条 ≈ 1.1 条/秒 */
export const TPDB_GAP_MS = 900;
/** 被掐断后恢复要 ~9.7s，通用的 1.5s 软重试等于原地再撞一次墙 */
export const TPDB_NET_RETRY_MS = 10_000;
/** 探测值，也是历史正常值 */
export const PER_PAGE_CEIL = 100;
/** 探不出来时的保守值 */
export const PER_PAGE_DEFAULT = 25;

export interface TpdbScene {
  id: string;
  title: string;
  code: string;
  details: string;
  release_date: string;
  duration: number;
  urls: { url: string; site: { name: string } }[];
  studio: { id: string; name: string } | null;
  performers: {
    as: string;
    performer: { id: string; name: string; gender: string | null; images: { url: string }[] };
  }[];
  tags: { id: string; name: string }[];
  images: { url: string }[];
}

export interface TpdbPage {
  count: number;
  scenes: TpdbScene[];
  hasMore: boolean;
}

export interface TpdbOptions {
  timeoutMs: number;
  budgetMs?: number;
  ctx: SourceContext;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** TPDB 的性别字段值会混语言，统一归到 stash-box 的枚举；认不出就 null */
export function normalizeTpdbGender(value: unknown): string | null {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (text === "") return null;
  if (text === "female" || text === "f") return "FEMALE";
  if (text === "male" || text === "m") return "MALE";
  if (text.includes("trans") && text.includes("female")) return "TRANSGENDER_FEMALE";
  if (text.includes("trans") && text.includes("male")) return "TRANSGENDER_MALE";
  if (text.includes("non") && text.includes("binary")) return "NON_BINARY";
  if (text.includes("intersex")) return "INTERSEX";
  return null;
}

function sceneFromRaw(raw: unknown): TpdbScene | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const site = (row.site ?? null) as Record<string, unknown> | null;

  const urls: { url: string; site: { name: string } }[] = [];
  const siteName = str(site?.name);
  const pushUrl = (value: unknown): void => {
    const url =
      typeof value === "string" ? value : str((value as Record<string, unknown> | null)?.url);
    if (url !== "" && !urls.some((item) => item.url === url))
      urls.push({ url, site: { name: siteName } });
  };
  pushUrl(row.url);
  for (const link of asArray(row.links)) pushUrl(link);

  const images: { url: string }[] = [];
  for (const candidate of [
    row.background,
    row.poster,
    row.image,
    row.background_back,
    row.back_image,
    row.poster_image,
  ]) {
    if (
      typeof candidate === "string" &&
      candidate !== "" &&
      !images.some((item) => item.url === candidate)
    ) {
      images.push({ url: candidate });
    }
  }

  const performers = asArray(row.performers).map((entry) => {
    const performer = (entry ?? {}) as Record<string, unknown>;
    const parent = (performer.parent ?? null) as Record<string, unknown> | null;
    const extra = (performer.extra ?? null) as Record<string, unknown> | null;
    const parentExtras = (parent?.extras ?? null) as Record<string, unknown> | null;
    // 性别有两条路径：站点级单数 extra.gender、父级档案复数 parent.extras.gender，取第一个非空
    const gender =
      normalizeTpdbGender(extra?.gender) ??
      normalizeTpdbGender(parentExtras?.gender) ??
      normalizeTpdbGender(parent?.gender);
    const name = str(performer.name) || str(parent?.name);
    const image =
      str(performer.image) || str(performer.thumbnail) || str(performer.face) || str(parent?.image);
    return {
      as: name,
      performer: {
        id: String(parent?.id ?? performer.id ?? ""),
        name,
        gender,
        images: image === "" ? [] : [{ url: image }],
      },
    };
  });

  return {
    id: String(row.id ?? ""),
    title: str(row.title),
    code: str(row.sku) || str(row.external_id),
    details: str(row.description),
    release_date: str(row.date),
    duration: typeof row.duration === "number" ? row.duration : 0,
    urls,
    studio: site
      ? {
          id: str(site.uuid) || String(site.id ?? ""),
          name: str(site.name),
        }
      : null,
    performers,
    tags: asArray(row.tags).map((tag) => {
      const item = (tag ?? {}) as Record<string, unknown>;
      return { id: String(item.id ?? ""), name: str(item.name) };
    }),
    images,
  };
}

function pageFromRaw(body: unknown): TpdbPage {
  const row = (body ?? {}) as Record<string, unknown>;
  const scenes = asArray(row.data)
    .map((entry) => sceneFromRaw(entry))
    .filter((item): item is TpdbScene => item !== null);
  const meta = (row.meta ?? {}) as Record<string, unknown>;
  const current = typeof meta.current_page === "number" ? meta.current_page : 1;
  const last = typeof meta.last_page === "number" ? meta.last_page : 1;
  return {
    count: typeof meta.total === "number" ? meta.total : scenes.length,
    scenes,
    hasMore: current < last,
  };
}

/** 从 422 正文取上限：{"message":"The per page field must not be greater than 25"} */
export function perPageFromError(body: string | undefined): number {
  const matched = /not be greater than (\d+)/i.exec(String(body ?? ""));
  const value = matched?.[1] === undefined ? 0 : Number.parseInt(matched[1], 10);
  if (value > 0 && value <= PER_PAGE_CEIL) return value;
  return PER_PAGE_DEFAULT;
}

/** 请求的场景条数：学过就夹到学到的值；还没学过按 100 试（让 422 教我们） */
export function scenePerPage(want: number | undefined, ctx: SourceContext): number {
  const ceiling = ctx.perPage.get();
  const wanted = Math.max(1, Math.min(PER_PAGE_CEIL, want ?? PER_PAGE_CEIL));
  return ceiling === null ? wanted : Math.min(wanted, ceiling);
}

function gateKey(box: SourceBox): string {
  return box.endpoint;
}

export async function tpdbGet(
  box: SourceBox,
  path: string,
  options: TpdbOptions,
): Promise<unknown> {
  const { ctx } = options;
  // 每个 TPDB 源固定 900ms 间隔（旧实现对 TPDB 的实测口径）
  if (ctx.gate.gapOf(gateKey(box)) === 0) ctx.gate.setGap(gateKey(box), TPDB_GAP_MS);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (box.apiKey) headers.Authorization = `Bearer ${box.apiKey}`;

  const send = (): Promise<unknown> =>
    requestJson(
      `${TPDB_BASE}${path}`,
      {
        method: "GET",
        headers,
        timeoutMs: options.timeoutMs,
        softWaitMs: TPDB_NET_RETRY_MS,
        gateKey: gateKey(box),
        ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
      },
      ctx,
    );

  try {
    return await send();
  } catch (error) {
    // 401 偶尔是瞬时鉴权失败，重发一次就恢复；连着重试仍 401 基本是 key 配错或没权限
    if (error instanceof AppError && error.status === 401) {
      const sleep =
        ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
      await sleep(600);
      return send();
    }
    throw error;
  }
}

/**
 * 单页直取：422 学到更小的页长后，把 URL 里的 per_page 换掉重发一次。
 * 不学的话每进一次页面都要白撞一次 422。
 */
export async function tpdbGetPage(
  box: SourceBox,
  path: string,
  options: TpdbOptions,
): Promise<TpdbPage> {
  try {
    return pageFromRaw(await tpdbGet(box, path, options));
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 422) throw error;
    const matched = /(per_page=)(\d+)/.exec(path);
    const learned = perPageFromError(error.body);
    if (!matched || matched[2] === undefined || Number.parseInt(matched[2], 10) <= learned)
      throw error;
    options.ctx.perPage.learn(learned);
    return pageFromRaw(await tpdbGet(box, path.replace(/(per_page=)\d+/, `$1${learned}`), options));
  }
}

export function tpdbGlobalScenes(
  box: SourceBox,
  page: number,
  perPage: number,
  options: TpdbOptions,
): Promise<TpdbPage> {
  // TPDB 无热度榜：全站页统一按最新入库
  const size = scenePerPage(perPage, options.ctx);
  return tpdbGetPage(
    box,
    `/scenes?per_page=${size}&page=${page}&orderBy=recently_created`,
    options,
  );
}

export function tpdbPerformerScenes(
  box: SourceBox,
  performerId: string,
  page: number,
  perPage: number,
  options: TpdbOptions,
): Promise<TpdbPage> {
  const size = scenePerPage(perPage, options.ctx);
  const id = encodeURIComponent(performerId);
  return tpdbGetPage(
    box,
    `/performers/${id}/scenes?per_page=${size}&page=${page}&orderBy=recently_released`,
    options,
  );
}

export async function tpdbSceneById(
  box: SourceBox,
  id: string,
  options: TpdbOptions,
): Promise<TpdbScene | null> {
  try {
    const body = await tpdbGet(box, `/scenes/${encodeURIComponent(id)}`, options);
    const row = (body ?? {}) as Record<string, unknown>;
    return sceneFromRaw(row.data ?? body);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return null;
    throw error;
  }
}

export interface TpdbPerformer {
  id: string;
  name: string;
  gender: string | null;
  birth_date: string | null;
  images: { url: string }[];
  scene_count: number;
}

export async function tpdbFindPerformer(
  box: SourceBox,
  name: string,
  options: TpdbOptions,
): Promise<TpdbPerformer | null> {
  const body = await tpdbGet(
    box,
    `/performers?per_page=10&page=1&q=${encodeURIComponent(name)}`,
    options,
  );
  const rows = asArray((body as Record<string, unknown> | null)?.data);
  const mapped = rows.map((entry) => {
    const row = (entry ?? {}) as Record<string, unknown>;
    const extras = (row.extras ?? row.extra ?? {}) as Record<string, unknown>;
    const image = str(row.image) || str(row.thumbnail) || str(row.face);
    return {
      id: String(row.id ?? ""),
      name: str(row.name),
      gender: normalizeTpdbGender(extras.gender),
      birth_date: str(extras.birthday) || null,
      images: image === "" ? [] : [{ url: image }],
      scene_count: 0,
    };
  });
  const lowered = name.trim().toLowerCase();
  return mapped.find((row) => row.name.trim().toLowerCase() === lowered) ?? mapped[0] ?? null;
}

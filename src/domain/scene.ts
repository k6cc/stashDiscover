/**
 * 场景模型：把镜像块里的「瘦场景」还原成 UI 能直接读的形状。
 *
 * 块里为了省体积：performers 只存 id、tags 只存全局 tagDict 的下标、images/urls 只留一个字段。
 * 还原只做一次（`hydrateScenes`），上层（页头、卡片、搜索、标签面板）都读同一份结构，
 * 免得每张卡自己去查 perfIndex。
 */
import type { Assembled, SlimScene } from "../store/mirror";

export interface PerformerRef {
  id: string;
  name: string;
  gender: string;
  /** 本地演员 id：P10 接上库内映射后才有，用来从浮窗跳详情 */
  localId?: string;
}

export interface SceneUrl {
  url: string;
  /** 源站给的站点名（stash-box 的 `site.name`），没有就空串 */
  site: string;
}

export interface SceneItem {
  id: string;
  /** 源 host（`hostOf(endpoint)`）：源下拉与页头 chip 都按它分组 */
  host: string;
  /** 源显示名（用户在设置里起的名字或品牌名）：搜索第 7 段按它匹配，原版是 `item.boxName` */
  sourceName?: string;
  title: string;
  code: string;
  details: string;
  /** ISO 日期（`YYYY-MM-DD`），可能是空串（源上就没写） */
  releaseDate: string;
  productionDate: string;
  /** 秒 */
  duration: number;
  director: string;
  studio: string;
  /** 源站工作室 id：工作室视图按它分组（同名不同厂牌很常见，按名字分会拆错组） */
  studioId?: string;
  performers: PerformerRef[];
  tags: string[];
  images: string[];
  urls: SceneUrl[];
  /** 榜单名次：只有热门 / 累计热度视图注入，列表模式不显示 */
  rank?: number;
  /** 在库中（P8 接上库内匹配后填）：有值就画蓝标 */
  inLib?: { id?: string };
  /** 已忽略（P8）：只在「临时查看已忽略」时出现 */
  ignored?: boolean;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function performerOf(id: string, index: Record<string, { n?: string; g?: string }>): PerformerRef {
  const record = index[id] ?? {};
  return { id, name: text(record.n), gender: text(record.g).toUpperCase() };
}

/** 一个块内场景：performers 是 id、tags 是下标；下标越界就丢掉（坏块不该崩整页） */
export function hydrateScene(
  raw: SlimScene,
  perfIndex: Record<string, { n?: string; g?: string }>,
  tagDict: readonly string[],
  host: string,
): SceneItem | null {
  const id = text(raw.id);
  if (id === "") return null;

  const performerIds = Array.isArray(raw.performers) ? raw.performers : [];
  const performers: PerformerRef[] = [];
  for (const value of performerIds) {
    const pid = text(value);
    if (pid !== "") performers.push(performerOf(pid, perfIndex));
  }

  const tags: string[] = [];
  for (const value of Array.isArray(raw.tags) ? raw.tags : []) {
    if (typeof value === "number" && value >= 0 && value < tagDict.length) {
      const name = tagDict[value] ?? "";
      if (name !== "") tags.push(name);
    } else if (typeof value === "string" && value !== "") {
      tags.push(value);
    }
  }

  const studio = (raw.studio ?? {}) as { id?: unknown; name?: unknown };
  const images: string[] = [];
  for (const image of Array.isArray(raw.images) ? raw.images : []) {
    const url = text((image as { url?: unknown } | null)?.url);
    if (url !== "") images.push(url);
  }

  const urls: SceneUrl[] = [];
  for (const entry of Array.isArray(raw.urls) ? raw.urls : []) {
    const url = text((entry as { url?: unknown } | null)?.url);
    if (url === "") continue;
    urls.push({ url, site: text((entry as { sn?: unknown } | null)?.sn) });
  }

  const duration = Number(raw.duration);

  return {
    id,
    host,
    title: text(raw.title),
    code: text(raw.code),
    details: text(raw.details),
    releaseDate: text(raw.release_date).slice(0, 10),
    productionDate: text(raw.production_date).slice(0, 10),
    duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
    director: text(raw.director),
    studio: text(studio.name),
    ...(text(studio.id) === "" ? {} : { studioId: text(studio.id) }),
    performers,
    tags,
    images,
    urls,
  };
}

export function hydrateScenes(
  assembled: Assembled | null,
  host: string,
  sourceName?: string,
): SceneItem[] {
  if (!assembled) return [];
  const label = sourceName?.trim() ?? "";
  const out: SceneItem[] = [];
  for (const scene of assembled.scenes) {
    const item = hydrateScene(scene, assembled.perfIndex, assembled.tagDict, host);
    if (item === null) continue;
    // 镜像回来的条目同样带上源显示名：搜索第 7 段要按源名命中（原版 item.boxName）
    if (label !== "") item.sourceName = label;
    out.push(item);
  }
  return out;
}

/** 源站直接返回的场景（GraphQL/REST 已归一化）：结构与 SourceScene 对齐，不 import 上层 */
export interface SourceSceneLike {
  id: string;
  title?: string;
  code?: string;
  details?: string;
  release_date?: string;
  production_date?: string;
  duration?: number;
  director?: string;
  urls?: { url?: string; site?: { name?: string } | null }[];
  studio?: { id?: string; name?: string } | null;
  performers?: {
    as?: string;
    performer?: { id?: string; name?: string; gender?: string | null };
  }[];
  tags?: { name?: string }[];
  images?: { url?: string }[];
}

/** 源站场景 → UI 模型；榜单角标（rank）由调用方另外注入，源显示名由调用方按源配置传入 */
export function fromSourceScene(
  scene: SourceSceneLike,
  host: string,
  sourceName?: string,
): SceneItem {
  const performers: PerformerRef[] = [];
  for (const entry of scene.performers ?? []) {
    const performer = entry?.performer;
    const id = text(performer?.id);
    if (id === "") continue;
    performers.push({
      id,
      name: text(performer?.name),
      gender: text(performer?.gender).toUpperCase(),
    });
  }

  const urls: SceneUrl[] = [];
  for (const entry of scene.urls ?? []) {
    const url = text(entry?.url);
    if (url !== "") urls.push({ url, site: text(entry?.site?.name) });
  }

  return {
    id: text(scene.id),
    host,
    ...(sourceName === undefined || sourceName.trim() === ""
      ? {}
      : { sourceName: sourceName.trim() }),
    title: text(scene.title),
    code: text(scene.code),
    details: text(scene.details),
    releaseDate: text(scene.release_date).slice(0, 10),
    productionDate: text(scene.production_date).slice(0, 10),
    duration: Number.isFinite(Number(scene.duration))
      ? Math.max(0, Math.round(Number(scene.duration)))
      : 0,
    director: text(scene.director),
    studio: text(scene.studio?.name),
    ...(text(scene.studio?.id) === "" ? {} : { studioId: text(scene.studio?.id) }),
    performers,
    tags: (scene.tags ?? []).map((tag) => text(tag?.name)).filter((name) => name !== ""),
    images: (scene.images ?? []).map((image) => text(image?.url)).filter((url) => url !== ""),
    urls,
  };
}

/** 场景内演员数：水滴卡按它排「演员数 ↑/↓」，0 人恒沉底 */
export function performerCount(item: SceneItem): number {
  return item.performers.length;
}

/** 去重后的演员数（页头「N 位演员」的近似口径，P6 接上库内关联演员后替换） */
export function uniquePerformerCount(items: readonly SceneItem[]): number {
  const seen = new Set<string>();
  for (const item of items) {
    for (const performer of item.performers) {
      if (performer.id !== "") seen.add(performer.id);
    }
  }
  return seen.size;
}

/** 未来档期 = 预告（与 py 的 `preview` 块同一判据） */
export function isPreview(item: SceneItem, todayIso: string): boolean {
  return item.releaseDate !== "" && item.releaseDate > todayIso;
}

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
}

export interface SceneItem {
  id: string;
  /** 源 host（`hostOf(endpoint)`）：源下拉与页头 chip 都按它分组 */
  host: string;
  title: string;
  code: string;
  details: string;
  /** ISO 日期（`YYYY-MM-DD`），可能是空串（源上就没写） */
  releaseDate: string;
  studio: string;
  performers: PerformerRef[];
  tags: string[];
  images: string[];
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

  const studio = (raw.studio ?? {}) as { name?: unknown };
  const images: string[] = [];
  for (const image of Array.isArray(raw.images) ? raw.images : []) {
    const url = text((image as { url?: unknown } | null)?.url);
    if (url !== "") images.push(url);
  }

  return {
    id,
    host,
    title: text(raw.title),
    code: text(raw.code),
    details: text(raw.details),
    releaseDate: text(raw.release_date).slice(0, 10),
    studio: text(studio.name),
    performers,
    tags,
    images,
  };
}

export function hydrateScenes(assembled: Assembled | null, host: string): SceneItem[] {
  if (!assembled) return [];
  const out: SceneItem[] = [];
  for (const scene of assembled.scenes) {
    const item = hydrateScene(scene, assembled.perfIndex, assembled.tagDict, host);
    if (item !== null) out.push(item);
  }
  return out;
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

export function uniqueTags(items: readonly SceneItem[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    for (const tag of item.tags) {
      const key = tag.trim().toLowerCase();
      if (key === "" || seen.has(key)) continue;
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

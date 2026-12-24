/**
 * 入库默认字段（设备偏好）：`SSD:dp:import.v1`。
 *
 * 文档结构与原版一致：`{ scene: {…场景字段…}, performer: {…演员字段…} }`
 * （`stashDiscover.js:13205-13252` 的 `importDefaults` / `importStore` / `importWrite`）。
 * 这份文档还会整段同步到 meta-prefs 的 `data.import`，所以结构必须同形；
 * 3.0 开发版曾把场景字段平铺在顶层，读时自动折叠进 `scene`（一次性兼容）。
 *
 * 弹窗里的临时改动不回写默认；默认字段只在发现页设置里修改，或由服务端
 * meta-prefs 同步覆盖。入库预览每次打开都重新读取这里的当前默认值。
 */
import { readJson, writeJson } from "./prefs-local";

export const IMPORT_PREF_KEY = "SSD:dp:import.v1";

export type ImportTriState = "all" | "existing" | "none";

function isBag(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface SceneImportPrefs {
  code: boolean;
  title: boolean;
  date: boolean;
  details: boolean;
  director: boolean;
  urlsWeb: boolean;
  urlsSrc: boolean;
  performers: ImportTriState;
  tags: ImportTriState;
  studio: ImportTriState;
  cover: boolean;
}

export const DEFAULT_SCENE_IMPORT_PREFS: SceneImportPrefs = {
  code: true,
  title: true,
  date: true,
  details: true,
  director: true,
  urlsWeb: true,
  urlsSrc: true,
  performers: "all",
  tags: "all",
  studio: "all",
  cover: true,
};

function tri(value: unknown, fallback: ImportTriState): ImportTriState {
  return value === "all" || value === "existing" || value === "none" ? value : fallback;
}

export interface ImportDoc {
  scene: Record<string, unknown>;
  performer: Record<string, unknown>;
}

const SCENE_KEYS: readonly string[] = [
  "code",
  "title",
  "date",
  "details",
  "director",
  "cover",
  "urlsWeb",
  "urlsSrc",
  "performers",
  "tags",
  "studio",
];

/** 任意形态 → 原版文档形态；`scene` 缺失时把平铺的旧字段折进 `scene` */
export function normalizeImportDoc(raw: unknown): ImportDoc {
  if (!isBag(raw)) return { scene: {}, performer: {} };
  const performer = isBag(raw.performer) ? raw.performer : {};
  if (isBag(raw.scene)) return { scene: raw.scene, performer };
  const scene: Record<string, unknown> = {};
  for (const key of SCENE_KEYS) {
    if (key in raw) scene[key] = raw[key];
  }
  return { scene, performer };
}

export function readImportDoc(): ImportDoc {
  return normalizeImportDoc(readJson<unknown>(IMPORT_PREF_KEY, {}));
}

/** 写入监听：跨设备同步（`store/shared-prefs`）在这里挂，这个模块本身不认识网络。 */
let onWrite: ((doc: ImportDoc) => void) | null = null;

export function onImportPrefsWritten(fn: (doc: ImportDoc) => void): void {
  onWrite = fn;
}

/** 整份写回（同步来的服务器文档走这里）；`silent` = 回写镜像，不再往上传一遍 */
export function writeImportDoc(doc: ImportDoc, options: { silent?: boolean } = {}): boolean {
  const shape = normalizeImportDoc(doc);
  const ok = writeJson(IMPORT_PREF_KEY, shape);
  if (ok && options.silent !== true) onWrite?.(shape);
  return ok;
}

export function readSceneImportPrefs(): SceneImportPrefs {
  const raw = readImportDoc().scene;
  const bool = (value: unknown, fallback: boolean): boolean =>
    typeof value === "boolean" ? value : fallback;
  return {
    code: bool(raw.code, DEFAULT_SCENE_IMPORT_PREFS.code),
    title: bool(raw.title, DEFAULT_SCENE_IMPORT_PREFS.title),
    date: bool(raw.date, DEFAULT_SCENE_IMPORT_PREFS.date),
    details: bool(raw.details, DEFAULT_SCENE_IMPORT_PREFS.details),
    director: bool(raw.director, DEFAULT_SCENE_IMPORT_PREFS.director),
    urlsWeb: bool(raw.urlsWeb, DEFAULT_SCENE_IMPORT_PREFS.urlsWeb),
    urlsSrc: bool(raw.urlsSrc, DEFAULT_SCENE_IMPORT_PREFS.urlsSrc),
    performers: tri(raw.performers, DEFAULT_SCENE_IMPORT_PREFS.performers),
    tags: tri(raw.tags, DEFAULT_SCENE_IMPORT_PREFS.tags),
    studio: tri(raw.studio, DEFAULT_SCENE_IMPORT_PREFS.studio),
    cover: bool(raw.cover, DEFAULT_SCENE_IMPORT_PREFS.cover),
  };
}

/** 结构化字段对象 → 文档用的普通对象（只为了过索引签名） */
function plain(value: object): Record<string, unknown> {
  return value as unknown as Record<string, unknown>;
}

/** 写场景默认值：重建整份文档，顺带把旧的平铺形态收敛成 `{scene, performer}` */
export function writeSceneImportPrefs(patch: Partial<SceneImportPrefs>): boolean {
  return writeImportDoc({
    scene: { ...plain(readSceneImportPrefs()), ...plain(patch) },
    performer: plain(readPerformerImportPrefs()),
  });
}

/** 演员入库默认字段：哪一档默认勾上（原版 15 项默认全开） */
export interface PerformerImportPrefs {
  gender: boolean;
  birthdate: boolean;
  death_date: boolean;
  country: boolean;
  ethnicity: boolean;
  hair_color: boolean;
  eye_color: boolean;
  height_cm: boolean;
  measurements: boolean;
  career_length: boolean;
  tattoos: boolean;
  piercings: boolean;
  aliases: boolean;
  urls: boolean;
  image: boolean;
}

export const PERFORMER_IMPORT_KEYS: readonly (keyof PerformerImportPrefs)[] = [
  "gender",
  "birthdate",
  "death_date",
  "country",
  "ethnicity",
  "hair_color",
  "eye_color",
  "height_cm",
  "measurements",
  "career_length",
  "tattoos",
  "piercings",
  "aliases",
  "urls",
  "image",
];

export const DEFAULT_PERFORMER_IMPORT_PREFS: PerformerImportPrefs = {
  gender: true,
  birthdate: true,
  death_date: true,
  country: true,
  ethnicity: true,
  hair_color: true,
  eye_color: true,
  height_cm: true,
  measurements: true,
  career_length: true,
  tattoos: true,
  piercings: true,
  aliases: true,
  urls: true,
  image: true,
};

export function readPerformerImportPrefs(): PerformerImportPrefs {
  const row = readImportDoc().performer;
  const out = { ...DEFAULT_PERFORMER_IMPORT_PREFS };
  for (const key of PERFORMER_IMPORT_KEYS) {
    const value = row[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

export function writePerformerImportPrefs(patch: Partial<PerformerImportPrefs>): boolean {
  return writeImportDoc({
    scene: plain(readSceneImportPrefs()),
    performer: { ...plain(readPerformerImportPrefs()), ...plain(patch) },
  });
}

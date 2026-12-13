/**
 * 入库默认字段（设备偏好）：`SSD:dp:import.v1`。
 *
 * 场景字段平铺在顶层；演员字段放在 `performer` 子对象（与旧实现同一份 JSON）。
 * 弹窗里的临时改动不回写默认（用户勾了又取消不应该改明天的默认）；
 * 写入口在弹窗里逐项切换时调用。
 */
import { readJson, writeJson } from "./prefs-local";

export const IMPORT_PREF_KEY = "SSD:dp:import.v1";

export type ImportTriState = "all" | "existing" | "none";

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

function readRaw(): Record<string, unknown> {
  const raw = readJson<unknown>(IMPORT_PREF_KEY, {});
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
}

export function readSceneImportPrefs(): SceneImportPrefs {
  const raw = readRaw();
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

/** 写场景默认值：先带上整份原始 JSON，别把 `performer` 子对象冲掉 */
export function writeSceneImportPrefs(patch: Partial<SceneImportPrefs>): boolean {
  return writeJson(IMPORT_PREF_KEY, {
    ...readRaw(),
    ...readSceneImportPrefs(),
    ...patch,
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
  const raw = readRaw();
  const bag = raw.performer;
  const row =
    typeof bag === "object" && bag !== null && !Array.isArray(bag)
      ? (bag as Record<string, unknown>)
      : {};
  const out = { ...DEFAULT_PERFORMER_IMPORT_PREFS };
  for (const key of PERFORMER_IMPORT_KEYS) {
    const value = row[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

export function writePerformerImportPrefs(patch: Partial<PerformerImportPrefs>): boolean {
  return writeJson(IMPORT_PREF_KEY, {
    ...readRaw(),
    ...readSceneImportPrefs(),
    performer: { ...readPerformerImportPrefs(), ...patch },
  });
}

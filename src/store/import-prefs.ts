/**
 * 入库默认字段（设备偏好）：`SSD:dp:import.v1`。
 *
 * 只存「场景入库」这一份默认值；弹窗里的临时改动不回写默认（用户勾了又取消不
 * 应该改明天的默认）。写入口在弹窗里逐项切换时调用。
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

export function readSceneImportPrefs(): SceneImportPrefs {
  const raw = readJson<unknown>(IMPORT_PREF_KEY, null);
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_SCENE_IMPORT_PREFS };
  const row = raw as Record<string, unknown>;
  const bool = (value: unknown, fallback: boolean): boolean =>
    typeof value === "boolean" ? value : fallback;
  return {
    code: bool(row.code, DEFAULT_SCENE_IMPORT_PREFS.code),
    title: bool(row.title, DEFAULT_SCENE_IMPORT_PREFS.title),
    date: bool(row.date, DEFAULT_SCENE_IMPORT_PREFS.date),
    details: bool(row.details, DEFAULT_SCENE_IMPORT_PREFS.details),
    director: bool(row.director, DEFAULT_SCENE_IMPORT_PREFS.director),
    urlsWeb: bool(row.urlsWeb, DEFAULT_SCENE_IMPORT_PREFS.urlsWeb),
    urlsSrc: bool(row.urlsSrc, DEFAULT_SCENE_IMPORT_PREFS.urlsSrc),
    performers: tri(row.performers, DEFAULT_SCENE_IMPORT_PREFS.performers),
    tags: tri(row.tags, DEFAULT_SCENE_IMPORT_PREFS.tags),
    studio: tri(row.studio, DEFAULT_SCENE_IMPORT_PREFS.studio),
    cover: bool(row.cover, DEFAULT_SCENE_IMPORT_PREFS.cover),
  };
}

export function writeSceneImportPrefs(patch: Partial<SceneImportPrefs>): boolean {
  return writeJson(IMPORT_PREF_KEY, { ...readSceneImportPrefs(), ...patch });
}

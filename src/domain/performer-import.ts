/**
 * 演员入库：源站字段 → Stash 写入值（纯逻辑）。
 *
 * 与场景入库分开：演员字段是「一档一档可勾选」的标量 + 别名/链接/头像，
 * 判定（关联 / 新建）在 import-actor-policy，这里只负责值映射与写入体拼装。
 * 源站枚举（MIDDLE_EASTERN）与 Stash 的自由文本（Middle Eastern）口径见原版
 * JavStashLinker：写库用显示串，身高/三围/从业期拼成 Stash 认识的形状。
 */
import { tc } from "../core/i18n";

export type PerformerFieldKey =
  | "gender"
  | "birthdate"
  | "death_date"
  | "country"
  | "ethnicity"
  | "hair_color"
  | "eye_color"
  | "height_cm"
  | "measurements"
  | "career_length"
  | "tattoos"
  | "piercings"
  | "aliases"
  | "urls";

export type PerformerFieldValue = string | number | string[];

export type PerformerFieldValues = Partial<Record<PerformerFieldKey, PerformerFieldValue>>;

export interface BodyModLike {
  location?: string;
  description?: string;
}

/** 源站演员详情（stash-box findPerformer）：字段缺失都当空 */
export interface PerformerDetailLike {
  id?: string;
  name?: string;
  aliases?: string[];
  gender?: string | null;
  birth_date?: string | null;
  death_date?: string | null;
  country?: string | null;
  ethnicity?: string | null;
  hair_color?: string | null;
  eye_color?: string | null;
  height?: number | string | null;
  band_size?: number | string | null;
  cup_size?: string | null;
  waist_size?: number | string | null;
  hip_size?: number | string | null;
  career_start_year?: number | string | null;
  career_end_year?: number | string | null;
  tattoos?: BodyModLike[];
  piercings?: BodyModLike[];
  urls?: ({ url?: string } | string)[];
  images?: { url?: string }[];
}

const GENDER_TEXT: Record<string, [string, string]> = {
  FEMALE: ["女", "Female"],
  MALE: ["男", "Male"],
  TRANSGENDER_MALE: ["跨性别男", "Trans male"],
  TRANSGENDER_FEMALE: ["跨性别女", "Trans female"],
  INTERSEX: ["间性", "Intersex"],
  NON_BINARY: ["非二元", "Non-binary"],
};

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

function empty(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/** 源站枚举 → Stash 显示串：MIDDLE_EASTERN → Middle Eastern */
export function enumDisplay(value: string): string {
  return value
    .toLowerCase()
    .replace(
      /(^|_)([a-z])/g,
      (_, prefix: string, letter: string) => (prefix === "" ? "" : " ") + letter.toUpperCase(),
    );
}

/** 演员性别枚举 → 本地化文字（空串保持空） */
export function genderDisplay(gender: string): string {
  const pair = GENDER_TEXT[gender.toUpperCase()];
  if (pair === undefined) return gender;
  return tc(pair[0], pair[1]);
}

/** 源站别名常是一整串逗号拼接（"An Mitsumi, 蜜美杏"），按分隔符拆开去重 */
export function splitAliases(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of list) {
    for (const part of String(entry ?? "").split(/[,、;/]/)) {
      const name = part.trim();
      if (name !== "") out.push(name);
    }
  }
  return dedupeStrings(out);
}

export function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const name = String(value ?? "").trim();
    if (name === "") continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** 身体改造 [{location, description}] → Stash 自由文本 */
export function bodyModsText(mods: readonly BodyModLike[]): string {
  return mods
    .map(
      (mod) =>
        text(mod.location) + (text(mod.description) === "" ? "" : ": " + text(mod.description)),
    )
    .filter((line) => line !== "")
    .join("; ");
}

function numOrUndef(value: unknown): number | undefined {
  if (empty(value)) return undefined;
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function measurementsOf(p: PerformerDetailLike): string {
  const parts: string[] = [];
  const bust = text(p.band_size) + text(p.cup_size);
  if (bust !== "") parts.push(bust);
  if (!empty(p.waist_size)) parts.push(text(p.waist_size));
  if (!empty(p.hip_size)) parts.push(text(p.hip_size));
  return parts.join("-");
}

function careerOf(p: PerformerDetailLike): string {
  const start = empty(p.career_start_year) ? "" : text(p.career_start_year);
  const end = empty(p.career_end_year) ? "" : text(p.career_end_year);
  if (start !== "" && end !== "") return start + " - " + end;
  return start !== "" ? start : end;
}

function urlList(p: PerformerDetailLike): string[] {
  const out: string[] = [];
  for (const entry of p.urls ?? []) {
    const url = typeof entry === "string" ? entry : text(entry?.url);
    if (url !== "") out.push(url);
  }
  return dedupeStrings(out);
}

/** 源演员详情 → 可写入的一组值（不管勾选，先算全；渲染与提交共用） */
export function performerFieldValues(p: PerformerDetailLike): PerformerFieldValues {
  const values: PerformerFieldValues = {
    gender: text(p.gender),
    birthdate: text(p.birth_date),
    death_date: text(p.death_date),
    country: text(p.country),
    ethnicity: empty(p.ethnicity) ? "" : enumDisplay(text(p.ethnicity)),
    hair_color: empty(p.hair_color) ? "" : enumDisplay(text(p.hair_color)),
    eye_color: empty(p.eye_color) ? "" : enumDisplay(text(p.eye_color)),
    measurements: measurementsOf(p),
    career_length: careerOf(p),
    tattoos: bodyModsText(p.tattoos ?? []),
    piercings: bodyModsText(p.piercings ?? []),
    aliases: splitAliases(p.aliases ?? []),
    urls: urlList(p),
  };
  const height = numOrUndef(p.height);
  if (height !== undefined) values.height_cm = height;
  return values;
}

export function performerHasValue(value: PerformerFieldValue | undefined): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return !empty(value);
}

/** 值列展示：性别本地化、身高带 cm、链接只留域名 */
export function performerFieldText(key: PerformerFieldKey, value: PerformerFieldValue): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "";
    return key === "urls" ? value.map(urlHost).join(" · ") : value.join(" · ");
  }
  if (key === "gender") return genderDisplay(String(value));
  if (key === "height_cm") return value + " cm";
  return String(value);
}

export function urlHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

/** 入库预览「头像」值：源站域名 + 当前选用第几张 / 总张数（6 / 12） */
export function performerImageFieldText(url: string, index: number, count: number): string {
  const host = urlHost(url);
  if (count <= 0 || index < 0 || index >= count) return host;
  return `${host} · ${index + 1} / ${count}`;
}

/** 头像是否已是本地自定义图（Stash 默认图带 default=true） */
export function hasCustomImage(imagePath: string): boolean {
  return imagePath !== "" && !imagePath.includes("default=true");
}

export interface PerformerCreateOptions {
  endpoint: string;
  stashId: string;
  name: string;
  image: string;
}

const SCALAR_KEYS: PerformerFieldKey[] = [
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
];

export function buildPerformerCreateInput(
  values: PerformerFieldValues,
  picked: Partial<Record<PerformerFieldKey | "image", boolean>>,
  options: PerformerCreateOptions,
): Record<string, unknown> {
  const input: Record<string, unknown> = {
    name: options.name.trim() || tc("未知演员", "Unknown"),
    stash_ids: [{ endpoint: options.endpoint, stash_id: options.stashId }],
  };
  for (const key of SCALAR_KEYS) {
    const value = values[key];
    if (picked[key] !== true || value === undefined || empty(value)) continue;
    input[key] = value;
  }
  const aliases = values.aliases;
  if (picked.aliases === true && Array.isArray(aliases) && aliases.length > 0) {
    input.alias_list = aliases;
  }
  const urls = values.urls;
  if (picked.urls === true && Array.isArray(urls) && urls.length > 0) input.urls = urls;
  if (picked.image === true && options.image !== "") input.image = options.image;
  return input;
}

/** 本地档案：只用来判断「哪些字段还是空的」与合并别名/链接 */
export interface LocalPerformerLike {
  gender?: string;
  birthdate?: string;
  death_date?: string;
  country?: string;
  ethnicity?: string;
  hair_color?: string;
  eye_color?: string;
  height_cm?: number | null;
  measurements?: string;
  career_length?: string;
  tattoos?: string;
  piercings?: string;
  aliases?: string[];
  urls?: string[];
  image_path?: string;
}

/**
 * 关联到已有档案：只补空字段（本地已有值不覆盖），别名/链接取并集。
 * `stash_ids` 由调用方合并后传入（performerUpdate 是整体替换）。
 */
export function buildPerformerUpdateInput(
  local: LocalPerformerLike,
  values: PerformerFieldValues,
  picked: Partial<Record<PerformerFieldKey | "image", boolean>>,
  options: { image: string },
): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  const need = (localValue: unknown, next: unknown): boolean =>
    !empty(next) && empty(localValue) && next !== localValue;

  for (const key of SCALAR_KEYS) {
    const next = values[key];
    if (picked[key] !== true || next === undefined || empty(next)) continue;
    const current = local[key as keyof LocalPerformerLike];
    if (need(current, next)) input[key] = next;
  }
  const aliases = values.aliases;
  if (picked.aliases === true && Array.isArray(aliases) && aliases.length > 0) {
    input.alias_list = dedupeStrings([...(local.aliases ?? []), ...aliases]);
  }
  const urls = values.urls;
  if (picked.urls === true && Array.isArray(urls) && urls.length > 0) {
    input.urls = dedupeStrings([...(local.urls ?? []), ...urls]);
  }
  if (picked.image === true && options.image !== "" && !hasCustomImage(local.image_path ?? "")) {
    input.image = options.image;
  }
  return input;
}

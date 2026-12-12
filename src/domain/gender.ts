/**
 * 性别偏好（纯函数）。
 *
 * 三处口径分开：
 *   · 场景层：至少一位演员符合偏好才收（全无演员的条目不拦）；
 *   · 热门演员榜：性别未知的**剔除**（未知档没法判断，放进去等于无视偏好）；
 *   · TPDB：源本身不返性别，`allowUnknown` 放行，避免整个源被清空。
 * 默认「女 + 跨女」，与旧实现 v2.9.0 之前热门演员榜里硬编码的两个值一致。
 */
export const GENDER_VALUES = [
  "FEMALE",
  "MALE",
  "TRANSGENDER_FEMALE",
  "TRANSGENDER_MALE",
  "NON_BINARY",
] as const;

export type Gender = (typeof GENDER_VALUES)[number];

export const DEFAULT_GENDERS: readonly string[] = ["FEMALE", "TRANSGENDER_FEMALE"];

export function isGender(value: string): value is Gender {
  return (GENDER_VALUES as readonly string[]).includes(value);
}

/** 缺省 / 空数组 / 全是脏值 → 回默认（一次坏写入不能把功能永久关死） */
export function normalizeGenders(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_GENDERS];
  const kept: string[] = [];
  for (const entry of value) {
    const gender = String(entry ?? "")
      .trim()
      .toUpperCase();
    if (isGender(gender) && !kept.includes(gender)) kept.push(gender);
  }
  return kept.length > 0 ? kept : [...DEFAULT_GENDERS];
}

export interface GenderLike {
  gender: string;
}

/**
 * 场景层：至少一位演员符合偏好。
 * 没有演员的条目放行（源没给数据，不能因此把整条藏掉）；未知性别不算符合。
 */
export function scenePassesGender(
  performers: readonly GenderLike[],
  allowed: readonly string[],
  allowUnknown = false,
): boolean {
  if (allowed.length === 0) return true;
  if (performers.length === 0) return true;
  const wanted = new Set(allowed.map((gender) => gender.toUpperCase()));
  for (const performer of performers) {
    const gender = String(performer.gender ?? "").toUpperCase();
    if (gender === "" && allowUnknown) return true;
    if (wanted.has(gender)) return true;
  }
  return false;
}

/** 热门演员榜：未知性别在**剔除**之列（除非源不支持性别，走 allowUnknown） */
export function performerPassesGender(
  gender: string | null | undefined,
  allowed: readonly string[],
  allowUnknown = false,
): boolean {
  if (allowed.length === 0) return true;
  const value = String(gender ?? "").toUpperCase();
  if (value === "") return allowUnknown;
  return allowed.map((entry) => entry.toUpperCase()).includes(value);
}

/**
 * 设备偏好：只看本机的设置（角标位置、排序、每页、视图模式、上限…）。
 *
 * 键名一律 `SSD:*`，与旧实现完全一致 —— 换装新实现不需要迁移。
 * 具体键在后续期逐个落地；这里只提供读写机制与 schema 兜底：
 * 读不出来（没写过 / JSON 坏了 / 隐私模式禁了 localStorage）就返回默认值。
 */

export const PREF_PREFIX = "SSD:";

export const PREF_KEYS = {
  /** enableDiscoverPage 的本地缓存：首帧同步判断用，异步设置回来后校正 */
  discoverOn: "SSD:discoverOn",
} as const;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRaw(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeRaw(key: string, value: string): boolean {
  try {
    storage()?.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeKey(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {
    // 隐私模式：删不掉就算了，读的时候本来就有默认值兜底
  }
}

export function readJson<T>(key: string, fallback: T): T {
  const raw = readRaw(key);
  if (raw === null || raw === "") return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): boolean {
  try {
    return writeRaw(key, JSON.stringify(value));
  } catch {
    return false;
  }
}

/** 旧实现的布尔偏好：`"0"` 为假，其余（含没写过）按默认值 */
export function readBool(key: string, fallback: boolean): boolean {
  const raw = readRaw(key);
  if (raw === null) return fallback;
  return raw !== "0";
}

export function writeBool(key: string, value: boolean): boolean {
  return writeRaw(key, value ? "1" : "0");
}

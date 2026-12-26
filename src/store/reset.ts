/**
 * 初始化插件：清掉本机所有插件痕迹。
 *
 * 清 `SSD:` 前缀的键（localStorage + sessionStorage）、V2 遗留的三个无前缀旧键
 * 与两个浏览器库；Stash 的设置与插件文件不碰。调用方清完后会重载页面。
 */
import { deleteDb } from "./idb";
import { DB_NAME as MIRROR_DB } from "./mirror";
import { VIEW_CACHE_DB } from "./view-cache";

export const PLUGIN_PREFIX = "SSD:";
/** V2 遗留在 localStorage 的三个无前缀旧键，初始化时一并清掉 */
export const LEGACY_LOCAL_KEYS = ["ssd.tpdb.intIds", "ssd.box.epAlt", "ssdDisplayMode"] as const;
/** 页面缓存库：保存发现页源站数据集缓存 */
export const PLUGIN_DBS = [MIRROR_DB, VIEW_CACHE_DB] as const;

function storages(): Storage[] {
  if (typeof window === "undefined") return [];
  const out: Storage[] = [];
  for (const candidate of [window.localStorage, window.sessionStorage]) {
    if (candidate) out.push(candidate);
  }
  return out;
}

/** 删掉所有 `SSD:` 开头的键；返回删除条数 */
export function clearPrefixedStorage(prefix = PLUGIN_PREFIX): number {
  let removed = 0;
  for (const storage of storages()) {
    try {
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key !== null && key.startsWith(prefix)) keys.push(key);
      }
      for (const key of keys) {
        storage.removeItem(key);
        removed += 1;
      }
    } catch {
      // 隐私模式：删不掉的键读的时候本来就有默认值兜底
    }
  }
  return removed;
}

/** 删除 V2 遗留的无前缀旧键（只动 localStorage）；返回删除条数 */
export function clearLegacyStorage(): number {
  if (typeof window === "undefined") return 0;
  let removed = 0;
  try {
    const storage = window.localStorage;
    for (const key of LEGACY_LOCAL_KEYS) {
      if (storage.getItem(key) === null) continue;
      storage.removeItem(key);
      removed += 1;
    }
  } catch {
    // 隐私模式：读不到就当作没有
  }
  return removed;
}

export async function clearPluginLocal(): Promise<void> {
  clearPrefixedStorage();
  clearLegacyStorage();
  await Promise.all(PLUGIN_DBS.map((name) => deleteDb(name)));
}

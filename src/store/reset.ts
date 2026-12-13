/**
 * 初始化插件：清掉本机所有插件痕迹。
 *
 * 只清 `SSD:` 前缀的键（localStorage + sessionStorage）与两个浏览器库；
 * Stash 的设置与插件文件不碰。调用方清完后会重载页面。
 */
import { deleteDb } from "./idb";
import { DB_NAME as MIRROR_DB } from "./mirror";

export const PLUGIN_PREFIX = "SSD:";
/** 旧版页面缓存 / owned 快照库：已不再写入，初始化时仍要清掉残留 */
const LEGACY_CACHE_DB = "ssdDiscoverCache";
export const PLUGIN_DBS = [MIRROR_DB, LEGACY_CACHE_DB] as const;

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

export async function clearPluginLocal(): Promise<void> {
  clearPrefixedStorage();
  await Promise.all(PLUGIN_DBS.map((name) => deleteDb(name)));
}

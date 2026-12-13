/**
 * IndexedDB 薄封装：镜像（`ssdDiscoverSync`）与页面缓存（`ssdDiscoverCache`）共用。
 *
 * 全仓只有这一处碰 indexedDB；测试用 `memoryDb()` 换掉，逻辑不必改。
 * 隐私模式下 open 会失败 —— 一律返回 null，调用方降级（镜像退回 localStorage 兜底）。
 */

export interface DbRecord {
  key: string;
  [field: string]: unknown;
}

export interface Db {
  get(store: string, key: string): Promise<DbRecord | null>;
  put(store: string, record: DbRecord): Promise<boolean>;
  delete(store: string, key: string): Promise<void>;
  getAll(store: string): Promise<DbRecord[]>;
  byIndex(store: string, index: string, value: string): Promise<DbRecord[]>;
  clear(store: string): Promise<void>;
}

export interface StoreSpec {
  name: string;
  indexes?: { name: string; keyPath: string }[];
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("idb request failed"));
  });
}

export async function openDb(
  name: string,
  version: number,
  stores: readonly StoreSpec[],
): Promise<Db | null> {
  if (typeof indexedDB === "undefined" || !indexedDB) return null;

  let db: IDBDatabase;
  try {
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = () => {
        const instance = req.result;
        for (const spec of stores) {
          const objectStore = instance.objectStoreNames.contains(spec.name)
            ? null
            : instance.createObjectStore(spec.name, { keyPath: "key" });
          for (const index of spec.indexes ?? []) {
            if (objectStore && !objectStore.indexNames.contains(index.name)) {
              objectStore.createIndex(index.name, index.keyPath, { unique: false });
            }
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("idb open failed"));
      req.onblocked = () => reject(new Error("idb blocked"));
    });
  } catch {
    return null;
  }

  const run = async <T>(
    store: string,
    mode: IDBTransactionMode,
    action: (objectStore: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(store, mode);
      } catch (error) {
        reject(error);
        return;
      }
      const req = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? new Error("idb tx error"));
      tx.onabort = () => reject(tx.error ?? new Error("idb tx abort"));
    });

  return {
    async get(store, key) {
      try {
        const value = await run<DbRecord | undefined>(store, "readonly", (os) => os.get(key));
        return value ?? null;
      } catch {
        return null;
      }
    },
    async put(store, record) {
      try {
        await run(store, "readwrite", (os) => os.put(record));
        return true;
      } catch {
        return false;
      }
    },
    async delete(store, key) {
      try {
        await run(store, "readwrite", (os) => os.delete(key));
      } catch {
        // 删不掉不影响读：meta 会重写
      }
    },
    async getAll(store) {
      try {
        const rows = await run<DbRecord[]>(store, "readonly", (os) => os.getAll());
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    async byIndex(store, index, value) {
      try {
        const rows = await run<DbRecord[]>(store, "readonly", (os) =>
          os.index(index).getAll(value),
        );
        return Array.isArray(rows) ? rows : [];
      } catch {
        return [];
      }
    },
    async clear(store) {
      try {
        await run(store, "readwrite", (os) => os.clear());
      } catch {
        // 同上
      }
    },
  };
}

/** 只查库是否存在（不打开、不创建）；浏览器不支持 databases() 时按存在处理 */
export async function dbExists(name: string): Promise<boolean> {
  if (typeof indexedDB === "undefined" || !indexedDB) return false;
  const factory = indexedDB as IDBFactory & {
    databases?: () => Promise<{ name?: string }[]>;
  };
  if (typeof factory.databases !== "function") return true;
  try {
    const list = await factory.databases();
    return list.some((db) => db.name === name);
  } catch {
    return true;
  }
}

/** 删除整库（初始化插件用）；连接仍开着时浏览器会等到页面关闭，调用方随后会重载 */
export async function deleteDb(name: string): Promise<boolean> {
  if (typeof indexedDB === "undefined" || !indexedDB) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/** 测试用内存实现：语义与真 IDB 一致（按 key 覆盖、按 index 过滤） */
export function memoryDb(): Db {
  const stores = new Map<string, Map<string, DbRecord>>();
  const bucket = (store: string): Map<string, DbRecord> => {
    const found = stores.get(store);
    if (found) return found;
    const created = new Map<string, DbRecord>();
    stores.set(store, created);
    return created;
  };
  return {
    async get(store, key) {
      return bucket(store).get(key) ?? null;
    },
    async put(store, record) {
      bucket(store).set(String(record.key), { ...record });
      return true;
    },
    async delete(store, key) {
      bucket(store).delete(key);
    },
    async getAll(store) {
      return [...bucket(store).values()];
    },
    async byIndex(store, index, value) {
      return [...bucket(store).values()].filter((row) => String(row[index]) === String(value));
    },
    async clear(store) {
      bucket(store).clear();
    },
  };
}

export { request as idbRequest };

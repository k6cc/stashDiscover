/**
 * 发现页 / 发现 tab 共用的「已订阅」索引：补档列表里的场景 id 集合。
 * 只在浏览器内存里缓存；订阅 / 退订 / 补档变化后刷新并通知已挂载的视图原地同步徽章。
 */
import { fetchBackfillList } from "../api/backfill";
import type { SceneItem } from "../domain/scene";

let keys = new Set<string>();
let loadedAt = 0;
let inflight: Promise<boolean> | null = null;
let generation = 0;
const listeners = new Set<() => void>();

export function subscribedKeyOf(item: SceneItem): string {
  return `src:${item.host}:${item.id}`;
}

export function isSubscribedItem(item: SceneItem): boolean {
  if (item.id !== "" && keys.has(subscribedKeyOf(item))) return true;
  const localId = item.inLib?.id;
  return localId !== undefined && localId !== "" && keys.has(localId);
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // 单个视图同步失败不影响其它视图
    }
  }
}

function replaceKeys(next: Set<string>): boolean {
  let same = next.size === keys.size;
  if (same) {
    for (const key of next) {
      if (!keys.has(key)) {
        same = false;
        break;
      }
    }
  }
  if (same) return false;
  keys = next;
  notify();
  return true;
}

/** 订阅成功：把源站键和（若有）本地场景 id 记入内存索引 */
export function markSubscribedItem(item: SceneItem): void {
  const next = new Set(keys);
  if (item.id !== "") next.add(subscribedKeyOf(item));
  const localId = item.inLib?.id;
  if (localId !== undefined && localId !== "") next.add(localId);
  replaceKeys(next);
}

export function markSubscribedId(id: string): void {
  if (id === "" || keys.has(id)) return;
  const next = new Set(keys);
  next.add(id);
  replaceKeys(next);
}

export function clearSubscribedKeys(): void {
  loadedAt = 0;
  replaceKeys(new Set());
}

export function onSubscribedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 从服务端补档列表刷新订阅 id 集合；10 秒内不重复请求，force 可跳过节流 */
export function refreshSubscribedKeys(force = false): Promise<boolean> {
  if (!force && loadedAt > 0 && Date.now() - loadedAt < 10_000) return Promise.resolve(false);
  if (inflight !== null) return inflight;
  const mine = ++generation;
  const run = fetchBackfillList()
    .then((list) => {
      if (mine !== generation) return false;
      loadedAt = Date.now();
      const next = new Set<string>();
      for (const scene of list.scenes ?? []) {
        const id = String(scene.id ?? "");
        if (id !== "") next.add(id);
      }
      return replaceKeys(next);
    })
    .catch(() => false);
  inflight = run;
  void run.then(() => {
    if (inflight === run) inflight = null;
  });
  return run;
}

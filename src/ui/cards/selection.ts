/**
 * 多选状态：翻页时选中集累积，场景键用 `host:id`，演员键加 `perf|` 前缀。
 *
 * 只存键与模式，不碰 DOM：卡片按 `has()` 画勾，外壳按 `size()` 写「已选 N 项」。
 * 退出多选清空选中集（旧实现同款）；切视图 / 切 tab 由外壳调用 `setOn(false)` 清空，翻页只重画。
 */
import type { SceneItem } from "../../domain/scene";

export function sceneKey(item: Pick<SceneItem, "host" | "id">): string {
  return `${item.host}:${item.id}`;
}

/** 演员卡的选中键：与场景键同一份选中集，用前缀区分类型 */
export function performerKey(host: string, id: string): string {
  return `perf|${host}:${id}`;
}

export interface SelectionStore {
  isOn(): boolean;
  size(): number;
  has(key: string): boolean;
  toggle(key: string): void;
  setOn(on: boolean): void;
  clear(): void;
  selectAll(keys: readonly string[]): void;
  /** 取消一批键（本页全选的反向操作；其余已选保留） */
  unselectAll(keys: readonly string[]): void;
  keys(): string[];
  subscribe(listener: () => void): () => void;
}

export function createSelection(): SelectionStore {
  let on = false;
  const selected = new Set<string>();
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const listener of listeners) listener();
  }

  return {
    isOn: () => on,
    size: () => selected.size,
    has: (key) => selected.has(key),
    toggle(key) {
      if (!on) on = true;
      if (selected.has(key)) selected.delete(key);
      else selected.add(key);
      notify();
    },
    setOn(next) {
      if (on === next) return;
      on = next;
      if (!on) selected.clear();
      notify();
    },
    clear() {
      if (selected.size === 0) return;
      selected.clear();
      notify();
    },
    selectAll(keys) {
      if (keys.length === 0) return;
      on = true;
      for (const key of keys) selected.add(key);
      notify();
    },
    unselectAll(keys) {
      let changed = false;
      for (const key of keys) {
        if (selected.delete(key)) changed = true;
      }
      if (changed) notify();
    },
    keys: () => [...selected],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

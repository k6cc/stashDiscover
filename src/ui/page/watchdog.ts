/**
 * 看门狗：某条数据「既不成功也不失败」时，到点强制收尾。
 *
 * 旧实现踩过的坑：数据集永不 resolve，页头就永远停在「加载中 n/N」，连失败文案
 * 都写不出来。这里只负责计时与回调，改状态由调用方在 `onFire` 里做；键按数据集
 * 区分，重复 arm 同一个键等于重新计时（新一轮开始）。
 */

export interface WatchdogDeps {
  setTimer?: (fire: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

export interface Watchdog {
  arm(key: string, ms: number, onFire: (waitedMs: number) => void): void;
  /** 只拆这一条（已落地 / 已失败） */
  disarm(key: string): void;
  armed(key: string): boolean;
  disarmAll(): void;
}

export function createWatchdog(deps: WatchdogDeps = {}): Watchdog {
  const setTimer =
    deps.setTimer ?? ((fire: () => void, ms: number) => globalThis.setTimeout(fire, ms));
  const clearTimer = deps.clearTimer ?? ((id: number) => globalThis.clearTimeout(id));
  const timers = new Map<string, number>();

  function disarm(key: string): void {
    const id = timers.get(key);
    if (id !== undefined) {
      clearTimer(id);
      timers.delete(key);
    }
  }

  return {
    arm(key, ms, onFire) {
      disarm(key);
      const id = setTimer(() => {
        timers.delete(key);
        onFire(ms);
      }, ms);
      timers.set(key, id);
    },
    disarm,
    armed: (key) => timers.has(key),
    disarmAll() {
      for (const key of [...timers.keys()]) disarm(key);
    },
  };
}

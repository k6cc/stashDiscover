/**
 * 返回原位（纯逻辑）：从发现页浮窗跳去演员详情后，浏览器返回要能回到
 * 原视图、原页码、原滚动位置。
 *
 * 旧实现的坑：返回时 React 重新挂载本页，整页重建会把 `scrollTop` 钳到 0。
 * 所以「离开前」要把这些状态存进 sessionStorage，「挂载后」按同一个 path 取回并恢复；
 * path 对不上（用户不是返回，而是从别处点进来）就整条作废，别拿旧状态乱套。
 */

export interface ReturnState {
  /** 离开时的 `location.pathname + location.search` */
  path: string;
  view: string;
  page: number;
  search: string;
  scrollTop: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const RETURN_KEY = "SSD:dp:return";
/** 超过这个时间就不认：别让三天前的快照把页面拽回去 */
export const RETURN_TTL_MS = 30 * 60 * 1000;

interface StoredReturn extends ReturnState {
  at: number;
}

function sanitize(raw: unknown): ReturnState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.path !== "string" || value.path === "") return null;
  if (typeof value.view !== "string" || value.view === "") return null;
  const page = Number(value.page);
  const scrollTop = Number(value.scrollTop);
  return {
    path: value.path,
    view: value.view,
    page: Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1,
    search: typeof value.search === "string" ? value.search : "",
    scrollTop: Number.isFinite(scrollTop) && scrollTop >= 0 ? Math.trunc(scrollTop) : 0,
  };
}

export function saveReturn(
  storage: StorageLike | null,
  state: ReturnState,
  now = Date.now(),
): void {
  if (storage === null) return;
  try {
    const stored: StoredReturn = { ...state, at: now };
    storage.setItem(RETURN_KEY, JSON.stringify(stored));
  } catch {
    // 隐私模式 / 配额满：返回原位失败不影响主流程
  }
}

/** 取回并删除；path 不同或超过 TTL 都返回 null（旧记录一并删掉） */
export function takeReturn(
  storage: StorageLike | null,
  path: string,
  now = Date.now(),
): ReturnState | null {
  if (storage === null) return null;
  let text: string | null = null;
  try {
    text = storage.getItem(RETURN_KEY);
  } catch {
    return null;
  }
  if (text === null) return null;

  try {
    storage.removeItem(RETURN_KEY);
  } catch {
    // 删不掉也要继续判
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const raw = parsed as Partial<StoredReturn> | null;
  const at = typeof raw?.at === "number" ? raw.at : 0;
  if (at <= 0 || now - at > RETURN_TTL_MS) return null;
  const state = sanitize(parsed);
  if (state === null || state.path !== path) return null;
  return state;
}

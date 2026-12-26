/**
 * 导航角标：数字 = 关注演员在窗口内的未读条数（按演员分组累加）。
 *
 * 缓存键 `SSD:dp:unread.v1`：硬刷新后先用缓存恢复初值，轮询回来再校正。
 * 「关注新作提醒」关闭时（`SSD:dp:notify = "0"`）角标隐藏、轮询停用，但已读记录
 * 仍照常写 —— 两件事互不牵连。
 */
import { readRaw, writeRaw } from "../store/prefs-local";

export const UNREAD_KEY = "SSD:dp:unread.v1";
export const UNREAD_EVENT = "ssd:unread-changed";

interface UnreadCache {
  n: number;
  at: number;
  v: number;
}

/** 计数口径版本：口径变化时让缓存作废 */
export const UNREAD_VERSION = 1;

function readCache(): UnreadCache | null {
  const raw = readRaw(UNREAD_KEY);
  if (raw === null || raw === "") return null;
  try {
    const row = JSON.parse(raw) as Partial<UnreadCache>;
    if (typeof row.n !== "number" || !Number.isFinite(row.n)) return null;
    return {
      n: Math.max(0, Math.trunc(row.n)),
      at: Number(row.at ?? 0) || 0,
      v: Number(row.v ?? 0) || 0,
    };
  } catch {
    return null;
  }
}

export function readCachedUnread(): number {
  const cache = readCache();
  if (cache === null || cache.v !== UNREAD_VERSION) return 0;
  return cache.n;
}

/** 写缓存 + 广播；发现页关注 tab 红点与导航角标都监听同一事件 */
export function publishUnread(n: number): void {
  const value = Math.max(0, Math.trunc(n));
  const payload: UnreadCache = { n: value, at: Date.now(), v: UNREAD_VERSION };
  writeRaw(UNREAD_KEY, JSON.stringify(payload));
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(UNREAD_EVENT, { detail: value }));
  } catch {
    // 老浏览器：下一次页面打开会从缓存恢复
  }
}

export function badgeText(n: number): string {
  return n > 99 ? "99+" : String(Math.max(0, Math.trunc(n)));
}

/**
 * 「关注新作提醒」总闸的本地读写（`SSD:dp:notify = "0"` 为静音）。
 *
 * 放在 store 层：设置同步（store/shared-prefs）与导航角标 / 外壳都要读写它，
 * 不能反过来让 store 依赖 ui。
 */
import { readRaw, writeRaw } from "./prefs-local";

export const NOTIFY_KEY = "SSD:dp:notify";
export const NOTIFY_EVENT = "ssd:notify-changed";

export function notifyMuted(): boolean {
  return readRaw(NOTIFY_KEY) === "0";
}

/** 设置页写这个开关；写后广播，角标立即隐藏 / 恢复 */
export function setNotifyMuted(muted: boolean): boolean {
  const ok = writeRaw(NOTIFY_KEY, muted ? "0" : "1");
  if (!ok) return false;
  if (typeof window === "undefined") return true;
  try {
    window.dispatchEvent(new CustomEvent(NOTIFY_EVENT, { detail: !muted }));
  } catch {
    // 忽略
  }
  return true;
}

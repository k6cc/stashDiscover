/**
 * 轮询状态的本地持久化：`SSD:dp:poll.v1`（lastAt / genAt / host）。
 * 与旧实现同键同形，换装后 6 小时节流不会重置。
 */
import { normalizePollState, POLL_EVENT, POLL_KEY, type PollState } from "../core/poll";
import { readJson, writeJson } from "./prefs-local";

export function readPollState(): PollState {
  return normalizePollState(readJson<unknown>(POLL_KEY, null));
}

/** 写状态并广播（发现页页头监听 genAt 更新显示时间） */
export function writePollState(state: PollState): void {
  writeJson(POLL_KEY, state);
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(POLL_EVENT, { detail: state }));
  } catch {
    // 老浏览器不支持 CustomEvent 构造：页头下一次 tick 会自己读到
  }
}

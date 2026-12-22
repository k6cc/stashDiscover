/**
 * 关注角标同步：轮询已经改由后端 worker 驱动（每 6 小时一轮，手动刷新 /
 * 静默后台更新都会重置计时）。前端打开任意页面只读后端同一份共享快照，
 * 写回本机 `poll.v1`（页头时间）与 `unread.v1`（导航角标初值/广播）。
 */
import { runPluginOp } from "../api/plugin-op";
import { warn } from "../core/log";
import { normalizeBackendBadge, normalizePollState } from "../core/poll";
import { recordNetworkSide } from "../store/network-stats";
import { writePollState } from "../store/poll";
import { publishUnread, readCachedUnread } from "./nav-badge";

interface BadgeResponse {
  ok?: boolean;
  error?: string | null;
  unread?: unknown;
  lastAt?: unknown;
  nextAt?: unknown;
  genAt?: unknown;
  host?: unknown;
  endpoint?: unknown;
  updatedAt?: unknown;
  lastMs?: unknown;
  lastOk?: unknown;
  lastPollAt?: unknown;
}

let running: Promise<number> | null = null;

/** 把后端共享角标写入本机缓存并广播（导航栏与关注页红点共用同一事件） */
export function applyBackendBadge(raw: unknown): number {
  if (typeof raw !== "object" || raw === null) return readCachedUnread();
  const badge = normalizeBackendBadge(raw);
  writePollState(
    normalizePollState({ lastAt: badge.lastAt, genAt: badge.genAt, host: badge.host }),
  );
  recordNetworkSide("followPoll", badge.lastMs, badge.lastOk, badge.lastPollAt);
  publishUnread(badge.unread);
  return badge.unread;
}

/** 读一次后端共享角标；并发调用共享同一轮，不重复发请求。 */
export function startFollowPoll(): Promise<number> {
  if (running !== null) return running;
  running = run().finally(() => {
    running = null;
  });
  return running;
}

async function run(): Promise<number> {
  try {
    const response = await runPluginOp<BadgeResponse>({ mode: "follow_badge_get" });
    if (response.ok === false) {
      warn("关注角标读取失败:", response.error ?? "unknown");
      return readCachedUnread();
    }
    return applyBackendBadge(response);
  } catch (error) {
    warn("关注角标同步失败:", error);
    return readCachedUnread();
  }
}

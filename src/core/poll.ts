/**
 * 关注轮询的状态与节流（纯逻辑 + 常量）。
 *
 * 打开任意页面都检查一次关注，但**每 6 小时至多真拉一次**；`genAt` 记录这一轮
 * 拿到的镜像生成时间，发现页页头用 `max(镜像 generatedAt, poll.genAt)` 显示。
 * 角标数字与页头时间属于两个口径：角标由这里算出的未读驱动，页头显示最近一次
 * 元数据更新，二者不互相顶替。
 */

export const POLL_KEY = "SSD:dp:poll.v1";
export const POLL_MIN_MS = 6 * 3600 * 1000;
export const POLL_EVENT = "ssd:poll-updated";

export interface PollState {
  lastAt: number;
  genAt: number;
  host: string;
}

export const EMPTY_POLL: PollState = { lastAt: 0, genAt: 0, host: "" };

export function normalizePollState(raw: unknown): PollState {
  if (typeof raw !== "object" || raw === null) return { ...EMPTY_POLL };
  const row = raw as Record<string, unknown>;
  const lastAt = Number(row.lastAt ?? 0);
  const genAt = Number(row.genAt ?? 0);
  return {
    lastAt: Number.isFinite(lastAt) && lastAt > 0 ? lastAt : 0,
    genAt: Number.isFinite(genAt) && genAt > 0 ? genAt : 0,
    host: typeof row.host === "string" ? row.host : "",
  };
}

/** 到点没有？force = 绕过节流（刚导入关注 / 用户手动要求） */
export function pollDue(state: PollState, now = Date.now(), force = false): boolean {
  if (force) return true;
  if (state.lastAt <= 0) return true;
  return now - state.lastAt >= POLL_MIN_MS;
}

export function nextPollState(
  state: PollState,
  host: string,
  genAt: number,
  now = Date.now(),
): PollState {
  return {
    lastAt: now,
    // 失败分支不写状态：调用方只在真拿到数据后落盘
    genAt: genAt > 0 ? genAt : state.genAt,
    host,
  };
}

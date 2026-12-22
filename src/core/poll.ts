/**
 * 关注角标的本地状态与缓存（纯逻辑 + 常量）。
 *
 * 轮询本身已迁到后端：后台 worker 每 6 小时补一轮源站数据，任意手动刷新 /
 * 静默后台更新都会重置 6 小时计时；所有设备打开页面只读后端同一份共享快照。
 * 这里保留 `poll.v1` 结构给页头显示最近元数据时间，并归一化后端角标响应。
 */

export const POLL_KEY = "SSD:dp:poll.v1";
export const POLL_MIN_MS = 6 * 3600 * 1000;
export const POLL_EVENT = "ssd:poll-updated";

export interface PollState {
  lastAt: number;
  genAt: number;
  host: string;
}

export interface BackendBadge {
  unread: number;
  lastAt: number;
  nextAt: number;
  genAt: number;
  host: string;
  endpoint: string;
  updatedAt: number;
  lastMs: number;
  lastOk: boolean;
  lastPollAt: number;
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

export function normalizeBackendBadge(raw: unknown): BackendBadge {
  const row =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)
      : ({} as Record<string, unknown>);
  const num = (key: string): number => {
    const value = Number(row[key] ?? 0);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  };
  const lastMs = Number(row.lastMs ?? 0);
  return {
    unread: num("unread"),
    lastAt: num("lastAt"),
    nextAt: num("nextAt"),
    genAt: num("genAt"),
    host: typeof row.host === "string" ? row.host : "",
    endpoint: typeof row.endpoint === "string" ? row.endpoint : "",
    updatedAt: num("updatedAt"),
    lastMs: Number.isFinite(lastMs) && lastMs > 0 ? Math.round(lastMs) : 0,
    lastOk: row.lastOk === true,
    lastPollAt: num("lastPollAt"),
  };
}

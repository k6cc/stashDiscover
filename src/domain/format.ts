/**
 * 展示格式化（纯函数）：时长、名次。
 *
 * 时长口径与旧实现一致：有小时写 `H:MM:SS`，否则 `M:SS`；0 / 负数返回空串
 * （宁可整格不画，也别显示 0:00）。
 */

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(rest)}`;
  return `${minutes}:${pad(rest)}`;
}

/** 榜单名次：`#N`；没有名次返回空串（列表模式不画） */
export function formatRank(rank: number | undefined): string {
  if (rank === undefined || !Number.isFinite(rank) || rank <= 0) return "";
  return `#${Math.trunc(rank)}`;
}

/** 本地日期（`YYYY-MM-DD`）：预告角标的判据与 py 的 `today()` 一致 */
export function localDate(now = new Date()): string {
  const pad2 = (value: number): string => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

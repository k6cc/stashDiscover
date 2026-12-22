/**
 * 发现页网络状态采样（设置页「网络状态」模块）。
 *
 * 只保存本机、跨刷新保留的一小份 JSON（`SSD:dp:network.v1`）：
 *   · modules：每个数据集最近一次真实加载的耗时与成败；
 *   · rounds：最近 7 次刷新（`doRefresh`）的总耗时与模块请求统计。
 *
 * 口径：
 *   · 命中新鲜缓存、直接跳过源站加载的那次不算采样；
 *   · 缓存先出后的后台刷新算一次真实加载；
 *   · 超时/失败/被新请求替换的加载都记为该模块失败（用于失败率估算）；
 *   · 刷新轮次从 `doRefresh` 开始计时：镜像刷新计入 latest，其余模块是这一轮
 *     手动刷新强制拉取的数据集（静默刷新只刷新镜像，因此只有 latest 一次请求）；
 *   · 按需加载的数据集（`ensureDatasets` / 轮询重读）只更新模块采样与服务端侧项，
 *     不写 `rounds`，不进入「本次耗时」与折线图；
 *   · 累计热门（popular）按需加载，不计入模块耗时占比、最慢模块与占比图例；
 *   · 抖动 = 相邻两次刷新总耗时之差的平均值；失败率 = 失败模块请求 / 总模块请求（近 7 轮）。
 */
import type { DatasetKey } from "../domain/datasets";
import { readJson, writeJson } from "./prefs-local";

export const NETWORK_STATS_KEY = "SSD:dp:network.v1";
export const NETWORK_ROUND_LIMIT = 7;
export const NETWORK_MODULE_KEYS: readonly DatasetKey[] = [
  "latest",
  "trending",
  "popular",
  "performers",
  "studios",
];
/** 参与「模块加载耗时占比」与最慢模块统计的键（累计热门仅按需加载，排除） */
export const NETWORK_SHARE_KEYS: readonly DatasetKey[] = NETWORK_MODULE_KEYS.filter(
  (key) => key !== "popular",
);

export interface NetworkModuleTiming {
  ms: number;
  ok: boolean;
  at: number;
}

export interface NetworkRoundModule {
  ms: number;
  ok: boolean;
}

export interface NetworkRound {
  at: number;
  totalMs: number;
  ok: boolean;
  requests: number;
  failures: number;
  modules: Partial<Record<DatasetKey, NetworkRoundModule>>;
  /** 后台更新轮次（自动 / SWR / 轮询触发，不是手动刷新按钮） */
  background?: boolean;
  /** 本轮内服务端插件操作耗时合计（仅展示在「服务端」侧项，不进模块占比） */
  serverMs?: number;
}

export type NetworkSideKey = "server" | "followPoll";

export interface NetworkSideTiming {
  ms: number;
  ok: boolean;
  at: number;
}

export interface NetworkStats {
  modules: Partial<Record<DatasetKey, NetworkModuleTiming>>;
  rounds: NetworkRound[];
  /** 侧项耗时：服务端 / 关注轮询，单独展示，不计入模块耗时占比 */
  side: Partial<Record<NetworkSideKey, NetworkSideTiming>>;
}

export interface NetworkModuleShare {
  key: DatasetKey;
  ms: number;
  ok: boolean;
  at: number;
  /** 占模块耗时总和的百分比（0–100） */
  pct: number;
  /** 分块横条里的归一化宽度（0–1；所有耗时都为 0 时各占等份） */
  weight: number;
}

export interface NetworkSummary {
  latestMs: number | null;
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  jitterMs: number | null;
  requests: number;
  failures: number;
  /** 近 7 轮失败模块请求占比（0–100） */
  failPct: number | null;
  slowest: { key: DatasetKey; ms: number } | null;
  rounds: number;
}

/** 一次正在进行的刷新轮次（只存在于内存，不落盘） */
export interface NetworkRoundToken {
  startedAt: number;
  modules: Partial<Record<DatasetKey, NetworkRoundModule>>;
  requests: number;
  failures: number;
  pending: number;
  mirrorDone: boolean;
  mirrorOk: boolean;
  /** 本轮是否已停止接收新任务（手动轮镜像结束 / 后台轮所有 loadDataset 发起完） */
  closed: boolean;
  background: boolean;
  /** 是否把本轮写入 rounds（首屏加载只更新侧项与模块耗时，不计入刷新耗时） */
  track: boolean;
  serverMs: number;
  serverFailures: number;
  ended: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isModuleKey(value: string): value is DatasetKey {
  return (NETWORK_MODULE_KEYS as readonly string[]).includes(value);
}

function isSideKey(value: string): value is NetworkSideKey {
  return value === "server" || value === "followPoll";
}

function cleanSideTiming(raw: unknown): NetworkSideTiming | null {
  if (!isRecord(raw)) return null;
  const ms = finiteAtLeast(raw.ms, 0);
  if (ms === null) return null;
  return {
    ms: Math.round(ms),
    ok: raw.ok !== false,
    at: finiteAtLeast(raw.at, 0) ?? 0,
  };
}

function finiteAtLeast(value: unknown, min: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) return null;
  return value;
}

function cleanMs(value: unknown): number {
  const n = finiteAtLeast(value, 0);
  return n === null ? 0 : Math.round(n);
}

function cleanRoundModule(raw: unknown): NetworkRoundModule | null {
  if (!isRecord(raw)) return null;
  return { ms: cleanMs(raw.ms), ok: raw.ok !== false };
}

function cleanRoundModules(raw: unknown): Partial<Record<DatasetKey, NetworkRoundModule>> {
  const out: Partial<Record<DatasetKey, NetworkRoundModule>> = {};
  if (!isRecord(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!isModuleKey(key)) continue;
    const timing = cleanRoundModule(value);
    if (timing !== null) out[key] = timing;
  }
  return out;
}

/** 把 localStorage 里读到的任意 JSON 整理成可信结构，坏数据逐项丢弃。 */
export function normalizeNetworkStats(raw: unknown): NetworkStats {
  const out: NetworkStats = { modules: {}, rounds: [], side: {} };
  if (!isRecord(raw)) return out;

  if (isRecord(raw.modules)) {
    for (const [key, value] of Object.entries(raw.modules)) {
      if (!isModuleKey(key) || !isRecord(value)) continue;
      const ms = finiteAtLeast(value.ms, 0);
      if (ms === null) continue;
      out.modules[key] = {
        ms: Math.round(ms),
        ok: value.ok !== false,
        at: finiteAtLeast(value.at, 0) ?? 0,
      };
    }
  }

  if (Array.isArray(raw.rounds)) {
    const rounds: NetworkRound[] = [];
    for (const value of raw.rounds) {
      if (!isRecord(value)) continue;
      const totalMs = finiteAtLeast(value.totalMs, 0);
      if (totalMs === null) continue;
      const modules = cleanRoundModules(value.modules);
      const moduleCount = Object.keys(modules).length;
      const rawRequests = finiteAtLeast(value.requests, 0);
      const rawFailures = finiteAtLeast(value.failures, 0);
      const failures =
        rawFailures === null
          ? Object.values(modules).filter((item) => !item.ok).length
          : Math.round(rawFailures);
      const requests = rawRequests === null ? moduleCount : Math.round(rawRequests);
      const serverMs = finiteAtLeast(value.serverMs, 0);
      rounds.push({
        at: finiteAtLeast(value.at, 0) ?? 0,
        totalMs: Math.round(totalMs),
        ok: value.ok !== false && failures === 0,
        requests: Math.max(requests, failures),
        failures: Math.min(failures, Math.max(requests, failures)),
        modules,
        ...(value.background === true ? { background: true } : {}),
        ...(serverMs === null ? {} : { serverMs: Math.round(serverMs) }),
      });
    }
    out.rounds = rounds.slice(-NETWORK_ROUND_LIMIT);
  }

  if (isRecord(raw.side)) {
    for (const [key, value] of Object.entries(raw.side)) {
      if (!isSideKey(key)) continue;
      const timing = cleanSideTiming(value);
      if (timing !== null) out.side[key] = timing;
    }
  }

  return out;
}

export function readNetworkStats(): NetworkStats {
  return normalizeNetworkStats(readJson<unknown>(NETWORK_STATS_KEY, {}));
}

/** 追加一轮刷新记录，只保留最近 7 轮（不就地修改入参）。 */
export function appendNetworkRound(stats: NetworkStats, round: NetworkRound): NetworkStats {
  return {
    modules: { ...stats.modules },
    rounds: [...stats.rounds, round].slice(-NETWORK_ROUND_LIMIT),
    side: { ...(stats.side ?? {}) },
  };
}

export function networkModuleShares(stats: NetworkStats): NetworkModuleShare[] {
  const present: { key: DatasetKey; timing: NetworkModuleTiming }[] = [];
  for (const key of NETWORK_SHARE_KEYS) {
    const timing = stats.modules[key];
    if (timing !== undefined) present.push({ key, timing });
  }
  const totalMs = present.reduce((sum, item) => sum + item.timing.ms, 0);
  const totalWeight = present.reduce((sum, item) => sum + Math.max(item.timing.ms, 1), 0);
  return present.map(({ key, timing }) => ({
    key,
    ms: timing.ms,
    ok: timing.ok,
    at: timing.at,
    pct: totalMs > 0 ? (timing.ms / totalMs) * 100 : 0,
    weight: totalWeight > 0 ? Math.max(timing.ms, 1) / totalWeight : 1 / present.length,
  }));
}

export function summarizeNetworkStats(stats: NetworkStats): NetworkSummary {
  const rounds = stats.rounds;
  const totals = rounds.map((round) => round.totalMs);
  const requests = rounds.reduce((sum, round) => sum + round.requests, 0);
  const failures = rounds.reduce((sum, round) => sum + round.failures, 0);
  let jitter: number | null = null;
  if (totals.length >= 2) {
    let delta = 0;
    for (let i = 1; i < totals.length; i += 1) {
      const current = totals[i];
      const previous = totals[i - 1];
      if (current !== undefined && previous !== undefined) delta += Math.abs(current - previous);
    }
    jitter = delta / (totals.length - 1);
  }
  let slowest: { key: DatasetKey; ms: number } | null = null;
  for (const key of NETWORK_SHARE_KEYS) {
    const timing = stats.modules[key];
    if (timing === undefined) continue;
    if (slowest === null || timing.ms > slowest.ms) slowest = { key, ms: timing.ms };
  }
  return {
    latestMs: totals.length > 0 ? (totals.at(-1) ?? null) : null,
    avgMs: totals.length > 0 ? totals.reduce((sum, value) => sum + value, 0) / totals.length : null,
    minMs: totals.length > 0 ? Math.min(...totals) : null,
    maxMs: totals.length > 0 ? Math.max(...totals) : null,
    jitterMs: jitter,
    requests,
    failures,
    failPct: requests > 0 ? (failures / requests) * 100 : null,
    slowest,
    rounds: rounds.length,
  };
}

// ── 运行时采样（页面内）─────────────────────────────────────────────────────

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function persistStats(stats: NetworkStats): void {
  writeJson(NETWORK_STATS_KEY, stats);
}

/** 记录某个数据集最近一次真实加载的耗时；只在真正发起请求时调用。 */
export function recordNetworkModule(key: DatasetKey, ms: number, ok: boolean): void {
  const stats = readNetworkStats();
  stats.modules[key] = { ms: cleanMs(ms), ok, at: Date.now() };
  persistStats(stats);
}

/** 运行中的轮次：服务端操作耗时累加到当前轮（同一时刻一般只有一个） */
const activeRounds = new Set<NetworkRoundToken>();

/** 记录「服务端」/「关注轮询」最近一次耗时（不参与模块占比分母） */
export function recordNetworkSide(
  key: NetworkSideKey,
  ms: number,
  ok: boolean,
  at: number = Date.now(),
): void {
  const stats = readNetworkStats();
  const side = { ...(stats.side ?? {}) };
  side[key] = { ms: cleanMs(ms), ok, at: cleanMs(at) };
  persistStats({ ...stats, side });
}

/** 服务端插件操作（runPluginOperation）计时：累加到当前进行中的刷新/后台轮次 */
export function recordServerOperation(ms: number, ok: boolean): void {
  let current: NetworkRoundToken | null = null;
  for (const token of activeRounds) {
    if (!token.ended) current = token;
  }
  if (current === null) return;
  current.serverMs += Math.max(0, ms);
  if (!ok) current.serverFailures += 1;
}

export interface NetworkRoundOptions {
  /** 后台更新轮次（自动 / SWR / 轮询触发）：不需要镜像完成即可收尾 */
  background?: boolean;
  /** 是否计入刷新耗时（默认 true；刷新网页的首屏加载传 false） */
  track?: boolean;
}

export function beginNetworkRound(options: NetworkRoundOptions = {}): NetworkRoundToken {
  const token: NetworkRoundToken = {
    startedAt: nowMs(),
    modules: {},
    requests: 0,
    failures: 0,
    pending: 0,
    mirrorDone: options.background === true,
    mirrorOk: true,
    closed: false,
    background: options.background === true,
    track: options.track !== false,
    serverMs: 0,
    serverFailures: 0,
    ended: false,
  };
  activeRounds.add(token);
  return token;
}

/** 后台更新轮次：所有后台 loadDataset 已发起后关闸，等最后一个任务完成落盘 */
export function finishBackgroundRound(token: NetworkRoundToken): void {
  if (token.ended) return;
  token.closed = true;
  maybeFinishRound(token);
}

/**
 * 登记一个参与本轮刷新的模块任务（`loadDataset` 真正开始加载前调用）。
 * 返回的完成回调可重入安全；若轮次已收尾则退化为只记录全局模块耗时。
 */
export function claimNetworkRoundTask(
  token: NetworkRoundToken,
): (key: DatasetKey, ms: number, ok: boolean) => void {
  if (token.ended) return () => {};
  token.pending += 1;
  let done = false;
  return (key, ms, ok) => {
    if (done) return;
    done = true;
    if (token.ended) return;
    token.pending = Math.max(0, token.pending - 1);
    token.modules[key] = { ms: cleanMs(ms), ok };
    token.requests += 1;
    if (!ok) token.failures += 1;
    maybeFinishRound(token);
  };
}

/** 镜像刷新结束：记为 latest 模块请求；所有模块任务结束后落盘这一轮。 */
export function finishNetworkRoundMirror(token: NetworkRoundToken, ms: number, ok: boolean): void {
  if (token.ended) return;
  token.mirrorDone = true;
  token.mirrorOk = ok;
  token.closed = true;
  token.modules.latest = { ms: cleanMs(ms), ok };
  token.requests += 1;
  if (!ok) token.failures += 1;
  recordNetworkModule("latest", ms, ok);
  maybeFinishRound(token);
}

/** 切换源等导致本轮作废：不写入历史。 */
export function cancelNetworkRound(token: NetworkRoundToken): void {
  token.ended = true;
  activeRounds.delete(token);
}

function maybeFinishRound(token: NetworkRoundToken): void {
  if (token.ended || !token.mirrorDone || !token.closed || token.pending > 0) return;
  token.ended = true;
  activeRounds.delete(token);
  // 没有任何真实网络加载（全部新鲜缓存跳过了）时不记一轮
  if (token.requests === 0) return;
  const at = Date.now();
  const totalMs = Math.max(0, Math.round(nowMs() - token.startedAt));
  let stats = readNetworkStats();
  if (token.track) {
    const round: NetworkRound = {
      at,
      totalMs,
      ok: token.mirrorOk && token.failures === 0,
      requests: token.requests,
      failures: token.failures,
      modules: token.modules,
      ...(token.background ? { background: true } : {}),
      ...(token.serverMs > 0 ? { serverMs: Math.round(token.serverMs) } : {}),
    };
    stats = appendNetworkRound(stats, round);
  }
  let changed = token.track;
  if (token.serverMs > 0) {
    stats.side = {
      ...(stats.side ?? {}),
      server: {
        ms: Math.round(token.serverMs),
        ok: token.serverFailures === 0,
        at,
      },
    };
    changed = true;
  }
  if (changed) persistStats(stats);
}

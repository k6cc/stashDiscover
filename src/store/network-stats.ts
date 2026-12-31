/**
 * 发现页网络状态采样（设置页「网络状态」模块）。
 *
 * 只保存本机、跨刷新保留的一小份 JSON（`SSD:dp:network.v1`）：
 *   · modules：各条网络链路最近一次真实耗时与成败（不是整轮加载耗时）；
 *   · rounds：最近 7 次刷新（`doRefresh`）的整轮总耗时与任务统计（指标卡/折线图口径）。
 *
 * 口径：
 *   · latest / studios = 后端 sync_fetch 查询源站的耗时（后端 fetchMs，不含排队、镜像拉块与本地拼装）；
 *   · trending / performers / popular = 插件后端统一查询源站的请求耗时（不含排队、过滤、排序、拼装）；
 *   · waitMs = 后端排队 + 重试退避等待，与源站请求耗时分开，悬停时补充显示；
 *   · side.server = 浏览器 ↔ Stash 服务端轻量 ping 延迟；
 *   · side.followPoll = 服务端关注轮询 worker 最近一次真实源站查询耗时（无关注/无源不记）；
 *   · side.costars = 服务端共演同步最近一次实际向源站补查演员资料的耗时（本次未补查显示 —）；
 *   · 没有真实源站查询就不采样；重置后只有更新的真实轮询才写入；
 *   · `rounds` 记录两类整轮刷新：手动主刷新，以及打开页面时超过 12 小时触发的
 *     后台静默全量更新（带 `background: true` 与 `autoUpdate: true`）；
 *   · 改回看窗口、导入关注、切源、轮询重读等辅助静默刷新与首屏按需加载
 *     不写 `rounds`，只更新模块/侧项采样；
 *   · 累计热门（popular）按需加载，不计入模块耗时占比与占比图例；
 *   · 抖动 = 相邻且模块集合相同的两轮刷新总耗时之差的平均值。
 */
import type { DatasetKey } from "../domain/datasets";
import { readJson, writeJson } from "./prefs-local";

export const NETWORK_STATS_KEY = "SSD:dp:network.v1";
export const NETWORK_ROUND_LIMIT = 7;
export const NETWORK_ROUND_EVENT = "ssd:network-round";
export const NETWORK_MODULE_KEYS: readonly DatasetKey[] = [
  "latest",
  "trending",
  "popular",
  "performers",
  "studios",
];
/** 参与「模块加载耗时占比」统计的键（累计热门仅按需加载，排除） */
export const NETWORK_SHARE_KEYS: readonly DatasetKey[] = NETWORK_MODULE_KEYS.filter(
  (key) => key !== "popular",
);

export interface NetworkModuleTiming {
  ms: number;
  /** 后端排队 + 重试退避等待（ms），仅在有等待时记录 */
  waitMs?: number;
  ok: boolean;
  at: number;
}

export interface NetworkRoundModule {
  ms: number;
  ok: boolean;
}

export interface NetworkRound {
  /** 刷新轮次 id：传给后端按轮次统计源站请求次数与峰值 */
  id?: string;
  at: number;
  totalMs: number;
  ok: boolean;
  requests: number;
  failures: number;
  modules: Partial<Record<DatasetKey, NetworkRoundModule>>;
  /** 超 12 小时打开页面触发的后台静默全量更新轮次 */
  background?: boolean;
  /** 新口径的后台自动更新标记（旧版遗留的 background 轮次读取时丢弃） */
  autoUpdate?: boolean;
}

export type NetworkSideKey = "server" | "followPoll" | "costars";

export interface NetworkSideTiming {
  ms: number;
  ok: boolean;
  at: number;
}

export interface NetworkStats {
  modules: Partial<Record<DatasetKey, NetworkModuleTiming>>;
  rounds: NetworkRound[];
  /** 侧项耗时：浏览器↔服务端通信延迟 / 关注轮询回源，单独展示，不计入模块耗时占比 */
  side: Partial<Record<NetworkSideKey, NetworkSideTiming>>;
  /** 重置基线：关注轮询只接受 lastPollAt 晚于该值的真实新轮询 */
  followPollAfter?: number;
  /** 重置时还不知道当前 lastPollAt：首个快照只作为基线，不记录 */
  followPollBaselinePending?: boolean;
  /** 重置后是否已经产生过一次共演同步记录（决定网络状态里「共同出演」行是否显示） */
  costarsSeen?: boolean;
}

export interface NetworkModuleShare {
  key: DatasetKey;
  ms: number;
  waitMs?: number;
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
  slowest: { key: DatasetKey; ms: number } | null;
  rounds: number;
}

/** 一次正在进行的刷新轮次（只存在于内存，不落盘） */
export interface NetworkRoundToken {
  id: string;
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
  /** 超 12 小时后台自动更新（写入 rounds 并带 autoUpdate 标记） */
  autoUpdate: boolean;
  /** 是否把本轮写入 rounds（首屏加载只更新侧项与模块耗时，不计入刷新耗时） */
  track: boolean;
  ended: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isModuleKey(value: string): value is DatasetKey {
  return (NETWORK_MODULE_KEYS as readonly string[]).includes(value);
}

function isSideKey(value: string): value is NetworkSideKey {
  return value === "server" || value === "followPoll" || value === "costars";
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
      const waitMs = finiteAtLeast(value.waitMs, 0);
      out.modules[key] = {
        ms: Math.round(ms),
        ...(waitMs !== null && waitMs > 0 ? { waitMs: Math.round(waitMs) } : {}),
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
      // 旧版遗留的后台轮次（无 autoUpdate 标记）不是整轮刷新，读取时丢弃
      const isAutoUpdate = value.autoUpdate === true;
      if (value.background === true && !isAutoUpdate) continue;
      const modules = cleanRoundModules(value.modules);
      const moduleCount = Object.keys(modules).length;
      const rawRequests = finiteAtLeast(value.requests, 0);
      const rawFailures = finiteAtLeast(value.failures, 0);
      const failures =
        rawFailures === null
          ? Object.values(modules).filter((item) => !item.ok).length
          : Math.round(rawFailures);
      const requests = rawRequests === null ? moduleCount : Math.round(rawRequests);
      const roundId =
        typeof value.id === "string" && value.id.trim() !== "" ? value.id.trim().slice(0, 80) : "";
      rounds.push({
        ...(roundId !== "" ? { id: roundId } : {}),
        at: finiteAtLeast(value.at, 0) ?? 0,
        totalMs: Math.round(totalMs),
        ok: value.ok !== false && failures === 0,
        requests: Math.max(requests, failures),
        failures: Math.min(failures, Math.max(requests, failures)),
        modules,
        ...(isAutoUpdate ? { background: true, autoUpdate: true } : {}),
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
  const followPollAfter = finiteAtLeast(raw.followPollAfter, 0);
  if (followPollAfter !== null && followPollAfter > 0) {
    out.followPollAfter = Math.round(followPollAfter);
  }
  if (raw.followPollBaselinePending === true) out.followPollBaselinePending = true;
  if (raw.costarsSeen === true) out.costarsSeen = true;

  return out;
}

export function readNetworkStats(): NetworkStats {
  return normalizeNetworkStats(readJson<unknown>(NETWORK_STATS_KEY, {}));
}

/** 追加一轮刷新记录，只保留最近 7 轮（不就地修改入参）。 */
export function appendNetworkRound(stats: NetworkStats, round: NetworkRound): NetworkStats {
  return {
    ...stats,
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
    ...(timing.waitMs !== undefined ? { waitMs: timing.waitMs } : {}),
    ok: timing.ok,
    at: timing.at,
    pct: totalMs > 0 ? (timing.ms / totalMs) * 100 : 0,
    weight: totalWeight > 0 ? Math.max(timing.ms, 1) / totalWeight : 1 / present.length,
  }));
}

export function summarizeNetworkStats(stats: NetworkStats): NetworkSummary {
  const rounds = stats.rounds;
  const totals = rounds.map((round) => round.totalMs);
  let jitter: number | null = null;
  let delta = 0;
  let pairs = 0;
  for (let i = 1; i < rounds.length; i += 1) {
    const current = rounds[i];
    const previous = rounds[i - 1];
    if (current === undefined || previous === undefined) continue;
    if (roundModuleSetKey(current) !== roundModuleSetKey(previous)) continue;
    delta += Math.abs(current.totalMs - previous.totalMs);
    pairs += 1;
  }
  if (pairs > 0) jitter = delta / pairs;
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
    slowest,
    rounds: rounds.length,
  };
}

function roundModuleSetKey(round: NetworkRound): string {
  return Object.keys(round.modules).sort().join("|");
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

/** 重置代次：在途采样完成时若代次已变（期间点过重置/切源），丢弃旧结果 */
let resetEpoch = 0;

export function networkStatsEpoch(): number {
  return resetEpoch;
}

/** 记录某个网络链路最近一次真实源站查询耗时；只在真正发起源站查询时调用。 */
export function recordNetworkModule(key: DatasetKey, ms: number, ok: boolean, waitMs = 0): void {
  const stats = readNetworkStats();
  const wait = cleanMs(waitMs);
  stats.modules[key] = {
    ms: cleanMs(ms),
    ...(wait > 0 ? { waitMs: wait } : {}),
    ok,
    at: Date.now(),
  };
  persistStats(stats);
}

/** 记录服务端 sync_fetch 返回的源站查询耗时（latest/studios）；无 fetchMs 或已重置则忽略。 */
export function recordSyncFetchModule(
  key: "latest" | "studios",
  row: { fetchMs?: unknown; waitMs?: unknown; ok?: unknown } | undefined,
  epoch: number = resetEpoch,
): void {
  if (epoch !== resetEpoch || row === undefined) return;
  const ms = finiteAtLeast(row.fetchMs, 0);
  if (ms === null) return;
  const waitMs = finiteAtLeast(row.waitMs, 0) ?? 0;
  recordNetworkModule(key, ms, row.ok === true, waitMs);
}

/** 运行中的轮次（同一时刻一般只有一个） */
const activeRounds = new Set<NetworkRoundToken>();

/** 记录侧项「服务端」最近一次通信延迟（不参与模块占比分母） */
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

/**
 * 记录服务端共演同步最近一次实际补查演员资料的耗时。
 * `ms === null` 表示本次同步没发生补查，清掉旧值让界面显示「—」；重置后忽略旧结果。
 * 写入即标记 `costarsSeen`：重置后第一次同步记录落地，网络状态才显示「共同出演」行。
 */
export function recordCoStarLookup(
  ms: number | null,
  ok: boolean,
  epoch: number = resetEpoch,
): void {
  if (epoch !== resetEpoch) return;
  const stats = readNetworkStats();
  const side = { ...(stats.side ?? {}) };
  if (ms === null || !Number.isFinite(ms) || ms < 0) {
    delete side.costars;
  } else {
    side.costars = { ms: cleanMs(ms), ok, at: Date.now() };
  }
  persistStats({ ...stats, side, costarsSeen: true });
}

/**
 * 记录服务端 worker 的「关注轮询」结果。
 * 重置后以 lastPollAt 为基线：旧共享快照不会复活，只有更新时间的真实轮询才写入。
 */
export function recordFollowPoll(ms: number, ok: boolean, at: number): boolean {
  const pollAt = finiteAtLeast(at, 0);
  if (pollAt === null) return false;
  const stats = readNetworkStats();
  if (stats.followPollBaselinePending) {
    const next: NetworkStats = { ...stats };
    delete next.followPollBaselinePending;
    const floor = Math.max(stats.followPollAfter ?? 0, Math.round(pollAt));
    if (floor > 0) next.followPollAfter = floor;
    persistStats(next);
    return false;
  }
  const floor = Math.max(stats.followPollAfter ?? 0, stats.side.followPoll?.at ?? 0);
  if (pollAt <= floor) return false;
  const side = { ...(stats.side ?? {}) };
  side.followPoll = { ms: cleanMs(ms), ok, at: Math.round(pollAt) };
  persistStats({ ...stats, side, followPollAfter: Math.round(pollAt) });
  return true;
}

export interface NetworkRoundOptions {
  /** 后台轮次（不需要镜像完成即可收尾） */
  background?: boolean;
  /** 是否计入刷新耗时（默认 true；首屏/辅助静默加载传 false） */
  track?: boolean;
  /** 超 12 小时后台自动全量更新（计入 rounds，带 autoUpdate 标记） */
  autoUpdate?: boolean;
}

/** 清空网络状态记录（切源 / 手动重置）；进行中的轮次与在途采样一并作废 */
export function resetNetworkStats(): void {
  const prev = readNetworkStats();
  const floor = Math.max(prev.followPollAfter ?? 0, prev.side.followPoll?.at ?? 0);
  resetEpoch += 1;
  for (const token of activeRounds) token.ended = true;
  activeRounds.clear();
  const empty: NetworkStats = { modules: {}, rounds: [], side: {} };
  if (floor > 0) empty.followPollAfter = Math.round(floor);
  else empty.followPollBaselinePending = true;
  persistStats(empty);
}

let roundSeq = 0;

function newRoundId(): string {
  roundSeq += 1;
  return `${Date.now().toString(36)}-${roundSeq.toString(36)}`;
}

export function beginNetworkRound(options: NetworkRoundOptions = {}): NetworkRoundToken {
  const token: NetworkRoundToken = {
    id: newRoundId(),
    startedAt: nowMs(),
    modules: {},
    requests: 0,
    failures: 0,
    pending: 0,
    mirrorDone: options.background === true,
    mirrorOk: true,
    closed: false,
    background: options.background === true,
    autoUpdate: options.autoUpdate === true,
    track: options.track !== false,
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
 * 返回的完成回调可重入安全；轮次已作废则忽略。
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

/**
 * 镜像刷新结束：整轮统计里记为 latest 请求；所有模块任务结束后落盘这一轮。
 * `hold = true` 时先不关闸，留给后续 `ensureDatasets` 挂上同一轮任务后再收尾。
 * 注意这里只记整轮，不再写模块采样（latest 的模块采样取服务端 sync_fetch fetchMs）。 */
export function finishNetworkRoundMirror(
  token: NetworkRoundToken,
  ms: number,
  ok: boolean,
  hold = false,
): void {
  if (token.ended) return;
  token.mirrorDone = true;
  token.mirrorOk = ok;
  token.closed = !hold;
  token.modules.latest = { ms: cleanMs(ms), ok };
  token.requests += 1;
  if (!ok) token.failures += 1;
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
  if (!token.track) return;
  const at = Date.now();
  const totalMs = Math.max(0, Math.round(nowMs() - token.startedAt));
  const round: NetworkRound = {
    id: token.id,
    at,
    totalMs,
    ok: token.mirrorOk && token.failures === 0,
    requests: token.requests,
    failures: token.failures,
    modules: token.modules,
    ...(token.autoUpdate ? { background: true, autoUpdate: true } : {}),
  };
  const stats = appendNetworkRound(readNetworkStats(), round);
  persistStats(stats);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(NETWORK_ROUND_EVENT));
  }
}

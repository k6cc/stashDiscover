/**
 * 取数上下文：一份可注入的「取数环境」，由 entry 装配一次后按参数传给 box / tpdb。
 *
 * 里面只有状态，不含逻辑：限流闸门、端点改写记忆、TPDB 的 per_page 学习值。
 * 单测里 new 一份干净的即可，不需要真网络、不需要真等待。
 */
import { type FetchLike } from "./transport";
import {
  BOX_DISPATCH_GAP_MS,
  BOX_MAX_CONCURRENT,
  RequestLimiter,
  SourceGate,
} from "../core/ratelimit";

/** TPDB 的 per_page 上限会变（目前源站压到 25），所以不写死：学到就记住 */
export interface PerPageStore {
  get(): number | null;
  learn(value: number): void;
}

export function createMemoryPerPageStore(
  ttlMs: number,
  now: () => number = () => Date.now(),
): PerPageStore {
  let value: number | null = null;
  let learnedAt = 0;
  return {
    get() {
      if (value === null) return null;
      if (now() - learnedAt > ttlMs) {
        value = null;
        return null;
      }
      return value;
    },
    learn(next: number) {
      value = next;
      learnedAt = now();
    },
  };
}

export interface SourceContext {
  /** 按源排队 + 429 惩罚 */
  gate: SourceGate;
  /** 常驻频率闸：3 并发 + 300ms（原版 _boxRateLimiter 同口径） */
  limiter: RequestLimiter;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** 可选：给传输层网络耗时采样用的墙钟（单测注入） */
  perfNow?: () => number;
  /** endpoint → 已验证可用的等价写法（缓存在当前页面上下文） */
  rewrites: Map<string, string>;
  /** endpoint → 候选全失败的截止时间戳（期间不再试） */
  badUntil: Map<string, number>;
  /** TPDB 的 per_page 学到的值 */
  perPage: PerPageStore;
}

export interface SourceContextInit {
  gate?: SourceGate;
  limiter?: RequestLimiter;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  perfNow?: () => number;
  perPage?: PerPageStore;
}

export const PER_PAGE_TTL_MS = 6 * 3600 * 1000;

export function createSourceContext(init: SourceContextInit = {}): SourceContext {
  const now = init.now ?? (() => Date.now());
  const sleep = init.sleep;
  // 闸门自己也要用注入的 sleep：单测里不能真等 300ms
  const limiter =
    init.limiter ??
    (sleep === undefined
      ? new RequestLimiter(BOX_MAX_CONCURRENT, BOX_DISPATCH_GAP_MS, now)
      : new RequestLimiter(BOX_MAX_CONCURRENT, BOX_DISPATCH_GAP_MS, now, sleep));
  return {
    gate: init.gate ?? new SourceGate(now),
    limiter,
    rewrites: new Map<string, string>(),
    badUntil: new Map<string, number>(),
    perPage: init.perPage ?? createMemoryPerPageStore(PER_PAGE_TTL_MS, now),
    ...(init.fetchImpl === undefined ? {} : { fetchImpl: init.fetchImpl }),
    ...(sleep === undefined ? {} : { sleep }),
    now,
    ...(init.perfNow === undefined ? {} : { perfNow: init.perfNow }),
  };
}

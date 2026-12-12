/**
 * 取数上下文：一份可注入的「取数环境」，由 entry 装配一次后按参数传给 box / tpdb。
 *
 * 里面只有状态，不含逻辑：限流闸门、端点改写记忆、TPDB 的 per_page 学习值。
 * 单测里 new 一份干净的即可，不需要真网络、不需要真等待。
 */
import { type FetchLike } from "./transport";
import { SourceGate } from "../core/ratelimit";

/** TPDB 的 per_page 上限会变（源站 2026-12-08 起压到 25），所以不写死：学到就记住 */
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
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** endpoint → 已验证可用的等价写法（P3 落盘，这里先内存） */
  rewrites: Map<string, string>;
  /** endpoint → 候选全失败的截止时间戳（期间不再试） */
  badUntil: Map<string, number>;
  /** TPDB 的 per_page 学到的值 */
  perPage: PerPageStore;
}

export interface SourceContextInit {
  gate?: SourceGate;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  perPage?: PerPageStore;
}

export const PER_PAGE_TTL_MS = 6 * 3600 * 1000;

export function createSourceContext(init: SourceContextInit = {}): SourceContext {
  const now = init.now ?? (() => Date.now());
  return {
    gate: init.gate ?? new SourceGate(now),
    rewrites: new Map<string, string>(),
    badUntil: new Map<string, number>(),
    perPage: init.perPage ?? createMemoryPerPageStore(PER_PAGE_TTL_MS, now),
    ...(init.fetchImpl === undefined ? {} : { fetchImpl: init.fetchImpl }),
    ...(init.sleep === undefined ? {} : { sleep: init.sleep }),
    now,
  };
}

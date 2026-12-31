/**
 * 取数上下文：一份可注入的「取数环境」，由 entry 装配一次后按参数传给 box / tpdb。
 *
 * 浏览器不再直连源站：限流、重试、UA 与耗时都在插件后端统一查询网关里；
 * 这里只保留端点改写记忆、TPDB 的 per_page 学习值和后端调用入口。
 */
import { type PluginOpArgs, runPluginOp } from "./plugin-op";

export type SourceInvoke = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;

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
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** endpoint → 已验证可用的等价写法（缓存在当前页面上下文） */
  rewrites: Map<string, string>;
  /** endpoint → 候选全失败的截止时间戳（期间不再试） */
  badUntil: Map<string, number>;
  /** TPDB 的 per_page 学到的值 */
  perPage: PerPageStore;
  /** 统一查询网关：所有源站请求由插件后端发出（单测可注入假后端） */
  invoke: SourceInvoke;
}

export interface SourceContextInit {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  perPage?: PerPageStore;
  invoke?: SourceInvoke;
}

export const PER_PAGE_TTL_MS = 6 * 3600 * 1000;

export function createSourceContext(init: SourceContextInit = {}): SourceContext {
  const now = init.now ?? (() => Date.now());
  return {
    rewrites: new Map<string, string>(),
    badUntil: new Map<string, number>(),
    perPage: init.perPage ?? createMemoryPerPageStore(PER_PAGE_TTL_MS, now),
    invoke: init.invoke ?? ((args) => runPluginOp(args as unknown as PluginOpArgs)),
    ...(init.sleep === undefined ? {} : { sleep: init.sleep }),
    now,
  };
}

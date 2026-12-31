/**
 * 一次模块加载的请求计量：累计后端网关回报的源站耗时、后端等待与请求次数。
 * 浏览器自身不再发源站请求，限流与重试都在插件后端统一查询网关里。
 */

/** 本次模块加载所属的刷新轮次 id（用于后端按轮次统计源站请求次数/峰值） */
export interface RequestMeter {
  readonly roundId?: string;
  add(ms: number, requests?: number, waitMs?: number): void;
  readonly ms: number;
  readonly requests: number;
  readonly waitMs: number;
}

export function createRequestMeter(roundId?: string): RequestMeter {
  let total = 0;
  let requests = 0;
  let wait = 0;
  return {
    ...(roundId ? { roundId } : {}),
    add(ms: number, count = 1, waitMs = 0): void {
      total += Math.max(0, ms);
      requests += Math.max(0, Math.round(count));
      wait += Math.max(0, waitMs);
    },
    get ms(): number {
      return total;
    },
    get requests(): number {
      return requests;
    },
    get waitMs(): number {
      return wait;
    },
  };
}

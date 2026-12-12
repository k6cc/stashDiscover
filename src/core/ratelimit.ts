/**
 * 限流与退避。
 *
 * 两件事，分开做：
 *   · `SourceGate` —— 按源排队：默认零间隔（没被打过就不付代价），被 429 打过之后
 *     该源在 5 分钟惩罚期里把请求间隔拉到 1s；某些源（TPDB）可以额外设固定间隔。
 *   · `retryWaitFor` —— 重试判定：只有 429（限流）与网络层偶发（断连/超时/坏响应）
 *     值得重试；鉴权失败、4xx/5xx、GraphQL 报错一律不重试。
 */
import { AppError } from "./errors";

/** 429 最多重试 2 次 = 单次调用最多 3 个请求 */
export const MAX_RETRIES = 2;
/** 源没给 Retry-After 时：2s、4s */
export const BACKOFF_BASE_MS = 2000;
/** 源要求的等待再长也不等，直接报错让用户手动重试 */
export const RETRY_AFTER_CAP_MS = 15_000;
/** 连接被断 / 回了 HTML / 超时：等一秒半再试一次 */
export const SOFT_RETRY_MS = 1500;
/** 重试前至少要给下一次尝试留下这么多时间，否则直接判失败 */
export const MIN_RETRY_ATTEMPT_MS = 5000;
/** 被限流后该源降速持续多久 */
export const PENALTY_MS = 5 * 60 * 1000;
/** 降速期间的请求间隔 */
export const PENALTY_DELAY_MS = 1000;

interface GateState {
  lastAt: number;
  penalizeUntil: number;
}

/** 按源（endpoint）排队；同一源的不同等价写法共用一条队列 */
export class SourceGate {
  private readonly gates = new Map<string, GateState>();
  private readonly gaps = new Map<string, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  private state(key: string): GateState {
    const found = this.gates.get(key);
    if (found) return found;
    const created: GateState = { lastAt: 0, penalizeUntil: 0 };
    this.gates.set(key, created);
    return created;
  }

  /** 返回本次请求前要等的毫秒数，并占住队位 */
  take(key: string): number {
    const state = this.state(key);
    const at = this.now();
    const base = this.gaps.get(key) ?? 0;
    const gap = at < state.penalizeUntil ? Math.max(PENALTY_DELAY_MS, base) : base;
    const wait = Math.max(0, state.lastAt + gap - at);
    state.lastAt = at + wait;
    return wait;
  }

  penalize(key: string): void {
    this.state(key).penalizeUntil = this.now() + PENALTY_MS;
  }

  /** 该源在惩罚期内的请求间隔（毫秒） */
  gapOf(key: string): number {
    return this.gaps.get(key) ?? 0;
  }

  setGap(key: string, ms: number): void {
    this.gaps.set(key, Math.max(0, Math.trunc(ms)));
  }

  /** 只给测试/诊断用：该源的惩罚截止时间戳 */
  penalizedUntil(key: string): number {
    return this.state(key).penalizeUntil;
  }
}

export interface RetryPlan {
  /** 已经重试过的次数 */
  attempt: number;
  /** 本次调用的总预算截止时间戳 */
  deadline: number;
  /**
   * 网络层偶发失败的自定义等待：TPDB 被掐断要 ~9.7s 才恢复，1.5s 重试等于原地再撞
   * 一次墙。带这个值时判据改成「等完还剩 5s 以上就值得试」。
   */
  softWaitMs?: number;
}

/**
 * 返回要等的毫秒数；null = 现在放弃（把错误交给调用方）。
 * `attemptTimeoutMs` 是本次尝试的等待上限，用来判断「退避 + 完整一次尝试」是否还放得下。
 */
export function retryWaitFor(
  error: unknown,
  plan: RetryPlan,
  attemptTimeoutMs: number,
  now: () => number = () => Date.now(),
): number | null {
  if (!(error instanceof AppError)) return null;
  const at = now();

  if (error.kind === "rate-limit") {
    if (plan.attempt >= MAX_RETRIES) return null;
    if (at >= plan.deadline) return null;
    const retryAfter = error.retryAfterMs;
    // 源要求的等待超过上限：报错让用户自己决定，别把请求挂在这里
    if (retryAfter !== undefined && retryAfter > RETRY_AFTER_CAP_MS) return null;
    const want = retryAfter ?? BACKOFF_BASE_MS * 2 ** plan.attempt;
    const wait = Math.min(want, RETRY_AFTER_CAP_MS);
    if (at + wait >= plan.deadline) return null;
    return wait;
  }

  // 网络层偶发：只重试一次
  if (error.kind === "unreachable" || error.kind === "timeout") {
    if (plan.attempt >= 1) return null;
    const soft = plan.softWaitMs ?? SOFT_RETRY_MS;
    if (plan.softWaitMs !== undefined) {
      if (at + soft + MIN_RETRY_ATTEMPT_MS >= plan.deadline) return null;
      return soft;
    }
    if (at + soft + attemptTimeoutMs >= plan.deadline) return null;
    return soft;
  }

  return null;
}

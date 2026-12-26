/**
 * 取数传输层：一次 JSON 请求 + 超时 + 429 退避 + 网络层偶发重试。
 *
 * 只做「发请求 / 分类错误 / 按退避计划重试」；上层（box / tpdb）负责拼 URL 与查询体。
 * `deps` 全部可注入（fetch / sleep / 时钟 / 限流闸门），单测里不需要真网络也不需要真等待。
 */
import { AppError, parseRetryAfter } from "../core/errors";
import { warn } from "../core/log";
import {
  type RequestLimiter,
  type RetryPlan,
  type SourceGate,
  retryWaitFor,
} from "../core/ratelimit";
import { RETRY_BUDGET_MS } from "../core/timeouts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TransportDeps {
  gate: SourceGate;
  /** 常驻频率闸（3 并发 + 300ms）；只有声明 `limited` 的请求才占槽 */
  limiter?: RequestLimiter;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** 真实墙钟，用于网络耗时采样（单测可注入） */
  perfNow?: () => number;
}

/** 一次模块加载内累计的实际源站请求耗时（只含每次 fetch 尝试，不含限流排队与本地处理） */
export interface RequestMeter {
  add(ms: number): void;
  readonly ms: number;
  readonly requests: number;
}

export function createRequestMeter(): RequestMeter {
  let total = 0;
  let requests = 0;
  return {
    add(ms: number): void {
      total += Math.max(0, ms);
      requests += 1;
    },
    get ms(): number {
      return total;
    },
    get requests(): number {
      return requests;
    },
  };
}

const defaultPerfNow = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

export interface JsonRequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** 单次尝试的等待上限 */
  timeoutMs: number;
  /** 本次调用的总预算（含退避与重试），默认 45s */
  budgetMs?: number;
  /** 网络层偶发失败的自定义等待（TPDB 被掐断要 ~10s 才恢复） */
  softWaitMs?: number;
  /** 排队键：同一源的不同等价写法共用一条队列与惩罚期 */
  gateKey: string;
  /** 是否占用常驻频率闸的槽位（原版只有批量取数/演员搜索/演员详情过闸） */
  limited?: boolean;
  /** 可选：累计实际源站请求耗时（重试/翻页逐次累加，不含退避等待） */
  meter?: RequestMeter;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function toAppError(error: unknown, timedOut: boolean): AppError {
  if (error instanceof AppError) return error;
  const name = (error as { name?: string } | null)?.name;
  if (timedOut || name === "AbortError")
    return new AppError("timeout", "timeout", { cause: error });
  return new AppError("unreachable", String((error as Error)?.message ?? error), { cause: error });
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // 断连/代理错误页常是 HTML：原版把这些归 `parse`（响应不是 JSON）
    throw new AppError("parse", "non-JSON response");
  }
}

export async function requestJson(
  url: string,
  options: JsonRequestOptions,
  deps: TransportDeps,
): Promise<unknown> {
  const fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => Date.now());
  const perfNow = deps.perfNow ?? defaultPerfNow;
  const plan: RetryPlan = {
    attempt: 0,
    deadline: now() + (options.budgetMs ?? RETRY_BUDGET_MS),
    ...(options.softWaitMs === undefined ? {} : { softWaitMs: options.softWaitMs }),
  };

  const attemptOnce = async (): Promise<unknown> => {
    // 单次等待不超过本次调用的剩余预算，否则「超时 → 退避 → 重试」会把总时长翻倍
    const left = plan.deadline - now();
    // 预算已经用完：别再按完整 timeoutMs 起一轮，直接按超时收场
    if (left <= 0) throw new AppError("timeout", "retry budget exhausted");
    const effective = Math.min(options.timeoutMs, left);
    const controller = typeof AbortController === "undefined" ? null : new AbortController();
    let timedOut = false;
    let fetchStarted: number | null = null;
    const timer = setTimeout(() => {
      timedOut = true;
      controller?.abort();
    }, effective);

    try {
      const init: RequestInit = {
        method: options.method ?? "POST",
        redirect: "error",
        ...(options.headers === undefined ? {} : { headers: options.headers }),
        ...(options.body === undefined ? {} : { body: options.body }),
        ...(controller ? { signal: controller.signal } : {}),
      };
      fetchStarted = perfNow();
      const response = await fetchImpl(url, init);

      if (!response.ok) {
        if (response.status === 429) {
          deps.gate.penalize(options.gateKey);
          const retryAfterMs = parseRetryAfter(
            response.headers?.get?.("Retry-After") ?? null,
            now(),
          );
          throw new AppError("rate-limit", "HTTP 429", {
            status: 429,
            ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
          });
        }
        // 401/403 归鉴权，其它非 2xx 归「源站拒绝」（原版 `blocked`）
        const kind = response.status === 401 || response.status === 403 ? "auth" : "blocked";
        // 422 的正文里带真实上限（"not be greater than 25"），per_page 自学习要用
        const body = response.status === 422 ? (await response.text()).slice(0, 400) : undefined;
        throw new AppError(kind, `HTTP ${response.status}`, {
          status: response.status,
          ...(body === undefined ? {} : { body }),
        });
      }

      return await readJson(response);
    } catch (error) {
      throw toAppError(error, timedOut);
    } finally {
      if (fetchStarted !== null) options.meter?.add(Math.max(0, perfNow() - fetchStarted));
      clearTimeout(timer);
    }
  };

  // 常驻频率闸：一次调用（含内部重试）只占一个槽位，与原版 submit(fn) 包住整段同口径
  const limiter = deps.limiter;
  const release =
    options.limited === true && limiter !== undefined ? await limiter.acquire() : null;
  try {
    for (;;) {
      const wait = deps.gate.take(options.gateKey);
      if (wait > 0) await sleep(wait);

      try {
        return await attemptOnce();
      } catch (error) {
        const failure = toAppError(error, false);
        const retryIn = retryWaitFor(failure, plan, options.timeoutMs, now);
        if (retryIn === null) throw failure;
        plan.attempt += 1;
        warn(`${failure.kind} ${url} 第 ${plan.attempt} 次重试（等 ${retryIn}ms）`);
        await sleep(retryIn);
      }
    }
  } finally {
    release?.();
  }
}

/**
 * 源站查询的后端网关出口：浏览器不再直连 stash-box / TPDB，
 * 只把参数交给插件后端，由后端统一限流、重试、UA 与耗时统计。
 */
import { AppError, type ErrorKind } from "../core/errors";
import type { SourceContext } from "./context";
import type { RequestMeter } from "./transport";

const ERROR_KINDS: readonly ErrorKind[] = [
  "unreachable",
  "source",
  "rate-limit",
  "timeout",
  "auth",
  "blocked",
  "graphql",
  "parse",
  "unknown",
];

export interface SourceOpFailure {
  kind?: string;
  message?: string;
  status?: number;
  retryAfterMs?: number;
  body?: string;
}

export interface SourceOpResult {
  ok?: boolean;
  body?: unknown;
  fetchMs?: number;
  waitMs?: number;
  requests?: number;
  failure?: SourceOpFailure;
}

function asErrorKind(value: unknown): ErrorKind {
  return ERROR_KINDS.includes(value as ErrorKind) ? (value as ErrorKind) : "source";
}

function failureError(result: SourceOpResult | null | undefined): AppError {
  const failure = result?.failure ?? {};
  return new AppError(asErrorKind(failure.kind), failure.message ?? "source request failed", {
    ...(typeof failure.status === "number" ? { status: failure.status } : {}),
    ...(typeof failure.retryAfterMs === "number" ? { retryAfterMs: failure.retryAfterMs } : {}),
    ...(typeof failure.body === "string" ? { body: failure.body } : {}),
  });
}

function recordMeter(meter: RequestMeter | undefined, result: SourceOpResult): void {
  if (meter === undefined) return;
  const hasFetch = typeof result.fetchMs === "number" && Number.isFinite(result.fetchMs);
  const hasWait = typeof result.waitMs === "number" && Number.isFinite(result.waitMs);
  const hasRequests = typeof result.requests === "number" && Number.isFinite(result.requests);
  if (!hasFetch && !hasWait && !hasRequests) return;
  const ms = hasFetch ? Math.max(0, result.fetchMs ?? 0) : 0;
  const waitMs = hasWait ? Math.max(0, result.waitMs ?? 0) : 0;
  const requests = hasRequests ? Math.max(0, Math.round(result.requests ?? 0)) : 1;
  meter.add(ms, requests, waitMs);
}

export async function callSourceOp(
  ctx: SourceContext,
  args: Record<string, unknown>,
  meter?: RequestMeter,
): Promise<unknown> {
  const requestArgs = meter?.roundId === undefined ? args : { ...args, statsRound: meter.roundId };
  const result = (await ctx.invoke(requestArgs)) as SourceOpResult | null | undefined;
  if (result !== null && result !== undefined) recordMeter(meter, result);
  if (result === null || result === undefined || result.ok !== true) {
    throw failureError(result);
  }
  return result.body;
}

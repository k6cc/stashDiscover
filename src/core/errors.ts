/**
 * 错误分类与面向用户的一句话文案。
 *
 * 规矩（architecture.md 硬规则 5）：失败要有话说 —— 「连不上服务端」「源站取数失败」
 * 「限流退避」三类分开，不把 `Failed to fetch` 这种原文抛给用户。
 */
import { tc } from "./i18n";

/**
 * 错误分类（粒度与原版 `ssdKind` 对齐，见 `discover.js` 的 ERR_KIND_TEXT）：
 *   `auth` 401/403 · `rate-limit` 429 · `blocked` 源站拒绝（其它非 2xx）·
 *   `graphql` 源接口返回 errors · `parse` 响应不是 JSON · `timeout` 超时 ·
 *   `unreachable` 连不上 · `source` 源站侧兜底 · `unknown` 其它。
 */
export type ErrorKind =
  | "unreachable"
  | "source"
  | "rate-limit"
  | "timeout"
  | "auth"
  | "blocked"
  | "graphql"
  | "parse"
  | "unknown";

/** 带分类的错误：抛出方在边界上就分好类，UI 只负责取文案 */
export class AppError extends Error {
  readonly kind: ErrorKind;
  /** HTTP 状态码（有的话），重试判定与日志用 */
  readonly status: number | undefined;
  /** 源站要求的等待毫秒（`Retry-After`），限流退避用 */
  readonly retryAfterMs: number | undefined;
  /** 响应正文（只截一段，422 的 per_page 上限要从里面学） */
  readonly body: string | undefined;

  constructor(
    kind: ErrorKind,
    message: string,
    options?: { cause?: unknown; status?: number; retryAfterMs?: number; body?: string },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AppError";
    this.kind = kind;
    this.status = options?.status;
    this.retryAfterMs = options?.retryAfterMs;
    this.body = options?.body;
  }
}

/** `Retry-After` 有两种格式：秒数，或 HTTP-date。解析不出返回 undefined */
export function parseRetryAfter(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number.parseInt(text, 10) * 1000;
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - now);
}

const TEXTS: Record<ErrorKind, { zh: string; en: string }> = {
  unreachable: {
    zh: "连不上 Stash 服务端，检查实例是否在跑",
    en: "Can't reach the Stash server — is the instance running?",
  },
  source: {
    zh: "源站取数失败，稍后重试",
    en: "The source returned an error — try again later",
  },
  "rate-limit": {
    zh: "源站限流中，已自动放慢并重试",
    en: "The source is rate limiting us — slowing down and retrying",
  },
  timeout: {
    zh: "请求超时，网络可能不稳定",
    en: "The request timed out — the network may be unstable",
  },
  auth: {
    zh: "鉴权失败，检查 API Key 是否有效",
    en: "Authentication failed — check the API key",
  },
  blocked: {
    zh: "请求被源拒绝",
    en: "Rejected by the source",
  },
  graphql: {
    zh: "源接口返回错误",
    en: "The source API returned an error",
  },
  parse: {
    zh: "源返回了无法解析的响应",
    en: "Bad response from the source",
  },
  unknown: {
    zh: "出了点问题，稍后重试",
    en: "Something went wrong — try again later",
  },
};

/** 给用户看的这一句（中英各一份，按当前 locale 取） */
export function errorMessage(kind: ErrorKind): string {
  const text = TEXTS[kind];
  return tc(text.zh, text.en);
}

export function errorText(kind: ErrorKind): { zh: string; en: string } {
  return TEXTS[kind];
}

/** 源站查询失败行/提示条用的短标签（原版 BOX_ERR_TEXT 同口径） */
export function boxErrorText(kind: ErrorKind): string {
  switch (kind) {
    case "timeout":
      return tc("请求超时", "Timed out");
    case "unreachable":
      return tc("无法连接", "Unreachable");
    case "auth":
      return tc("鉴权失败", "Auth failed");
    case "rate-limit":
      return tc("源正在限流", "Rate limited");
    case "blocked":
      return tc("请求被拒绝", "Rejected");
    case "graphql":
      return tc("接口报错", "API error");
    case "parse":
      return tc("响应异常", "Bad response");
    default:
      return tc("未知错误", "Unknown error");
  }
}

/** 限流文案：源给了 Retry-After 就把秒数带上 */
export function rateLimitMessage(error: AppError): string {
  if (error.kind !== "rate-limit") return errorMessage(error.kind);
  const seconds =
    error.retryAfterMs === undefined ? null : Math.max(1, Math.ceil(error.retryAfterMs / 1000));
  if (seconds === null) {
    return tc("被限流，稍后重试", "Rate limited — try again shortly");
  }
  return tc("被限流，" + seconds + " 秒后重试", "Rate limited — retry in " + seconds + "s");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 把任意抛出来的东西归到各类里；顺序即优先级 */
export function classifyError(error: unknown): ErrorKind {
  if (error instanceof AppError) return error.kind;

  if (isRecord(error)) {
    const status = error.status;
    if (typeof status === "number") {
      if (status === 401 || status === 403) return "auth";
      if (status === 429) return "rate-limit";
      // 其它非 2xx：源站拒绝（原版 `blocked`），不是网络层问题
      if (status >= 400) return "blocked";
    }
    const name = error.name;
    if (name === "AbortError" || name === "TimeoutError") return "timeout";
  }

  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return "unreachable";
  }
  if (/abort|timeout|timed out/i.test(message)) return "timeout";
  // GraphQL 的错误数组在上层已经被拼成字符串抛出（`graphql: ...`）
  if (/^graphql[:\s]/i.test(message)) return "graphql";
  if (/non-json|unexpected token|json/i.test(message)) return "parse";
  if (/graphql|errors/i.test(message)) return "graphql";

  return "unknown";
}

/**
 * 严重度：一个模块依赖多份数据时，取最严重的一条当正文（原版 `mergeErr` 的 rank）。
 * 3.0 现有模块都只依赖单个数据集，这个表先给诊断与将来合并用。
 */
export function errorSeverity(kind: ErrorKind): number {
  switch (kind) {
    case "auth":
      return 6;
    case "rate-limit":
      return 5;
    case "blocked":
      return 4;
    case "graphql":
      return 3;
    case "parse":
      return 2;
    case "timeout":
      return 2;
    case "unreachable":
      return 1;
    default:
      return 0;
  }
}

/** 兜底：给任何错误一句能读的话 */
export function describeError(error: unknown): string {
  return errorMessage(classifyError(error));
}

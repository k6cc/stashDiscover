/**
 * 错误分类与面向用户的一句话文案。
 *
 * 规矩（architecture.md 硬规则 5）：失败要有话说 —— 「连不上服务端」「源站取数失败」
 * 「限流退避」三类分开，不把 `Failed to fetch` 这种原文抛给用户。
 */
import { tc } from "./i18n";

export type ErrorKind = "unreachable" | "source" | "rate-limit" | "timeout" | "auth" | "unknown";

/** 带分类的错误：抛出方在边界上就分好类，UI 只负责取文案 */
export class AppError extends Error {
  readonly kind: ErrorKind;

  constructor(kind: ErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AppError";
    this.kind = kind;
  }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 把任意抛出来的东西归到五类里；顺序即优先级 */
export function classifyError(error: unknown): ErrorKind {
  if (error instanceof AppError) return error.kind;

  if (isRecord(error)) {
    const status = error.status;
    if (typeof status === "number") {
      if (status === 401 || status === 403) return "auth";
      if (status === 429) return "rate-limit";
      if (status >= 400) return "source";
    }
    const name = error.name;
    if (name === "AbortError" || name === "TimeoutError") return "timeout";
  }

  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return "unreachable";
  }
  if (/abort|timeout|timed out/i.test(message)) return "timeout";
  // GraphQL 的错误数组在上层已经被拼成字符串抛出，这里按「源站取数失败」归类
  if (/graphql|errors/i.test(message)) return "source";

  return "unknown";
}

/** 兜底：给任何错误一句能读的话 */
export function describeError(error: unknown): string {
  return errorMessage(classifyError(error));
}

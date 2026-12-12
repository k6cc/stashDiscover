/**
 * 详情页 tab 的扫描预算（纯逻辑）：
 *   · 单页最多 15 秒；
 *   · 一次扫描（可能多源、多页）最多 45 秒；
 *   · 单个源最多翻 50 页。
 *
 * 预算到点不是错误：把已经取到的片照常交给 UI，状态行说明「已到上限」。
 * 时钟由调用方注入，单测里不需要真等待。
 */
import { TAB_PAGE_TIMEOUT_MS, TAB_SCAN_BUDGET_MS } from "../core/timeouts";

export const SCAN_PAGE_TIMEOUT_MS = TAB_PAGE_TIMEOUT_MS;
export const SCAN_TOTAL_BUDGET_MS = TAB_SCAN_BUDGET_MS;
export const SCAN_MAX_PAGES = 50;

export interface ScanBudgetOptions {
  /** 多个源共用同一个截止时间；不传则从创建时起算 45 秒 */
  deadline?: number;
  maxPages?: number;
}

export interface ScanBudget {
  readonly deadline: number;
  readonly maxPages: number;
  /** 已经开始取数的页数（不是已成功的页数） */
  pagesStarted(): number;
  /** 剩余毫秒；到点后为 0 */
  remaining(now?: number): number;
  expired(now?: number): boolean;
  /** 单页超时 = min(15s, 剩余预算) */
  pageTimeout(now?: number): number;
  /** 取下一页页码；到点或翻满返回 null */
  nextPage(now?: number): number | null;
}

export function createScanBudget(
  now: () => number = () => Date.now(),
  options: ScanBudgetOptions = {},
): ScanBudget {
  const deadline = options.deadline ?? now() + SCAN_TOTAL_BUDGET_MS;
  const maxPages = Math.max(1, Math.trunc(options.maxPages ?? SCAN_MAX_PAGES));
  let started = 0;

  const remaining = (at = now()): number => Math.max(0, deadline - at);
  const expired = (at = now()): boolean => remaining(at) === 0;

  return {
    deadline,
    maxPages,
    pagesStarted: () => started,
    remaining,
    expired,
    pageTimeout(at = now()): number {
      return Math.min(SCAN_PAGE_TIMEOUT_MS, remaining(at));
    },
    nextPage(at = now()): number | null {
      if (started >= maxPages) return null;
      if (remaining(at) === 0) return null;
      started += 1;
      return started;
    },
  };
}

/** 扫描预算：单页 15s / 总 45s / 单源 50 页，以及到点后的收尾行为 */
import { describe, expect, it } from "vitest";
import {
  SCAN_MAX_PAGES,
  SCAN_PAGE_TIMEOUT_MS,
  SCAN_TOTAL_BUDGET_MS,
  createScanBudget,
} from "../../../src/domain/scan-budget";

function clock(start = 1_000_000) {
  let at = start;
  return {
    now: () => at,
    advance(ms) {
      at += ms;
    },
  };
}

describe("扫描预算", () => {
  it("初始：45 秒预算、单页 15 秒、第一页", () => {
    const time = clock();
    const budget = createScanBudget(time.now);
    expect(budget.remaining()).toBe(SCAN_TOTAL_BUDGET_MS);
    expect(budget.expired()).toBe(false);
    expect(budget.pageTimeout()).toBe(SCAN_PAGE_TIMEOUT_MS);
    expect(budget.nextPage()).toBe(1);
    expect(budget.pagesStarted()).toBe(1);
  });

  it("剩余不足 15 秒时，单页超时压到剩余预算", () => {
    const time = clock();
    const budget = createScanBudget(time.now);
    time.advance(40_000);
    expect(budget.remaining()).toBe(5_000);
    expect(budget.pageTimeout()).toBe(5_000);
    expect(budget.nextPage()).toBe(1);
  });

  it("到点：不再翻页，已开始的页数不增加", () => {
    const time = clock();
    const budget = createScanBudget(time.now);
    time.advance(SCAN_TOTAL_BUDGET_MS);
    expect(budget.expired()).toBe(true);
    expect(budget.remaining()).toBe(0);
    expect(budget.pageTimeout()).toBe(0);
    expect(budget.nextPage()).toBeNull();
    expect(budget.pagesStarted()).toBe(0);
  });

  it("单源最多 50 页：第 51 页返回 null", () => {
    const budget = createScanBudget(() => 0);
    for (let page = 1; page <= SCAN_MAX_PAGES; page += 1) {
      expect(budget.nextPage()).toBe(page);
    }
    expect(budget.nextPage()).toBeNull();
    expect(budget.pagesStarted()).toBe(SCAN_MAX_PAGES);
  });

  it("多源共用截止时间：后创建的预算也按同一个 deadline 算", () => {
    const time = clock();
    const deadline = time.now() + 10_000;
    const first = createScanBudget(time.now, { deadline });
    time.advance(6_000);
    const second = createScanBudget(time.now, { deadline });
    expect(first.remaining()).toBe(4_000);
    expect(second.remaining()).toBe(4_000);
    time.advance(4_000);
    expect(second.expired()).toBe(true);
  });

  it("maxPages 可调，至少一页", () => {
    const budget = createScanBudget(() => 0, { maxPages: 2 });
    expect(budget.nextPage()).toBe(1);
    expect(budget.nextPage()).toBe(2);
    expect(budget.nextPage()).toBeNull();
    const single = createScanBudget(() => 0, { maxPages: 0 });
    expect(single.nextPage()).toBe(1);
    expect(single.nextPage()).toBeNull();
  });
});

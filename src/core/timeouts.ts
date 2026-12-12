/**
 * 超时分档：发现页与详情页 tab 是两套口径，**不许互相顶替**。
 *
 * 发现页要一次拉多个数据集，给得宽（20s 常规 / 35s 重查询）；
 * 详情页 tab 是单页查询，15s 就够，整体扫描另有 45s 总预算。
 * 单个调用还有 45s 总预算（含退避与重试里的每次尝试），到点即放弃。
 */

/** 发现页常规数据集 */
export const DISCOVERY_TIMEOUT_MS = 20_000;
/** 发现页重查询（演员批次、带演员头像的批量） */
export const DISCOVERY_HEAVY_TIMEOUT_MS = 35_000;
/** 详情页 tab 单页 */
export const TAB_PAGE_TIMEOUT_MS = 15_000;
/** 详情页 tab 一次扫描（多页）的总预算 */
export const TAB_SCAN_BUDGET_MS = 45_000;
/** 单次调用的总预算（含等待与重试） */
export const RETRY_BUDGET_MS = 45_000;
/** 候选端点的单次探测上限：别把首屏拖久 */
export const ENDPOINT_PROBE_TIMEOUT_MS = 8_000;
/** 候选端点全试不通后，10 分钟内不再试 */
export const ENDPOINT_BAD_TTL_MS = 10 * 60 * 1000;

export function discoveryTimeout(heavy = false): number {
  return heavy ? DISCOVERY_HEAVY_TIMEOUT_MS : DISCOVERY_TIMEOUT_MS;
}

export function tabPageTimeout(): number {
  return TAB_PAGE_TIMEOUT_MS;
}

export function tabScanBudget(): number {
  return TAB_SCAN_BUDGET_MS;
}

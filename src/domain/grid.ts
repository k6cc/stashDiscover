/**
 * 卡片网格的列数口径（纯逻辑）。
 *
 * 照原版 `layoutCardGrid()`（stashDiscover.js:7705）：
 *   maxUsable = 容器宽 − 30；cols = ceil(maxUsable / zoomWidths[zoom])
 *   卡片宽 = maxUsable / cols − 10（卡片各带 5px，等价于 10px 间距）
 * 窄屏（视口 ≤576）原生 Stash 卡片是单列全宽，只对详情页 tab 成立。
 */

/** 原版 ZOOM_WIDTHS：滑块 0-3 对应的期望卡宽 */
export const ZOOM_WIDTHS = [280, 340, 480, 640] as const;

/** 网格还看不见时的兜底列数（原版同样等 activateTab 补排） */
export const FALLBACK_COLUMNS = 1;

export function zoomWidth(zoom: number): number {
  const index = Math.min(ZOOM_WIDTHS.length - 1, Math.max(0, Math.trunc(zoom)));
  return ZOOM_WIDTHS[index] ?? 340;
}

/**
 * 这个容器在这个视口下排几列。
 *
 * - 视口 ≤576：详情页 tab 里原生卡片是单列全宽（原版 narrowNative 分支）
 * - 容器宽 <200：pane 还没显示，先按 1 列，等激活后再排
 */
export function cardColumns(containerWidth: number, zoom: number, viewportWidth: number): number {
  if (viewportWidth <= 576) return FALLBACK_COLUMNS;
  if (containerWidth < 200) return FALLBACK_COLUMNS;
  const usable = Math.max(120, containerWidth - 30);
  return Math.max(1, Math.ceil(usable / zoomWidth(zoom)));
}

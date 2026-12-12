/** 工作室详情页：注入「发现」tab（含 box 层级母厂牌匹配，P10 接上）。 */
import { startPanelTab } from "./tab";

export function startStudioTab(): () => void {
  return startPanelTab({
    pathPattern: /\/studios?\/(\d+)/,
    excludePattern: /\/(edit|update|delete|merge)(\/|$)/,
    navSelectors: [".studio-tabs .nav-tabs", ".nav-tabs"],
  });
}

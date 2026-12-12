/** 工作室详情页：注入「发现」tab（含子厂牌与 box 母厂牌层级匹配）。 */
import { startPanelTab } from "./tab";
import { mountPanel } from "./view";

export function startStudioTab(): () => void {
  return startPanelTab({
    pathPattern: /\/studios?\/(\d+)/,
    excludePattern: /\/(edit|update|delete|merge)(\/|$)/,
    navSelectors: [".studio-tabs .nav-tabs", ".nav-tabs"],
    render: (pane, id) => mountPanel(pane, "studio", id),
  });
}

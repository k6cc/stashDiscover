/** 演员详情页：注入「发现」tab（多源合并 + 未关联时按名字查找）。 */
import { startPanelTab } from "./tab";
import { mountPanel } from "./view";

export function startPerformerTab(): () => void {
  return startPanelTab({
    pathPattern: /\/performers?\/(\d+)/,
    excludePattern: /\/(edit|update|delete|merge)(\/|$)/,
    navSelectors: [".performer-tabs .nav-tabs", ".nav-tabs"],
    render: (pane, id) => mountPanel(pane, "performer", id),
  });
}

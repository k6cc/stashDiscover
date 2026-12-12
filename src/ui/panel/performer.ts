/** 演员详情页：注入「发现」tab（多源合并与编号查找在 P10 接上）。 */
import { startPanelTab } from "./tab";

export function startPerformerTab(): () => void {
  return startPanelTab({
    pathPattern: /\/performers?\/(\d+)/,
    excludePattern: /\/(edit|update|delete|merge)(\/|$)/,
    navSelectors: [".performer-tabs .nav-tabs", ".nav-tabs"],
  });
}

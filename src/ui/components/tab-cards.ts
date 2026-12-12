/**
 * 详情页 tab 里的卡片：复用发现页的场景卡，去掉跨模块跳转。
 *
 * 这里不传 onPerformer —— 演员/工作室详情本来就在当前页，卡片上再跳一次只会把
 * 用户带到另一个实体；卡片点击只开场景详情弹窗。
 */
import type { SceneItem } from "../../domain/scene";
import { buildSceneCard } from "../cards/scene-card";
import { openSceneDialog } from "../dialogs/scene-dialog";
import { el } from "../dom";

export interface PanelCardGridOptions {
  /** 多源时给卡片加源名角标 */
  sourceNameOf?: (host: string) => string;
}

export function panelCardGrid(
  items: readonly SceneItem[],
  today: string,
  options: PanelCardGridOptions = {},
): HTMLElement {
  const grid = el("div", "ssd-card-grid ssd-panel-grid");
  grid.dataset.csize = "1";
  for (const item of items) {
    const boxName = options.sourceNameOf?.(item.host) ?? "";
    grid.appendChild(
      buildSceneCard({
        item,
        selecting: false,
        selected: false,
        today,
        ...(boxName === "" ? {} : { boxName }),
        onOpen: (scene: SceneItem) => openSceneDialog(scene),
        onToggleSelect: () => undefined,
      }),
    );
  }
  return grid;
}

/**
 * 详情页 tab 里的卡片网格：复用发现页的 `buildSceneCard`，保留 tab 自己的
 * 原版 zoom 宽度布局与源名角标位置。列表模式走发现页同一份 `sceneRows`。
 */
import type { SceneItem } from "../../domain/scene";
import { buildSceneCard } from "../cards/scene-card";
import { openSceneDialog } from "../dialogs/scene-dialog";
import { el } from "../dom";

export interface PanelCardGridOptions {
  /** 多源时给卡片加源名角标 */
  sourceNameOf?: (host: string) => string;
  /** 每张卡所属源的本地已关联演员映射 */
  localIdsOf?: (item: SceneItem) => ReadonlyMap<string, string> | undefined;
  onPerformer?: (item: SceneItem, performerId: string) => void;
  selecting?: boolean;
  isSelected?: (item: SceneItem) => boolean;
  onToggleSelect?: (item: SceneItem) => void;
  /** 卡片大小 0-3（原版 zoom，默认 1） */
  zoom?: number;
  /** 覆盖卡片点击行为（详情页发现 tab 用来挂原版详情弹窗动作） */
  onOpen?: (item: SceneItem, anchor?: HTMLElement) => void;
  /** 已入库蓝标点击：打开本地副本 */
  onOpenLocal?: (item: SceneItem) => void;
  /** 按标题认领的卡片：把当前源编号补写进本地场景 */
  onAddSourceId?: (item: SceneItem) => Promise<void>;
  canAddSourceId?: (item: SceneItem) => boolean;
  /** 已订阅补档：卡片显示「已订阅」角标 */
  isSubscribed?: (item: SceneItem) => boolean;
}

export function panelCardGrid(
  items: readonly SceneItem[],
  today: string,
  options: PanelCardGridOptions = {},
): HTMLElement {
  const grid = el("div", "ssd-card-grid");
  grid.dataset.zoom = String(options.zoom ?? 1);
  const selecting = options.selecting === true;
  for (const item of items) {
    const boxName = options.sourceNameOf?.(item.host) ?? "";
    const localIds = options.localIdsOf?.(item);
    const card = buildSceneCard({
      item,
      selecting,
      selected: selecting && options.isSelected?.(item) === true,
      today,
      ...(boxName === "" ? {} : { boxName }),
      ...(localIds === undefined ? {} : { localIds }),
      subscribed: options.isSubscribed?.(item) === true,
      ...(options.onPerformer === undefined
        ? {}
        : {
            onPerformer: (scene: SceneItem, performerId: string) =>
              options.onPerformer?.(scene, performerId),
          }),
      onOpen: (scene: SceneItem, anchor?: HTMLElement) => {
        if (options.onOpen !== undefined) {
          options.onOpen(scene, anchor);
          return;
        }
        openSceneDialog(scene, anchor === undefined ? {} : { anchor });
      },
      ...(options.onOpenLocal === undefined
        ? {}
        : { onOpenLocal: (scene: SceneItem) => options.onOpenLocal?.(scene) }),
      ...(options.onAddSourceId === undefined
        ? {}
        : { onAddSourceId: (scene: SceneItem) => options.onAddSourceId?.(scene) as Promise<void> }),
      ...(options.canAddSourceId === undefined
        ? {}
        : { canAddSourceId: (scene: SceneItem) => options.canAddSourceId?.(scene) === true }),
      onToggleSelect: (scene: SceneItem) => options.onToggleSelect?.(scene),
    }) as HTMLElement & { __ssdItem?: SceneItem };
    card.classList.add("zoom-" + String(options.zoom ?? 1));
    // 详情页发现 tab 复刻原版卡片：源名徽章是 .video-section 的直接子元素（左下角绿色小标）；
    // 其余默认徽章（预告等）仍留在 .ssd-badges 封面徽章区，不能连容器一起删掉
    const badges = card.querySelector(".ssd-badges");
    if (badges !== null) {
      const badgeSpan = badges.querySelector(".ssd-overlay-box");
      const videoSection = card.querySelector(".video-section");
      if (badgeSpan !== null && videoSection !== null) {
        videoSection.insertBefore(badgeSpan, videoSection.firstChild);
      }
      if (badges.childElementCount === 0) badges.remove();
    }
    card.__ssdItem = item;
    grid.appendChild(card);
  }
  return grid;
}

/**
 * 详情页 tab 里的卡片 / 列表行：复用发现页的视觉，去掉跨实体跳转。
 *
 * 卡片点击只开场景详情弹窗；多选态下点击（或勾选框）切换选中。
 */
import { tc } from "../../core/i18n";
import type { SceneItem } from "../../domain/scene";
import { buildSceneCard } from "../cards/scene-card";
import { openSceneDialog } from "../dialogs/scene-dialog";
import { el } from "../dom";

export interface PanelCardGridOptions {
  /** 多源时给卡片加源名角标 */
  sourceNameOf?: (host: string) => string;
  selecting?: boolean;
  isSelected?: (item: SceneItem) => boolean;
  onToggleSelect?: (item: SceneItem) => void;
  /** 卡片大小 0-3（原版 zoom，默认 1） */
  zoom?: number;
  /** 覆盖卡片点击行为（详情页发现 tab 用来挂原版详情弹窗动作） */
  onOpen?: (item: SceneItem, anchor?: HTMLElement) => void;
}

export function panelCardGrid(
  items: readonly SceneItem[],
  today: string,
  options: PanelCardGridOptions = {},
): HTMLElement {
  const grid = el("div", "ssd-card-grid ssd-panel-grid");
  grid.dataset.csize = "1";
  grid.dataset.zoom = String(options.zoom ?? 1);
  const selecting = options.selecting === true;
  for (const item of items) {
    const boxName = options.sourceNameOf?.(item.host) ?? "";
    const card = buildSceneCard({
      item,
      selecting,
      selected: selecting && options.isSelected?.(item) === true,
      today,
      ...(boxName === "" ? {} : { boxName }),
      onOpen: (scene: SceneItem, anchor?: HTMLElement) => {
        if (options.onOpen !== undefined) {
          options.onOpen(scene, anchor);
          return;
        }
        openSceneDialog(scene, anchor === undefined ? {} : { anchor });
      },
      onToggleSelect: (scene: SceneItem) => options.onToggleSelect?.(scene),
    }) as HTMLElement & { __ssdItem?: SceneItem };
    card.__ssdItem = item;
    grid.appendChild(card);
  }
  return grid;
}

export interface PanelRowOptions {
  selecting?: boolean;
  isSelected?: (item: SceneItem) => boolean;
  onToggleSelect?: (item: SceneItem) => void;
  onOpen?: (item: SceneItem, anchor?: HTMLElement) => void;
}

/** 列表模式：与发现页的行式列表同一套 class（列宽、字号、徽章都跟主题走） */
export function panelSceneRows(
  items: readonly SceneItem[],
  today: string,
  options: PanelRowOptions = {},
): HTMLElement {
  const rows = el("div", "ssd-dp-rows is-list");
  rows.dataset.csize = "1";
  const selecting = options.selecting === true;
  for (const item of items) {
    const selected = selecting && options.isSelected?.(item) === true;
    const row = el("article", "ssd-dp-row") as HTMLElement & { __ssdItem?: SceneItem };
    row.__ssdItem = item;
    row.classList.toggle("is-selecting", selecting);
    row.classList.toggle("is-selected", selected);
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", item.title || item.code || tc("场景", "Scene"));

    const check = el("span", "ssd-scene-card-check");
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", selected ? "true" : "false");
    check.addEventListener("click", (event) => {
      event.stopPropagation();
      options.onToggleSelect?.(item);
    });
    row.appendChild(check);

    const date = el("span", "ssd-dp-row-date");
    date.textContent = item.releaseDate || "—";
    const main = el("div", "ssd-dp-row-main");
    const title = el("div", "ssd-dp-row-title");
    title.textContent = item.title || item.code || tc("无标题", "Untitled");
    const meta = el("div", "ssd-dp-row-meta");
    meta.textContent = [
      item.code,
      item.studio,
      item.performers
        .map((performer) => performer.name)
        .filter(Boolean)
        .join(" / "),
    ]
      .filter((text) => text !== "")
      .join(" · ");
    const tags = el("div", "ssd-dp-row-tags");
    tags.textContent = item.tags.slice(0, 8).join(" · ");
    main.append(title, meta, tags);
    row.append(date, main);

    if (item.releaseDate !== "" && item.releaseDate > today) {
      const badge = el("span", "ssd-dp-row-badge");
      badge.textContent = tc("预告", "Preview");
      row.appendChild(badge);
    }

    const openRow = (): void => {
      if (options.onOpen !== undefined) options.onOpen(item, row);
      else openSceneDialog(item, { anchor: row });
    };
    row.addEventListener("click", () => {
      if (selecting) options.onToggleSelect?.(item);
      else openRow();
    });
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (selecting) options.onToggleSelect?.(item);
      else openRow();
    });
    rows.appendChild(row);
  }
  return rows;
}

/**
 * 详情页 tab 里的卡片 / 列表行：复用发现页的视觉，去掉跨实体跳转。
 *
 * 卡片点击只开场景详情弹窗；多选态下点击（或勾选框）切换选中。
 */
import { tc } from "../../core/i18n";
import { formatDuration } from "../../domain/format";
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
  const grid = el("div", "ssd-card-grid");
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
    card.classList.add("zoom-" + String(options.zoom ?? 1));
    // 详情页发现 tab 复刻原版卡片：源名徽章是 .video-section 的直接子元素（左下角绿色小标）
    const badges = card.querySelector(".ssd-badges");
    if (badges !== null) {
      const badgeSpan = badges.querySelector(".ssd-overlay-box");
      const videoSection = card.querySelector(".video-section");
      if (badgeSpan !== null && videoSection !== null) {
        videoSection.insertBefore(badgeSpan, videoSection.firstChild);
      }
      badges.remove();
    }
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

export interface PanelTableOptions extends PanelRowOptions {
  /** 源站端点：列表标题同原版，新标签打开源站场景页 */
  endpointOf?: (item: SceneItem) => string;
}

function sourceSceneUrl(endpoint: string, id: string): string {
  if (endpoint === "") return "javascript:void(0)";
  const base = endpoint.replace(/\/graphql\/?$/i, "").replace(/\/+$/, "");
  if (base === "") return "javascript:void(0)";
  return base + "/scenes/" + encodeURIComponent(id);
}

/** 列表模式：1:1 复刻原版 native .table-list.scene-table 8 列（无多选列） */
export function panelSceneTable(
  items: readonly SceneItem[],
  today: string,
  options: PanelTableOptions = {},
): HTMLElement {
  const wrap = el("div", "table-list scene-table ssd-scene-table");
  const table = el("table", "table table-striped table-bordered");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  const cols: [string, string][] = [
    ["cover_image", tc("封面图片", "Cover")],
    ["title", tc("标题", "Title")],
    ["date", tc("日期", "Date")],
    ["scene_code", tc("工作室代码", "Studio Code")],
    ["duration", tc("时长", "Duration")],
    ["studio", tc("工作室", "Studio")],
    ["performers", tc("演员", "Performers")],
    ["tags", tc("标签", "Tags")],
  ];
  for (const [key, label] of cols) {
    const th = el("th", key + "-head", label);
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  const borderRow = document.createElement("tr");
  const borderTh = el("th", "border-row");
  borderTh.colSpan = 100;
  borderRow.appendChild(borderTh);
  thead.appendChild(borderRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  const selecting = options.selecting === true;
  for (const item of items) {
    const selected = selecting && options.isSelected?.(item) === true;
    const tr = el("tr") as HTMLElement & { __ssdItem?: SceneItem };
    tr.__ssdItem = item;
    tr.classList.toggle("is-sel", selected);
    tr.classList.toggle("is-selecting", selecting);

    const coverTd = el("td", "cover_image-data");
    const coverLink = document.createElement("a");
    coverLink.href = "javascript:void(0)";
    coverLink.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (selecting) options.onToggleSelect?.(item);
      else if (options.onOpen !== undefined) options.onOpen(item, tr);
      else openSceneDialog(item, { anchor: tr });
    });
    if (item.images.length > 0) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.className = "image-thumbnail";
      img.alt = item.title || item.code || "";
      img.src = item.images[0] ?? "";
      coverLink.appendChild(img);
    }
    coverTd.appendChild(coverLink);
    if (selecting) {
      const check = el("span", "ssd-dp-selbox");
      check.addEventListener("click", (event) => {
        event.stopPropagation();
        options.onToggleSelect?.(item);
      });
      coverTd.appendChild(check);
    }
    tr.appendChild(coverTd);

    const titleTd = el("td", "title-data");
    const titleLink = document.createElement("a");
    titleLink.href = sourceSceneUrl(options.endpointOf?.(item) ?? "", item.id);
    titleLink.target = "_blank";
    titleLink.rel = "noopener noreferrer";
    titleLink.title = item.title || item.code || "";
    titleLink.addEventListener("click", (event) => event.stopPropagation());
    const titleSpan = el(
      "span",
      "ellips-data",
      item.title || item.code || tc("无标题", "Untitled"),
    );
    titleLink.appendChild(titleSpan);
    titleTd.appendChild(titleLink);
    tr.appendChild(titleTd);

    tr.appendChild(el("td", "date-data", item.releaseDate || ""));
    tr.appendChild(el("td", "scene_code-data", item.code || ""));
    tr.appendChild(el("td", "duration-data", item.duration ? formatDuration(item.duration) : ""));

    const studioTd = el("td", "studio-data");
    if (item.studio !== "") studioTd.appendChild(el("span", "ellips-data", item.studio));
    tr.appendChild(studioTd);

    const perfTd = el("td", "performers-data");
    const perfUl = el("ul", "comma-list overflowable");
    for (const performer of item.performers) {
      if (performer.name === "") continue;
      const li = document.createElement("li");
      li.appendChild(el("span", "", performer.name));
      perfUl.appendChild(li);
    }
    perfTd.appendChild(perfUl);
    tr.appendChild(perfTd);

    const tagTd = el("td", "tags-data");
    const tagUl = el("ul", "comma-list overflowable");
    for (const tag of item.tags) {
      if (tag === "") continue;
      const li = document.createElement("li");
      li.appendChild(el("span", "", tag));
      tagUl.appendChild(li);
    }
    tagTd.appendChild(tagUl);
    tr.appendChild(tagTd);

    tr.addEventListener("click", () => {
      if (selecting) options.onToggleSelect?.(item);
      else if (options.onOpen !== undefined) options.onOpen(item, tr);
      else openSceneDialog(item, { anchor: tr });
    });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  void today;
  return wrap;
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

/**
 * 场景卡：外套 Stash 原生 `.scene-card.grid-card.card`，
 * 主题（Flexoki / Sticky / Refract…）能直接作用到封面、标题、浮层；我们只加
 * `ssd-scene-card` 与自己的角标/徽章。
 *
 * 从上到下：封面（16:9、懒加载、失败占位）→ 角标（源 / 已忽略 / 在库 / 名次 / 预告）
 * → 标题（两行截断）→ 日期 + 简介 → 标签数 / 演员数。
 * 演员头像与浮窗在 `performer-pop.ts`（本地演员头像直读库内，外部演员按需补取）。
 */
import { tc } from "../../core/i18n";
import { formatDuration, localDate } from "../../domain/format";
import type { PerformerRef, SceneItem } from "../../domain/scene";
import { mountCover } from "../components/cover";
import { confirmLinkSourceId } from "../components/link-source";
import { el } from "../dom";
import { ICONS } from "../icons";
import {
  ignoredBadge,
  libraryBadge,
  previewBadge,
  previewDaysBadge,
  rankBadge,
  sourceBadge,
  subscribedBadge,
} from "./overlays";
import { attachPerformerPopover, attachTagPopover } from "./performer-pop";

export interface SceneCardOptions {
  item: SceneItem;
  selecting: boolean;
  selected: boolean;
  onOpen(item: SceneItem, anchor?: HTMLElement): void;
  onToggleSelect(item: SceneItem): void;
  /** 已入库蓝标点击：打开本地副本 */
  onOpenLocal?(item: SceneItem): void;
  /** 按标题认领的卡片：把当前源编号补写进本地场景 */
  onAddSourceId?(item: SceneItem): Promise<void>;
  /** 是否允许补编号（TPDB 不提供） */
  canAddSourceId?(item: SceneItem): boolean;
  onPerformer?(item: SceneItem, performerId: string): void;
  /** 当前源本地已关联演员：stashId 小写 → 本地演员 id */
  localIds?: ReadonlyMap<string, string>;
  /** 多源时才显示源名角标 */
  boxName?: string;
  /** 只在热门 / 累计热度视图为 true；列表模式由调用方不传 */
  showRank?: boolean;
  today?: string;
  /** 预告角标显示「N 天后」而非「预告」（仅总览预告模块 / 最新-预告 开启） */
  previewDays?: boolean;
  /** 关注演员的未读：卡片画红框 */
  unread?: boolean;
  /** 已订阅补档：显示「已订阅」角标 */
  subscribed?: boolean;
}

function buildCover(item: SceneItem): HTMLElement {
  const preview = el("div", "scene-card-preview");
  mountCover(preview, item.images, {
    className: "scene-card-preview-image",
    alt: item.title || item.code || "",
  });
  return preview;
}

export interface SceneBadgeOptions {
  item: SceneItem;
  showRank?: boolean;
  today?: string;
  previewDays?: boolean;
  boxName?: string;
  /** 已订阅补档：显示「已订阅」角标 */
  subscribed?: boolean;
  onOpenLocal?: (item: SceneItem) => void;
  /** 列表模式：把按标题认领的关联按钮放进徽章行 */
  addSourceIdInBadges?: boolean;
  onAddSourceId?: (item: SceneItem) => Promise<void>;
  canAddSourceId?: (item: SceneItem) => boolean;
  onSourceIdLinked?: () => void;
}

function buildAddSourceIdControl(
  item: SceneItem,
  sourceLabel: string,
  onAddSourceId: (item: SceneItem) => Promise<void>,
  onLinked: () => void,
): HTMLElement {
  const addId = el("button", "minimal btn ssd-inlib-add");
  addId.type = "button";
  addId.innerHTML = ICONS.link;
  const label = tc("关联 " + sourceLabel + " 编号", "Link the " + sourceLabel + " ID");
  addId.title = label;
  addId.setAttribute("aria-label", label);
  addId.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (addId.disabled) return;
    if (!confirmLinkSourceId(item, sourceLabel)) return;
    addId.disabled = true;
    void (async () => {
      try {
        await onAddSourceId(item);
        addId.innerHTML = ICONS.check;
        const doneLabel = tc("已关联", "Linked");
        addId.title = doneLabel;
        addId.setAttribute("aria-label", doneLabel);
        onLinked();
      } catch {
        addId.disabled = false;
        const failLabel = tc("关联失败，再试", "Link failed, retry");
        addId.title = failLabel;
        addId.setAttribute("aria-label", failLabel);
      }
    })();
  });
  const linkWrap = el("div", "ssd-inlib-link");
  linkWrap.appendChild(addId);
  return linkWrap;
}

/** 默认角标：网格卡片放封面左上/左下，列表模式复用挂到标题下方 */
export function buildBadges(options: SceneBadgeOptions): HTMLElement {
  const { item } = options;
  const stack = el("div", "ssd-badges");
  // 角标优先级：多选复选框最高（CSS 让角标整体避让）> 榜单名次 > 其余按原版顺序
  if (options.showRank === true && item.rank !== undefined) {
    const rank = rankBadge(item.rank);
    if (rank !== null) stack.appendChild(rank);
  }
  if (item.ignored === true) stack.appendChild(ignoredBadge());
  if (item.inLib !== undefined) {
    const lib = libraryBadge(item.inLib.how);
    if (options.onOpenLocal !== undefined) {
      lib.classList.add("ssd-owned-link", "ssd-cover-action");
      lib.setAttribute("role", "link");
      lib.tabIndex = 0;
      const openLocal = (event: Event): void => {
        event.preventDefault();
        event.stopPropagation();
        options.onOpenLocal?.(item);
      };
      lib.addEventListener("click", openLocal);
      lib.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        openLocal(event);
      });
    }
    stack.appendChild(lib);
  }
  if (options.subscribed === true) stack.appendChild(subscribedBadge());
  if (
    options.addSourceIdInBadges === true &&
    item.inLib?.how === "title" &&
    options.onAddSourceId !== undefined &&
    options.canAddSourceId?.(item) !== false
  ) {
    const sourceLabel = options.boxName || item.sourceName || "stash-box";
    stack.appendChild(
      buildAddSourceIdControl(item, sourceLabel, options.onAddSourceId, () => {
        if (options.onSourceIdLinked !== undefined) {
          options.onSourceIdLinked();
          return;
        }
        stack.classList.add("ssd-inlib-done");
      }),
    );
  }
  const today = options.today ?? localDate();
  if (item.releaseDate !== "" && item.releaseDate > today) {
    if (options.previewDays === true) {
      const days = Math.round(
        (Date.parse(item.releaseDate + "T00:00:00") - Date.parse(today + "T00:00:00")) / 86400000,
      );
      stack.appendChild(days > 0 ? previewDaysBadge(days) : previewBadge());
    } else {
      stack.appendChild(previewBadge());
    }
  }
  if (options.boxName !== undefined && options.boxName !== "") {
    stack.appendChild(sourceBadge(options.boxName));
  }
  // 原版发现页即使没有角标也保留容器（decorateCard 无条件建），这里同口径
  return stack;
}

export function buildSceneCard(options: SceneCardOptions): HTMLElement {
  const { item } = options;

  const card = el("div", "scene-card grid-card card ssd-scene-card");
  card.tabIndex = 0;
  card.dataset.key = `${item.host}:${item.id}`;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", item.title || item.code || tc("场景", "Scene"));

  const videoSection = el("div", "video-section thumbnail-section");
  videoSection.appendChild(
    buildBadges({
      ...options,
      ...(options.onOpenLocal === undefined ? {} : { onOpenLocal: options.onOpenLocal }),
    }),
  );
  videoSection.appendChild(buildCover(item));

  if (item.studio !== "") {
    const studio = el("div", "studio-overlay");
    const label = el("a", "", "");
    label.href = "javascript:void(0)";
    label.textContent = item.studio;
    studio.appendChild(label);
    videoSection.appendChild(studio);
  }

  const duration = formatDuration(item.duration);
  if (duration !== "") {
    const specs = el("div", "scene-specs-overlay");
    const text = el("span", "overlay-duration");
    text.textContent = duration;
    specs.appendChild(text);
    videoSection.appendChild(specs);
  }
  card.appendChild(videoSection);

  const section = el("div", "card-section");
  const titleLink = document.createElement("a");
  const title = el("h5", "card-section-title flex-aligned");
  const titleText = el("div", "TruncatedText");
  titleText.textContent = item.title || item.code || tc("无标题", "Untitled");
  title.appendChild(titleText);
  titleLink.appendChild(title);
  section.appendChild(titleLink);

  const details = el("div", "scene-card__details");
  if (item.releaseDate !== "") {
    const date = el("span", "scene-card__date");
    date.textContent = item.releaseDate;
    details.appendChild(date);
  }
  if (item.details !== "") {
    const description = el("div", "TruncatedText scene-card__description");
    description.textContent = item.details;
    details.appendChild(description);
  }
  section.appendChild(details);
  card.appendChild(section);

  const sourceLabel = options.boxName || item.sourceName || "stash-box";
  const canAddId =
    item.inLib?.how === "title" &&
    options.onAddSourceId !== undefined &&
    options.canAddSourceId?.(item) !== false;

  if (item.tags.length > 0 || item.performers.length > 0 || canAddId) {
    card.appendChild(document.createElement("hr"));
    const popovers = el("div", "card-popovers btn-group");
    popovers.setAttribute("role", "group");

    if (item.tags.length > 0) {
      const tagCount = el("div", "tag-count");
      const badge = el("button", "minimal btn btn-primary");
      badge.type = "button";
      badge.innerHTML = `${ICONS.tagFilled}<span>${item.tags.length}</span>`;
      badge.setAttribute("aria-label", tc("标签", "Tags"));
      attachTagPopover(badge, item.tags);
      tagCount.appendChild(badge);
      popovers.appendChild(tagCount);
    }

    if (item.performers.length > 0) {
      const perfCount = el("div", "performer-count");
      const badge = el("button", "minimal btn btn-primary");
      badge.type = "button";
      badge.innerHTML = `${ICONS.userFilled}<span>${item.performers.length}</span>`;
      badge.setAttribute("aria-label", tc("出演的演员", "Performers"));
      attachPerformerPopover(badge, item.performers, {
        ...(options.localIds === undefined
          ? {}
          : {
              localIdOf: (performer: PerformerRef) =>
                options.localIds?.get(performer.id.toLowerCase()),
            }),
        ...(options.onPerformer === undefined
          ? {}
          : {
              onPickLocal: (performer: PerformerRef) => options.onPerformer?.(item, performer.id),
            }),
      });
      perfCount.appendChild(badge);
      popovers.appendChild(perfCount);
    }

    if (canAddId && options.onAddSourceId !== undefined) {
      popovers.appendChild(
        buildAddSourceIdControl(item, sourceLabel, options.onAddSourceId, () => {
          card.classList.add("ssd-inlib-done");
        }),
      );
    }
    card.appendChild(popovers);
  }

  // 多选勾：选中集在卡片之外（外壳持有），这里只画状态
  const check = el("span", "ssd-scene-card-check");
  check.setAttribute("role", "checkbox");
  check.title = tc("多选", "Select");
  check.addEventListener("click", (event) => {
    event.stopPropagation();
    options.onToggleSelect(item);
  });
  card.appendChild(check);

  card.classList.toggle("is-selecting", options.selecting);
  card.classList.toggle("is-selected", options.selected);
  card.classList.toggle("ssd-card-new", options.unread === true);
  check.setAttribute("aria-checked", options.selected ? "true" : "false");

  // 原版点击热区：非多选时只有封面和标题打开详情弹窗；多选时整卡任意位置切换选中
  // 读卡片自身的 class 而不是渲染时快照：多选进入/退出可原地切换，不重绘卡片
  card.addEventListener("click", (event) => {
    if (card.classList.contains("is-selecting")) {
      options.onToggleSelect(item);
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) return;
    if (
      target.closest(".video-section") !== null ||
      target.closest(".card-section-title") !== null
    ) {
      options.onOpen(item, card);
    }
  });
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (card.classList.contains("is-selecting")) options.onToggleSelect(item);
    else options.onOpen(item, card);
  });

  return card;
}

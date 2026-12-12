/**
 * 场景卡：结构与旧实现一致 —— 外套 Stash 原生 `.scene-card.grid-card.card`，
 * 主题（Flexoki / Sticky / Refract…）能直接作用到封面、标题、浮层；我们只加
 * `ssd-scene-card` 与自己的角标/徽章。
 *
 * 从上到下：封面（16:9、懒加载、失败占位）→ 角标（源 / 已忽略 / 在库 / 名次 / 预告）
 * → 标题（两行截断）→ 日期 + 简介 → 标签数 / 演员数。
 * 演员头像与浮窗在 `performer-pop.ts`（镜像里没有头像，P10 接库内映射后才有）。
 */
import { tc } from "../../core/i18n";
import { formatDuration, localDate } from "../../domain/format";
import type { PerformerRef, SceneItem } from "../../domain/scene";
import { el } from "../dom";
import { ICONS } from "../icons";
import { createIgnoreBtn } from "../components/ignore-btn";
import { ignoredBadge, libraryBadge, previewBadge, rankBadge, sourceBadge } from "./overlays";
import { attachPerformerPopover } from "./performer-pop";

export interface SceneCardOptions {
  item: SceneItem;
  selecting: boolean;
  selected: boolean;
  onOpen(item: SceneItem): void;
  onToggleSelect(item: SceneItem): void;
  onPerformer?(item: SceneItem, performerId: string): void;
  /** 多源时才显示源名角标 */
  boxName?: string;
  /** 只在热门 / 累计热度视图为 true；列表模式由调用方不传 */
  showRank?: boolean;
  today?: string;
  /** 关注演员的未读：卡片画红框 */
  unread?: boolean;
  isFollowed?(performer: PerformerRef): boolean;
  onToggleFollow?(item: SceneItem, performer: PerformerRef): boolean | Promise<boolean>;
  onIgnore?(item: SceneItem): void;
}

function buildCover(item: SceneItem): HTMLElement {
  const preview = el("div", "scene-card-preview");
  const url = item.images[0] ?? "";
  if (url === "") {
    const empty = el("div", "ssd-card-cover-empty", ICONS.satellite);
    empty.title = tc("源站没有给封面", "No cover on the source");
    preview.appendChild(empty);
    return preview;
  }
  const img = document.createElement("img");
  img.className = "scene-card-preview-image";
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = item.title || item.code || "";
  img.src = url;
  img.addEventListener("error", () => {
    img.remove();
    const empty = el("div", "ssd-card-cover-empty", ICONS.satellite);
    empty.title = tc("封面加载失败", "Cover failed to load");
    preview.appendChild(empty);
  });
  preview.appendChild(img);
  return preview;
}

function buildBadges(options: SceneCardOptions): HTMLElement | null {
  const { item } = options;
  const stack = el("div", "ssd-card-badges");
  if (item.ignored === true) stack.appendChild(ignoredBadge());
  if (item.inLib !== undefined) stack.appendChild(libraryBadge());
  if (options.showRank === true && item.rank !== undefined) {
    const rank = rankBadge(item.rank);
    if (rank !== null) stack.appendChild(rank);
  }
  const today = options.today ?? localDate();
  if (item.releaseDate !== "" && item.releaseDate > today) stack.appendChild(previewBadge());
  if (options.boxName !== undefined && options.boxName !== "") {
    stack.appendChild(sourceBadge(options.boxName));
  }
  return stack.childElementCount === 0 ? null : stack;
}

export function buildSceneCard(options: SceneCardOptions): HTMLElement {
  const { item } = options;

  const card = el("div", "scene-card grid-card card ssd-scene-card");
  card.tabIndex = 0;
  card.dataset.key = `${item.host}:${item.id}`;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", item.title || item.code || tc("场景", "Scene"));

  const videoSection = el("div", "video-section thumbnail-section");
  const badges = buildBadges(options);
  if (badges !== null) videoSection.appendChild(badges);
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

  if (item.tags.length > 0 || item.performers.length > 0) {
    card.appendChild(document.createElement("hr"));
    const popovers = el("div", "card-popovers btn-group");
    popovers.setAttribute("role", "group");

    if (item.tags.length > 0) {
      const tagCount = el("div", "tag-count");
      const badge = el("button", "minimal btn btn-primary");
      badge.type = "button";
      badge.innerHTML = `${ICONS.tagFilled}<span>${item.tags.length}</span>`;
      badge.title = item.tags.join(" · ");
      tagCount.appendChild(badge);
      popovers.appendChild(tagCount);
    }

    if (item.performers.length > 0) {
      const perfCount = el("div", "performer-count");
      const badge = el("button", "minimal btn btn-primary");
      badge.type = "button";
      badge.innerHTML = `${ICONS.userFilled}<span>${item.performers.length}</span>`;
      badge.setAttribute("aria-label", tc("出演的演员", "Performers"));
      badge.title = item.performers
        .map((performer) => performer.name)
        .filter(Boolean)
        .join(" · ");
      attachPerformerPopover(badge, item.performers, {
        ...(options.onPerformer === undefined
          ? {}
          : {
              onPick: (performer: PerformerRef) => {
                options.onPerformer?.(item, performer.id);
              },
            }),
        ...(options.isFollowed === undefined || options.onToggleFollow === undefined
          ? {}
          : {
              isFollowed: (performer: PerformerRef) => options.isFollowed?.(performer) === true,
              onToggleFollow: (performer: PerformerRef) =>
                options.onToggleFollow?.(item, performer) ?? false,
            }),
      });
      perfCount.appendChild(badge);
      popovers.appendChild(perfCount);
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

  if (options.onIgnore !== undefined) {
    const ignore = createIgnoreBtn({ onIgnore: () => options.onIgnore?.(item) });
    ignore.classList.add("ssd-card-ignore");
    card.appendChild(ignore);
  }

  card.classList.toggle("is-selecting", options.selecting);
  card.classList.toggle("is-selected", options.selected);
  card.classList.toggle("ssd-card-new", options.unread === true);
  check.setAttribute("aria-checked", options.selected ? "true" : "false");

  const activate = (): void => {
    if (options.selecting) options.onToggleSelect(item);
    else options.onOpen(item);
  };
  card.addEventListener("click", activate);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    activate();
  });

  return card;
}

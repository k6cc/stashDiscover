/**
 * 场景详情弹窗：封面 + 动作区 + 标题 / 元信息 / 演员 / 标签 / 简介 / 链接。
 *
 * 版式照原版 2.10.1：封面通栏（3:2、纯黑底），下面第一条 section 是动作行，
 * 第二条 section（16px 20px）才是标题 / 6 列元信息 / 面板 / 链接。
 * 动作（想要 / 忽略 / 找资源 / 入库）由 P7–P9 注入回调；没接回调的动作不画按钮
 * （旧实现里没有「想要」，别留一个点不动的占位）。「在库 / 已忽略」这类可变状态
 * 一律从 `item` 读，不在 DOM 上打标记再反推（旧实现的坑）。
 */
import { tc } from "../../core/i18n";
import { formatDuration } from "../../domain/format";
import { dedupeLinks } from "../../domain/links";
import type { PerformerRef, SceneItem } from "../../domain/scene";
import { el } from "../dom";
import { ICONS } from "../icons";
import { type DialogHandle, openDialog } from "./base";

const PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/>' +
  '<path d="M16.5 16.5L21 21"/></svg>';
const EXTERNAL_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>' +
  '<polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';

export interface SceneDialogActions {
  want?: () => void;
  ignore?: () => void;
  /** 点「找资源」：把搜索区挂进传进来的 section（原版同位置） */
  find?: (host: HTMLElement) => void;
  add?: () => void;
}

export interface SceneDialogOptions {
  actions?: SceneDialogActions;
  onPerformer?: (performer: PerformerRef) => void;
  /** 关闭后回调（已读标记的重绘放在这里，避免打开时把卡片 DOM 换掉） */
  onClose?: () => void;
  /** 已接线好的动作节点（入库 / 忽略）；不传就不画 */
  addNode?: HTMLElement;
  ignoreNode?: HTMLElement;
  /** 源站场景页：有就画「在源站打开」（按钮文案用品牌名） */
  source?: { url: string; label: string };
  /** 已接线的 Whisparr 动作按钮（stashdb 且配置好时传） */
  whisperNode?: HTMLElement;
}

function group(label: string): HTMLElement {
  const wrapper = el("div", "ssd-dg");
  const head = el("div", "ssd-dg-label");
  head.textContent = label;
  wrapper.appendChild(head);
  return wrapper;
}

function metaItem(label: string, value: string): HTMLElement {
  const item = el("div", "ssd-meta-item");
  const name = el("div", "ssd-meta-label");
  name.textContent = label;
  const text = el("div", "ssd-meta-value");
  text.textContent = value;
  item.append(name, text);
  return item;
}

function genderClass(gender: string): string {
  const value = gender.toUpperCase();
  if (value === "FEMALE") return "pf-f";
  if (value === "MALE") return "pf-m";
  if (value === "TRANSGENDER_FEMALE") return "pf-tf";
  if (value === "TRANSGENDER_MALE") return "pf-tm";
  if (value === "NON_BINARY") return "pf-nb";
  return "pf-u";
}

/** 忽略按钮的图标槽走 `.ssd-dp-banico`（深红），其余按钮走 `.ssd-dp-bico` */
function iconSlotClass(className: string | undefined): string {
  return className !== undefined && className.split(/\s+/).includes("ssd-dp-banbtn")
    ? "ssd-dp-banico"
    : "ssd-dp-bico";
}

/** 动作按钮：带图标 + 文案，样式走原版 `.ssd-dp-btn`（primary / solid / banbtn） */
function actionButton(
  label: string,
  handler: (() => void) | undefined,
  options: { icon?: string; className?: string } = {},
): HTMLButtonElement | null {
  // 没接回调就不画：旧实现没有这个动作，留一个点不动的占位只会让人以为坏了
  if (handler === undefined) return null;
  const button = el(
    "button",
    "ssd-dp-btn" + (options.className === undefined ? "" : " " + options.className),
  );
  button.type = "button";
  button.innerHTML =
    (options.icon === undefined
      ? ""
      : `<span class="${iconSlotClass(options.className)}">${options.icon}</span>`) +
    '<span class="ssd-dp-btxt"></span>';
  const text = button.querySelector(".ssd-dp-btxt");
  if (text) text.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

/** 把外部接线的按钮（导入 / 忽略）换成原版按钮外观，保留原有文案与事件 */
function adoptButton(node: HTMLElement, className: string, icon: string): HTMLElement {
  const label = node.textContent ?? "";
  node.className = "ssd-dp-btn " + className;
  node.innerHTML = `<span class="${iconSlotClass(className)}">${icon}</span><span class="ssd-dp-btxt"></span>`;
  const text = node.querySelector(".ssd-dp-btxt");
  if (text) text.textContent = label;
  return node;
}

export function openSceneDialog(item: SceneItem, options: SceneDialogOptions = {}): DialogHandle {
  const body = el("div", "ssd-scene-details");

  const cover = item.images[0];
  let coverNode: HTMLElement | null = null;
  if (cover !== undefined && cover !== "") {
    const wrap = el("div", "ssd-modal-cover");
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = item.title || item.code || "";
    img.src = cover;
    img.addEventListener("error", () => wrap.remove());
    wrap.appendChild(img);
    coverNode = wrap;
  }

  const title = el("h3", "ssd-modal-title");
  title.textContent = item.title || item.code || tc("无标题", "Untitled");

  const meta = el("div", "ssd-meta-grid");
  if (item.code !== "") {
    const code = metaItem(tc("番号", "Code"), item.code);
    code.classList.add("ssd-code-copyable");
    code.title = tc("点击复制番号", "Click to copy the code");
    code.addEventListener("click", () => {
      void navigator.clipboard?.writeText(item.code).then(
        () => {
          code.classList.add("ssd-copied");
          window.setTimeout(() => code.classList.remove("ssd-copied"), 800);
        },
        () => {
          // 剪贴板不可用（非 https / 权限拒绝）：保持静默，用户可手动选中
        },
      );
    });
    meta.appendChild(code);
  }
  if (item.releaseDate !== "")
    meta.appendChild(metaItem(tc("发行日期", "Release Date"), item.releaseDate));
  if (item.productionDate !== "")
    meta.appendChild(metaItem(tc("制作日期", "Production Date"), item.productionDate));
  const duration = formatDuration(item.duration);
  if (duration !== "") meta.appendChild(metaItem(tc("时长", "Duration"), duration));
  if (item.director !== "") meta.appendChild(metaItem(tc("导演", "Director"), item.director));
  if (item.studio !== "") meta.appendChild(metaItem(tc("工作室", "Studio"), item.studio));
  meta.appendChild(metaItem(tc("来源", "Source"), item.host));

  const panel = el("div", "ssd-dg-panel");

  if (item.performers.length > 0) {
    const performers = group(tc("演员", "Performers"));
    const row = el("div", "ssd-pill-row");
    for (const performer of item.performers) {
      const clickable = options.onPerformer !== undefined;
      const pill = clickable ? el("button", "ssd-pill ssd-pill-performer") : el("span", "ssd-pill");
      if (pill instanceof HTMLButtonElement) {
        pill.type = "button";
        pill.addEventListener("click", () => options.onPerformer?.(performer));
      }
      const dot = el("span", "ssd-pill-dot " + genderClass(performer.gender));
      const name = el("span", "ssd-pill-text");
      name.textContent = performer.name || performer.id;
      pill.append(dot, name);
      row.appendChild(pill);
    }
    performers.appendChild(row);
    panel.appendChild(performers);
  }

  if (item.tags.length > 0) {
    const tags = group(tc("标签", "Tags"));
    const row = el("div", "ssd-pill-row");
    for (const tag of item.tags) {
      const pill = el("span", "ssd-pill");
      pill.textContent = tag;
      row.appendChild(pill);
    }
    tags.appendChild(row);
    panel.appendChild(tags);
  }

  if (item.details !== "") {
    const synopsis = group(tc("简介", "Synopsis"));
    const clip = el("div", "ssd-syn-clip");
    const text = el("div", "ssd-synopsis-text");
    text.textContent = item.details;
    clip.appendChild(text);
    const toggle = el("button", "ssd-syn-toggle", tc("展开简介", "Show more"));
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      const open = !clip.classList.contains("is-open");
      clip.classList.toggle("is-open", open);
      toggle.textContent = open ? tc("收起简介", "Show less") : tc("展开简介", "Show more");
    });
    synopsis.append(clip, toggle);
    panel.appendChild(synopsis);
    // 简介本来就不满 5 行：量完把按钮摘掉，不留一个点了没反应的控件
    requestAnimationFrame(() => {
      if (!toggle.isConnected) return;
      if (clip.scrollHeight <= clip.clientHeight + 2) {
        clip.classList.add("is-fit");
        toggle.remove();
      }
    });
  }

  const info = el("div", "ssd-modal-section");
  info.append(title, meta);
  if (panel.childElementCount > 0) info.appendChild(panel);

  const links = dedupeLinks(item.urls);
  if (links.length > 0) {
    const groupNode = group(tc("链接", "URLs"));
    const wrap = el("div", "ssd-url-row");
    for (const link of links) {
      const anchor = document.createElement("a");
      anchor.href = link.url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.className = "ssd-detail-link";
      anchor.textContent = link.label;
      anchor.title = link.url;
      wrap.appendChild(anchor);
    }
    groupNode.appendChild(wrap);
    info.appendChild(groupNode);
  }

  const actions = options.actions ?? {};
  const acts = el("div", "ssd-modal-acts");
  // 搜索区：原版是动作区之后的第 4 个 section，点「找资源」才挂内容
  const searchSection = el("div", "ssd-modal-section");
  searchSection.dataset.ssdSearch = "";
  const addNode =
    options.addNode === undefined
      ? actionButton(tc("入库", "Add to library"), actions.add, {
          icon: PLUS_ICON,
          className: "primary",
        })
      : adoptButton(options.addNode, "primary", PLUS_ICON);
  const findNode = actionButton(
    tc("找资源", "Find sources"),
    actions.find === undefined
      ? undefined
      : () => {
          actions.find?.(searchSection);
          searchSection.scrollIntoView({ block: "nearest", behavior: "smooth" });
        },
    { icon: SEARCH_ICON },
  );
  const source = options.source;
  const openNode =
    source === undefined
      ? null
      : (() => {
          const button = el("button", "ssd-dp-btn");
          button.type = "button";
          button.title = tc("在源站打开这条场景", "Open this scene on the source");
          button.innerHTML =
            '<span class="ssd-dp-btxt"></span>' +
            `<span class="ssd-dp-bico ssd-dp-bico-trail">${EXTERNAL_ICON}</span>`;
          const text = button.querySelector(".ssd-dp-btxt");
          if (text) text.textContent = source.label;
          button.addEventListener("click", () => {
            window.open(source.url, "_blank", "noopener,noreferrer");
          });
          return button;
        })();
  const ignoreNode =
    options.ignoreNode === undefined
      ? actionButton(tc("忽略", "Ignore"), actions.ignore, {
          icon: ICONS.ban,
          className: "solid ssd-dp-banbtn",
        })
      : adoptButton(options.ignoreNode, "solid ssd-dp-banbtn", ICONS.ban);
  const wantNode = actionButton(tc("想要", "Want"), actions.want, { icon: ICONS.heartFill });
  for (const node of [
    addNode,
    openNode,
    findNode,
    wantNode,
    options.whisperNode ?? null,
    ignoreNode,
  ]) {
    if (node !== null) acts.appendChild(node);
  }
  // 窄屏几列由按钮数决定（原版 data-n=5 时改 3+2 排布）
  acts.dataset.n = String(acts.childElementCount);
  const actsSection = el("div", "ssd-modal-section");
  if (acts.childElementCount > 0) actsSection.appendChild(acts);

  if (coverNode !== null) body.appendChild(coverNode);
  if (acts.childElementCount > 0) body.appendChild(actsSection);
  body.appendChild(info);
  if (actions.find !== undefined) body.appendChild(searchSection);

  return openDialog({
    label: tc("场景详情", "Scene details"),
    body,
    className: "ssd-scene-dialog",
    ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
  });
}

/**
 * 场景详情弹窗：封面 + 标题 + 元信息 + 演员 / 标签 / 简介 / 链接 + 底部动作区。
 *
 * 动作（想要 / 忽略 / 找资源 / 入库）由 P7–P9 注入回调；没接回调的动作不画按钮
 * （旧实现里没有「想要」，别留一个点不动的占位）。「在库 / 已忽略」这类可变状态
 * 一律从 `item` 读，不在 DOM 上打标记再反推（旧实现的坑）。
 */
import { tc } from "../../core/i18n";
import { formatDuration } from "../../domain/format";
import { dedupeLinks } from "../../domain/links";
import type { PerformerRef, SceneItem } from "../../domain/scene";
import { el } from "../dom";
import { openDialog, type DialogHandle } from "./base";

export interface SceneDialogActions {
  want?: () => void;
  ignore?: () => void;
  find?: () => void;
  add?: () => void;
}

export interface SceneDialogOptions {
  actions?: SceneDialogActions;
  onPerformer?: (performer: PerformerRef) => void;
  /** 关闭后回调（已读标记的重绘放在这里，避免打开时把卡片 DOM 换掉） */
  onClose?: () => void;
  /** 已接线好的动作节点（入库 / 忽略）；不传就用禁用占位按钮 */
  addNode?: HTMLElement;
  ignoreNode?: HTMLElement;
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

function actionButton(
  label: string,
  zh: string,
  handler: (() => void) | undefined,
  tone = "",
): HTMLButtonElement | null {
  // 没接回调就不画：旧实现没有这个动作，留一个点不动的占位只会让人以为坏了
  if (handler === undefined) return null;
  const button = el("button", "ssd-dialog-act" + (tone === "" ? "" : " " + tone));
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

export function openSceneDialog(item: SceneItem, options: SceneDialogOptions = {}): DialogHandle {
  const body = el("div", "ssd-scene-details");

  const cover = item.images[0];
  if (cover !== undefined && cover !== "") {
    const wrap = el("div", "ssd-modal-cover");
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = item.title || item.code || "";
    img.src = cover;
    img.addEventListener("error", () => wrap.remove());
    wrap.appendChild(img);
    body.appendChild(wrap);
  }

  const title = el("h3", "ssd-modal-title");
  title.textContent = item.title || item.code || tc("无标题", "Untitled");
  body.appendChild(title);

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
  body.appendChild(meta);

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

  if (panel.childElementCount > 0) body.appendChild(panel);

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
    body.appendChild(groupNode);
  }

  const actions = options.actions ?? {};
  const acts = el("div", "ssd-modal-acts");
  for (const node of [
    actionButton(tc("想要", "Want"), "想要", actions.want, "primary"),
    options.ignoreNode ?? actionButton(tc("忽略", "Ignore"), "忽略", actions.ignore),
    actionButton(tc("找资源", "Find sources"), "找资源", actions.find),
    options.addNode ?? actionButton(tc("入库", "Add to library"), "入库", actions.add, "primary"),
  ]) {
    if (node !== null) acts.appendChild(node);
  }
  if (acts.childElementCount > 0) body.appendChild(acts);

  return openDialog({
    label: tc("场景详情", "Scene details"),
    body,
    className: "ssd-scene-dialog",
    ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
  });
}

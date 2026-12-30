/**
 * 场景详情弹窗：封面 + 动作区 + 标题 / 元信息 / 演员 / 标签 / 简介 / 链接。
 *
 * 版式照原版 2.10.1：封面通栏（3:2、纯黑底），下面第一条 section 是动作行，
 * 第二条 section（16px 20px）才是标题 / 6 列元信息 / 面板 / 链接。
 * 动作（想要 / 忽略 / 找资源 / 入库）由调用方注入回调；没接回调的动作不画按钮，
 * 不留点不动的占位。「在库 / 已忽略」这类可变状态一律从 `item` 读，不在 DOM 上打标记反推。
 *
 * 场景翻页：从触发卡片反查同一容器里的兄弟节点（都挂了
 * `__ssdItem`），两侧箭头贴在弹窗外侧（窄屏隐藏），桌面 ←/→，触屏左右滑（50px、
 * 横向 2 倍纵向、封面轮播区域不接手势），底部提示当前位置 / 总数。
 */
import { isZh, tc } from "../../core/i18n";
import { formatDuration } from "../../domain/format";
import { dedupeLinks } from "../../domain/links";
import type { PerformerRef, SceneItem } from "../../domain/scene";
import { el } from "../dom";
import { ICONS } from "../icons";
import { hidePerformerCard } from "../cards/performer-card";
import { type DialogHandle, openDialog } from "./base";
import { buildGalleryCover } from "./gallery";
import { closeImageViewer } from "./image-viewer";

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
const SYN_CHEV_SVG =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 5.2L7 9.2l4-4"/></svg>';

export interface SceneDialogActions {
  want?: () => void;
  ignore?: () => void;
  /** 点「找资源」：把搜索区挂进传进来的 section（原版同位置）；onBusy 同步搜索中状态 */
  find?: (host: HTMLElement, onBusy?: (busy: boolean) => void) => void;
  add?: () => void;
  /** 按标题认领的在库场景：主按钮改为「关联」（补当前源编号） */
  link?: () => void;
  /** 按标题认领的在库场景：「找资源」改为「打开场景」（新窗口打开本地场景页） */
  openLocal?: () => void;
}

export interface SceneDialogOptions {
  actions?: SceneDialogActions;
  onPerformer?: (performer: PerformerRef, pill: HTMLElement) => void;
  /** 该演员是否已关联本地库（本地演员名字左上角叠加关联图标） */
  isLocalPerformer?: (performer: PerformerRef) => boolean;
  /** 关闭后回调（已读标记的重绘放在这里，避免打开时把卡片 DOM 换掉） */
  onClose?: () => void;
  /** 已接线好的动作节点（入库 / 忽略）；不传就不画 */
  addNode?: HTMLElement;
  ignoreNode?: HTMLElement;
  /** 源站场景页：有就画「在源站打开」（按钮文案用品牌名） */
  source?: { url: string; label: string };
  /** 已接线的 Whisparr 动作按钮（stashdb 且配置好时传） */
  whisperNode?: HTMLElement;
  /** 触发卡片 / 行：用来收集同容器的兄弟节点做左右翻页 */
  anchor?: HTMLElement;
  /** 翻到相邻场景：调用方负责关旧弹窗 / 重建新弹窗（发现页顺便记已读） */
  onNavigate?: (item: SceneItem, anchor: HTMLElement) => void;
  /** 弹窗来源：发现页（page）可写持久缓存；发现 Tab（tab）只读/短缓存，不写 30 天持久缓存 */
  surface?: "page" | "tab";
  /** 关闭后焦点归还目标 */
  returnFocus?: HTMLElement | null;
}

interface ItemNode extends HTMLElement {
  __ssdItem?: SceneItem;
}

interface NavEntry {
  item: SceneItem;
  el: HTMLElement;
}

function collectModalNav(anchor?: HTMLElement): { list: NavEntry[]; idx: number } {
  if (anchor === undefined || !anchor.isConnected) return { list: [], idx: -1 };
  const host = anchor.closest<HTMLElement>(".ssd-card-grid, .ssd-scene-table, tbody, .ssd-dp-rows");
  if (host === null) return { list: [], idx: -1 };
  const nodes = host.querySelectorAll<ItemNode>(".ssd-scene-card, .ssd-dp-row, tr");
  const list: NavEntry[] = [];
  let idx = -1;
  for (const node of nodes) {
    const item = node.__ssdItem;
    if (item === undefined) continue;
    if (node === anchor || node.contains(anchor)) idx = list.length;
    list.push({ item, el: node });
  }
  return { list, idx };
}

function placeModalNav(overlay: HTMLElement, modal: HTMLElement): void {
  const navs = overlay.querySelectorAll<HTMLElement>(".ssd-modal-nav");
  if (navs.length < 2) return;
  const prev = navs[0];
  const next = navs[1];
  if (prev === undefined || next === undefined) return;
  const mr = modal.getBoundingClientRect();
  const navW = prev.offsetWidth || 34;
  const navH = prev.offsetHeight || 56;
  const gap = 10;
  if (mr.left < navW + gap * 2 || window.innerWidth - mr.right < navW + gap * 2) {
    prev.style.display = "none";
    next.style.display = "none";
    return;
  }
  const hero = overlay.querySelector<HTMLElement>(".ssd-modal-cover");
  let top = mr.top + (hero ? hero.offsetHeight + 8 : 14);
  top = Math.min(top, window.innerHeight - navH - 12);
  top = Math.max(top, mr.top + 8);
  prev.style.display = "";
  next.style.display = "";
  prev.style.top = `${Math.round(top)}px`;
  prev.style.left = `${Math.round(mr.left - navW - gap)}px`;
  next.style.top = `${Math.round(top)}px`;
  next.style.left = `${Math.round(mr.right + gap)}px`;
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
  text.title = value;
  item.append(name, text);
  return item;
}

/** 复制文本：优先 Clipboard API，非安全上下文退回 execCommand */
async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard !== undefined && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // 落到下方兜底
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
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
  // 没接回调就不画，避免留下点不动的占位
  if (handler === undefined) return null;
  const button = el(
    "button",
    "ssd-dp-btn" + (options.className === undefined ? "" : " " + options.className),
  );
  button.type = "button";
  button.innerHTML =
    (options.icon === undefined || options.icon === ""
      ? ""
      : `<span class="${iconSlotClass(options.className)}">${options.icon}</span>`) +
    '<span class="ssd-dp-btxt"></span>';
  const text = button.querySelector(".ssd-dp-btxt");
  if (text) text.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

/** 忽略动作：首次点击进入二次确认态（整颗转红 + 换文案），4 秒复位，第二次点击才执行 */
function ignoreActionButton(handler: (() => void) | undefined): HTMLButtonElement | null {
  if (handler === undefined) return null;
  const label = tc("忽略", "Ignore");
  const button = actionButton(label, () => undefined, {
    icon: ICONS.ban,
    className: "solid ssd-dp-banbtn",
  });
  if (button === null) return null;
  const text = button.querySelector<HTMLElement>(".ssd-dp-btxt");
  let armed = false;
  let timer = 0;
  const disarm = (): void => {
    armed = false;
    if (timer !== 0) window.clearTimeout(timer);
    timer = 0;
    button.removeAttribute("data-armed");
    button.classList.remove("danger");
    if (text !== null) text.textContent = label;
  };
  button.addEventListener("click", () => {
    if (button.disabled) return;
    if (!armed) {
      armed = true;
      button.setAttribute("data-armed", "1");
      button.classList.add("danger");
      if (text !== null) text.textContent = tc("确认忽略？", "Confirm?");
      if (timer !== 0) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (button.isConnected) disarm();
        else timer = 0;
      }, 4000);
      return;
    }
    disarm();
    handler();
  });
  return button;
}

/** 把外部接线的按钮（导入 / 忽略 / Whisparr）换成原版按钮外观，保留原有文案与事件 */
function adoptButton(node: HTMLElement, className: string, icon: string): HTMLElement {
  // 已经自带图标槽和文案的按钮（如 Whisparr 纸飞机）只升级外观，不覆盖内部图标
  if (node.querySelector(".ssd-dp-bico") !== null && node.querySelector(".ssd-dp-btxt") !== null) {
    node.className = "ssd-dp-btn " + className;
    return node;
  }
  const label = node.textContent ?? "";
  node.className = "ssd-dp-btn " + className;
  node.innerHTML =
    (icon === "" ? "" : `<span class="${iconSlotClass(className)}">${icon}</span>`) +
    '<span class="ssd-dp-btxt"></span>';
  const text = node.querySelector(".ssd-dp-btxt");
  if (text) text.textContent = label;
  return node;
}

export function openSceneDialog(item: SceneItem, options: SceneDialogOptions = {}): DialogHandle {
  const body = el("div", "ssd-scene-details");
  const nav = collectModalNav(options.anchor);

  const coverNode = buildGalleryCover(item, {
    ...(options.surface === undefined ? {} : { surface: options.surface }),
  });

  const title = el("h3", "ssd-modal-title");
  title.textContent = item.title || item.code || tc("无标题", "Untitled");

  const meta = el("div", "ssd-meta-grid");
  if (item.code !== "") {
    const code = metaItem(tc("番号", "Code"), item.code);
    code.classList.add("ssd-code-copyable");
    code.title = tc("点击复制番号", "Click to copy the code");
    code.addEventListener("click", () => {
      void copyText(item.code).then((ok) => {
        if (!ok) return;
        code.classList.add("ssd-copied");
        window.setTimeout(() => code.classList.remove("ssd-copied"), 800);
      });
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
      const local = options.isLocalPerformer?.(performer) === true;
      const className =
        `ssd-pill ssd-pill-performer ${genderClass(performer.gender)}` + (local ? " is-local" : "");
      const pill = clickable ? el("button", className) : el("span", className);
      if (pill instanceof HTMLButtonElement) {
        pill.type = "button";
        pill.addEventListener("click", (event) => {
          event.stopPropagation();
          options.onPerformer?.(performer, pill);
        });
      }
      if (local) {
        const linkIcon = el("span", "ssd-pill-link");
        linkIcon.innerHTML = ICONS.paperclip;
        pill.appendChild(linkIcon);
      }
      const name = el("span", "ssd-pill-text");
      name.textContent = performer.name || performer.id;
      pill.appendChild(name);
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
    const toggle = el("button", "ssd-syn-toggle");
    toggle.type = "button";
    toggle.innerHTML = '<span class="ssd-syn-toggle-txt"></span>' + SYN_CHEV_SVG;
    const toggleText = toggle.querySelector(".ssd-syn-toggle-txt");
    const setToggleLabel = (open: boolean): void => {
      if (toggleText !== null) {
        toggleText.textContent = open ? tc("折叠简介", "Show less") : tc("展开简介", "Show more");
      }
    };
    setToggleLabel(false);
    toggle.addEventListener("click", () => {
      const open = !clip.classList.contains("is-open");
      clip.classList.toggle("is-open", open);
      toggle.classList.toggle("is-open", open);
      setToggleLabel(open);
    });
    synopsis.append(clip, toggle);
    panel.appendChild(synopsis);
    // 简介本来就不超过 5 行：量完把按钮摘掉，不留一个点了没反应的控件
    requestAnimationFrame(() => {
      if (!toggle.isConnected) return;
      const style = getComputedStyle(text);
      const lineHeight = Number.parseFloat(style.lineHeight) || 20.8;
      const visibleLines = text.getBoundingClientRect().height / lineHeight;
      if (visibleLines <= 5.05) {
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
  const linkNode =
    actions.link === undefined
      ? null
      : actionButton(tc("关联", "Link"), actions.link, {
          icon: ICONS.link,
          className: "primary",
        });
  const addNode =
    linkNode ??
    (options.addNode === undefined
      ? actionButton(tc("加入库", "Add to library"), actions.add, {
          icon: isZh() ? PLUS_ICON : "",
          className: "primary",
        })
      : adoptButton(options.addNode, "primary", isZh() ? PLUS_ICON : ""));
  let findNode: HTMLButtonElement | null = null;
  findNode =
    actions.openLocal === undefined
      ? actionButton(
          tc("找资源", "Find sources"),
          actions.find === undefined
            ? undefined
            : () => {
                let busy = false;
                if (findNode !== null) {
                  findNode.disabled = true;
                  findNode.setAttribute("aria-busy", "true");
                }
                // 找资源区只在真正开始找时才挂到 body：未点之前不留空 section 的底部留白
                if (!searchSection.isConnected) body.appendChild(searchSection);
                actions.find?.(searchSection, (next) => {
                  busy = next;
                  if (findNode === null || !findNode.isConnected) return;
                  findNode.disabled = busy;
                  findNode.toggleAttribute("aria-busy", busy);
                });
                if (!busy && findNode !== null) {
                  findNode.disabled = false;
                  findNode.removeAttribute("aria-busy");
                }
                // 滚动交给 find-dialog 自己的原版逻辑：只在 loading 行落到视口外时滚最小一段，
                // 结果回来把结果抬头对齐顶部，不推整个搜索区底边。
              },
          { icon: SEARCH_ICON },
        )
      : actionButton(tc("打开场景", "Open scene"), actions.openLocal, {
          icon: EXTERNAL_ICON,
        });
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
      ? ignoreActionButton(actions.ignore)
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

  if (nav.idx >= 0 && nav.list.length > 1) {
    const navHint = el("div", "ssd-modal-navhint");
    const hintKey = el("span", "ssd-navhint-desktop");
    hintKey.textContent = tc("按 ← → 切换", "Press ← → to switch");
    const hintSwipe = el("span", "ssd-navhint-mobile");
    hintSwipe.textContent = tc("左右滑动切换", "Swipe to switch");
    const hintPos = el("span", "ssd-navhint-pos");
    hintPos.textContent = `${nav.idx + 1} / ${nav.list.length}`;
    navHint.append(hintKey, hintSwipe, hintPos);
    body.appendChild(navHint);
  }
  const cleanup: (() => void)[] = [];
  const handle = openDialog({
    label: tc("场景详情", "Scene details"),
    body,
    className: "ssd-scene-dialog",
    returnFocus: options.returnFocus ?? options.anchor ?? null,
    ...(options.onClose === undefined ? {} : { onClose: options.onClose }),
    onDestroy: () => {
      closeImageViewer();
      hidePerformerCard();
      for (const fn of cleanup.splice(0)) fn();
    },
  });

  if (nav.idx >= 0 && nav.list.length > 1) {
    const step = (delta: number): boolean => {
      const target = nav.idx + delta;
      if (target < 0 || target >= nav.list.length) return false;
      const entry = nav.list[target];
      if (entry === undefined) return false;
      if (options.onNavigate !== undefined) {
        options.onNavigate(entry.item, entry.el);
        return true;
      }
      handle.close(true);
      openSceneDialog(entry.item, { ...options, anchor: entry.el });
      return true;
    };

    const canPrev = nav.idx > 0;
    const canNext = nav.idx < nav.list.length - 1;
    const navPrev = el("button", "ssd-modal-nav ssd-modal-nav-prev");
    navPrev.type = "button";
    navPrev.innerHTML = "&#10094;";
    navPrev.title = tc("上一条场景", "Previous scene");
    navPrev.setAttribute("aria-label", tc("上一条场景", "Previous scene"));
    navPrev.disabled = !canPrev;
    navPrev.addEventListener("click", (event) => {
      event.stopPropagation();
      step(-1);
    });
    handle.overlay.appendChild(navPrev);

    const navNext = el("button", "ssd-modal-nav ssd-modal-nav-next");
    navNext.type = "button";
    navNext.innerHTML = "&#10095;";
    navNext.title = tc("下一条场景", "Next scene");
    navNext.setAttribute("aria-label", tc("下一条场景", "Next scene"));
    navNext.disabled = !canNext;
    navNext.addEventListener("click", (event) => {
      event.stopPropagation();
      step(1);
    });
    handle.overlay.appendChild(navNext);

    // 触屏左右滑：封面轮播区域不接，阈值 50px 且横向位移 >= 纵向 2 倍
    let tsx = 0;
    let tsy = 0;
    let tracking = false;
    const onTouchStart = (event: TouchEvent): void => {
      tracking = false;
      if (event.touches.length !== 1) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target !== null &&
        target.closest("[data-ssd-carousel-hero], .ssd-modal-cover") !== null
      ) {
        return;
      }
      const touch = event.touches[0];
      if (touch === undefined) return;
      tsx = touch.clientX;
      tsy = touch.clientY;
      tracking = true;
    };
    const onTouchEnd = (event: TouchEvent): void => {
      if (!tracking) return;
      tracking = false;
      const touch = event.changedTouches[0];
      if (touch === undefined) return;
      const dx = touch.clientX - tsx;
      const dy = touch.clientY - tsy;
      if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 2) return;
      step(dx > 0 ? -1 : 1);
    };
    handle.body.addEventListener("touchstart", onTouchStart, { passive: true });
    handle.body.addEventListener("touchend", onTouchEnd, { passive: true });

    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector(".ssd-imp-overlay") !== null) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const selection = window.getSelection();
      if (selection !== null && String(selection).length > 0) return;
      if (step(event.key === "ArrowLeft" ? -1 : 1)) event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    cleanup.push(() => document.removeEventListener("keydown", onKey));

    const place = (): void => placeModalNav(handle.overlay, handle.element);
    place();
    requestAnimationFrame(place);
    const onResize = (): void => place();
    const onOrientation = (): void => {
      window.setTimeout(place, 250);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onOrientation);
    cleanup.push(() => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onOrientation);
    });
  }

  return handle;
}

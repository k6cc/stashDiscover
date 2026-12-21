/**
 * 场景卡徽章浮窗：照原版 2.10.1 的 hover popover 结构复刻。
 *
 * - 标签徽章：列出所有 `.tag-item.tag-link.badge.badge-secondary`。
 * - 演员徽章：本地已关联演员（头像 + 名字）排前，其余演员名字排后；本地头像点击
 *   跳本地演员详情（不冒泡打开场景弹窗），演员页自身可传 noActorJump 只展示不跳。
 * - 浮窗本身 150ms 离开宽限、可悬停、点击吞掉不冒泡；位置按页面坐标夹在视口内，
 *   箭头跟着徽章中心走，图片加载完由 ResizeObserver 重算。
 */
import { tc } from "../../core/i18n";
import { appUrl } from "../../core/url";
import type { PerformerRef } from "../../domain/scene";

export interface PerformerPopOptions {
  /** 源站演员 id（小写）→ 本地演员档案 id */
  localIdOf?: (performer: PerformerRef) => string | undefined;
  /** 点本地演员头像（浮窗只读，点击已 stopPropagation） */
  onPickLocal?: (performer: PerformerRef, localId: string) => void;
  /** 演员页自身的「发现」tab：只展示头像，不挂跳转 */
  noActorJump?: boolean;
}

function popoverBadge(text: string, block = false): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "tag-item tag-link badge badge-secondary" + (block ? " d-block" : "");
  span.textContent = text;
  return span;
}

function attachHoverPopover(host: HTMLElement, buildContent: () => DocumentFragment): void {
  let pop: HTMLElement | null = null;
  let hideTimer = 0;
  let resizeObs: ResizeObserver | null = null;
  let arrow: HTMLElement | null = null;

  function place(): void {
    if (pop === null || !pop.isConnected || arrow === null) return;
    const rect = host.getBoundingClientRect();
    const width = pop.offsetWidth;
    const pageX = window.scrollX;
    const pageY = window.scrollY;
    const center = rect.left + pageX + rect.width / 2;
    let left = Math.round(center - width / 2);
    left = Math.max(
      Math.round(pageX) + 8,
      Math.min(left, Math.round(pageX + document.documentElement.clientWidth - width - 8)),
    );
    pop.style.left = `${left}px`;
    pop.style.top = `${Math.round(rect.bottom + pageY) + 7}px`;
    const ax = Math.round(center - left);
    arrow.style.left = `${Math.max(10, Math.min(ax, width - 10))}px`;
  }

  function show(): void {
    window.clearTimeout(hideTimer);
    if (pop !== null && pop.isConnected) return;
    // 同一时刻只保留一个徽章浮窗；从一个徽章划到另一个时直接换内容。
    for (const old of document.querySelectorAll(".popover.hover-popover-content")) old.remove();
    pop = document.createElement("div");
    pop.className = "popover hover-popover-content bs-popover-bottom show fade";
    pop.setAttribute("role", "tooltip");
    pop.style.pointerEvents = "auto";
    pop.style.cursor = "default";
    pop.style.margin = "0";
    pop.appendChild(buildContent());
    arrow = document.createElement("span");
    arrow.className = "ssd-hover-arrow";
    pop.appendChild(arrow);
    document.body.appendChild(pop);

    const computed = getComputedStyle(pop);
    pop.style.setProperty("--ssd-pop-bg", computed.backgroundColor);
    pop.style.setProperty("--ssd-pop-line", computed.borderTopColor);

    place();
    requestAnimationFrame(place);
    if (typeof ResizeObserver !== "undefined") {
      resizeObs = new ResizeObserver(place);
      resizeObs.observe(pop);
    }
    pop.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
    pop.addEventListener("mouseleave", hide);
    pop.addEventListener("click", (event) => event.stopPropagation());
  }

  function hide(): void {
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      resizeObs?.disconnect();
      resizeObs = null;
      pop?.remove();
      pop = null;
      arrow = null;
    }, 150);
  }

  host.addEventListener("mouseenter", show);
  host.addEventListener("mouseleave", hide);
  // 点击徽章只响应浮窗，不打开场景弹窗
  host.addEventListener("click", (event) => event.stopPropagation());
}

export function attachTagPopover(host: HTMLElement, tags: readonly string[]): void {
  attachHoverPopover(host, () => {
    const frag = document.createDocumentFragment();
    for (const tag of tags) frag.appendChild(popoverBadge(tag));
    return frag;
  });
}

export function attachPerformerPopover(
  host: HTMLElement,
  performers: readonly PerformerRef[],
  options: PerformerPopOptions = {},
): void {
  const local: { performer: PerformerRef; localId: string }[] = [];
  const remote: PerformerRef[] = [];
  for (const performer of performers) {
    const localId = options.localIdOf?.(performer);
    if (localId !== undefined && localId !== "") local.push({ performer, localId });
    else remote.push(performer);
  }

  attachHoverPopover(host, () => {
    const frag = document.createDocumentFragment();
    for (const { performer, localId } of local) {
      const row = document.createElement("div");
      row.className = "performer-tag-container row";
      const imgWrap = document.createElement("div");
      imgWrap.className = "performer-tag col m-auto zoom-2";
      const img = document.createElement("img");
      img.className = "image-thumbnail";
      img.alt = performer.name || "";
      img.loading = "lazy";
      img.src = appUrl(`/performer/${encodeURIComponent(localId)}/image`);
      imgWrap.appendChild(img);
      if (!options.noActorJump && options.onPickLocal !== undefined) {
        imgWrap.title = tc("查看本地演员详情", "Open local performer details");
        imgWrap.style.cursor = "pointer";
        imgWrap.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          options.onPickLocal?.(performer, localId);
          imgWrap.closest(".hover-popover-content")?.remove();
        });
      }
      row.appendChild(imgWrap);
      row.appendChild(popoverBadge(performer.name || performer.id, true));
      frag.appendChild(row);
    }
    for (const performer of remote) {
      frag.appendChild(popoverBadge(performer.name || performer.id));
    }
    return frag;
  });
}

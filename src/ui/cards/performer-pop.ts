/**
 * 演员浮窗：卡片上「N 位演员」徽章悬停/聚焦时列出演员；有本地 id 的名字可点进详情。
 *
 * 镜像里只有演员的 id / 名字 / 性别，没有头像 —— 头像与「本地 id」要等 P10 接上
 * 库内映射（`PerformerRef.localId`）。所以这里先给名字 + 性别色点，别造一个假的
 * 头像占位。
 */
import { tc } from "../../core/i18n";
import type { PerformerRef } from "../../domain/scene";
import { createFollowBtn } from "../components/follow-btn";
import { el } from "../dom";

export interface PerformerPopOptions {
  onPick?: (performer: PerformerRef) => void;
  /** 卡片浮窗里的关注按钮：与关注页 / 弹窗同一套状态 */
  isFollowed?: (performer: PerformerRef) => boolean;
  onToggleFollow?: (performer: PerformerRef) => boolean | Promise<boolean>;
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

export function attachPerformerPopover(
  host: HTMLElement,
  performers: readonly PerformerRef[],
  options: PerformerPopOptions = {},
): void {
  let pop: HTMLElement | null = null;
  let hideTimer = 0;
  let open = false;

  function place(): void {
    if (pop === null) return;
    const rect = host.getBoundingClientRect();
    pop.style.left = "0px";
    pop.style.top = "0px";
    const width = pop.offsetWidth;
    const height = pop.offsetHeight;
    const left = Math.min(Math.max(8, rect.left - 8), Math.max(8, window.innerWidth - width - 8));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? rect.top - height - 6 : below;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(Math.max(8, top))}px`;
  }

  function show(): void {
    window.clearTimeout(hideTimer);
    if (open) return;
    open = true;
    pop = el("div", "ssd-perf-pop");
    pop.setAttribute("role", "tooltip");
    for (const performer of performers) {
      const row = el("div", "ssd-perf-pop-row");
      const dot = el("span", "ssd-perf-pop-dot " + genderClass(performer.gender));
      const clickable = options.onPick !== undefined && performer.localId !== undefined;
      const name = clickable
        ? el("button", "ssd-perf-pop-name ssd-perf-pop-link")
        : el("span", "ssd-perf-pop-name");
      if (name instanceof HTMLButtonElement) {
        name.type = "button";
        name.title = tc("打开演员详情", "Open performer page");
        name.addEventListener("click", (event) => {
          event.stopPropagation();
          options.onPick?.(performer);
        });
      }
      name.textContent = performer.name || performer.id;
      row.append(dot, name);
      if (options.isFollowed !== undefined && options.onToggleFollow !== undefined) {
        const follow = createFollowBtn({
          followed: options.isFollowed(performer),
          iconOnly: true,
          onToggle: () => options.onToggleFollow?.(performer) ?? false,
        });
        follow.el.classList.add("ssd-perf-pop-follow");
        row.appendChild(follow.el);
      }
      pop.appendChild(row);
    }
    document.body.appendChild(pop);
    place();
    pop.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
    pop.addEventListener("mouseleave", hide);
  }

  function hide(): void {
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      open = false;
      pop?.remove();
      pop = null;
    }, 120);
  }

  host.addEventListener("mouseenter", show);
  host.addEventListener("mouseleave", hide);
  host.addEventListener("focus", show);
  host.addEventListener("blur", hide);
  window.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
}

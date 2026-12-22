/**
 * 分页条：与旧实现同序 —— 总数 + 首页图标 + 页码窗口 + 末页。
 * 各视图各自持有页码，组件只接收一个 onGo。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";

export interface PagerOptions {
  page: number;
  pages: number;
  /** 过滤后的总数：原版写「共 N 部」 */
  total?: number;
  /** 底部那条分页不带计数（原版只在标题行显示「共 N 部」） */
  count?: boolean;
  /** 底部翻页吸底居中悬停；顶部标题行里的分页保持普通右对齐 */
  dock?: boolean;
  onGo(page: number): void;
}

export function buildPager(options: PagerOptions): HTMLElement {
  const wrap = el("div", options.dock === true ? "ssd-pager is-dock" : "ssd-pager");
  const { page, pages, onGo } = options;

  if (options.count !== false) {
    const total = el("span", "ssd-pagecount");
    const count = options.total ?? pages;
    total.textContent =
      options.total === undefined
        ? tc("共 " + pages + " 页", pages + " pages")
        : tc("共 " + count + " 部", count + " scenes");
    wrap.appendChild(total);
  }

  const button = (
    label: string,
    target: number,
    aria: string,
    disabled: boolean,
  ): HTMLButtonElement => {
    const node = el("button", "ssd-pagebtn");
    node.type = "button";
    node.textContent = label;
    node.title = aria;
    node.setAttribute("aria-label", aria);
    node.disabled = disabled;
    if (!disabled) node.addEventListener("click", () => onGo(target));
    return node;
  };

  const separator = (kind: "div" | "sep"): HTMLElement => {
    const node = el("span", kind === "div" ? "ssd-pg-div" : "ssd-pg-sep");
    node.setAttribute("aria-hidden", "true");
    return node;
  };

  const entries: { node: HTMLElement; gap?: boolean }[] = [];
  entries.push({ node: firstButton(page, onGo) });

  const start = Math.max(1, Math.min(page - 2, pages - 4));
  const end = Math.min(pages, start + 4);
  for (let index = start; index <= end; index += 1) {
    const node = button(String(index), index, tc("第 " + index + " 页", "Page " + index), false);
    if (index === page) {
      node.classList.add("on");
      node.setAttribute("aria-current", "page");
      node.disabled = true;
    }
    entries.push({ node });
  }

  if (end < pages) {
    entries.push({
      node: button(String(pages), pages, tc("最后一页", "Last page"), false),
      gap: true,
    });
  }

  if (options.dock === true) {
    const group = el("div", "ssd-pager-group");
    entries.forEach((entry, index) => {
      if (index > 0) group.appendChild(separator(entry.gap === true ? "sep" : "div"));
      group.appendChild(entry.node);
    });
    wrap.appendChild(group);
    return wrap;
  }

  for (const entry of entries) {
    if (entry.gap === true) wrap.appendChild(separator("sep"));
    wrap.appendChild(entry.node);
  }
  return wrap;
}

/** 首页按钮：原版是双箭头图标（不是文本 ‹），尺寸 14px、与数字按钮同为 30×28 */
function firstButton(page: number, onGo: (page: number) => void): HTMLButtonElement {
  const node = el("button", "ssd-pagebtn");
  node.type = "button";
  node.title = tc("第一页", "First page");
  node.setAttribute("aria-label", node.title);
  node.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11 17l-5-5 5-5"/><path d="M18 17l-5-5 5-5"/></svg>';
  node.disabled = page <= 1;
  if (!node.disabled) node.addEventListener("click", () => onGo(1));
  return node;
}

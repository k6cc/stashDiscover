/**
 * 分页条：首/末页 + 上一页/下一页 + 页码（当前页左右各两个）。
 * 各视图各自持有页码，组件只接收一个 onGo。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";

export interface PagerOptions {
  page: number;
  pages: number;
  onGo(page: number): void;
}

export function buildPager(options: PagerOptions): HTMLElement {
  const wrap = el("div", "ssd-pager");
  const { page, pages, onGo } = options;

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

  wrap.append(
    button("«", 1, tc("第一页", "First page"), page <= 1),
    button("‹", page - 1, tc("上一页", "Previous page"), page <= 1),
  );

  const start = Math.max(1, Math.min(page - 2, pages - 4));
  const end = Math.min(pages, start + 4);
  for (let index = start; index <= end; index += 1) {
    const node = button(String(index), index, tc("第 " + index + " 页", "Page " + index), false);
    if (index === page) {
      node.classList.add("on");
      node.setAttribute("aria-current", "page");
      node.disabled = true;
    }
    wrap.appendChild(node);
  }

  wrap.append(
    button("›", page + 1, tc("下一页", "Next page"), page >= pages),
    button("»", pages, tc("最后一页", "Last page"), page >= pages),
  );

  const total = el("span", "ssd-pagecount");
  total.textContent = tc("共 " + pages + " 页", pages + " pages");
  wrap.appendChild(total);
  return wrap;
}

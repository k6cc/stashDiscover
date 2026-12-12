/**
 * 发现页外壳：页头（标题 / chips / 状态位 / 刷新）+ 一级 tab 条 + 内容容器。
 *
 * 只有壳：点 tab 只切空态，不发任何请求。数据与卡片从 P4/P5/P6 接进来。
 * 类名沿用旧实现（`ssd-dp-*`），方便后面拿新旧两份做差分对比。
 */
import { tc } from "../../core/i18n";
import { clear, el } from "../dom";
import { ICONS } from "../icons";
import {
  DEFAULT_VIEW,
  VIEWS,
  isViewId,
  renderView,
  viewLabel,
  type ViewDef,
  type ViewId,
} from "./views";

const VIEW_PARAM = /[?&]view=([a-z]+)/i;
const LOCATION_POLL_MS = 300;

/** `?view=xxx` 只认白名单里的六个 id；其它值当没写 */
export function viewFromSearch(search: string): ViewId | null {
  const id = VIEW_PARAM.exec(search)?.[1]?.toLowerCase();
  return id !== undefined && isViewId(id) ? id : null;
}

export interface ShellOptions {
  initialView?: ViewId;
  onRefresh?: () => void;
}

export interface ShellHandle {
  destroy(): void;
  setView(view: ViewId): void;
  getView(): ViewId;
}

export function mountShell(host: HTMLElement, options: ShellOptions = {}): ShellHandle {
  clear(host);

  const state: { view: ViewId } = {
    view: options.initialView ?? viewFromSearch(location.search) ?? DEFAULT_VIEW,
  };

  // ── 页头 ────────────────────────────────────────────────────────────────
  const head = el("div", "ssd-dp-head");
  const title = el("h2", "ssd-dp-title", `${ICONS.satellite}<span></span>`);
  const titleLabel = title.querySelector("span");
  if (titleLabel) titleLabel.textContent = tc("发现", "Discover");

  // chips 与状态位先占位：P4 填计数与三态文案，这里保持空节点不占高度
  const chips = el("span", "ssd-dp-chips");
  const status = el("span", "ssd-dp-status");
  status.hidden = true;

  const refresh = el("button", "ssd-dp-refresh", `${ICONS.refresh}<span></span>`);
  refresh.type = "button";
  // P1 没有数据源：刷新先禁用，避免点了没反应被当成坏
  refresh.disabled = true;
  const refreshLabel = refresh.querySelector("span");
  if (refreshLabel) refreshLabel.textContent = tc("刷新", "Refresh");
  refresh.title = tc("数据源在后续版本接上", "Data sources arrive in a later build");
  refresh.addEventListener("click", () => options.onRefresh?.());

  head.append(title, chips, status, refresh);

  // ── tab 条 ──────────────────────────────────────────────────────────────
  const tabs = el("div", "ssd-dp-tabs");
  const tabButtons = new Map<ViewId, HTMLButtonElement>();
  for (const view of VIEWS) {
    const button = el("button", "ssd-dp-tab", `${ICONS[view.id]}<span></span>`);
    button.type = "button";
    button.dataset.view = view.id;
    const label = button.querySelector("span");
    if (label) label.textContent = viewLabel(view);
    button.addEventListener("click", () => setView(view.id));
    tabButtons.set(view.id, button);
    tabs.appendChild(button);
  }

  const content = el("div", "ssd-dp-content");

  host.append(head, tabs, content);

  // ── 渲染 ────────────────────────────────────────────────────────────────
  function currentView(): ViewDef | null {
    return VIEWS.find((view) => view.id === state.view) ?? null;
  }

  function render(): void {
    for (const [id, button] of tabButtons) {
      const active = id === state.view;
      button.classList.toggle("on", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    const view = currentView();
    if (view) renderView(content, view);
    content.scrollTop = 0;
  }

  function setView(view: ViewId): void {
    if (state.view === view) return;
    state.view = view;
    render();
  }

  // ── URL 跟随：导航角标/外部链接改 ?view= 时不重挂组件也要切 ──────────────
  let seenSearch = location.search;
  const poll = window.setInterval(() => {
    if (location.search === seenSearch) return;
    seenSearch = location.search;
    const next = viewFromSearch(seenSearch);
    if (next !== null && next !== state.view) {
      state.view = next;
      render();
    }
  }, LOCATION_POLL_MS);

  // ── 语言切换后重挂文案（首帧可能早于 locale 初始化）──────────────────────
  const syncLabels = (): void => {
    if (titleLabel) titleLabel.textContent = tc("发现", "Discover");
    if (refreshLabel) refreshLabel.textContent = tc("刷新", "Refresh");
    for (const view of VIEWS) {
      const label = tabButtons.get(view.id)?.querySelector("span");
      if (label) label.textContent = viewLabel(view);
    }
    render();
  };
  window.addEventListener("ssd:locale-changed", syncLabels);

  render();

  return {
    setView,
    getView: () => state.view,
    destroy: () => {
      window.clearInterval(poll);
      window.removeEventListener("ssd:locale-changed", syncLabels);
      clear(host);
    },
  };
}

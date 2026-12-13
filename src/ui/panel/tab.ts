/**
 * 演员页 / 工作室页的「发现」tab 注入。
 *
 * 详情页的 tab 条是 React 渲染的，插件只能挂 DOM：往 `.nav-tabs` 里塞一个
 * `li.nav-item.ssd-tab`，再往 `.tab-content` 里塞一个 `div.tab-pane.ssd-tab-pane`。
 * 三条硬约束：
 *   · 不抢原生 DOM 的 id，类名统一 `ssd-` 前缀；
 *   · 每个注入器只认自己建的节点 —— 演员页与工作室页各有一个注入器，
 *     任何一方都不能按类名全局 query 后删除对方的 tab；
 *   · 注入后原生 tab 必须还能正常切：点原生 tab 时我们自己摘掉激活态，
 *     并把原生原本显示的 tab 还原（React 遇到同路由不重渲染，不还原就「第一次点击失灵」）。
 */
import { tc } from "../../core/i18n";
import { warn } from "../../core/log";
import { el } from "../dom";

export interface PanelTabConfig {
  /** 详情页 URL 判据，捕获组 1 是实体 id */
  pathPattern: RegExp;
  /** 编辑/合并/删除这类子路由没有 tab 条 */
  excludePattern?: RegExp;
  /** tab 条容器，按优先级尝试 */
  navSelectors: readonly string[];
  /** 第一次点开 tab 时挂内容；返回的函数在节点被摘掉时调用 */
  render?: (pane: HTMLElement, id: string) => (() => void) | undefined;
}

/**
 * 「打开详情页就直接停在发现 tab」的交接键（原版同名）：
 * 发现页的「发现 Tab」按钮写 `SSD:dp:openTab = <演员 id>` 后跳转，详情页注入完 tab
 * 读到同一个 id 就自动激活一次，然后清掉（只生效一次）。
 */
export const OPEN_TAB_KEY = "SSD:dp:openTab";

function pendingOpenTab(): string | null {
  try {
    return window.sessionStorage.getItem(OPEN_TAB_KEY);
  } catch {
    return null;
  }
}

function clearOpenTab(): void {
  try {
    window.sessionStorage.removeItem(OPEN_TAB_KEY);
  } catch {
    // 隐私模式读不到也删不掉：忽略
  }
}

interface InjectedNodes {
  item: HTMLLIElement;
  link: HTMLAnchorElement;
  pane: HTMLElement;
}

const THROTTLE_MS = 200;

export function startPanelTab(config: PanelTabConfig): () => void {
  let injectedId: string | null = null;
  let nodes: InjectedNodes | null = null;
  let timer = 0;
  let prevLink: HTMLElement | null = null;
  let prevPane: HTMLElement | null = null;
  let rendered = false;
  let cleanup: (() => void) | null = null;
  const watchedNavs = new WeakSet<Element>();

  function entityId(): string | null {
    if (config.excludePattern?.test(location.pathname)) return null;
    return config.pathPattern.exec(location.pathname + location.hash)?.[1] ?? null;
  }

  function findNav(): HTMLElement | null {
    for (const selector of config.navSelectors) {
      const found = document.querySelector<HTMLElement>(selector);
      if (found) return found;
    }
    return null;
  }

  function removeInjected(): void {
    cleanup?.();
    cleanup = null;
    rendered = false;
    nodes?.item.remove();
    nodes?.pane.remove();
    nodes = null;
    injectedId = null;
    prevLink = null;
    prevPane = null;
  }

  function deactivate(): void {
    if (!nodes) return;
    nodes.link.classList.remove("active");
    nodes.pane.classList.remove("active", "show");
    nodes.pane.style.display = "none";
  }

  function activate(): void {
    if (!nodes) return;
    const { link, pane } = nodes;

    // 记下 React 当前显示的原生 tab/pane，供「再点回同一个原生 tab」时还原
    prevLink = document.querySelector<HTMLElement>(".nav-tabs .nav-link.active");
    if (prevLink === link) prevLink = null;
    prevPane = document.querySelector<HTMLElement>(".tab-content .tab-pane.active");
    if (prevPane === pane) prevPane = null;

    for (const node of document.querySelectorAll<HTMLElement>(".nav-tabs .nav-link.active")) {
      if (!node.classList.contains("ssd-nav-link")) {
        node.classList.remove("active");
        node.setAttribute("aria-selected", "false");
      }
    }
    for (const node of document.querySelectorAll<HTMLElement>(".tab-content .tab-pane.active")) {
      if (!node.classList.contains("ssd-tab-pane")) node.classList.remove("active", "show");
    }

    link.classList.add("active");
    link.setAttribute("aria-selected", "true");
    pane.classList.add("active", "show");
    pane.style.display = "";

    // 内容懒挂载：只有用户真的点开「发现」tab 才去扫源，打开演员页不自动发请求
    if (!rendered && config.render !== undefined && injectedId !== null) {
      rendered = true;
      try {
        cleanup = config.render(pane, injectedId) ?? null;
      } catch (error) {
        cleanup = null;
        warn("详情页 tab 内容挂载失败:", error);
      }
    }
  }

  function bindNativeTabs(nav: HTMLElement): void {
    if (watchedNavs.has(nav)) return;
    watchedNavs.add(nav);
    nav.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const link = target.closest(".nav-link");
        if (!link || link.classList.contains("ssd-nav-link")) return;
        deactivate();
        if (link === prevLink) {
          link.classList.add("active");
          link.setAttribute("aria-selected", "true");
          prevPane?.classList.add("active", "show");
        }
        prevLink = null;
        prevPane = null;
      },
      true,
    );
  }

  function ensure(): void {
    const id = entityId();
    if (id === null) {
      removeInjected();
      return;
    }

    const nav = findNav();
    if (!nav) {
      removeInjected();
      return;
    }

    // 从编辑页返回时 React 常常「tab 条先挂、.tab-content 后挂」，落在这个中间态
    // 就等下一拍，别把自己删掉之后再不回来。
    const tabContent = document.querySelector<HTMLElement>(".tab-content");
    if (!tabContent) {
      schedule();
      return;
    }

    // React 重挂 tab 条时会把我们的节点一起冲掉：节点不在文档里就重来一遍
    if (injectedId === id && nodes !== null && nodes.item.isConnected) return;

    removeInjected();

    const item = el("li", "nav-item ssd-tab");
    const link = el("a", "nav-link ssd-nav-link", "<span></span>");
    link.setAttribute("role", "tab");
    link.tabIndex = 0;
    const label = link.querySelector("span");
    if (label) label.textContent = tc("发现", "Discover");
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      activate();
    });
    link.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activate();
    });
    item.appendChild(link);

    const pane = el("div", "tab-pane ssd-tab-pane");
    pane.style.display = "none";
    pane.appendChild(el("div", "ssd-dp-state", tc("还没有数据", "No data yet")));

    nav.appendChild(item);
    tabContent.appendChild(pane);

    nodes = { item, link, pane };
    injectedId = id;
    bindNativeTabs(nav);

    // 从发现页「发现 Tab」按钮跳进来：自动停在发现 tab（只生效一次）
    if (pendingOpenTab() === id) {
      clearOpenTab();
      activate();
    }
  }

  function schedule(): void {
    if (timer !== 0) return;
    timer = window.setTimeout(() => {
      timer = 0;
      ensure();
    }, THROTTLE_MS);
  }

  // React 挂载点：详情页的数据加载、tab 切换、路由进出都会改它
  const root = document.querySelector("#root");
  const observer = root === null ? null : new MutationObserver(() => schedule());
  observer?.observe(root as Element, { childList: true, subtree: true });

  const originalPush = history.pushState.bind(history);
  const originalReplace = history.replaceState.bind(history);
  history.pushState = ((...args: Parameters<History["pushState"]>) => {
    originalPush(...args);
    schedule();
  }) as History["pushState"];
  history.replaceState = ((...args: Parameters<History["replaceState"]>) => {
    originalReplace(...args);
    schedule();
  }) as History["replaceState"];
  window.addEventListener("popstate", schedule);

  const relabel = (): void => {
    if (!nodes) return;
    const label = nodes.link.querySelector("span");
    if (label) label.textContent = tc("发现", "Discover");
    const state = nodes.pane.querySelector(".ssd-dp-state");
    if (state) state.textContent = tc("还没有数据", "No data yet");
  };
  window.addEventListener("ssd:locale-changed", relabel);

  schedule();

  return () => {
    observer?.disconnect();
    history.pushState = originalPush;
    history.replaceState = originalReplace;
    window.removeEventListener("popstate", schedule);
    window.removeEventListener("ssd:locale-changed", relabel);
    if (timer !== 0) window.clearTimeout(timer);
    removeInjected();
  };
}

/**
 * 插件入口：manifest 里 `ui.javascript` 唯一声明的那一个脚本。
 *
 * 只做装配，不写业务：
 *   1. 打版本 banner
 *   2. 语言桥（Stash intl → tc）
 *   3. 演员页 / 工作室页的「发现」tab（不受发现页总闸影响）
 *   4. 发现页：原生菜单项 + 导航入口 + 路由壳（受 enableDiscoverPage 总闸控制）
 */
import { NAV_ID, seedNavOnce } from "../api/nav";
import { primeBootstrap } from "../api/bootstrap";
import { runBackfillWorker } from "../api/backfill";
import { getPluginApi, type PluginApi, type ReactLike } from "../api/plugin-api";
import { readSettings } from "../api/settings";
import { setLocale, tc } from "../core/i18n";
import { banner, info, warn } from "../core/log";
import { installThemeTokens } from "../core/theme";
import { PREF_KEYS, readRaw, removeKey, writeRaw } from "../store/prefs-local";
import { onImportPrefsWritten } from "../store/import-prefs";
import { ignorePrefetchOptions } from "../store/ignore";
import { onPagePrefsWritten } from "../store/page-prefs";
import { onSharedPrefsWarn, queueSharedPrefs, syncSharedPrefs } from "../store/shared-prefs";
import { syncGender } from "../store/gender";
import { showToast } from "../ui/toast";
import { startFollowPoll } from "../ui/follow-poll";
import { SATELLITE_PATH } from "../ui/icons";
import { NOTIFY_EVENT, notifyMuted } from "../store/notify-prefs";
import { UNREAD_EVENT, badgeText, readCachedUnread } from "../ui/nav-badge";
import { mountShell, type ShellHandle } from "../ui/page/shell";
import { installSettingsTestButton } from "../ui/native-settings-test";
import { createViewData } from "../ui/page/view-data";
import { startPerformerTab } from "../ui/panel/performer";
import { startStudioTab } from "../ui/panel/studio";

declare const PLUGIN_VERSION: string;

const NAV_PATH = "/plugins/stashDiscover";

interface EntryState {
  /** 总闸：本地缓存先给首帧用，异步设置回来后校正 */
  discoverEnabled: boolean;
  /** patch/route 只能注册一次 */
  registered: boolean;
  /** 首次 seed 把插件 id 写进 menuItems 之后、配置查询还没刷新的过渡位 */
  navForced: boolean;
}

const state: EntryState = {
  discoverEnabled: readRaw(PREF_KEYS.discoverOn) !== "0",
  registered: false,
  navForced: false,
};

banner(PLUGIN_VERSION);

const api = getPluginApi();
if (api === null) {
  warn("PluginApi 不可用，插件未装配（Stash 版本过旧或脚本未被加载）");
} else {
  start(api);
}

function start(pluginApi: PluginApi): void {
  const discoverPath = onDiscoverPath();
  const detailPath = onDetailPath();
  // 按需首读：只有发现页一次读齐持久化元数据（并顺带按忽略 rev / 5 分钟节流裁剪）
  if (discoverPath) primeDiscoverMeta();

  // 主题令牌：把正文色采下来挂成 --ssd-*，主题切换时重算
  installThemeTokens();

  const react = pluginApi.React;
  if (react === undefined) {
    warn("PluginApi.React 缺失，跳过界面装配");
  } else {
    installLocaleBridge(pluginApi, react);
  }

  // 原生设置卡片头部的「测试」按钮：关掉发现页也要能测连接
  try {
    installSettingsTestButton(pluginApi);
  } catch (error) {
    warn("设置页测试按钮挂载失败:", error);
  }

  // 两个详情页的 tab 与发现页总闸无关：关掉发现页也要能用
  try {
    startPerformerTab();
    startStudioTab();
  } catch (error) {
    warn("详情页 tab 注入失败:", error);
  }

  if (state.discoverEnabled) {
    registerDiscoverEntry(pluginApi);
    // 任意页面（含发现页）打开都读一次后端共享角标；后台 worker 每 6 小时轮询
    void startFollowPoll();
  }
  startSharedPrefs(discoverPath || detailPath);
  refreshSettings(pluginApi);
  // 打开任意 Stash 页面时问一次后端：自动化开关若有开的就自动拉起守护
  // （与原版 App 桥 3 秒后调 worker auto 一致）；Stash 重启后 worker 会断，靠这里自愈。
  window.setTimeout(() => {
    void runBackfillWorker("auto").catch((error: unknown) => warn("补档守护自动启动失败:", error));
  }, 3000);
}

/**
 * 设置跨设备（meta-prefs）：挂写入监听 + 拉一次服务器那份。
 * 不挂在发现页上 —— 标签两项作用在演员页的「发现」tab，发现页关着也可能被改过。
 */
function startSharedPrefs(fetchNow: boolean): void {
  onPagePrefsWritten((patch) => {
    queueSharedPrefs({ prefs: patch as Record<string, unknown> });
  });
  onImportPrefsWritten((doc) => {
    queueSharedPrefs({ import: doc });
  });
  onSharedPrefsWarn((message) => {
    try {
      showToast({
        text: tc(
          "设置已在本机生效，但没能同步到服务器：" + message + "（下次打开会以服务器版本为准）",
          "Applied on this device, but not synced: " +
            message +
            " (the server copy wins next time you open)",
        ),
        duration: 8000,
      });
    } catch (error) {
      warn("设置同步提示失败:", error);
    }
  });
  // 与 V2 同口径：只有发现页 / 演员页 / 工作室页首拉共享设置与性别偏好；
  // 其他页面由 6 小时到点的关注轮询在真正需要时再补读。
  if (!fetchNow) return;
  void syncSharedPrefs().catch((error: unknown) => warn("设置同步失败:", error));
  // 性别偏好也走服务端（meta-gender），非发现页（演员/工作室「发现」tab）同样需要镜像
  void syncGender();
}

/** Stash 的 intl locale → tc()；首帧可能早于 locale 初始化，变化时广播重绘 */
function installLocaleBridge(pluginApi: PluginApi, react: ReactLike): void {
  const hook = pluginApi.libraries?.Intl?.useIntl;
  const patchBefore = pluginApi.patch?.before;
  if (!hook || !patchBefore) return;
  const useIntl: () => { locale?: string } = hook;

  function IntlBridge(): unknown {
    const intl = useIntl() ?? {};
    react.useEffect(() => {
      const next = typeof intl.locale === "string" ? intl.locale : "";
      if (!setLocale(next)) return;
      // 同帧其它 effect 还没挂监听，延到下一拍再广播
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("ssd:locale-changed")), 0);
    });
    return null;
  }

  try {
    patchBefore("App", (props) => {
      if (!props) return [props];
      const children = react.createElement(
        react.Fragment,
        null,
        react.createElement(IntlBridge),
        props.children,
      );
      return [{ ...props, children }];
    });
  } catch (error) {
    warn("语言桥挂不上:", error);
  }
}

function registerDiscoverEntry(pluginApi: PluginApi): void {
  if (state.registered) return;
  const react = pluginApi.React;
  if (react === undefined || typeof pluginApi.register?.route !== "function") {
    warn("register.route 不可用，发现页入口未注册");
    return;
  }
  state.registered = true;

  patchMenuItemsCheckbox(pluginApi);
  patchNavBar(pluginApi, react);
  installPageSessionGuard();

  try {
    pluginApi.register.route(NAV_PATH, createPage(react));
  } catch (error) {
    warn("发现页路由注册失败:", error);
  }

  // 首次安装把 id seed 进 menuItems；之后没勾上就是用户主动取消，不再强插
  seedNavOnce()
    .then((seeded) => {
      if (!seeded) return;
      state.navForced = true;
      info("已把入口写进「设置 → 界面 → 菜单项目」，刷新后可在导航栏看到");
    })
    .catch((error) => warn("导航入口 seed 失败:", error));
}

/**
 * 设置页「菜单项目」里出现一个和内置项同款的原生开关。
 * Stash 的 headingID 走它自己的词典，插件 id 不在词典里会原样回落，所以直接传当前语言文案。
 */
function patchMenuItemsCheckbox(pluginApi: PluginApi): void {
  const patchBefore = pluginApi.patch?.before;
  if (typeof patchBefore !== "function") return;

  try {
    patchBefore("CheckboxGroup", (props) => {
      // 这段跑在 Stash 自己的 render 里：抛异常会把整站换成错误页，一律原样返回
      try {
        if (props?.groupId !== "menu-items" || !Array.isArray(props.items)) return [props];
        const items = props.items as Record<string, unknown>[];
        if (items.some((item) => item?.id === NAV_ID)) return [props];
        return [
          { ...props, items: items.concat([{ id: NAV_ID, headingID: tc("发现", "Discover") }]) },
        ];
      } catch {
        return [props];
      }
    });
  } catch (error) {
    warn("菜单项目开关挂不上:", error);
  }
}

function patchNavBar(pluginApi: PluginApi, react: ReactLike): void {
  const patchBefore = pluginApi.patch?.before;
  if (typeof patchBefore !== "function") return;

  const DiscoverNavItem = createNavItem(pluginApi, react);
  if (DiscoverNavItem === null) {
    warn("导航栏库缺失（Bootstrap.Nav / ReactRouterDOM），入口未挂载");
    return;
  }

  try {
    // before 合并 children：after 只能改已渲染结果，会和其它同样在 after 上重建 children 的插件打架
    patchBefore("MainNavBar.MenuItems", (props) => {
      try {
        if (!props) return [props];
        if (!state.discoverEnabled) return [props];
        if (!navVisible(pluginApi)) return [props];
        const children = react.Children.toArray(props.children);
        children.push(react.createElement(DiscoverNavItem, { key: "ssd-discover" }));
        return [{ ...props, children }];
      } catch {
        return [props];
      }
    });
  } catch (error) {
    warn("导航栏挂不上:", error);
  }
}

/**
 * 入口是否显示以 Stash 的 menuItems 为准（和内置项同一判据）。
 * 读不到配置时一律当「显示」—— 绝不让入口因为一次读取失败静默消失。
 */
function navVisible(pluginApi: PluginApi): boolean {
  const hook = pluginApi.GQL?.useConfigurationQuery;
  if (typeof hook !== "function") return true;
  let data: unknown;
  try {
    data = hook().data;
  } catch {
    return true;
  }
  const items = (data as { configuration?: { interface?: { menuItems?: string[] } } } | undefined)
    ?.configuration?.interface?.menuItems;
  if (!items) return true;
  return items.includes(NAV_ID) || state.navForced;
}

function createNavItem(pluginApi: PluginApi, react: ReactLike): (() => unknown) | null {
  const navLinkWrapper = (pluginApi.libraries?.Bootstrap?.Nav as { Link?: unknown } | undefined)
    ?.Link;
  const routeLink = pluginApi.libraries?.ReactRouterDOM?.NavLink;
  if (!navLinkWrapper || !routeLink) return null;

  function DiscoverNavItem(): unknown {
    const [hidden, setHidden] = react.useState(!state.discoverEnabled);
    const [tick, setTick] = react.useState(0);
    // 角标数字：硬刷新后先用缓存恢复，轮询 / 关注页变化时经事件校正
    const [unread, setUnread] = react.useState(readCachedUnread());
    const [muted, setMuted] = react.useState(notifyMuted());
    react.useEffect(() => {
      const hide = (): void => setHidden(true);
      // 首帧可能早于 locale 初始化：文案变化后重挂一次
      const relabel = (): void => setTick((value) => value + 1);
      const onUnread = (event: Event): void => {
        const detail = (event as CustomEvent<number>).detail;
        const next = Number(detail);
        setUnread(Number.isFinite(next) && next > 0 ? Math.trunc(next) : 0);
      };
      const onNotify = (): void => setMuted(notifyMuted());
      window.addEventListener("ssd:discover-disabled", hide);
      window.addEventListener("ssd:locale-changed", relabel);
      window.addEventListener(UNREAD_EVENT, onUnread);
      window.addEventListener(NOTIFY_EVENT, onNotify);
      return () => {
        window.removeEventListener("ssd:discover-disabled", hide);
        window.removeEventListener("ssd:locale-changed", relabel);
        window.removeEventListener(UNREAD_EVENT, onUnread);
        window.removeEventListener(NOTIFY_EVENT, onNotify);
      };
    }, []);
    void tick;

    // 角标定位：主题接管导航（sticky 的 .sticky-tab 底栏 / .sticky-more 面板）时
    // 把定位交回主题，用 data-nav 标记；关掉主题包裹节点消失，自动退回左上角。
    // 主题也可能用通用选择器（`.btn > span ~ *`）直接给角标补 right 定位，而条目
    // 不在那两个包裹里（桌面 display:contents 分支）—— 只要主题的包裹节点还在
    // （.sticky-probe）就同样交出定位，否则我们的 left:2px 会压过主题，角标塌在左上角。
    const [navHost, setNavHost] = react.useState("");
    react.useEffect(() => {
      const sync = (): void => {
        const node = document.querySelector(".ssd-nav-item");
        if (node === null) return;
        if (node.closest(".sticky-tab")) setNavHost("tab");
        else if (node.closest(".sticky-more")) setNavHost("more");
        else setNavHost(document.querySelector("nav.top-nav .sticky-probe") ? "nav" : "");
      };
      sync();
      const nav = document.querySelector("nav.top-nav");
      const observer = new MutationObserver(sync);
      if (nav !== null) {
        try {
          observer.observe(nav, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["class"],
          });
        } catch {
          // 观察失败不影响默认主题的左上角定位
        }
      }
      window.addEventListener("resize", sync);
      const late = window.setTimeout(sync, 800); // 主题常在首帧之后才重排导航
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", sync);
        window.clearTimeout(late);
      };
    }, []);

    if (hidden) return null;
    const showBadge = !muted && unread > 0;
    // 有未读时点导航直达关注视图（原版同款）
    const to = NAV_PATH + (showBadge ? "?view=follow" : "");
    return react.createElement(
      navLinkWrapper,
      { as: "div", eventKey: NAV_PATH, className: "col-4 col-sm-3 col-md-2 col-lg-auto" },
      react.createElement(
        routeLink,
        {
          to,
          exact: true,
          activeClassName: "active",
          className:
            "btn minimal p-4 p-xl-2 d-flex d-xl-inline-block flex-column justify-content-between align-items-center ssd-nav-item",
        },
        // 图标必须是 <svg> 本身（原版 FontAwesomeIcon 也是这样渲染）：
        // 套一层 span 的话，后面的「发现」文字会被 Sticky 的 `.btn > span ~ *`
        // 当成角标，一起 absolute 到右上角、压成 0.65rem，导航项也只剩十几个像素高。
        react.createElement("svg", {
          className:
            "svg-inline--fa fa-satellite-dish fa-icon nav-menu-icon d-block d-xl-inline mb-2 mb-xl-0",
          "data-prefix": "fas",
          "data-icon": "satellite-dish",
          role: "img",
          xmlns: "http://www.w3.org/2000/svg",
          viewBox: "0 0 512 512",
          fill: "currentColor",
          focusable: "false",
          // 尺寸交给 Stash / 主题的 .svg-inline--fa / .fa-icon / .nav-menu-icon 规则；
          // 原版 FontAwesomeIcon 没有内联 width/height，写死 1em 会让卫星图标比其他导航图标小一圈（移动端更小）。
          "aria-hidden": "true",
          dangerouslySetInnerHTML: { __html: `<path fill="currentColor" d="${SATELLITE_PATH}"/>` },
        }),
        react.createElement("span", null, tc("发现", "Discover")),
        showBadge
          ? react.createElement("b", {
              className: "ssd-navdot",
              "data-n": badgeText(unread),
              "data-nav": navHost === "" ? undefined : navHost,
              "aria-label": String(unread),
            })
          : null,
      ),
    );
  }

  return DiscoverNavItem;
}

/** 模块级会话：发现页改由 getView / 数据集缓存自己保留；离开路由只摘 DOM，不销毁 */
let pageSession: { host: HTMLElement; shell: ShellHandle } | null = null;

function onDiscoverPath(): boolean {
  if (typeof location === "undefined") return false;
  const path = location.pathname.replace(/\/+$/, "");
  return path === NAV_PATH || path.startsWith(NAV_PATH + "/");
}

/** 演员 / 工作室详情页（有「发现」tab 注入；编辑/合并等子路由不算） */
function onDetailPath(): boolean {
  if (typeof location === "undefined") return false;
  const path = location.pathname;
  if (/\/(edit|update|delete|merge)(\/|$)/.test(path)) return false;
  return /\/performers?\/(\d+)/.test(path) || /\/studios?\/(\d+)/.test(path);
}

/** 发现页首屏预热：只读所需 meta，并带上忽略名单的节流 / rev 信息 */
function primeDiscoverMeta(): void {
  void primeBootstrap(ignorePrefetchOptions());
}

function disposePageSession(): void {
  if (pageSession === null) return;
  const { host, shell } = pageSession;
  pageSession = null;
  shell.destroy();
  host.remove();
}

function installPageSessionGuard(): void {
  window.addEventListener("ssd:discover-disabled", disposePageSession);
}

/** 路由壳：React 只负责挂载槽位；手写 DOM 的发现页跨导航 keep-alive */
function createPage(react: ReactLike): () => unknown {
  function DiscoverPage(): unknown {
    const ref = react.useRef<HTMLElement | null>(null);
    react.useEffect(() => {
      const slot = ref.current;
      if (!slot) return undefined;
      if (pageSession === null) {
        // SPA 从别的页面切到发现页时也要先预热一次 meta（已预热则复用同一个 Promise）
        primeDiscoverMeta();
        const host = document.createElement("div");
        host.className = "ssd-dp-page";
        // 先入 DOM 再 mountShell：首屏宽度测量（胶囊/吸顶）需要真实布局
        slot.appendChild(host);
        const shell = mountShell(host, { data: createViewData() });
        pageSession = { host, shell };
      } else {
        slot.appendChild(pageSession.host);
      }
      const session = pageSession;
      session.shell.setActive(true);
      return () => {
        if (pageSession !== session) return;
        session.shell.setActive(false);
        if (session.host.parentElement === slot) slot.removeChild(session.host);
      };
    }, []);
    return react.createElement("div", { ref, className: "ssd-dp-slot" });
  }
  return DiscoverPage;
}

function refreshSettings(pluginApi: PluginApi): void {
  readSettings()
    .then((settings) => {
      const on = settings.enableDiscoverPage;
      // 默认开：不留键；只在关闭时写 "0"。这样初始化清空后不会被首帧缓存重新长出来
      if (on) removeKey(PREF_KEYS.discoverOn);
      else writeRaw(PREF_KEYS.discoverOn, "0");
      if (on === state.discoverEnabled) return;
      state.discoverEnabled = on;
      if (on) {
        registerDiscoverEntry(pluginApi);
        void startFollowPoll();
        return;
      }
      // 关总闸：导航项自己监听这个事件后会返回 null。设置可能在导航项挂载前就回来
      // （事件白丢），所以下一拍再补一次。
      const notifyDisabled = (): void => {
        window.dispatchEvent(new CustomEvent("ssd:discover-disabled"));
      };
      notifyDisabled();
      window.setTimeout(notifyDisabled, 0);
    })
    .catch((error) => warn("读插件设置失败:", error));
}

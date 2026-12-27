/**
 * Stash 原生插件设置卡片头部的「测试」按钮与连接测试弹窗（复刻 V2）。
 *
 * 注入方式照 V2：patch SettingGroup，只对 stashDiscover 自己的卡片动手，把按钮插到
 * 卡片头部「插件论坛链接」按钮左边；不放进 yml settings（那里只能出输入框）。
 * 不受发现页总闸影响 —— 关掉发现页也要能测连接。
 */
import { connectionTest, type CheckItem } from "../api/conn-test";
import type { PluginApi, ReactLike } from "../api/plugin-api";
import { clearSettingsCache, readSettings } from "../api/settings";
import { tc } from "../core/i18n";
import { warn } from "../core/log";

const PLUGIN_ID = "stashDiscover";

interface ReactNodeLike {
  type?: unknown;
  props: Record<string, unknown> & { children?: unknown };
}

interface ModalLibrary {
  (props: Record<string, unknown>): unknown;
  Header: unknown;
  Body: unknown;
  Footer: unknown;
  Title: unknown;
}

interface TestState {
  loading: boolean;
  items: CheckItem[] | null;
  error: string | null;
}

function asNode(value: unknown): ReactNodeLike | null {
  if (value === null || typeof value !== "object") return null;
  const candidate = value as { props?: unknown };
  if (candidate.props === null || typeof candidate.props !== "object") return null;
  return value as ReactNodeLike;
}

/** 在 React 元素树里找第一个满足 predicate 的节点，把 newEl 插到它前面。 */
function injectBefore(
  node: unknown,
  predicate: (candidate: ReactNodeLike) => boolean,
  newEl: unknown,
): boolean {
  const current = asNode(node);
  if (current === null) return false;
  const children = current.props.children;
  if (!Array.isArray(children)) {
    if (!children) return false;
    const child = asNode(children);
    if (child !== null && predicate(child)) {
      current.props.children = [newEl, children];
      return true;
    }
    return injectBefore(children, predicate, newEl);
  }
  for (let i = 0; i < children.length; i += 1) {
    const child = asNode(children[i]);
    if (child !== null && predicate(child)) {
      children.splice(i, 0, newEl);
      return true;
    }
    if (injectBefore(children[i], predicate, newEl)) return true;
  }
  return false;
}

function renderTestRow(react: ReactLike, item: CheckItem, key: string): unknown {
  const status = item.state || (item.ok ? "ok" : "bad");
  return react.createElement(
    "div",
    { key, className: `ssd-test-row is-${status}` },
    react.createElement(
      "span",
      { className: "ssd-test-mark" },
      status === "skip" ? "–" : status === "ok" ? "✓" : status === "unknown" ? "?" : "✗",
    ),
    react.createElement(
      "div",
      { className: "ssd-test-body" },
      react.createElement("div", { className: "ssd-test-name" }, item.label),
      react.createElement("div", { className: "ssd-test-detail" }, item.detail),
      item.hint ? react.createElement("div", { className: "ssd-test-hint" }, item.hint) : null,
    ),
  );
}

function stopBubble(event: { stopPropagation: () => void }): void {
  event.stopPropagation();
}

function buildTestDialog(
  react: ReactLike,
  Modal: ModalLibrary,
  Button: unknown,
): (props: { show: boolean; state: TestState; onClose: () => void; onRun: () => void }) => unknown {
  return function TestDialog(props): unknown {
    const { show, state: st, onClose } = props;
    // React 事件仍会沿 React 树冒泡回设置卡片头（折叠开关），弹窗内的点击就地截断。
    react.useEffect(() => {
      if (!show) return undefined;
      const content = document.querySelector<HTMLElement>(".ssd-test-content");
      const root = content?.closest<HTMLElement>(".modal") ?? null;
      if (content === null || root === null) return undefined;
      let pressed = false;
      let dragged = false;
      let sx = 0;
      let sy = 0;

      const onDown = (event: Event): void => {
        const pointer = event as PointerEvent;
        pressed = true;
        dragged = false;
        sx = pointer.clientX;
        sy = pointer.clientY;
      };
      const onMove = (event: Event): void => {
        if (!pressed) return;
        const pointer = event as PointerEvent;
        if (Math.abs(pointer.clientX - sx) > 8 || Math.abs(pointer.clientY - sy) > 8) {
          dragged = true;
        }
      };
      const onClick = (event: Event): void => {
        const target = event.target as Node | null;
        const inside = target !== null && content.contains(target);
        // 面板内、且不是拖拽松手 → 正常点击，交给按钮自己的 React 处理。
        if (inside && !dragged) {
          pressed = false;
          return;
        }
        // 其余情况（遮罩、拖出面板后的落点）全部就地吞掉。
        event.stopPropagation();
        event.preventDefault();
        if (!dragged && target === root) onClose();
        pressed = false;
        dragged = false;
      };
      const reset = (): void => {
        pressed = false;
        dragged = false;
      };

      root.addEventListener("pointerdown", onDown, true);
      document.addEventListener("pointermove", onMove, true);
      document.addEventListener("click", onClick, true);
      document.addEventListener("pointercancel", reset, true);
      window.addEventListener("blur", reset);
      return () => {
        root.removeEventListener("pointerdown", onDown, true);
        document.removeEventListener("pointermove", onMove, true);
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("pointercancel", reset, true);
        window.removeEventListener("blur", reset);
      };
    }, [show, onClose]);

    let body: unknown;
    if (st.loading) {
      body = react.createElement(
        "div",
        { className: "ssd-test-wait" },
        react.createElement(
          "span",
          { className: "ssd-dp-loading-dots" },
          react.createElement("i"),
          react.createElement("i"),
          react.createElement("i"),
        ),
        react.createElement("span", null, tc("测试中…", "Testing…")),
      );
    } else if (st.error) {
      body = react.createElement("div", { className: "ssd-test-err" }, st.error);
    } else {
      body = (st.items ?? []).map((item, index) =>
        renderTestRow(react, item, item.key || String(index)),
      );
    }

    return react.createElement(
      Modal,
      {
        show,
        onHide: onClose,
        backdrop: "static",
        centered: true,
        dialogClassName: "ssd-test-dialog",
        contentClassName: "ssd-test-content",
      },
      react.createElement(
        Modal.Header,
        { closeButton: true, onClick: stopBubble, onMouseDown: stopBubble },
        react.createElement(Modal.Title, null, tc("连接测试", "Connection test")),
      ),
      react.createElement(
        Modal.Body,
        { onClick: stopBubble, onMouseDown: stopBubble },
        react.createElement("div", { className: "ssd-test-list" }, body),
      ),
      react.createElement(
        Modal.Footer,
        { onClick: stopBubble, onMouseDown: stopBubble },
        react.createElement(
          Button,
          { variant: "secondary", onClick: props.onRun, disabled: st.loading },
          tc("重新测试", "Test again"),
        ),
        react.createElement(Button, { variant: "primary", onClick: onClose }, tc("关闭", "Close")),
      ),
    );
  };
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

export function installSettingsTestButton(pluginApi: PluginApi): void {
  const reactCandidate = pluginApi.React;
  const patchAfter = pluginApi.patch?.after;
  if (reactCandidate === undefined || typeof patchAfter !== "function") return;
  const react: ReactLike = reactCandidate;

  const bootstrap = pluginApi.libraries?.Bootstrap;
  const Button = bootstrap?.Button;
  const modalCandidate = bootstrap?.Modal;
  if (!Button || !modalCandidate) return;
  if (typeof modalCandidate !== "function" && typeof modalCandidate !== "object") return;
  const Modal = modalCandidate as ModalLibrary;
  if (Modal.Header === undefined) return;

  const FaIcon = pluginApi.libraries?.ReactFontAwesome?.FontAwesomeIcon;
  const faFlask = pluginApi.libraries?.FontAwesomeSolid?.faFlask;
  const TestDialog = buildTestDialog(react, Modal, Button);

  function TestButton(): unknown {
    const [open, setOpen] = react.useState(false);
    const [state, setState] = react.useState<TestState>({
      loading: false,
      items: null,
      error: null,
    });
    const seqRef = react.useRef(0);
    const timerRef = react.useRef(0);

    react.useEffect(
      () => () => {
        window.clearTimeout(timerRef.current);
      },
      [],
    );

    function run(): void {
      const mine = seqRef.current + 1;
      seqRef.current = mine;
      window.clearTimeout(timerRef.current);
      setState({ loading: true, items: null, error: null });
      timerRef.current = window.setTimeout(() => {
        if (mine !== seqRef.current) return;
        seqRef.current += 1;
        setState({
          loading: false,
          items: null,
          error: tc(
            "测试超时：1 分钟没有结果，检查下载器/索引器地址与网络后重试",
            "Test timed out after 1 minute — check the downloader and indexer URLs, then retry",
          ),
        });
      }, 60_000);
      // 刚在原生设置页改完配置时，10 秒缓存可能还是旧值；测试前强制重读。
      clearSettingsCache();
      void readSettings(true)
        .then((settings) => connectionTest(settings))
        .then((items) => {
          if (mine !== seqRef.current) return;
          window.clearTimeout(timerRef.current);
          setState({ loading: false, items, error: null });
        })
        .catch((error: unknown) => {
          if (mine !== seqRef.current) return;
          window.clearTimeout(timerRef.current);
          setState({ loading: false, items: null, error: errorText(error) });
        });
    }

    function openIt(): void {
      setOpen(true);
      if (!state.items && !state.loading) run();
    }

    // 刻意用 <a>：Collapsable Plugin Settings 会把卡片头部最后一个 button 认成启用开关。
    const trigger = react.createElement(
      "a",
      {
        className: "btn btn-primary ssd-test-btn",
        role: "button",
        tabIndex: 0,
        onClick: (event: { preventDefault: () => void }) => {
          event.preventDefault();
          openIt();
        },
        onKeyDown: (event: { key: string; preventDefault: () => void }) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openIt();
          }
        },
      },
      FaIcon && faFlask
        ? react.createElement(FaIcon, { icon: faFlask, className: "ssd-test-ico" })
        : null,
      tc("测试", "Test"),
    );

    return react.createElement(
      react.Fragment,
      null,
      trigger,
      react.createElement(TestDialog, {
        show: open,
        state,
        onClose: () => setOpen(false),
        onRun: run,
      }),
    );
  }

  try {
    patchAfter("SettingGroup", (props, _ctx, original) => {
      // 这段跑在 Stash 自己的 render 里：出任何异常都原样返回，别把设置页打崩。
      try {
        if (props === null) return original;
        const topLevel = asNode(props.topLevel);
        const kids = props.children;
        const owner = Array.isArray(kids)
          ? (kids.map(asNode).find((node) => node?.props.pluginID === PLUGIN_ID) ?? null)
          : asNode(kids);
        if (owner === null || topLevel === null) return original;
        const button = react.createElement(TestButton, null);
        const placed = injectBefore(
          topLevel,
          (node) => {
            const type = node.type as { displayName?: string } | null | undefined;
            return type?.displayName === "Button" && Boolean(node.props.href);
          },
          button,
        );
        if (!placed) {
          const children = topLevel.props.children;
          const list = Array.isArray(children) ? children : children ? [children] : [];
          list.push(button);
          topLevel.props.children = list;
        }
      } catch (error) {
        warn("设置页测试按钮注入失败:", error);
      }
      return original;
    });
  } catch (error) {
    warn("设置页测试按钮挂载失败:", error);
  }
}

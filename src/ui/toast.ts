/**
 * 轻提示：忽略 / 入库这类即时动作的反馈，带一个可撤销的动作按钮。
 *
 * 单例容器挂在 body 底部；同一条消息可重复出现（不合并），自动消失。
 */
import { el } from "../ui/dom";
import { tc } from "../core/i18n";

export interface ToastOptions {
  text: string;
  /** 动作按钮（如「撤销」） */
  actionText?: string;
  onAction?: () => void;
  /** 毫秒；默认 5 秒 */
  duration?: number;
}

let wrap: HTMLElement | null = null;

function container(): HTMLElement {
  if (wrap !== null && wrap.isConnected) return wrap;
  wrap = el("div", "ssd-toast-wrap");
  document.body.appendChild(wrap);
  return wrap;
}

export function showToast(options: ToastOptions): void {
  const node = el("div", "ssd-toast");
  node.setAttribute("role", "status");
  const text = el("span", "ssd-toast-text");
  text.textContent = options.text;
  node.appendChild(text);

  let timer = 0;
  const dismiss = (): void => {
    window.clearTimeout(timer);
    node.remove();
    if (wrap !== null && wrap.childElementCount === 0) {
      wrap.remove();
      wrap = null;
    }
  };

  if (options.onAction !== undefined && options.actionText !== undefined) {
    const action = el("button", "ssd-toast-action");
    action.type = "button";
    action.textContent = options.actionText;
    action.addEventListener("click", () => {
      dismiss();
      options.onAction?.();
    });
    node.appendChild(action);
  }

  const close = el("button", "ssd-toast-close");
  close.type = "button";
  close.title = tc("关闭", "Close");
  close.setAttribute("aria-label", tc("关闭", "Close"));
  close.textContent = "×";
  close.addEventListener("click", dismiss);
  node.appendChild(close);

  container().appendChild(node);
  timer = window.setTimeout(dismiss, options.duration ?? 5000);
}

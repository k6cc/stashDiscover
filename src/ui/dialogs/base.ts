/**
 * 弹窗基座：遮罩 + 面板 + 关闭按钮 + 焦点陷阱。
 *
 * 行为与旧实现一致：`role="dialog"` / `aria-modal`、Esc 关闭、点遮罩关闭、
 * Tab 在弹窗内循环、关闭后焦点回到触发元素；内容装在 `.ssd-modal-body` 里滚动，
 * 关闭按钮浮在面板右上角、不随内容滚走。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import { MODAL_X_ICON } from "../icons";

export interface DialogOptions {
  /** 读屏用的标题（不显示；面板里的标题由调用方自己画） */
  label: string;
  body: HTMLElement;
  /** 附加到面板上的类（如 `ssd-scene-dialog`） */
  className?: string;
  onClose?: () => void;
}

export interface DialogHandle {
  element: HTMLElement;
  body: HTMLElement;
  close(): void;
}

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function openDialog(options: DialogOptions): DialogHandle {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const overlay = el("div", "ssd-modal-overlay");
  const modal = el("div", "ssd-modal" + (options.className ? " " + options.className : ""));
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", options.label);
  modal.tabIndex = -1;

  const closeButton = el("button", "ssd-modal-close", MODAL_X_ICON);
  closeButton.type = "button";
  closeButton.title = tc("关闭", "Close");
  closeButton.setAttribute("aria-label", tc("关闭", "Close"));
  modal.appendChild(closeButton);

  const body = el("div", "ssd-modal-body");
  body.appendChild(options.body);
  modal.appendChild(body);
  overlay.appendChild(modal);

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    overlay.remove();
    document.documentElement.classList.remove("ssd-modal-open");
    if (previousFocus && previousFocus.isConnected) previousFocus.focus();
    options.onClose?.();
  }

  function focusables(): HTMLElement[] {
    return [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (node) => node.offsetParent !== null || node === closeButton,
    );
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusables();
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) {
      event.preventDefault();
      modal.focus();
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === modal)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // 遮罩关闭必须落在 click：若 pointerdown 就移除弹窗，随后的 click 会穿透到下层卡片。
  // 同时记录按下起点，避免从弹窗内部拖选到遮罩时误关。
  let downOnOverlay = false;
  overlay.addEventListener("pointerdown", (event) => {
    downOnOverlay = event.target === overlay;
  });
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay && downOnOverlay) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    downOnOverlay = false;
  });
  closeButton.addEventListener("click", close);
  document.addEventListener("keydown", onKeyDown, true);
  document.documentElement.classList.add("ssd-modal-open");

  document.body.appendChild(overlay);
  // 首帧把焦点放进面板：读屏与键盘用户不会还停在背景卡片上
  const firstFocusable = focusables()[0];
  (firstFocusable ?? modal).focus();

  return { element: modal, body, close };
}

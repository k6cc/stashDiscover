/**
 * 关注按钮：卡片浮窗 / 关注页组头共用一个。
 *
 * 点击后自己进 busy、等回调返回新状态再翻面；失败由调用方给页头提示，
 * 这里不弹自己的 toast（「看着成功其实没写」比报错更糟）。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import { ICONS } from "../icons";

export interface FollowBtnOptions {
  followed: boolean;
  /** true = 只显示图标（组头 / 紧凑位置） */
  iconOnly?: boolean;
  onToggle: () => boolean | Promise<boolean>;
}

export interface FollowBtnHandle {
  el: HTMLButtonElement;
  setOn(on: boolean): void;
  setBusy(busy: boolean): void;
}

export function createFollowBtn(options: FollowBtnOptions): FollowBtnHandle {
  const button = el("button", "ssd-follow-btn");
  button.type = "button";
  let followed = options.followed;
  let busy = false;

  function paint(): void {
    button.classList.toggle("is-on", followed);
    button.disabled = busy;
    button.innerHTML = followed
      ? options.iconOnly === true
        ? ICONS.heartOff
        : ICONS.heartFill
      : ICONS.follow;
    if (options.iconOnly !== true) {
      const text = document.createElement("span");
      text.textContent = followed ? tc("已关注", "Following") : tc("关注", "Follow");
      button.appendChild(text);
    }
    const label = followed
      ? tc("取消关注", "Unfollow")
      : tc("关注这位演员", "Follow this performer");
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", followed ? "true" : "false");
  }

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    event.preventDefault();
    if (busy) return;
    busy = true;
    paint();
    Promise.resolve(options.onToggle())
      .then((on) => {
        followed = on;
      })
      .catch(() => {
        // 失败保持原状态；调用方负责提示
      })
      .finally(() => {
        busy = false;
        paint();
      });
  });

  paint();
  return {
    el: button,
    setOn(on) {
      followed = on;
      paint();
    },
    setBusy(next) {
      busy = next;
      paint();
    },
  };
}

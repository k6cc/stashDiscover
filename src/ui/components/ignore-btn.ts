/** 忽略按钮：卡片右上角 / 弹窗动作区共用；即时生效、由调用方给撤销 toast。 */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import { ICONS } from "../icons";

export interface IgnoreBtnOptions {
  onIgnore: () => void;
  /** 显示文字（弹窗用）；不传 = 只显示图标（卡片用） */
  label?: string;
  title?: string;
}

export function createIgnoreBtn(options: IgnoreBtnOptions): HTMLButtonElement {
  const label = options.label ?? "";
  const button = el("button", "ssd-ignore-btn" + (label === "" ? " icon-only" : ""));
  button.type = "button";
  button.innerHTML = `${ICONS.eyeOff}${label === "" ? "" : `<span>${label}</span>`}`;
  const title = options.title ?? tc("忽略这条", "Ignore this");
  button.title = title;
  button.setAttribute("aria-label", title);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    event.preventDefault();
    options.onIgnore();
  });
  return button;
}

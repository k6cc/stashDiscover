/**
 * 设置页的共用件：分组标题 / 设置行 / 开关 / 下拉 / 动作按钮 / 二次确认态。
 *
 * 所有设置行都是「左侧标题 + 右侧控件」；副标题与说明由调用方追加，
 * 避免把一段长文案塞进每行的标题里。
 */
import { el } from "../dom";

export function sectionTitle(text: string): HTMLElement {
  const title = el("h3", "ssd-set-h");
  title.textContent = text;
  return title;
}

export function settingBox(className = ""): HTMLElement {
  return el("div", "ssd-set-box" + (className === "" ? "" : " " + className));
}

export interface SettingRow {
  row: HTMLElement;
  control: HTMLElement;
  name: HTMLElement;
  setOff(off: boolean): void;
}

export function settingRow(label: string, className = ""): SettingRow {
  const row = el("div", "ssd-set-row" + (className === "" ? "" : " " + className));
  const name = el("span", "ssd-set-name");
  name.textContent = label;
  const control = el("div", "ssd-set-ctl");
  row.append(name, control);
  return {
    row,
    control,
    name,
    setOff(off: boolean) {
      row.classList.toggle("is-off", off);
    },
  };
}

export function hint(text: string, className = ""): HTMLElement {
  const node = el("div", "ssd-set-hint" + (className === "" ? "" : " " + className));
  node.textContent = text;
  return node;
}

export function selectControl(
  values: readonly { value: string; label: string }[],
  current: string,
  onChange: (value: string) => void,
  label = "",
): HTMLSelectElement {
  const select = document.createElement("select");
  select.className = "ssd-set-select";
  for (const item of values) {
    const option = document.createElement("option");
    option.value = item.value;
    option.textContent = item.label;
    select.appendChild(option);
  }
  select.value = current;
  if (label !== "") select.setAttribute("aria-label", label);
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

export function numberSelect(
  from: number,
  to: number,
  current: number,
  onChange: (value: number) => void,
  label = "",
): HTMLSelectElement {
  const values: { value: string; label: string }[] = [];
  for (let n = from; n <= to; n += 1) values.push({ value: String(n), label: String(n) });
  return selectControl(values, String(current), (value) => onChange(Number(value)), label);
}

export function switchToggle(
  on: boolean,
  onChange: (on: boolean) => void,
  label: string,
): HTMLButtonElement {
  const button = el("button", "ssd-set-switch");
  button.type = "button";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", label);
  button.appendChild(el("span", "ssd-set-knob"));
  const paint = (value: boolean): void => {
    button.classList.toggle("on", value);
    button.setAttribute("aria-checked", value ? "true" : "false");
  };
  paint(on);
  button.addEventListener("click", () => {
    const next = !button.classList.contains("on");
    paint(next);
    onChange(next);
  });
  return button;
}

export interface ActionButtonOptions {
  label: string;
  icon?: string;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  title?: string;
}

export function actionButton(options: ActionButtonOptions): HTMLButtonElement {
  const button = el(
    "button",
    "ssd-set-btn" +
      (options.primary === true ? " is-primary" : "") +
      (options.danger === true ? " is-danger" : ""),
    (options.icon ?? "") + `<span>${options.label}</span>`,
  );
  button.type = "button";
  if (options.title !== undefined) button.title = options.title;
  button.addEventListener("click", options.onClick);
  return button;
}

export interface ConfirmButtonOptions {
  label: string;
  armLabel: string;
  busyLabel?: string;
  icon?: string;
  title?: string;
  danger?: boolean;
  /** 默认 4 秒无操作复位 */
  armedMs?: number;
  onConfirm: () => Promise<void> | void;
}

/**
 * 行内二次确认：第一次点击进入确认态（红色 + 换文案），4 秒后复位；
 * 第二次点击才执行。执行期间禁用，失败由 onConfirm 自己反馈。
 */
export function confirmButton(options: ConfirmButtonOptions): HTMLButtonElement {
  const button = el("button", "ssd-set-btn ssd-set-confirm");
  button.type = "button";
  if (options.title !== undefined) button.title = options.title;
  if (options.danger === true) button.classList.add("is-danger");

  let armed = false;
  let busy = false;
  let timer = 0;

  const paint = (): void => {
    const label = busy
      ? (options.busyLabel ?? options.label)
      : armed
        ? options.armLabel
        : options.label;
    button.innerHTML = (options.icon ?? "") + `<span>${label}</span>`;
    button.classList.toggle("is-armed", armed && !busy);
    button.disabled = busy;
  };
  const reset = (): void => {
    armed = false;
    if (timer !== 0) window.clearTimeout(timer);
    timer = 0;
    paint();
  };

  paint();
  button.addEventListener("click", () => {
    if (busy) return;
    if (!armed) {
      armed = true;
      paint();
      if (timer !== 0) window.clearTimeout(timer);
      timer = window.setTimeout(reset, options.armedMs ?? 4000);
      return;
    }
    armed = false;
    if (timer !== 0) window.clearTimeout(timer);
    timer = 0;
    busy = true;
    paint();
    void Promise.resolve(options.onConfirm())
      .catch(() => undefined)
      .finally(() => {
        busy = false;
        paint();
      });
  });
  return button;
}

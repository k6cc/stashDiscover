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

export function nativeSelectControl(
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

interface NselState {
  panel: HTMLElement;
  btn: HTMLButtonElement;
  sel: HTMLSelectElement;
  onDoc: (ev: Event) => void;
  onKey: (ev: KeyboardEvent) => void;
}

let openNsel: NselState | null = null;

/** 关闭设置页打开中的自绘下拉面板（页面重绘 / 切走设置页前调用） */
export function closeSettingSelect(): void {
  const state = openNsel;
  if (!state) return;
  openNsel = null;
  state.panel.remove();
  state.btn.setAttribute("aria-expanded", "false");
  document.removeEventListener("mousedown", state.onDoc, true);
  window.removeEventListener("resize", state.onDoc, true);
  window.removeEventListener("scroll", state.onDoc, true);
  document.removeEventListener("keydown", state.onKey, true);
}

let nselCanvas: HTMLCanvasElement | null = null;

/** 按钮宽度按最长 option 文本量：文字 + 左右 padding(8×2) + 三角(7) + gap(6) + 边框(2) */
function fitNsel(sel: HTMLSelectElement, btn: HTMLButtonElement): void {
  const cs = getComputedStyle(btn);
  if (nselCanvas === null) nselCanvas = document.createElement("canvas");
  const ctx = nselCanvas.getContext("2d");
  let max = 0;
  if (ctx) {
    ctx.font = `${cs.fontWeight || "400"} ${cs.fontSize || "12.5px"} ${cs.fontFamily || "sans-serif"}`;
    for (const option of Array.from(sel.options)) {
      const width = ctx.measureText(option.textContent ?? "").width;
      if (width > max) max = width;
    }
  } else {
    for (const option of Array.from(sel.options)) {
      const width = (option.textContent ?? "").length * 7;
      if (width > max) max = width;
    }
  }
  btn.style.minWidth = `${Math.max(44, Math.ceil(max) + 31)}px`;
}

/**
 * 设置页下拉：自绘按钮 + 挂 body 的 fixed 浮层（下方不够自动上翻并避让视口边界）。
 * 原生 select 隐藏保留为 value/change 唯一来源，结构与原版 enhanceSettingSelects 对齐。
 */
export function selectControl(
  values: readonly { value: string; label: string }[],
  current: string,
  onChange: (value: string) => void,
  label = "",
): HTMLElement {
  const wrap = el("span", "ssd-set-nwrap");
  const select = document.createElement("select");
  select.className = "ssd-set-select ssd-set-nsel-off";
  for (const item of values) {
    const option = document.createElement("option");
    option.value = item.value;
    option.textContent = item.label;
    select.appendChild(option);
  }
  select.value = current;
  if (label !== "") select.setAttribute("aria-label", label);
  select.addEventListener("change", () => onChange(select.value));

  const btn = el("button", "ssd-set-select ssd-set-nsel-btn") as HTMLButtonElement;
  btn.type = "button";
  if (label !== "") btn.setAttribute("aria-label", label);
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");

  const sync = (): void => {
    const option = select.options[select.selectedIndex];
    btn.textContent = option ? (option.textContent ?? "") : "";
  };
  sync();

  const open = (): void => {
    closeSettingSelect();
    sync();
    fitNsel(select, btn);
    const rect = btn.getBoundingClientRect();
    const panel = el("div", "ssd-set-nsel-panel");
    panel.setAttribute("role", "listbox");
    if (label !== "") panel.setAttribute("aria-label", label);
    const opts: HTMLButtonElement[] = [];
    for (const option of Array.from(select.options)) {
      const selected = option.value === select.value;
      const item = el("button", "ssd-set-nsel-opt" + (selected ? " on" : "")) as HTMLButtonElement;
      item.type = "button";
      item.textContent = option.textContent;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", selected ? "true" : "false");
      item.addEventListener("click", () => {
        const changed = select.value !== option.value;
        closeSettingSelect();
        if (changed) {
          select.value = option.value;
          select.dispatchEvent(new Event("change"));
        }
        sync();
      });
      opts.push(item);
      panel.appendChild(item);
    }
    document.body.appendChild(panel);

    // 默认向下；下方不足 140px 且上方更宽裕时向上翻
    const gap = 6;
    const edge = 8;
    const below = window.innerHeight - rect.bottom - gap - edge;
    const above = rect.top - gap - edge;
    const up = below < 140 && above > below;
    const maxH = Math.min(340, Math.max(90, up ? above : below));
    panel.style.maxHeight = `${maxH}px`;
    const pw = Math.min(Math.round(rect.width), window.innerWidth - edge * 2);
    panel.style.width = `${pw}px`;
    const ph = Math.min(panel.scrollHeight, maxH);
    const left = Math.max(edge, Math.min(rect.left, window.innerWidth - pw - edge));
    let top = up ? rect.top - ph - 4 : rect.bottom + 4;
    top = Math.max(edge, Math.min(top, window.innerHeight - ph - edge));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;

    let idx = -1;
    opts.forEach((item, index) => {
      if (item.classList.contains("on")) idx = index;
    });
    const activate = (next: number): void => {
      if (opts.length === 0) return;
      idx = (next + opts.length) % opts.length;
      opts.forEach((item, index) => {
        item.classList.toggle("act", index === idx);
      });
      opts[idx]?.scrollIntoView({ block: "nearest" });
    };
    if (idx >= 0) opts[idx]?.scrollIntoView({ block: "nearest" });

    // 点外部 / 滚动 / 改窗口大小 → 关；面板自身滚动不算
    const onDoc = (ev: Event): void => {
      if (ev.type === "scroll") {
        if (!panel.contains(ev.target as Node)) closeSettingSelect();
        return;
      }
      if (ev.type === "resize") {
        closeSettingSelect();
        return;
      }
      const target = ev.target as Node;
      if (panel.contains(target) || btn.contains(target)) return;
      closeSettingSelect();
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        closeSettingSelect();
        btn.focus();
        return;
      }
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        activate(idx + 1);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        activate(idx - 1);
        return;
      }
      const target = idx >= 0 ? opts[idx] : undefined;
      if ((ev.key === "Enter" || ev.key === " ") && target) {
        ev.preventDefault();
        target.click();
      }
    };
    document.addEventListener("mousedown", onDoc, true);
    window.addEventListener("resize", onDoc, true);
    window.addEventListener("scroll", onDoc, true);
    document.addEventListener("keydown", onKey, true);
    openNsel = { panel, btn, sel: select, onDoc, onKey };
    btn.setAttribute("aria-expanded", "true");
  };

  btn.addEventListener("click", () => {
    if (openNsel && openNsel.sel === select) {
      closeSettingSelect();
      return;
    }
    open();
  });

  wrap.append(select, btn);
  // 挂进 DOM 后才有真实字体样式；首帧前补测宽度（打开时也会再测一次）
  requestAnimationFrame(() => {
    if (btn.isConnected) fitNsel(select, btn);
  });
  return wrap;
}

export function numberSelect(
  from: number,
  to: number,
  current: number,
  onChange: (value: number) => void,
  label = "",
): HTMLElement {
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
  /** 半透明底非实心按钮 */
  soft?: boolean;
  /** 附加 class（便于定位这类跨页共用的按钮） */
  className?: string;
  /** 瞬时反馈态（原版 busy / ok / err）：busy 图标旋转，ok 绿色实心，err 红色实心 */
  face?: "busy" | "ok" | "err" | null;
  disabled?: boolean;
  title?: string;
}

export function actionButton(options: ActionButtonOptions): HTMLButtonElement {
  const face = options.face ?? null;
  const button = el(
    "button",
    "ssd-set-btn" +
      (options.primary === true ? " is-primary" : "") +
      (options.danger === true ? " is-danger" : "") +
      (options.soft === true ? " is-soft" : "") +
      (face === null ? "" : " " + face) +
      (options.className === undefined || options.className === "" ? "" : " " + options.className),
    (options.icon ?? "") + `<span>${options.label}</span>`,
  );
  button.type = "button";
  if (options.disabled === true || face === "busy") button.disabled = true;
  if (face === "ok") button.setAttribute("aria-disabled", "true");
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

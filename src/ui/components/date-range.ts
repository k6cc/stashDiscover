/**
 * 累计热度 · 发行时间范围（复刻 V2 `drMount` 的 dp 变体）。
 *
 * 非 since：原生 select。
 * since：[▾][文本日期框][日历按钮] 三格连体；日期框逐段补横线 + 700ms/失焦/回车生效；
 * 月历按 Stash 原生 react-datepicker 的 DOM 类名自绘，配色/尺寸走 views.css 里的原版样式。
 */
import { isZh, tc } from "../../core/i18n";

export type RangeOption = { key: string; days: number; zh: string; en: string };

const MIN_DATE = "1900-01-01";
const CARET =
  '<svg viewBox="1.25 3.0 2.5 4.0" fill="currentColor" aria-hidden="true">' +
  '<polygon points="1.41 4.67 2.48 3.18 3.54 4.67"/>' +
  '<polygon points="3.54 5.33 2.48 6.82 1.41 5.33"/></svg>';
const CAL_ICON =
  '<svg viewBox="0 0 448 512" fill="currentColor" aria-hidden="true">' +
  '<path d="M120 0c13.3 0 24 10.7 24 24l0 40 160 0 0-40c0-13.3 10.7-24 24-24s24 10.7 24 24l0 40 32 0c35.3 0 64 28.7 64 64l0 288c0 35.3-28.7 64-64 64L64 480c-35.3 0-64-28.7-64-64L0 128C0 92.7 28.7 64 64 64l32 0 0-40c0-13.3 10.7-24 24-24zm0 112l-56 0c-8.8 0-16 7.2-16 16l0 48 352 0 0-48c0-8.8-7.2-16-16-16l-264 0zM48 224l0 192c0 8.8 7.2 16 16 16l320 0c8.8 0 16-7.2 16-16l0-192-352 0z"/></svg>';
const EN_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const EN_WD = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const ZH_WD = ["日", "一", "二", "三", "四", "五", "六"];

function pad(n: number): string {
  return n < 10 ? "0" + n : "" + n;
}

function dateStr(d: Date): string {
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00");
  return !Number.isNaN(d.getTime()) && dateStr(d) === s;
}

function cutoffDate(days: number): string {
  if (days <= 0) return "";
  return dateStr(new Date(Date.now() - days * 86400000));
}

function todayStr(): string {
  return dateStr(new Date());
}

function mk<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== "") node.className = className;
  if (text !== "") node.textContent = text;
  return node;
}

export type DateRangePickerOptions = {
  /** 当前范围 key：7 / 30 / 365 / all / since；native 变体还支持空前缀（默认窗口） */
  range: string;
  /** 当前起始日（YYYY-MM-DD），非 since 时为空串 */
  since: string;
  onPick: (key: string, since: string) => void;
  options: readonly RangeOption[];
  /** dp = 累计热度那套 28px 样式；native = 详情页发现 tab 的原版 Stash 控件 */
  variant?: "dp" | "native";
};

/** 复刻 V2 的 [▾][日期][日历] + 自绘 react-datepicker 月历 */
export function mountDateRangePicker(opts: DateRangePickerOptions): HTMLElement {
  const native = opts.variant === "native";
  const wrap = mk("div", native ? "ssd-range" : "ssd-range ssd-range-dp");
  const isSince = opts.range === "since";
  // 选「自某日起…」时复用当前相对窗口的起始日（7/30/365 天前），窗口不变就不必重查
  const currentOption = opts.options.find((o) => o.key === opts.range);
  const windowSince =
    currentOption !== undefined && currentOption.days > 0 ? cutoffDate(currentOption.days) : "";
  const fallback =
    (opts.since !== "" && validDate(opts.since) ? opts.since : "") ||
    (windowSince !== "" && validDate(windowSince) ? windowSince : "") ||
    cutoffDate(30) ||
    todayStr();
  const initialSince = validDate(opts.since) ? opts.since : fallback;

  let menu: HTMLDivElement | null = null;
  let menuBtn: HTMLButtonElement | null = null;
  let menuDocOff: ((e: PointerEvent) => void) | null = null;
  let menuKeyOff: ((e: KeyboardEvent) => void) | null = null;

  let cal: HTMLDivElement | null = null;
  let calBtn: HTMLButtonElement | null = null;
  let calMonth: Date | null = null;
  let calDocOff: ((e: PointerEvent) => void) | null = null;
  let calKeyOff: ((e: KeyboardEvent) => void) | null = null;
  let calMenu: HTMLDivElement | null = null;

  function pick(key: string): void {
    opts.onPick(key, key === "since" ? initialSince : "");
  }

  function closeMenu(refocus = false): void {
    if (menu !== null) {
      menu.remove();
      menu = null;
    }
    if (menuDocOff !== null) {
      document.removeEventListener("pointerdown", menuDocOff, true);
      menuDocOff = null;
    }
    if (menuKeyOff !== null) {
      document.removeEventListener("keydown", menuKeyOff, true);
      menuKeyOff = null;
    }
    if (menuBtn !== null) {
      menuBtn.setAttribute("aria-expanded", "false");
      menuBtn.classList.remove("on");
    }
    if (refocus && menuBtn !== null) menuBtn.focus();
  }

  function placePop(node: HTMLElement, minBottom: number): void {
    node.classList.remove("is-above");
    node.style.left = "";
    node.style.maxHeight = "";
    const vv = window.visualViewport;
    const vw = Math.round(vv?.width || document.documentElement.clientWidth || window.innerWidth);
    const vh = Math.round(
      vv?.height || window.innerHeight || document.documentElement.clientHeight,
    );
    const vt = Math.round(vv?.offsetTop || 0);
    const vleft = Math.round(vv?.offsetLeft || 0);
    const gutter = 8;
    const r = node.getBoundingClientRect();
    let dx = 0;
    if (r.right > vleft + vw - gutter) dx = vleft + vw - gutter - r.right;
    if (r.left + dx < vleft + gutter) dx = vleft + gutter - r.left;
    if (dx !== 0) node.style.left = node.offsetLeft + dx + "px";
    const r2 = node.getBoundingClientRect();
    const host = wrap.getBoundingClientRect();
    const below = vt + vh - gutter - r2.top;
    const above = host.top - vt - gutter - 4;
    if (below < minBottom && above > below) node.classList.add("is-above");
    const lim = Math.max(
      minBottom,
      Math.round(node.classList.contains("is-above") ? above : below),
    );
    node.style.maxHeight = lim + "px";
    node.classList.toggle("is-scroll", lim < r2.height - 1);
  }

  function closeCalMenu(): void {
    if (calMenu !== null) {
      calMenu.remove();
      calMenu = null;
    }
    if (cal !== null) {
      for (const sel of cal.querySelectorAll(".ssd-range-cal-sel")) {
        sel.setAttribute("aria-expanded", "false");
      }
    }
  }

  function closeCal(refocus = false): void {
    closeCalMenu();
    if (cal !== null) {
      cal.remove();
      cal = null;
    }
    if (calDocOff !== null) {
      document.removeEventListener("pointerdown", calDocOff, true);
      calDocOff = null;
    }
    if (calKeyOff !== null) {
      document.removeEventListener("keydown", calKeyOff, true);
      calKeyOff = null;
    }
    if (calBtn !== null) {
      calBtn.setAttribute("aria-expanded", "false");
      calBtn.classList.remove("on");
    }
    if (refocus && calBtn !== null) calBtn.focus();
  }

  function placeCal(): void {
    if (cal !== null) placePop(cal, 140);
  }

  let applied = initialSince;
  let dateInput: HTMLInputElement | null = null;

  function commitDate(): void {
    if (dateInput === null) return;
    let v = dateInput.value;
    if (!validDate(v) || v < MIN_DATE) return;
    const maxD = todayStr();
    if (v > maxD) v = maxD;
    if (v === applied) return;
    applied = v;
    opts.onPick("since", v);
  }

  function openCal(): void {
    if (cal !== null) {
      closeCal(true);
      return;
    }
    closeMenu();
    const seed = validDate(dateInput?.value ?? "") ? (dateInput?.value ?? "") : initialSince;
    calMonth = new Date(seed + "T00:00:00");
    calMonth.setDate(1);
    buildCal();
    if (cal !== null) wrap.appendChild(cal);
    if (calBtn !== null) {
      calBtn.setAttribute("aria-expanded", "true");
      calBtn.classList.add("on");
    }
    placeCal();
    calDocOff = (e) => {
      if (cal !== null && cal.contains(e.target as Node)) {
        if (
          calMenu !== null &&
          !calMenu.contains(e.target as Node) &&
          !(e.target as Element).closest?.(".ssd-range-cal-sel")
        ) {
          closeCalMenu();
        }
        return;
      }
      if (calMenu !== null && calMenu.contains(e.target as Node)) return;
      if (calBtn !== null && calBtn.contains(e.target as Node)) return;
      closeCal();
    };
    calKeyOff = (e) => {
      if (e.key === "Escape" || e.key === "Esc") {
        e.stopPropagation();
        if (calMenu !== null) {
          closeCalMenu();
          return;
        }
        closeCal(true);
      }
    };
    document.addEventListener("pointerdown", calDocOff, true);
    document.addEventListener("keydown", calKeyOff, true);
  }

  function openCalMenu(kind: "m" | "y", anchor: HTMLElement): void {
    if (cal === null || calMonth === null) return;
    const same = calMenu?.dataset.kind === kind;
    closeCalMenu();
    if (same) return;
    const box = mk(
      "div",
      (kind === "m" ? "react-datepicker__month-dropdown" : "react-datepicker__year-dropdown") +
        " ssd-range-cal-menu",
    );
    box.dataset.kind = kind;
    box.setAttribute("role", "listbox");
    const items: { v: number; t: string }[] = [];
    if (kind === "m") {
      for (let m = 0; m < 12; m++) {
        items.push({ v: m, t: isZh() ? m + 1 + " 月" : (EN_MONTHS[m] ?? "") });
      }
    } else {
      const maxY = new Date().getFullYear();
      const minY = parseInt(MIN_DATE.slice(0, 4), 10) || 1900;
      for (let y = maxY; y >= minY; y--) items.push({ v: y, t: String(y) });
    }
    const cur = kind === "m" ? calMonth.getMonth() : calMonth.getFullYear();
    for (const it of items) {
      const on = it.v === cur;
      const o = mk(
        "div",
        (kind === "m" ? "react-datepicker__month-option" : "react-datepicker__year-option") +
          " ssd-range-cal-opt" +
          (on ? " on" : ""),
      );
      if (on) {
        o.classList.add(
          kind === "m"
            ? "react-datepicker__month-option--selected_month"
            : "react-datepicker__year-option--selected_year",
        );
        const tick = mk(
          "span",
          kind === "m"
            ? "react-datepicker__month-option--selected"
            : "react-datepicker__year-option--selected",
          "✓",
        );
        o.appendChild(tick);
      }
      o.appendChild(document.createTextNode(it.t));
      o.setAttribute("role", "option");
      o.setAttribute("aria-selected", on ? "true" : "false");
      o.addEventListener("click", (e) => {
        e.stopPropagation();
        if (calMonth === null) return;
        calMonth =
          kind === "m"
            ? new Date(calMonth.getFullYear(), it.v, 1)
            : new Date(it.v, calMonth.getMonth(), 1);
        closeCalMenu();
        buildCal();
        placeCal();
      });
      box.appendChild(o);
    }
    cal.appendChild(box);
    calMenu = box;
    anchor.setAttribute("aria-expanded", "true");
    const on = box.querySelector<HTMLElement>(".ssd-range-cal-opt.on");
    if (on !== null) {
      box.scrollTop = Math.max(0, on.offsetTop - Math.round(box.clientHeight / 2));
    }
  }

  function buildCal(): void {
    if (calMonth === null) return;
    closeCalMenu();
    const old = cal;
    if (old !== null) old.remove();
    cal = mk("div", "ssd-range-cal-pop react-datepicker");
    cal.setAttribute("role", "dialog");
    cal.setAttribute("aria-label", tc("选择起始日期", "Pick a start date"));

    const nav = (dir: "previous" | "next"): HTMLButtonElement => {
      const b = mk(
        "button",
        "react-datepicker__navigation react-datepicker__navigation--" +
          dir +
          " ssd-range-cal-nav is-" +
          dir,
      );
      b.type = "button";
      const ico = mk(
        "span",
        "react-datepicker__navigation-icon react-datepicker__navigation-icon--" + dir,
        dir === "previous" ? tc("上个月", "Previous month") : tc("下个月", "Next month"),
      );
      b.appendChild(ico);
      const label =
        dir === "previous" ? tc("上个月", "Previous month") : tc("下个月", "Next month");
      b.title = label;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", () => {
        if (calMonth === null) return;
        calMonth = new Date(
          calMonth.getFullYear(),
          calMonth.getMonth() + (dir === "previous" ? -1 : 1),
          1,
        );
        buildCal();
        placeCal();
      });
      return b;
    };
    cal.append(nav("previous"), nav("next"));

    const mBox = mk(
      "div",
      "react-datepicker__month-dropdown-container react-datepicker__month-dropdown-container--scroll",
    );
    const mBtn = mk("div", "react-datepicker__month-read-view ssd-range-cal-sel");
    mBtn.setAttribute("role", "button");
    mBtn.tabIndex = 0;
    mBtn.title = tc("选择月份", "Pick a month");
    mBtn.setAttribute("aria-haspopup", "listbox");
    mBtn.setAttribute("aria-expanded", "false");
    const mTxt = mk(
      "span",
      "react-datepicker__month-read-view--selected-month",
      isZh() ? calMonth.getMonth() + 1 + " 月" : EN_MONTHS[calMonth.getMonth()],
    );
    mBtn.appendChild(mTxt);
    mBox.appendChild(mBtn);

    const yBox = mk(
      "div",
      "react-datepicker__year-dropdown-container react-datepicker__year-dropdown-container--scroll",
    );
    const yBtn = mk("div", "react-datepicker__year-read-view ssd-range-cal-sel");
    yBtn.setAttribute("role", "button");
    yBtn.tabIndex = 0;
    yBtn.title = tc("选择年份", "Pick a year");
    yBtn.setAttribute("aria-haspopup", "listbox");
    yBtn.setAttribute("aria-expanded", "false");
    const yTxt = mk(
      "span",
      "react-datepicker__year-read-view--selected-year",
      String(calMonth.getFullYear()),
    );
    yBtn.appendChild(yTxt);
    yBox.appendChild(yBtn);

    const dd = mk(
      "div",
      "react-datepicker__header__dropdown react-datepicker__header__dropdown--scroll",
    );
    dd.append(mBox, yBox);

    const head = mk("div", "react-datepicker__header");
    head.appendChild(dd);
    const dn = mk("div", "react-datepicker__day-names");
    for (const w of isZh() ? ZH_WD : EN_WD)
      dn.appendChild(mk("div", "react-datepicker__day-name", w));
    head.appendChild(dn);

    const mon = mk("div", "react-datepicker__month");
    mon.setAttribute("role", "listbox");
    mon.setAttribute("aria-label", tc("日期", "Date"));

    const y0 = calMonth.getFullYear();
    const m0 = calMonth.getMonth();
    const daysInMonth = new Date(y0, m0 + 1, 0).getDate();
    const lead = new Date(y0, m0, 1).getDay();
    const prevDays = new Date(y0, m0, 0).getDate();
    const maxD = todayStr();
    const cells: { d: number; out: boolean }[] = [];
    for (let k = lead - 1; k >= 0; k--) cells.push({ d: prevDays - k, out: true });
    for (let k = 1; k <= daysInMonth; k++) cells.push({ d: k, out: false });
    let nx = 1;
    while (cells.length % 7) cells.push({ d: nx++, out: true });

    for (let wi = 0; wi < cells.length; wi += 7) {
      const wk = mk("div", "react-datepicker__week");
      for (let ci = 0; ci < 7; ci++) {
        const cell = cells[wi + ci];
        if (cell === undefined) continue;
        if (cell.out) {
          wk.appendChild(
            mk(
              "div",
              "react-datepicker__day react-datepicker__day--outside-month ssd-range-cal-day",
              String(cell.d),
            ),
          );
          continue;
        }
        const dv = dateStr(new Date(y0, m0, cell.d));
        let cls = "react-datepicker__day ssd-range-cal-day";
        if (ci === 0 || ci === 6) cls += " react-datepicker__day--weekend";
        if (dv === applied) cls += " react-datepicker__day--selected on";
        if (dv === maxD) cls += " react-datepicker__day--today";
        if (dv < MIN_DATE || dv > maxD) cls += " react-datepicker__day--disabled";
        const day = mk("div", cls, String(cell.d));
        day.setAttribute("role", "button");
        if (dv >= MIN_DATE && dv <= maxD) {
          day.tabIndex = 0;
          day.addEventListener("click", () => {
            closeCal();
            if (dateInput !== null) dateInput.value = dv;
            applied = dv;
            opts.onPick("since", dv);
          });
        }
        wk.appendChild(day);
      }
      mon.appendChild(wk);
    }

    const mc = mk("div", "react-datepicker__month-container");
    mc.append(head, mon);
    cal.appendChild(mc);

    mBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openCalMenu("m", mBtn);
    });
    yBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openCalMenu("y", yBtn);
    });
    wrap.appendChild(cal);
  }

  function openMenu(): void {
    if (menu !== null) {
      closeMenu(true);
      return;
    }
    closeCal();
    menu = mk("div", "ssd-range-menu" + (native ? " dropdown-menu show" : ""));
    menu.setAttribute("role", "menu");
    const activeKey = isSince ? "since" : opts.range;
    const items: { key: string; label: string }[] = opts.options.map((o) => ({
      key: o.key,
      label: tc(o.zh, o.en),
    }));
    items.push({ key: "since", label: tc("自某日起…", "Since a date…") });
    for (const o of items) {
      const on = o.key === activeKey;
      const item = mk(
        "button",
        "ssd-range-item" + (native ? " dropdown-item" : "") + (on ? " on" : ""),
        o.label,
      );
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", on ? "true" : "false");
      item.addEventListener("click", () => {
        closeMenu(true);
        if (o.key === activeKey) return;
        pick(o.key);
      });
      menu.appendChild(item);
    }
    wrap.appendChild(menu);
    if (menuBtn !== null) {
      menuBtn.setAttribute("aria-expanded", "true");
      menuBtn.classList.add("on");
    }
    placePop(menu, 120);
    menuDocOff = (e) => {
      if (menu !== null && menu.contains(e.target as Node)) return;
      if (menuBtn !== null && menuBtn.contains(e.target as Node)) return;
      closeMenu();
    };
    menuKeyOff = (e) => {
      if (e.key === "Escape" || e.key === "Esc") {
        e.stopPropagation();
        closeMenu(true);
      }
    };
    document.addEventListener("pointerdown", menuDocOff, true);
    document.addEventListener("keydown", menuKeyOff, true);
  }

  const select = mk(
    "select",
    native ? "btn-secondary form-control ssd-range-sel" : "ssd-range-sel",
  );
  select.title = native
    ? tc("发行时间", "Released")
    : tc("发行时间（热度仍按全时段的匹配人数排）", "Released (popularity counts all-time)");
  select.setAttribute(
    "aria-label",
    native
      ? tc("发行时间", "Released")
      : tc("累计热度的时间范围", "Window for all-time popularity"),
  );
  for (const o of opts.options) {
    const op = mk("option", "", tc(o.zh, o.en));
    op.value = o.key;
    select.appendChild(op);
  }
  const sinceOpt = mk("option", "", tc("自某日起…", "Since a date…"));
  sinceOpt.value = "since";
  select.appendChild(sinceOpt);
  select.value = isSince ? "since" : opts.range;
  select.addEventListener("change", () => {
    if (select.value === "since") {
      pick("since");
      return;
    }
    const found = opts.options.find((o) => o.key === select.value);
    if (found !== undefined) opts.onPick(found.key, "");
  });

  if (!isSince) {
    wrap.appendChild(select);
    return wrap;
  }

  select.classList.add("is-hidden");
  const sinceGroup = mk("div", "ssd-range-since");

  menuBtn = mk("button", native ? "btn btn-secondary ssd-range-open" : "ssd-range-open");
  menuBtn.type = "button";
  menuBtn.innerHTML = '<span class="ssd-range-ico">' + CARET + "</span>";
  menuBtn.title = tc("换发行时间范围", "Change the release range");
  menuBtn.setAttribute("aria-haspopup", "menu");
  menuBtn.setAttribute("aria-expanded", "false");
  menuBtn.setAttribute("aria-label", tc("换发行时间范围", "Change the release range"));
  menuBtn.addEventListener("click", openMenu);

  dateInput = mk("input", native ? "btn-secondary form-control ssd-range-date" : "ssd-range-date");
  dateInput.type = "text";
  dateInput.inputMode = "numeric";
  dateInput.autocomplete = "off";
  dateInput.spellcheck = false;
  dateInput.maxLength = 10;
  dateInput.value = initialSince;
  dateInput.placeholder = "YYYY-MM-DD";
  dateInput.title = tc("从这天起（含当天）", "From this day on, inclusive");
  dateInput.setAttribute("aria-label", tc("起始日期", "Start date"));
  let commitTimer = 0;
  dateInput.addEventListener("input", () => {
    if (dateInput === null) return;
    const digits = dateInput.value.replace(/\D/g, "").slice(0, 8);
    let out = digits;
    if (digits.length > 6)
      out = digits.slice(0, 4) + "-" + digits.slice(4, 6) + "-" + digits.slice(6);
    else if (digits.length > 4) out = digits.slice(0, 4) + "-" + digits.slice(4);
    if (out !== dateInput.value) dateInput.value = out;
    window.clearTimeout(commitTimer);
    commitTimer = window.setTimeout(commitDate, 700);
  });
  dateInput.addEventListener("change", () => {
    window.clearTimeout(commitTimer);
    commitTimer = window.setTimeout(commitDate, 700);
  });
  dateInput.addEventListener("blur", commitDate);
  dateInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commitDate();
  });

  calBtn = mk("button", native ? "btn btn-secondary ssd-range-cal" : "ssd-range-cal");
  calBtn.type = "button";
  calBtn.innerHTML = '<span class="ssd-range-ico">' + CAL_ICON + "</span>";
  calBtn.title = tc("选择日期", "Pick a date");
  calBtn.setAttribute("aria-haspopup", "dialog");
  calBtn.setAttribute("aria-expanded", "false");
  calBtn.setAttribute("aria-label", tc("选择日期", "Pick a date"));
  calBtn.addEventListener("click", openCal);

  sinceGroup.append(menuBtn, dateInput, calBtn);
  wrap.appendChild(sinceGroup);
  return wrap;
}

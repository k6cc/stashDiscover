/**
 * 标签筛选按钮 + 面板（发现页工具栏）。
 *
 * 规则本身在 `domain/tags.ts`：这里只画三态行、把点击翻译成 `cycleTag`。
 */
import { tc } from "../../core/i18n";
import {
  clearTags,
  cycleTag,
  isTagActive,
  setTagsAll,
  type TagOption,
  type TagRules,
} from "../../domain/tags";
import { el } from "../dom";
import { ICONS } from "../icons";

export interface TagFilterState {
  rules: TagRules;
  options: TagOption[];
}

export interface TagFilterEvents {
  onRules(rules: TagRules): void;
  /** 详情页「发现」tab：套 Stash 原生按钮/表单类名，让第三方主题直接命中 */
  native?: boolean;
}

export interface TagFilterHandle {
  el: HTMLElement;
  update(state: TagFilterState): void;
  /** 多选态：按钮与面板一并禁用（规则会换掉这一屏） */
  setDisabled(disabled: boolean): void;
  isOpen(): boolean;
  /** 宿主重挂 / 工具栏重建后按当前按钮位置重新摆放面板 */
  reposition(): void;
  close(): void;
  relabel(): void;
  destroy(): void;
}

const MAX_ROWS = 200;

export function mountTagFilter(events: TagFilterEvents): TagFilterHandle {
  const native = events.native === true;
  const wrap = el("div", native ? "ssd-tagf" : "ssd-tagf ssd-tagf-dp");
  const button = el(
    "button",
    native ? "btn btn-secondary ssd-tagf-btn" : "ssd-dp-tagbtn ssd-tagf-btn",
  );
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  wrap.appendChild(button);

  const panel = el("div", "ssd-tagf-panel" + (native ? " dropdown-menu" : ""));
  panel.setAttribute("role", "dialog");
  panel.hidden = true;

  const query = document.createElement("input");
  query.type = "text";
  query.className = "ssd-tagf-q" + (native ? " text-input form-control" : "");
  const queryWrap = el("div", "ssd-tagf-qwrap");
  queryWrap.appendChild(query);
  const queryClear = el("button", "ssd-clear-x", ICONS.close);
  queryClear.type = "button";
  queryClear.tabIndex = -1;
  queryWrap.appendChild(queryClear);
  panel.appendChild(queryWrap);

  const mode = el("label", "ssd-tagf-mode");
  const modeBox = document.createElement("input");
  modeBox.type = "checkbox";

  const modeTrack = el("span", "ssd-tagf-switch");
  const modeText = el("span", "ssd-tagf-modelabel");
  mode.append(modeBox, modeTrack, modeText);
  panel.appendChild(mode);

  const list = el("div", "ssd-tagf-list");
  panel.appendChild(list);

  const foot = el("div", "ssd-tagf-foot");
  const hint = el("div", "ssd-tagf-hint");
  const clear = el("button", "ssd-tagf-clear" + (native ? " btn btn-secondary" : ""));
  clear.type = "button";
  foot.append(hint, clear);
  panel.appendChild(foot);
  wrap.appendChild(panel);

  let state: TagFilterState = {
    rules: { inc: {}, exc: {}, all: false },
    options: [],
  };

  // 安全区探针：env() 读 computedStyle 是原始 token，用隐藏元素量真实像素后缓存
  let sabPx: number | null = null;
  function safeAreaBottom(): number {
    if (sabPx !== null) return sabPx;
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:absolute;left:-9999px;top:0;width:0;height:0;" +
      "height:env(safe-area-inset-bottom, 0px);visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
    let h = 0;
    try {
      h = probe.getBoundingClientRect().height || 0;
    } catch {
      // 老浏览器
    }
    probe.remove();
    sabPx = Math.round(h);
    return sabPx;
  }

  function viewportBox(): { w: number; h: number; top: number; left: number } {
    const vv = window.visualViewport;
    return {
      w: Math.round(vv?.width || document.documentElement.clientWidth || window.innerWidth),
      h: Math.round(vv?.height || window.innerHeight || document.documentElement.clientHeight),
      top: Math.round(vv?.offsetTop || 0),
      left: Math.round(vv?.offsetLeft || 0),
    };
  }

  /**
   * 面板别伸出可视区（照原版 2.10.1 的 place）：visualViewport + 底部固定导航 +
   * 安全区探针 + 纯触屏 20px 余量；下方装不下先翻到按钮上方，再不够改 fixed 兜底；
   * 标签列表按剩余高度限高，面板本体不滚。
   */
  function placePanel(): void {
    if (panel.hidden) return;
    panel.style.position = "";
    panel.style.top = "";
    panel.style.left = "";
    panel.style.width = "";
    panel.style.maxHeight = "";
    panel.style.overflowY = "";
    panel.classList.remove("is-above");
    list.style.maxHeight = "";
    const v = viewportBox();
    let barH = 0;
    for (const bar of document.querySelectorAll<HTMLElement>("nav, .navbar")) {
      if (bar.contains(panel)) continue;
      if (getComputedStyle(bar).position !== "fixed") continue;
      const rc = bar.getBoundingClientRect();
      if (rc.height < 20 || rc.bottom < window.innerHeight - 2) continue;
      if (rc.height > barH) barH = rc.height;
    }
    barH = Math.round(barH);
    const gutter = 8;
    const host = wrap.getBoundingClientRect();
    const availW = v.w - gutter * 2;
    const roomRight = v.left + v.w - gutter - Math.max(host.left, v.left + gutter);
    const width = Math.max(200, Math.min(300, availW, roomRight));
    panel.style.width = `${width}px`;
    const rect = panel.getBoundingClientRect();
    let dx = 0;
    if (rect.right > v.left + v.w - gutter) dx = v.left + v.w - gutter - rect.right;
    if (rect.left + dx < v.left + gutter) dx = v.left + gutter - rect.left;
    if (dx !== 0) panel.style.left = `${panel.offsetLeft + dx}px`;
    let rect2 = panel.getBoundingClientRect();
    const sab = safeAreaBottom();
    const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
    const bottomEdge = v.top + v.h - gutter - sab - (barH ? barH + 4 : coarse ? 20 : 0);
    const below = bottomEdge - rect2.top;
    const above = host.top - v.top - gutter - 6;
    let flip = false;
    let fixed = false;
    let fixedRoom = 0;
    if (rect2.height > below) {
      if (above >= Math.min(rect2.height, 260) || above > below) flip = true;
      else fixed = true;
    }
    if (fixed) {
      panel.style.position = "fixed";
      panel.style.overflowY = "auto";
      const lw = Math.max(200, Math.min(width, availW));
      panel.style.width = `${lw}px`;
      const lx = Math.max(v.left + gutter, Math.min(host.left, v.left + v.w - gutter - lw));
      panel.style.left = `${lx}px`;
      const spaceBelow = bottomEdge - (host.bottom + 4);
      const spaceAbove = host.top - (v.top + gutter) - 4;
      const useBelow = spaceBelow >= spaceAbove;
      const sideRoom = Math.max(140, useBelow ? spaceBelow : spaceAbove);
      const wantH = Math.min(sideRoom, rect2.height);
      panel.style.maxHeight = `${sideRoom}px`;
      panel.style.top = useBelow
        ? `${host.bottom + 4}px`
        : `${Math.max(v.top + gutter, host.top - 4 - wantH)}px`;
      rect2 = panel.getBoundingClientRect();
      if (rect2.bottom > bottomEdge) {
        panel.style.top = `${Math.max(v.top + gutter, bottomEdge - rect2.height)}px`;
      }
      rect2 = panel.getBoundingClientRect();
      fixedRoom = bottomEdge - rect2.top;
    }
    if (flip) panel.classList.add("is-above");
    const room = Math.max(120, flip ? above : fixed ? fixedRoom : below);
    const chrome = rect2.height - list.offsetHeight;
    const listCap = Math.max(60, Math.min(320, room - chrome - 8));
    list.style.maxHeight = `${listCap}px`;
    panel.style.maxHeight = `${room}px`;
    const rect3 = panel.getBoundingClientRect();
    const over = Math.round(rect3.bottom - bottomEdge);
    if (over > 0) {
      const capH = Math.max(96, Math.round(rect3.height - over));
      panel.style.maxHeight = `${capH}px`;
      const lh = list.offsetHeight;
      list.style.maxHeight = `${Math.max(48, lh - over)}px`;
    }
    panel.style.overflowY = panel.scrollHeight > panel.clientHeight + 2 ? "auto" : "hidden";
  }

  let vpBound = false;
  const onViewportChange = (): void => {
    if (!panel.hidden) placePanel();
  };
  function bindVp(bind: boolean): void {
    if (bind === vpBound) return;
    vpBound = bind;
    const vv = window.visualViewport;
    if (bind) {
      window.addEventListener("resize", onViewportChange);
      window.addEventListener("orientationchange", onViewportChange);
      vv?.addEventListener("resize", onViewportChange);
      vv?.addEventListener("scroll", onViewportChange);
    } else {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("orientationchange", onViewportChange);
      vv?.removeEventListener("resize", onViewportChange);
      vv?.removeEventListener("scroll", onViewportChange);
    }
  }

  let docBound = false;
  function onDocPointer(event: Event): void {
    if (panel.hidden) return;
    const target = event.target;
    if (target instanceof Node && wrap.contains(target)) return;
    setOpen(false);
  }
  function onDocKey(event: KeyboardEvent): void {
    if (event.key !== "Escape" || panel.hidden) return;
    setOpen(false);
  }
  function bindDoc(bind: boolean): void {
    if (bind === docBound) return;
    docBound = bind;
    if (bind) {
      document.addEventListener("pointerdown", onDocPointer, true);
      document.addEventListener("keydown", onDocKey, true);
    } else {
      document.removeEventListener("pointerdown", onDocPointer, true);
      document.removeEventListener("keydown", onDocKey, true);
    }
  }

  function setOpen(open: boolean): void {
    panel.hidden = !open;
    if (native) panel.classList.toggle("show", open);
    wrap.classList.toggle("is-open", open);
    button.setAttribute("aria-expanded", open ? "true" : "false");
    paintButton();
    bindDoc(open);
    bindVp(open);
    if (open) {
      paintRows();
      placePanel();
      requestAnimationFrame(() => {
        if (!panel.hidden) placePanel();
      });
      window.setTimeout(() => query.focus(), 0);
    }
  }

  function paintButton(): void {
    const count = Object.keys(state.rules.inc).length + Object.keys(state.rules.exc).length;
    button.innerHTML = ICONS.tags;
    button.title = tc(
      "标签工具 · 按 stash-box 上的场景标签筛选",
      "Tag tools · filter by the scenes' stash-box tags",
    );
    button.setAttribute(
      "aria-label",
      count
        ? tc("标签筛选：" + count + " 条规则", "Tag filter: " + count + " active")
        : tc("标签筛选", "Tag filter"),
    );
    button.classList.toggle(native ? "active" : "on", count > 0 || !panel.hidden);
    if (count > 0) {
      const badge = el("span", "ssd-tagf-n");
      badge.textContent = String(count);
      button.appendChild(badge);
    }
  }

  function paintRows(): void {
    const needle = query.value.trim().toLowerCase();
    const shown = state.options.filter(
      (option) => needle === "" || option.name.toLowerCase().includes(needle),
    );
    const rows = shown.slice(0, MAX_ROWS);

    const nodes: HTMLElement[] = [];
    for (const option of rows) {
      const row = el("button", "ssd-tagf-row" + (option.state === "" ? "" : " is-" + option.state));
      row.type = "button";
      row.setAttribute("aria-pressed", option.state === "" ? "false" : "true");
      const mark = el("span", "ssd-tagf-mark");
      mark.textContent = option.state === "inc" ? "✓" : option.state === "exc" ? "✕" : "";
      const name = el("span", "ssd-tagf-name");
      name.textContent = option.name;
      const count = el("span", "ssd-tagf-cnt");
      count.textContent = String(option.count);
      row.append(mark, name, count);
      row.title = tc(
        option.state === "inc"
          ? "必须有（再点一次改为排除）"
          : option.state === "exc"
            ? "排除（再点一次取消）"
            : "点一下：必须有",
        option.state === "inc"
          ? "Must have (click again to exclude)"
          : option.state === "exc"
            ? "Excluded (click again to clear)"
            : "Click: must have",
      );
      row.addEventListener("click", () => {
        events.onRules(cycleTag(state.rules, option.name));
      });
      nodes.push(row);
    }

    if (nodes.length === 0) {
      const empty = el("div", "ssd-tagf-empty");
      empty.textContent =
        state.options.length === 0
          ? tc("这一批场景还没有标签", "No tags on these scenes yet")
          : tc("没有匹配的标签", "No matching tag");
      nodes.push(empty);
    } else if (shown.length > rows.length) {
      const more = el("div", "ssd-tagf-empty");
      more.textContent = tc(
        "还有 " + (shown.length - rows.length) + " 个，输入关键字缩小范围",
        shown.length - rows.length + " more — type to narrow",
      );
      nodes.push(more);
    }
    list.replaceChildren(...nodes);
  }

  function paintClear(): void {
    clear.disabled = !isTagActive(state.rules);
  }

  function relabel(): void {
    query.placeholder = tc("找标签…", "Find a tag…");
    query.setAttribute("aria-label", tc("找标签", "Find a tag"));
    queryClear.title = tc("清空", "Clear");
    queryClear.setAttribute("aria-label", tc("清空", "Clear"));
    modeText.textContent = tc("必须有全部", "Must have all");
    mode.title = tc(
      "关：具备任一个「必须有」的标签即可；开：要全部具备",
      "Off: one must-have tag is enough. On: a scene needs every must-have tag",
    );
    clear.textContent = tc("清除", "Clear");
    hint.textContent = tc("点击标签切换", "Click a tag to cycle");
    paintButton();
    paintClear();
    paintRows();
  }

  button.addEventListener("click", () => setOpen(panel.hidden === true));
  query.addEventListener("input", paintRows);
  query.addEventListener("compositionend", paintRows);
  queryClear.addEventListener("click", () => {
    query.value = "";
    paintRows();
    query.focus();
  });
  modeBox.addEventListener("change", () => {
    events.onRules(setTagsAll(state.rules, modeBox.checked));
  });
  clear.addEventListener("click", () => {
    if (clear.disabled) return;
    events.onRules(clearTags(state.rules));
  });

  relabel();

  return {
    el: wrap,
    update(next) {
      state = next;
      modeBox.checked = next.rules.all;
      paintButton();
      paintClear();
      if (!panel.hidden) {
        paintRows();
        placePanel();
        // update() 常在工具栏尚未插回文档时调用（host rect 全 0）；挂载后下一帧再定位。
        requestAnimationFrame(() => {
          if (!panel.hidden && wrap.isConnected) placePanel();
        });
      }
    },
    setDisabled(disabled) {
      button.disabled = disabled;
      if (disabled) setOpen(false);
    },
    isOpen: () => !panel.hidden,
    reposition: () => {
      if (!panel.hidden && wrap.isConnected) placePanel();
    },
    close: () => setOpen(false),
    relabel,
    destroy() {
      bindDoc(false);
      bindVp(false);
      wrap.remove();
    },
  };
}

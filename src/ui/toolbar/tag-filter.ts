/**
 * 标签筛选按钮 + 面板（发现页工具栏）。
 *
 * 规则本身在 `domain/tags.ts`：这里只画三态行、把点击翻译成 `cycleTag`。
 */
import { tc } from "../../core/i18n";
import { clearTags, cycleTag, setTagsAll, type TagOption, type TagRules } from "../../domain/tags";
import { el } from "../dom";
import { ICONS } from "../icons";

export interface TagFilterState {
  rules: TagRules;
  options: TagOption[];
}

export interface TagFilterEvents {
  onRules(rules: TagRules): void;
}

export interface TagFilterHandle {
  el: HTMLElement;
  update(state: TagFilterState): void;
  /** 多选态：按钮与面板一并禁用（规则会换掉这一屏） */
  setDisabled(disabled: boolean): void;
  isOpen(): boolean;
  close(): void;
  relabel(): void;
  destroy(): void;
}

const MAX_ROWS = 200;

export function mountTagFilter(events: TagFilterEvents): TagFilterHandle {
  const wrap = el("div", "ssd-tagf ssd-tagf-dp");
  const button = el("button", "ssd-dp-tagbtn ssd-tagf-btn");
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  wrap.appendChild(button);

  const panel = el("div", "ssd-tagf-panel");
  panel.setAttribute("role", "dialog");
  panel.hidden = true;

  const query = document.createElement("input");
  query.type = "text";
  query.className = "ssd-tagf-q";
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
  const clear = el("button", "ssd-tagf-clear");
  clear.type = "button";
  foot.append(hint, clear);
  panel.appendChild(foot);
  wrap.appendChild(panel);

  let state: TagFilterState = {
    rules: { inc: {}, exc: {}, all: false },
    options: [],
  };

  /** 窄屏：面板定宽 200，并左移让右缘贴住视口（原版同样在 JS 里挪 left） */
  function placePanel(): void {
    const viewport = document.documentElement.clientWidth || window.innerWidth;
    const narrow = viewport <= 560;
    panel.style.width = narrow ? "200px" : "";
    panel.style.left = narrow
      ? Math.round(Math.min(0, viewport - 8 - 200 - button.getBoundingClientRect().left)) + "px"
      : "";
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
    button.setAttribute("aria-expanded", open ? "true" : "false");
    button.classList.toggle("on", open);
    bindDoc(open);
    if (open) {
      placePanel();
      paintRows();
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
    events.onRules(clearTags(state.rules));
  });

  relabel();

  return {
    el: wrap,
    update(next) {
      state = next;
      modeBox.checked = next.rules.all;
      paintButton();
      if (!panel.hidden) paintRows();
    },
    setDisabled(disabled) {
      button.disabled = disabled;
      if (disabled) setOpen(false);
    },
    isOpen: () => !panel.hidden,
    close: () => setOpen(false),
    relabel,
    destroy() {
      bindDoc(false);
      wrap.remove();
    },
  };
}

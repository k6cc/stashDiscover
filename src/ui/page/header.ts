/**
 * 页头：标题 + 计数 chips + 状态位 + 刷新按钮。
 *
 * 布局约定（旧实现，2026-10-27）：状态文字在前、刷新按钮贴最右；文字靠
 * `margin-left:auto` 吸在按钮左侧，变长时只向左生长，按钮不会被推着跑。
 * 窄屏（≤480px）隐藏刷新按钮，标题与状态文字整块可点刷新。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import { ICONS } from "../icons";
import { statusText, statusTitle, type StatusInput } from "./status";

export interface HeaderCounts {
  /** null = 拿不到（写「—」），不能写成 0 —— 那等于宣布库被清空 */
  scenes: number | null;
  performers: number | null;
  sourceName: string;
  sourceTip: string;
  /** 源端页数上限截断了这一屏（TPDB）：数字放 title */
  capped?: { label: string; tip: string } | null;
}

export interface HeaderModel {
  counts: HeaderCounts;
  status: StatusInput;
  busy: boolean;
}

export interface HeaderHandle {
  el: HTMLElement;
  update(model: HeaderModel): void;
  relabel(): void;
  destroy(): void;
}

export interface HeaderOptions {
  onRefresh: () => void;
}

const NARROW_PX = 480;

export function mountHeader(options: HeaderOptions): HeaderHandle {
  const head = el("div", "ssd-dp-head");
  const title = el("h2", "ssd-dp-title", `${ICONS.satellite}<span></span>`);
  const titleLabel = title.querySelector("span");
  const chips = el("span", "ssd-dp-chips");
  const status = el("span", "ssd-dp-status");
  const refresh = el("button", "ssd-dp-refresh", `${ICONS.refresh}<span></span>`);
  refresh.type = "button";
  const refreshLabel = refresh.querySelector("span");

  head.append(title, chips, status, refresh);

  function relabel(): void {
    if (titleLabel) titleLabel.textContent = tc("发现", "Discover");
    if (refreshLabel) refreshLabel.textContent = tc("刷新", "Refresh");
    refresh.setAttribute("aria-label", tc("刷新发现页", "Refresh discover page"));
    status.setAttribute("aria-busy", "false");
  }

  function narrow(): boolean {
    return window.innerWidth <= NARROW_PX;
  }

  title.addEventListener("click", () => {
    if (narrow()) options.onRefresh();
  });
  status.addEventListener("click", () => {
    if (narrow()) options.onRefresh();
  });
  title.addEventListener("keydown", (event) => {
    if (!narrow()) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      options.onRefresh();
    }
  });
  refresh.addEventListener("click", () => options.onRefresh());

  // 窄屏把标题当按钮：读屏与键盘要能拿到名字
  const media = window.matchMedia?.(`(max-width: ${NARROW_PX}px)`) ?? null;
  function syncA11y(): void {
    const on = media === null || media.matches;
    if (on) {
      title.setAttribute("role", "button");
      title.setAttribute("tabindex", "0");
      title.setAttribute("aria-label", tc("刷新发现页", "Refresh discover page"));
    } else {
      title.removeAttribute("role");
      title.removeAttribute("tabindex");
      title.removeAttribute("aria-label");
    }
  }
  syncA11y();
  media?.addEventListener("change", syncA11y);

  let lastModel: HeaderModel | null = null;

  /** chips 里的数字/源名加粗（与旧实现的 `<b>` 同款），文本一律走 textContent */
  function chip(prefix: string, bold: string, suffix: string, tip: string): HTMLElement {
    const node = el("span", "ssd-dp-chip");
    if (prefix !== "") node.appendChild(document.createTextNode(prefix));
    const strong = el("b");
    strong.textContent = bold;
    node.appendChild(strong);
    if (suffix !== "") node.appendChild(document.createTextNode(suffix));
    if (tip !== "") node.title = tip;
    return node;
  }

  function update(model: HeaderModel): void {
    lastModel = model;
    const { counts, status: state } = model;
    const blindTip =
      counts.scenes === null
        ? tc("这一轮没能从数据源取到内容", "This round could not load the source")
        : "";
    const num = (value: number | null): string => (value === null ? "—" : String(value));

    chips.replaceChildren(
      chip("", num(counts.scenes), " " + tc("个场景", "scenes"), blindTip),
      chip("", num(counts.performers), " " + tc("位演员", "performers"), blindTip),
      chip(tc("源 ", "DS "), counts.sourceName, "", counts.sourceTip),
    );
    if (counts.capped !== undefined && counts.capped !== null) {
      chips.appendChild(chip("", counts.capped.label, "", counts.capped.tip));
    }

    status.textContent = statusText(state);
    status.classList.toggle("is-fail", state.note?.fail === true && state.note.soft !== true);
    status.classList.toggle("is-soft", state.note?.fail === true && state.note.soft === true);
    status.setAttribute("aria-busy", model.busy ? "true" : "false");
    const tip = statusTitle(state);
    if (tip === "") status.removeAttribute("title");
    else status.title = tip;

    refresh.disabled = model.busy;
    refresh.classList.toggle("is-busy", model.busy);
    for (const icon of [refresh.querySelector("svg"), title.querySelector("svg")]) {
      icon?.classList.toggle("spinning", model.busy);
    }
  }

  relabel();
  // 首帧还没有数据：写「—」，别让页头空着
  update({
    counts: { scenes: null, performers: null, sourceName: "—", sourceTip: "" },
    status: {
      refreshing: false,
      refreshDone: 0,
      refreshTotal: 0,
      loadingPending: 0,
      loadingTotal: 0,
      displayAt: 0,
      note: null,
    },
    busy: false,
  });

  return {
    el: head,
    update,
    relabel() {
      relabel();
      if (lastModel !== null) update(lastModel);
    },
    destroy() {
      media?.removeEventListener("change", syncA11y);
      head.remove();
    },
  };
}

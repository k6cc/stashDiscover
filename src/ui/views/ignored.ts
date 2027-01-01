/**
 * 已忽略管理页：场景 / 演员两栏，搜索、分页、恢复、导出 / 导入 JSON。
 *
 * 版式照原版：一行控件（280 搜索框 + 两个 tab + 每页数量 / 还原全部 / 导出 / 导入），
 * 下面是定宽小卡网格；点卡片开快照详情弹窗，卡片上的「恢复显示」直接恢复。
 *
 * 列表按 96 行一块从服务端 `meta_query` 取，本地只有 id 集 —— 标题 / 封面等
 * 展示字段不占 localStorage（封面随忽略记录存一份快照，管理页不再回源站）。
 */
import { boxBrandName } from "../../core/endpoints";
import { tc } from "../../core/i18n";
import { ageFromBirth, countryIso } from "../../domain/format";
import { buildPager } from "../components/pager";
import { el } from "../dom";
import { MODAL_X_ICON } from "../icons";
import { bindBackClose } from "../dialogs/back-stack";
import { acquireModalScrollLock } from "../dialogs/scroll-lock";
import type { IgnoredRow, ViewContext } from "./context";
import { errorBox, loadingBox, stateBox } from "./shared";

/** 一块 96 行：与外壳的分块读取同口径 */
export const IGNORED_CHUNK = 96;

const PAGE_SIZES = [24, 48, 96];

/** 带文本的节点：`el` 的第三个参数是 innerHTML，动态文案一律走 textContent */
function textNode(tag: "div" | "span", className: string, text: string): HTMLElement {
  const node = el(tag, className);
  node.textContent = text;
  return node;
}

function sceneTitle(row: IgnoredRow): string {
  return row.title ?? row.code ?? row.key;
}

function sourceNameFromKey(key: string): string {
  const cut = key.lastIndexOf(":");
  const endpoint = cut > 0 ? key.slice(0, cut) : "";
  return endpoint === "" ? "" : boxBrandName(endpoint);
}

/** 「+N」小徽章：快照截断时交代还有多少 */
function moreBadge(rest: number): HTMLElement | null {
  if (rest <= 0) return null;
  return textNode("span", "ssd-dp-igmore", "+" + rest);
}

function flagNode(country: string): HTMLElement | null {
  const iso = countryIso(country);
  if (iso === "") return null;
  const img = document.createElement("img");
  img.className = "ssd-dp-flag";
  img.src = "https://flagcdn.com/w40/" + iso.toLowerCase() + ".png";
  img.alt = iso;
  img.title = country;
  img.addEventListener("error", () => {
    img.replaceWith(textNode("span", "ssd-dp-flag-cc", iso.toUpperCase()));
  });
  return img;
}

/** 性别符号（13px 描边）：女粉 / 男蓝 / 跨性别与非二元紫 */
function genderNode(gender: string): HTMLElement | null {
  const upper = String(gender ?? "").toUpperCase();
  const paths: Record<string, string> = {
    FEMALE: '<g><circle cx="12" cy="9" r="4.5"/><path d="M12 13.5v7"/><path d="M9 17.5h6"/></g>',
    MALE: '<g><circle cx="10" cy="14" r="4.5"/><path d="M13.2 10.8L20 4"/><path d="M14 4h6v6"/></g>',
    TRANSGENDER_FEMALE:
      '<g><circle cx="12" cy="11" r="4"/><path d="M12 15v6"/><path d="M9.5 18.5h5"/>' +
      '<path d="M9.1 8.1L5 4"/><path d="M5 4h3.5M5 4v3.5"/></g>',
    TRANSGENDER_MALE:
      '<g><circle cx="10" cy="14" r="4"/><path d="M12.8 11.2L20 4"/><path d="M14 4h6v6"/>' +
      '<path d="M14.5 9.5l3 3"/></g>',
    NON_BINARY: '<g><circle cx="12" cy="12" r="4"/><path d="M12 3v5"/><path d="M12 16v5"/></g>',
  };
  const body = paths[upper];
  if (body === undefined) return null;
  const hue = upper === "FEMALE" ? "gm-f" : upper === "MALE" ? "gm-m" : "gm-x";
  const wrap = el("span", "ssd-dp-gm " + hue);
  wrap.title = upper;
  wrap.innerHTML =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    body +
    "</svg>";
  return wrap;
}

function letterAvatar(name: string): string {
  const letter = (name || "?").trim().slice(0, 1).toUpperCase();
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="76" height="76">' +
    '<rect width="76" height="76" fill="#3f4e5a"/>' +
    '<text x="38" y="38" fill="#e5e7eb" font-size="30" font-family="sans-serif" ' +
    'text-anchor="middle" dominant-baseline="central">' +
    letter +
    "</text></svg>";
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

function sceneCard(row: IgnoredRow, ctx: ViewContext): HTMLElement {
  const card = el("div", "ssd-dp-igcard");
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", sceneTitle(row));

  const thumb = el("div", "ssd-dp-igthumb");
  if (row.cover !== undefined && row.cover !== "") {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.alt = row.title ?? "";
    img.src = row.cover;
    img.addEventListener("error", () => img.remove());
    thumb.appendChild(img);
  } else {
    thumb.appendChild(textNode("span", "ssd-dp-igph", "?"));
  }
  card.appendChild(thumb);
  card.appendChild(textNode("div", "ssd-dp-igtitle", sceneTitle(row)));

  const meta = [row.studio, row.date]
    .filter((text) => text !== undefined && text !== "")
    .join(" · ");
  if (meta !== "") card.appendChild(textNode("div", "ssd-dp-igmeta", meta));

  const performers = row.p ?? [];
  if (performers.length > 0) {
    const shown = performers.slice(0, 4);
    const line = textNode("div", "ssd-dp-igmeta dim", shown.join(" · "));
    const rest = moreBadge(Math.max(row.pn ?? 0, performers.length) - shown.length);
    if (rest !== null) line.appendChild(rest);
    card.appendChild(line);
  }

  const restore = el("button", "ssd-dp-btn ghost sm ssd-dp-igrestore");
  restore.type = "button";
  restore.textContent = tc("恢复显示", "Restore");
  restore.addEventListener("click", (event) => {
    event.stopPropagation();
    ctx.onIgnoredRestore("scenes", row.key);
  });
  card.appendChild(restore);

  const open = (): void => openDetail("scenes", row, ctx);
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  });
  return card;
}

function performerCard(row: IgnoredRow, ctx: ViewContext): HTMLElement {
  const card = el("div", "ssd-dp-igperf");
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", row.name ?? row.key);

  const avatar = el("div", "ssd-dp-igperfava");
  const img = document.createElement("img");
  img.loading = "lazy";
  img.alt = row.name ?? "";
  img.src = row.image !== undefined && row.image !== "" ? row.image : letterAvatar(row.name ?? "");
  img.addEventListener("error", () => {
    img.src = letterAvatar(row.name ?? "");
  });
  avatar.appendChild(img);
  card.appendChild(avatar);

  const info = el("div", "ssd-dp-igperfinfo");
  info.appendChild(textNode("div", "ssd-dp-mini-name", row.name ?? row.key));

  const age = ageFromBirth(row.birthdate ?? "");
  const aliases = (row.alias_list ?? []).slice(0, 2);
  const sub = el("div", "ssd-dp-mini-sub");
  const flag = flagNode(row.country ?? "");
  if (flag !== null) sub.appendChild(flag);
  const gender = genderNode(row.gender ?? "");
  if (gender !== null) sub.appendChild(gender);
  if (age !== null) {
    sub.appendChild(textNode("span", "ssd-dp-igage", tc(age + " 岁", age + " yrs")));
  }
  if (sub.childNodes.length === 0) {
    sub.textContent = aliases.join(" · ") || sourceNameFromKey(row.key);
    if (aliases.length > 0) {
      const rest = moreBadge(Math.max(row.an ?? 0, (row.alias_list ?? []).length) - aliases.length);
      if (rest !== null) sub.appendChild(rest);
    }
  }
  if (sub.childNodes.length > 0) info.appendChild(sub);
  info.title = [row.name, row.country, age !== null ? age + "y" : "", aliases.join(" · ")]
    .filter((text) => text !== undefined && text !== "")
    .join(" · ");
  card.appendChild(info);

  const restore = el("button", "ssd-dp-btn ghost sm");
  restore.type = "button";
  restore.textContent = tc("恢复", "Restore");
  restore.addEventListener("click", (event) => {
    event.stopPropagation();
    ctx.onIgnoredRestore("performers", row.key);
  });
  card.appendChild(restore);

  const open = (): void => openDetail("performers", row, ctx);
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  });
  return card;
}

function ignoredTime(at: number | undefined): string {
  return tc(
    "忽略于 " + new Date(at ?? 0).toLocaleString(),
    "Ignored " + new Date(at ?? 0).toLocaleString(),
  );
}

/** 弹窗骨架：遮罩 + 420 宽容器 + 关闭钮，返回 body 与 close */
function modalShell(label: string): {
  overlay: HTMLElement;
  body: HTMLElement;
  close: () => void;
} {
  const overlay = el("div", "ssd-dp-modal-overlay");
  const modal = el("div", "ssd-dp-modal ssd-dp-igmodal");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", label);

  let releaseHistory: (() => void) | null = null;
  let releaseScrollLock: (() => void) | null = null;
  const close = (): void => {
    releaseHistory?.();
    releaseHistory = null;
    window.removeEventListener("keydown", onKey);
    overlay.remove();
    releaseScrollLock?.();
    releaseScrollLock = null;
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") close();
  };

  const closeBtn = el("button", "ssd-dp-modal-close");
  closeBtn.type = "button";
  closeBtn.title = tc("关闭", "Close");
  closeBtn.setAttribute("aria-label", tc("关闭", "Close"));
  closeBtn.innerHTML = MODAL_X_ICON;
  closeBtn.addEventListener("click", close);
  modal.appendChild(closeBtn);

  const body = el("div", "ssd-dp-modal-body");
  modal.appendChild(body);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  window.addEventListener("keydown", onKey);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  releaseScrollLock = acquireModalScrollLock();
  releaseHistory = bindBackClose(close);
  return { overlay, body, close };
}

/** 快照详情弹窗：不请求源站（已下架的片反查必然失败） */
function openDetail(kind: "scenes" | "performers", row: IgnoredRow, ctx: ViewContext): void {
  const { body, close } = modalShell(tc("忽略记录详情", "Ignored record details"));

  if (kind === "scenes") {
    if (row.cover !== undefined && row.cover !== "") {
      const cover = document.createElement("img");
      cover.className = "ssd-dp-igcover";
      cover.loading = "lazy";
      cover.alt = row.title ?? "";
      cover.src = row.cover;
      cover.addEventListener("error", () => cover.remove());
      body.appendChild(cover);
    }
    body.appendChild(textNode("div", "ssd-dp-igmodaltitle", sceneTitle(row)));
    const meta = [row.code, row.studio, row.date]
      .filter((text) => text !== undefined && text !== "")
      .join(" · ");
    if (meta !== "") body.appendChild(textNode("div", "ssd-dp-igmodalmeta", meta));

    const performers = row.p ?? [];
    if (performers.length > 0) {
      const chips = el("div", "ssd-dp-igchips");
      for (const name of performers) {
        chips.appendChild(textNode("span", "ssd-dp-igchip", name));
      }
      const rest = moreBadge(Math.max(row.pn ?? 0, performers.length) - performers.length);
      if (rest !== null) chips.appendChild(rest);
      body.appendChild(chips);
    }
    body.appendChild(textNode("div", "ssd-dp-igmodalmeta", ignoredTime(row.at)));
  } else {
    const wrap = el("div", "ssd-dp-igbody");
    const main = el("div", "ssd-dp-igmain");
    if (row.image !== undefined && row.image !== "") {
      const avatar = document.createElement("img");
      avatar.className = "ssd-dp-igavatar";
      avatar.alt = row.name ?? "";
      avatar.src = row.image;
      avatar.addEventListener("error", () => avatar.remove());
      wrap.appendChild(avatar);
    }
    wrap.appendChild(main);
    body.appendChild(wrap);

    main.appendChild(textNode("div", "ssd-dp-igmodaltitle", row.name ?? row.key));
    const facts = el("div", "ssd-dp-igmodalmeta ssd-dp-igfacts");
    const flag = flagNode(row.country ?? "");
    if (flag !== null) facts.appendChild(flag);
    else if (row.country !== undefined && row.country !== "") {
      facts.appendChild(textNode("span", "", row.country.toUpperCase()));
    }
    const gender = genderNode(row.gender ?? "");
    if (gender !== null) facts.appendChild(gender);
    const age = ageFromBirth(row.birthdate ?? "");
    if (age !== null) facts.appendChild(textNode("span", "", tc(age + " 岁", age + " yrs")));
    if (row.birthdate !== undefined && row.birthdate !== "") {
      facts.appendChild(textNode("span", "", tc("生日 ", "Born ") + row.birthdate));
    }
    if (facts.childNodes.length > 0) main.appendChild(facts);

    const aliases = row.alias_list ?? [];
    if (aliases.length > 0) {
      const chips = el("div", "ssd-dp-igchips");
      for (const name of aliases) {
        chips.appendChild(textNode("span", "ssd-dp-igchip", name));
      }
      const rest = moreBadge(Math.max(row.an ?? 0, aliases.length) - aliases.length);
      if (rest !== null) chips.appendChild(rest);
      main.appendChild(chips);
    }

    const cut = row.key.lastIndexOf(":");
    const id = cut > 0 ? row.key.slice(cut + 1) : "";
    if (id !== "") {
      main.appendChild(
        textNode(
          "div",
          "ssd-dp-igmodalmeta dim",
          tc("来源 ", "Source ") + sourceNameFromKey(row.key) + " · #" + id,
        ),
      );
    }
    main.appendChild(textNode("div", "ssd-dp-igmodalmeta dim", ignoredTime(row.at)));
  }

  const acts = el("div", "ssd-dp-pfactions");
  const restore = el("button", "ssd-dp-btn primary");
  restore.type = "button";
  restore.textContent = tc("恢复显示", "Restore");
  restore.addEventListener("click", () => {
    restore.disabled = true;
    ctx.onIgnoredRestore(kind, row.key);
    close();
  });
  acts.appendChild(restore);
  const cancel = el("button", "ssd-dp-btn ghost");
  cancel.type = "button";
  cancel.textContent = tc("关闭", "Close");
  cancel.addEventListener("click", close);
  acts.appendChild(cancel);
  body.appendChild(acts);
}

/** 还原全部：确认弹窗（不可撤销的大批量操作，不用两步确认） */
function confirmRestoreAll(kind: "scenes" | "performers", count: number, ctx: ViewContext): void {
  if (count <= 0) return;
  const isScene = kind === "scenes";
  const { body, close } = modalShell(tc("恢复全部", "Restore all"));
  body.appendChild(textNode("div", "ssd-dp-igmodaltitle", tc("恢复全部", "Restore all")));
  body.appendChild(
    textNode(
      "div",
      "ssd-dp-igmodalmeta",
      isScene
        ? tc(
            "将恢复 " + count + " 部场景，此操作不可撤销。",
            count + " scene(s) will be restored. This cannot be undone.",
          )
        : tc(
            "将恢复 " + count + " 位演员，此操作不可撤销。",
            count + " performer(s) will be restored. This cannot be undone.",
          ),
    ),
  );

  const acts = el("div", "ssd-dp-pfactions");
  const yes = el("button", "ssd-dp-btn primary");
  yes.type = "button";
  yes.textContent = tc("恢复 " + count + (isScene ? " 部" : " 位"), "Restore " + count);
  yes.addEventListener("click", () => {
    yes.disabled = true;
    ctx.onIgnoredRestoreAll(kind);
    close();
  });
  acts.appendChild(yes);
  const no = el("button", "ssd-dp-btn ghost");
  no.type = "button";
  no.textContent = tc("取消", "Cancel");
  no.addEventListener("click", close);
  acts.appendChild(no);
  body.appendChild(acts);
}

export function renderIgnoredView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-ignored");
  const state = ctx.ignored;
  const isScene = state.kind === "scenes";

  const head = el("div", "ssd-dp-ignhead");

  const searchWrap = el("label", "ssd-dp-ignsearch");
  const search = document.createElement("input");
  search.type = "search";
  search.value = state.q;
  search.placeholder = tc(
    "搜索标题 / 番号 / 工作室 / 演员…",
    "Search title, code, studio, performer…",
  );
  search.setAttribute("aria-label", tc("搜索已忽略记录", "Search ignored records"));
  let composing = false;
  let composeEndTimer = 0;
  const emitIgnoredSearch = (): void => ctx.onIgnoredSearch(search.value);
  search.addEventListener("compositionstart", () => {
    composing = true;
    if (composeEndTimer !== 0) window.clearTimeout(composeEndTimer);
    composeEndTimer = 0;
  });
  search.addEventListener("input", (event) => {
    if (composing || (event as InputEvent).isComposing === true) return;
    emitIgnoredSearch();
  });
  search.addEventListener("compositionend", () => {
    composing = false;
    if (composeEndTimer !== 0) window.clearTimeout(composeEndTimer);
    composeEndTimer = window.setTimeout(() => {
      composeEndTimer = 0;
      if (search.isConnected) emitIgnoredSearch();
    }, 0);
  });
  searchWrap.appendChild(search);
  head.appendChild(searchWrap);

  const tabs = el("div", "ssd-dp-tabs ssd-dp-subtabs ssd-dp-igntabs");
  for (const [kind, label] of [
    ["scenes", tc("场景 · " + state.counts.scenes, "Scenes · " + state.counts.scenes)],
    [
      "performers",
      tc("演员 · " + state.counts.performers, "Performers · " + state.counts.performers),
    ],
  ] as const) {
    const button = el("button", "ssd-dp-tab" + (state.kind === kind ? " on" : ""));
    button.type = "button";
    button.textContent = label;
    if (state.q !== "" && state.kind === kind) {
      button.title = tc("匹配 " + state.total + " 条", state.total + " matched");
      button.textContent = label + " · " + (state.loading ? "…" : String(state.total));
    }
    button.setAttribute("aria-pressed", state.kind === kind ? "true" : "false");
    button.addEventListener("click", () => ctx.onIgnoredTab(kind));
    tabs.appendChild(button);
  }
  head.appendChild(tabs);

  const tools = el("div", "ssd-dp-igntools");
  const sizes = PAGE_SIZES.includes(state.perPage) ? PAGE_SIZES : [state.perPage, ...PAGE_SIZES];
  const pp = document.createElement("select");
  pp.className = "ssd-dp-ignpp";
  pp.title = tc("每页数量", "Per page");
  pp.setAttribute("aria-label", tc("每页数量", "Per page"));
  for (const size of sizes) {
    const option = document.createElement("option");
    option.value = String(size);
    option.textContent = size + tc(" / 页", " / page");
    if (state.perPage === size) option.selected = true;
    pp.appendChild(option);
  }
  pp.addEventListener("change", () => ctx.onIgnoredPageSize(Number(pp.value)));
  tools.appendChild(pp);

  const allBtn = el("button", "ssd-dp-btn primary sm");
  allBtn.type = "button";
  allBtn.textContent = tc("还原全部", "Restore all");
  allBtn.disabled = state.total === 0;
  allBtn.addEventListener("click", () =>
    confirmRestoreAll(state.kind, state.counts[state.kind], ctx),
  );
  tools.appendChild(allBtn);

  const exportBtn = el("button", "ssd-dp-btn solid sm");
  exportBtn.type = "button";
  exportBtn.textContent = tc("导出", "Export");
  exportBtn.addEventListener("click", () => ctx.onIgnoredExport());
  tools.appendChild(exportBtn);

  const importLabel = el("label", "ssd-dp-btn solid gr sm");
  importLabel.textContent = tc("导入", "Import");
  importLabel.title = tc(
    "从导出的 JSON 恢复忽略记录",
    "Restore ignored records from an exported JSON",
  );
  const file = document.createElement("input");
  file.type = "file";
  file.accept = "application/json,.json";
  file.hidden = true;
  file.addEventListener("change", () => {
    const picked = file.files?.[0];
    if (picked !== undefined) ctx.onIgnoredImportFile(picked);
    file.value = "";
  });
  importLabel.appendChild(file);
  tools.appendChild(importLabel);
  head.appendChild(tools);
  wrap.appendChild(head);

  if (state.trimmed > 0) {
    wrap.appendChild(
      textNode(
        "div",
        "ssd-dp-igntrim",
        tc(
          "已自动淘汰 " + state.trimmed + " 条最旧记录（场景 / 演员各 10000 条上限）",
          state.trimmed + " oldest record(s) dropped (per-kind cap 10,000)",
        ),
      ),
    );
  }

  if (state.error !== null) {
    wrap.appendChild(errorBox(state.error, () => ctx.onIgnoredPage(state.page)));
    return wrap;
  }
  if (state.loading && state.rows.length === 0) {
    wrap.appendChild(loadingBox());
    return wrap;
  }
  if (state.total === 0) {
    wrap.appendChild(
      stateBox(
        state.q.trim() === ""
          ? isScene
            ? tc("还没有忽略任何场景", "No ignored scenes yet")
            : tc("还没有忽略任何演员", "No ignored performers yet")
          : tc("没有匹配「" + state.q + "」的记录", "No records match “" + state.q + "”"),
      ),
    );
    return wrap;
  }

  // 当前页在块内的切片：page 5 × 24 落在第 1 块的第 0 条
  const from = Math.max(0, (state.page - 1) * state.perPage - state.chunk * IGNORED_CHUNK);
  const slice = state.rows.slice(from, from + state.perPage);

  const grid = el("div", (isScene ? "ssd-card-grid " : "ssd-perf-grid mini ") + "ssd-dp-iggrid");
  for (const row of slice) {
    grid.appendChild(isScene ? sceneCard(row, ctx) : performerCard(row, ctx));
  }
  wrap.appendChild(grid);

  const pages = Math.max(1, Math.ceil(state.total / state.perPage));
  if (pages > 1) {
    const pager = el("div", "ssd-ignored-pager");
    pager.appendChild(
      buildPager({
        page: state.page,
        pages,
        count: false,
        dock: true,
        onGo: (next) => ctx.onIgnoredPage(next),
      }),
    );
    wrap.appendChild(pager);
  }

  return wrap;
}

/**
 * 已忽略管理页：场景 / 演员两栏，搜索、恢复、导出 / 导入 JSON。
 *
 * 列表按块从服务端 `meta_query` 取（一次 96 行），本地只有 id 集 —— 标题 /
 * 封面等展示字段不占 localStorage。导出只带键（`endpoint:id`），导入只补
 * 本地没有的键，不覆盖已有记录与忽略时间。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { errorBox, loadingBox, stateBox } from "./shared";

const PAGE_ROWS = 96;

function rowMeta(
  row: { code?: string; studio?: string; date?: string; p?: string[] },
  kind: string,
): string {
  if (kind === "performers") {
    const aliases = (row as { alias_list?: string[] }).alias_list ?? [];
    return aliases.slice(0, 4).join(" · ");
  }
  return [row.code, row.studio, row.date, (row.p ?? []).slice(0, 3).join(" / ")]
    .filter((text) => text !== undefined && text !== "")
    .join(" · ");
}

function rowTitle(row: { title?: string; name?: string; key: string }, kind: string): string {
  if (kind === "performers") return row.name ?? tc("未命名演员", "Unnamed performer");
  return row.title ?? tc("已忽略的场景", "Ignored scene");
}

export function renderIgnoredView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-ignored");
  const state = ctx.ignored;

  const head = el("div", "ssd-ignored-head");
  const back = el("button", "ssd-drill-back", "← " + tc("返回", "Back"));
  back.type = "button";
  back.addEventListener("click", () => ctx.onBack());
  head.appendChild(back);

  const tabs = el("div", "ssd-dp-tabs ssd-dp-subtabs");
  for (const [kind, label] of [
    ["scenes", tc("场景", "Scenes")],
    ["performers", tc("演员", "Performers")],
  ] as const) {
    const button = el("button", "ssd-dp-tab" + (state.kind === kind ? " on" : ""));
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-pressed", state.kind === kind ? "true" : "false");
    button.addEventListener("click", () => ctx.onIgnoredTab(kind));
    tabs.appendChild(button);
  }
  head.appendChild(tabs);

  const acts = el("div", "ssd-ignored-acts");
  const exportBtn = el("button", "ssd-ignored-act");
  exportBtn.type = "button";
  exportBtn.textContent = tc("导出 JSON", "Export JSON");
  exportBtn.addEventListener("click", () => ctx.onIgnoredExport());
  acts.appendChild(exportBtn);
  const importLabel = el("label", "ssd-ignored-act");
  importLabel.textContent = tc("导入 JSON", "Import JSON");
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
  acts.appendChild(importLabel);
  head.appendChild(acts);
  wrap.appendChild(head);

  const search = document.createElement("input");
  search.type = "search";
  search.className = "ssd-ignored-search";
  search.placeholder = tc(
    "搜索标题 / 番号 / 工作室 / 演员",
    "Search title, code, studio, performer",
  );
  search.value = state.q;
  search.addEventListener("input", () => ctx.onIgnoredSearch(search.value));
  wrap.appendChild(search);

  if (state.trimmed > 0) {
    const note = el("div", "ssd-ignored-note");
    note.textContent = tc(
      "超过上限，已按忽略时间淘汰最旧的 " + state.trimmed + " 条",
      state.trimmed + " oldest record(s) were evicted after the per-kind cap",
    );
    wrap.appendChild(note);
  }

  if (state.error !== null) {
    wrap.appendChild(errorBox(state.error, () => ctx.onIgnoredMore()));
    return wrap;
  }
  if (state.loading && state.rows.length === 0) {
    wrap.appendChild(loadingBox());
    return wrap;
  }
  if (state.rows.length === 0) {
    wrap.appendChild(
      stateBox(
        state.q.trim() === ""
          ? tc("还没有忽略任何条目", "Nothing ignored yet")
          : tc("没有匹配的忽略记录", "No ignored records match"),
      ),
    );
    return wrap;
  }

  const list = el("div", "ssd-ignored-rows");
  for (const row of state.rows) {
    const item = el("div", "ssd-ignored-row");
    const main = el("div", "ssd-ignored-main");
    const title = el("div", "ssd-ignored-title");
    title.textContent = rowTitle(row, state.kind);
    const meta = el("div", "ssd-ignored-meta");
    meta.textContent = rowMeta(row, state.kind);
    const key = el("div", "ssd-ignored-key");
    key.textContent = row.key;
    main.append(title, meta, key);
    item.appendChild(main);

    const restore = el("button", "ssd-ignored-restore");
    restore.type = "button";
    restore.textContent = tc("恢复", "Restore");
    restore.addEventListener("click", () => ctx.onIgnoredRestore(state.kind, row.key));
    item.appendChild(restore);
    list.appendChild(item);
  }
  wrap.appendChild(list);

  if (state.rows.length < state.total) {
    const more = el("button", "ssd-ignored-more");
    more.type = "button";
    more.disabled = state.loading;
    more.textContent = state.loading
      ? tc("加载中…", "Loading…")
      : tc(
          "加载更多（还有 " + (state.total - state.rows.length) + " 条）",
          "Load more (" + (state.total - state.rows.length) + " left)",
        );
    more.addEventListener("click", () => ctx.onIgnoredMore());
    wrap.appendChild(more);
  } else if (state.total > PAGE_ROWS) {
    const end = el("div", "ssd-ignored-end");
    end.textContent = tc("共 " + state.total + " 条", state.total + " total");
    wrap.appendChild(end);
  }

  return wrap;
}

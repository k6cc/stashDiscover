/**
 * 入库确认弹窗：字段勾选 + 演员/标签/工作室三态 + 封面。
 *
 * 默认值来自 `SSD:dp:import.v1`；在弹窗里切换勾选会写回默认（下次打开沿用），
 * 但确认时临时改的值不额外回写。写库本身在调用方（ui/page/scene-import）。
 */
import { tc } from "../../core/i18n";
import type { PerformerPolicy } from "../../domain/import-actor-policy";
import {
  type ImportTriState,
  readSceneImportPrefs,
  type SceneImportPrefs,
  writeSceneImportPrefs,
} from "../../store/import-prefs";
import { el } from "../dom";
import { MODAL_X_ICON } from "../icons";
import type { SceneImportPick, SceneImportPlan } from "../page/scene-import";
import type { DialogHandle } from "./base";

/** 源站品牌名（原版副标题与源编号前缀用） */
export function brandName(endpoint: string): string {
  const value = endpoint.toLowerCase();
  if (value.includes("javstash")) return "JAVStash";
  if (value.includes("stashdb")) return "StashDB";
  if (value.includes("theporndb")) return "TPDB";
  return endpoint.replace(/^https?:\/\//, "").replace(/\/graphql$/, "");
}

export interface SceneImportConfirmOptions {
  plan: SceneImportPlan;
  /** codeDedupe 打开时番号是必要字段，不可取消 */
  codeLocked: boolean;
  onSubmit: (pick: SceneImportPick) => Promise<void>;
}

export interface RowHandle {
  row: HTMLElement;
  checked: boolean;
  setChecked(on: boolean): void;
}

export function row(options: {
  label: string;
  checked?: boolean;
  locked?: boolean;
  node?: HTMLElement;
  value?: string;
  onChange?: (on: boolean) => void;
}): RowHandle {
  const wrap = el("div", "ssd-imp-row" + (options.locked === true ? " is-locked" : ""));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "ssd-imp-cb";
  box.checked = options.checked !== false;
  if (options.locked === true) {
    box.setAttribute("aria-disabled", "true");
    box.tabIndex = -1;
    box.addEventListener("click", (event) => event.preventDefault());
    box.title = tc("必要字段，不可取消", "Required field");
  }
  const name = el("span", "ssd-imp-name");
  name.textContent = options.label;
  const value = el("div", "ssd-imp-val");
  if (options.node !== undefined) value.appendChild(options.node);
  else value.textContent = options.value ?? "";
  wrap.append(box, name, value);
  wrap.classList.toggle("is-off", !box.checked);

  const handle: RowHandle = {
    row: wrap,
    get checked() {
      return box.checked;
    },
    setChecked(on: boolean) {
      box.checked = on;
      wrap.classList.toggle("is-off", !on);
    },
  };
  box.addEventListener("change", () => {
    wrap.classList.toggle("is-off", !box.checked);
    options.onChange?.(box.checked);
  });
  if (options.locked !== true) {
    wrap.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      if (target === box) return;
      if (target?.closest("input, select, textarea, button, a, label")) return;
      handle.setChecked(!box.checked);
      options.onChange?.(box.checked);
    });
  }
  return handle;
}

function select(values: [string, string][], current: string): HTMLSelectElement {
  const node = document.createElement("select");
  node.className = "ssd-imp-select";
  for (const [value, label] of values) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    node.appendChild(option);
  }
  node.value = current;
  return node;
}

function textInput(value: string, multiline: boolean): HTMLInputElement | HTMLTextAreaElement {
  const node = multiline ? document.createElement("textarea") : document.createElement("input");
  if (node instanceof HTMLInputElement) node.type = "text";
  else node.rows = 3;
  node.className = "ssd-imp-input";
  const empty = value.trim() === "";
  node.value = empty ? "" : value;
  if (empty) node.placeholder = tc("空", "empty");
  return node;
}

export function openSceneImportConfirm(options: SceneImportConfirmOptions): DialogHandle {
  const { plan } = options;
  const draft = plan.draft;
  const prefs = readSceneImportPrefs();

  const overlay = el("div", "ssd-imp-overlay");
  const panel = el("div", "ssd-imp");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", tc("入库预览", "Import preview"));
  panel.tabIndex = -1;

  const head = el("div", "ssd-imp-head");
  const title = el("div", "ssd-imp-title", tc("入库预览", "Import preview"));
  const sub = el("div", "ssd-imp-sub");
  sub.textContent =
    brandName(draft.endpoint) + " · " + (draft.title || draft.code || draft.sceneId);
  const closeButton = el("button", "ssd-imp-close", MODAL_X_ICON);
  closeButton.type = "button";
  closeButton.title = tc("关闭", "Close");
  closeButton.setAttribute("aria-label", tc("关闭", "Close"));
  head.append(title, sub, closeButton);

  const body = el("div", "ssd-imp-body");
  const list = el("div", "ssd-imp-list");
  const req = el("div", "ssd-imp-req");
  body.appendChild(req);
  body.appendChild(list);
  panel.append(head, body);
  overlay.appendChild(panel);

  const codeRow = row({
    label: tc("番号", "Code"),
    checked: options.codeLocked || prefs.code,
    locked: options.codeLocked,
    value: draft.code || tc("（源里没有）", "(none on source)"),
    onChange: (on) => writeSceneImportPrefs({ code: on }),
  });
  req.appendChild(codeRow.row);
  req.appendChild(
    row({
      label: tc("源编号", "Source ID"),
      locked: true,
      value: brandName(draft.endpoint) + " : " + draft.sceneId,
    }).row,
  );

  const getters: Record<string, () => string> = {};
  const textRow = (
    key: "title" | "date" | "details" | "director",
    label: string,
    value: string,
    multiline = false,
  ): void => {
    const input = textInput(value, multiline);
    const empty = value.trim() === "";
    const handle = row({
      label,
      checked: empty ? false : prefs[key],
      node: input,
      onChange: (on) => writeSceneImportPrefs({ [key]: on } as Partial<SceneImportPrefs>),
    });
    input.addEventListener("input", () => {
      if (!handle.checked) handle.setChecked(true);
    });
    input.addEventListener("change", () => {
      writeSceneImportPrefs({ [key]: true } as Partial<SceneImportPrefs>);
    });
    getters[key] = () => (handle.checked ? input.value : "");
    list.appendChild(handle.row);
  };
  textRow("title", tc("标题", "Title"), draft.title);
  textRow("date", tc("日期", "Date"), draft.date);
  textRow("details", tc("简介", "Details"), draft.details, true);
  textRow("director", tc("导演", "Director"), draft.director);

  const webRow = row({
    label: tc("网页链接", "Web link"),
    checked: prefs.urlsWeb,
    value: draft.webUrl || tc("源里没有", "none on source"),
    onChange: (on) => writeSceneImportPrefs({ urlsWeb: on }),
  });
  list.appendChild(webRow.row);
  const srcRow = row({
    label: tc("源站链接", "Source links"),
    checked: prefs.urlsSrc,
    value: draft.sourceUrls.length
      ? draft.sourceUrls.map((entry) => entry.site || entry.url).join(" · ")
      : tc("源里没有", "none on source"),
    onChange: (on) => writeSceneImportPrefs({ urlsSrc: on }),
  });
  list.appendChild(srcRow.row);

  // 演员三态
  const linked = plan.performers.filter((entry) => !entry.create).length;
  const creating = plan.performers.filter((entry) => entry.create).length;
  const ambiguous = plan.performers.filter((entry) => entry.how === "ambiguous").length;
  const perfHint = el("span", "ssd-imp-hint");
  const perfSel = select(
    [
      ["all", tc("全写（含新建）", "Write all (create new)")],
      ["existing", tc("只关联已有", "Link existing only")],
      ["none", tc("不写演员", "No performers")],
    ],
    prefs.performers,
  );
  const perfWrap = el("div", "ssd-imp-inline");
  perfWrap.append(perfSel, perfHint);
  const perfRow = row({
    label: tc("演员", "Performers"),
    checked: prefs.performers !== "none",
    node: perfWrap,
  });
  const paintPerf = (): void => {
    const mode = perfSel.value as PerformerPolicy;
    if (plan.performers.length === 0) {
      perfHint.textContent = tc("源里没有", "none on source");
    } else if (mode === "none") {
      perfHint.textContent = tc("全部不写", "none written");
    } else if (mode === "existing") {
      perfHint.textContent = tc(
        "关联 " + linked + " 位已有" + (creating ? " · 新建的 " + creating + " 位不写" : ""),
        linked + " linked" + (creating ? " · " + creating + " skipped" : ""),
      );
    } else {
      perfHint.textContent = tc(
        "关联 " + linked + " 位已有" + (creating ? " · 新建 " + creating + " 位" : ""),
        linked + " linked" + (creating ? " · " + creating + " new" : ""),
      );
    }
    if (perfRow !== undefined) perfRow.setChecked(mode !== "none");
  };
  perfSel.addEventListener("change", () => {
    writeSceneImportPrefs({ performers: perfSel.value as ImportTriState });
    paintPerf();
  });
  paintPerf();
  list.appendChild(perfRow.row);
  if (ambiguous > 0) {
    const note = el("div", "ssd-imp-note");
    note.textContent = tc(
      ambiguous + " 位有同名档案但无法确认是同一人：全写时按新建处理，只关联时跳过（可事后合并）",
      ambiguous +
        " with same-name local records could not be confirmed — created as new in write-all mode, skipped in link-only mode",
    );
    list.appendChild(note);
  }

  // 标签三态
  const tagHint = el("span", "ssd-imp-hint");
  const tagSel = select(
    [
      ["all", tc("全写（含新建）", "Write all (create new)")],
      ["existing", tc("只关联已有", "Link existing only")],
      ["none", tc("不写标签", "No tags")],
    ],
    prefs.tags,
  );
  const tagWrap = el("div", "ssd-imp-inline");
  tagWrap.append(tagSel, tagHint);
  const tagRow = row({
    label: tc("标签", "Tags"),
    checked: prefs.tags !== "none",
    node: tagWrap,
  });
  const paintTags = (): void => {
    const mode = tagSel.value;
    tagHint.textContent = tc(
      "匹配 " +
        plan.tags.hit.length +
        " 个已有" +
        (mode === "all" ? " · 将新建 " + plan.tags.create.length + " 个" : "") +
        (mode === "existing" ? " · 新建的 " + plan.tags.create.length + " 个不写" : "") +
        (mode === "none" ? " · 全部不写" : ""),
      plan.tags.hit.length +
        " matched" +
        (mode === "all" ? " · " + plan.tags.create.length + " to create" : "") +
        (mode === "existing" ? " · " + plan.tags.create.length + " skipped" : "") +
        (mode === "none" ? " · none written" : ""),
    );
    tagRow.setChecked(mode !== "none");
  };
  tagSel.addEventListener("change", () => {
    writeSceneImportPrefs({ tags: tagSel.value as ImportTriState });
    paintTags();
  });
  paintTags();
  list.appendChild(tagRow.row);

  // 工作室三态
  const stHint = el("span", "ssd-imp-hint");
  const stSel = select(
    [
      ["all", tc("全写（含新建）", "Write all (create new)")],
      ["existing", tc("只关联已有", "Link existing only")],
      ["none", tc("不写工作室", "No studio")],
    ],
    prefs.studio,
  );
  stSel.disabled = plan.studio === null;
  const stWrap = el("div", "ssd-imp-inline");
  stWrap.append(stSel, stHint);
  const stRow = row({
    label: tc("工作室", "Studio"),
    checked: plan.studio !== null && prefs.studio !== "none",
    node: stWrap,
  });
  stRow.row.classList.toggle("is-disabled", plan.studio === null);
  const paintStudio = (): void => {
    const mode = stSel.value;
    if (plan.studio === null) stHint.textContent = tc("源里没有", "none on source");
    else if (mode === "none") stHint.textContent = tc("不写工作室", "no studio");
    else if (plan.studio.id !== null) {
      stHint.textContent = tc("已匹配「" + plan.studio.name + "」", "matched " + plan.studio.name);
    } else {
      stHint.textContent =
        mode === "all"
          ? tc("将新建「" + plan.studio.name + "」", "will create " + plan.studio.name)
          : tc("本地没有，跳过", "not in library — skipped");
    }
    stRow.setChecked(plan.studio !== null && mode !== "none");
  };
  stSel.addEventListener("change", () => {
    writeSceneImportPrefs({ studio: stSel.value as ImportTriState });
    paintStudio();
  });
  paintStudio();
  list.appendChild(stRow.row);

  const coverRow = row({
    label: tc("封面", "Cover"),
    checked: prefs.cover,
    value: draft.covers.length
      ? tc(
          draft.covers.length + " 个候选 · 失败只丢封面",
          draft.covers.length + " candidate(s) · cover only on failure",
        )
      : tc("没有候选图", "no candidate"),
    onChange: (on) => writeSceneImportPrefs({ cover: on }),
  });
  list.appendChild(coverRow.row);

  const foot = el("div", "ssd-imp-foot");
  const error = el("div", "ssd-imp-err");
  const cancel = el("button", "ssd-dp-btn ghost");
  cancel.type = "button";
  cancel.textContent = tc("取消", "Cancel");
  const ok = el("button", "ssd-dp-btn primary");
  ok.type = "button";
  ok.textContent = tc("确认入库", "Add to library");
  foot.append(error, cancel, ok);
  panel.appendChild(foot);

  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKeyDown, true);
    overlay.remove();
    document.documentElement.classList.remove("ssd-modal-open");
    if (previousFocus !== null && previousFocus.isConnected) previousFocus.focus();
  }
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    // 挂在 window 的捕获阶段：比场景弹窗（document 捕获）先跑，stopPropagation
    // 后下层不会再收到 Esc —— 入层面板在最上面，一次只关一层。
    event.preventDefault();
    event.stopPropagation();
    close();
  }
  overlay.addEventListener("pointerdown", (event) => {
    if (event.target === overlay) close();
  });
  closeButton.addEventListener("click", close);
  cancel.addEventListener("click", close);
  window.addEventListener("keydown", onKeyDown, true);
  document.documentElement.classList.add("ssd-modal-open");
  document.body.appendChild(overlay);
  panel.focus();

  let busy = false;
  ok.addEventListener("click", () => {
    if (busy) return;
    busy = true;
    ok.disabled = true;
    cancel.disabled = true;
    error.textContent = "";
    ok.textContent = tc("入库中…", "Adding…");
    const pick: SceneImportPick = {
      code: codeRow.checked ? draft.code : "",
      title: getters.title?.() ?? "",
      date: getters.date?.() ?? "",
      details: getters.details?.() ?? "",
      director: getters.director?.() ?? "",
      urlsWeb: webRow.checked,
      urlsSrc: srcRow.checked,
      performers: perfRow.checked ? (perfSel.value as PerformerPolicy) : "none",
      tags: tagRow.checked ? (tagSel.value as ImportTriState) : "none",
      studio: stRow.checked ? (stSel.value as ImportTriState) : "none",
      cover: coverRow.checked,
    };
    options
      .onSubmit(pick)
      .then(() => close())
      .catch((failure: unknown) => {
        busy = false;
        ok.disabled = false;
        cancel.disabled = false;
        ok.textContent = tc("确认入库", "Add to library");
        const message = failure instanceof Error ? failure.message : String(failure);
        error.textContent = tc("入库失败：", "Import failed: ") + message;
      });
  });
  return { element: panel, body, overlay, close };
}

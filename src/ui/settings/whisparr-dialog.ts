import type { BackfillPushSettings, BackfillWhisparrTag } from "../../api/backfill";
import {
  createBackfillWhisparrRoot,
  createBackfillWhisparrTag,
  saveBackfillSettings,
} from "../../api/backfill";
import { tc } from "../../core/i18n";
import { describeError } from "../../core/errors";
import { openDialog } from "../dialogs/base";
import { el } from "../dom";
import { showToast } from "../toast";
import { switchToggle } from "./common";

export interface WhisparrDialogOptions {
  settings: BackfillPushSettings;
  onSaved: () => void;
}

function sameRoot(a: string, b: string): boolean {
  const norm = (value: string): string =>
    value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

function placeMenu(trigger: HTMLElement, panel: HTMLElement): void {
  const rect = trigger.getBoundingClientRect();
  const gap = 6;
  const edge = 8;
  const below = window.innerHeight - rect.bottom - gap - edge;
  const above = rect.top - gap - edge;
  const up = below < 160 && above > below;
  const maxH = Math.min(280, Math.max(90, up ? above : below));
  panel.style.maxHeight = `${maxH}px`;
  const pw = Math.min(Math.max(180, Math.round(rect.width)), window.innerWidth - edge * 2);
  panel.style.width = `${pw}px`;
  const ph = Math.min(panel.scrollHeight, maxH);
  const left = Math.max(edge, Math.min(rect.left, window.innerWidth - pw - edge));
  let top = up ? rect.top - ph - 4 : rect.bottom + 4;
  top = Math.max(edge, Math.min(top, window.innerHeight - ph - edge));
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

function tagRows(
  rawTags: BackfillWhisparrTag[] | undefined,
  saved: number[],
): BackfillWhisparrTag[] {
  const out: BackfillWhisparrTag[] = [];
  const seen = new Set<number>();
  for (const raw of Array.isArray(rawTags) ? rawTags : []) {
    const id = Number(raw.id);
    if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: String(raw.label || "#" + String(id)) });
  }
  for (const id of saved) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: "#" + String(id) });
  }
  return out;
}

export function openWhisparrSettingsDialog(options: WhisparrDialogOptions): void {
  const settings = options.settings;
  const body = el("div", "ssd-dlg ssd-wr-dlg");
  const title = el("div", "ssd-dlg-title", tc("Whisparr 设置", "Whisparr settings"));
  const form = el("div", "ssd-wr-form");

  let roots = Array.isArray(settings.roots)
    ? settings.roots.filter((x) => typeof x === "string" && x !== "")
    : [];
  let draftRoot = String(settings.whisparrRoot ?? "");
  const draftMappings: { root: string; stashPath: string; probe: boolean }[] = (
    Array.isArray(settings.whisparrRoots) ? settings.whisparrRoots : []
  )
    .map((entry) => ({
      root: String(entry?.root ?? "").trim(),
      stashPath: String(entry?.stashPath ?? "").trim(),
      probe: entry?.probe === true,
    }))
    .filter((entry) => entry.root !== "");
  const defaultStashPath = String(settings.stashPath ?? "").trim();
  const stashRoots = (Array.isArray(settings.stashRoots) ? settings.stashRoots : [])
    .map((path) => String(path ?? "").trim())
    .filter((path) => path !== "");
  let monitored = settings.whisparrMonitored !== false;
  let searchOnAdd = settings.whisparrSearchOnAdd !== false;
  const savedTags = (Array.isArray(settings.whisparrTags) ? settings.whisparrTags : [])
    .map((x) => Number(x))
    .filter((x) => Number.isFinite(x) && x > 0);
  const draftTags = new Set<number>(savedTags);

  // 根目录：下拉选择，或输入路径在 Whisparr 里新建。
  const rootField = el("div", "ssd-wr-field");
  const rootHead = el("div", "ssd-wr-head");
  const rootLabel = el("span", "ssd-wr-label", tc("根目录", "Root folder"));
  const newBtn = el("button", "ssd-wr-newbtn", tc("新建", "New"));
  newBtn.type = "button";
  rootHead.append(rootLabel);
  const rootLine = el("div", "ssd-wr-line");
  const rootOptions = (): { value: string; label: string }[] => {
    const out: { value: string; label: string }[] = [
      { value: "", label: tc("自动（第一个）", "Automatic (first)") },
      ...roots.map((path) => ({ value: path, label: path })),
    ];
    if (draftRoot !== "" && !roots.some((path) => sameRoot(path, draftRoot))) {
      out.push({ value: draftRoot, label: draftRoot });
    }
    return out;
  };
  const rootSelect = el("div", "ssd-wr-rootselect");
  const rootTrigger = el("button", "ssd-wr-tagbtn") as HTMLButtonElement;
  rootTrigger.type = "button";
  rootTrigger.setAttribute("aria-haspopup", "listbox");
  rootTrigger.setAttribute("aria-expanded", "false");
  rootTrigger.setAttribute("aria-label", tc("根目录", "Root folder"));
  const rootTriggerText = el("span", "ssd-wr-tagbtn-text");
  rootTrigger.append(rootTriggerText);
  rootSelect.append(rootTrigger);

  let rootPop: HTMLElement | null = null;
  let rootRows: { value: string; btn: HTMLButtonElement }[] = [];
  let rootAct = -1;
  let removeRootListeners: (() => void) | null = null;
  let closeRootPop: () => void = () => {};

  const paintRootTrigger = (): void => {
    const current = rootOptions().find((item) => sameRoot(item.value, draftRoot));
    rootTriggerText.textContent = current?.label ?? tc("自动（第一个）", "Automatic (first)");
  };
  const syncRootRows = (): void => {
    rootRows.forEach((row, index) => {
      const on = sameRoot(row.value, draftRoot);
      row.btn.classList.toggle("is-on", on);
      row.btn.classList.toggle("is-act", index === rootAct);
      row.btn.setAttribute("aria-selected", on ? "true" : "false");
      const tick = row.btn.querySelector<HTMLElement>(".ssd-wr-tagopt-tick");
      if (tick !== null) tick.textContent = on ? "✓" : "";
    });
  };
  const paintRootPop = (): void => {
    if (rootPop === null) return;
    rootPop.replaceChildren();
    rootRows = [];
    const options = rootOptions();
    options.forEach((item, index) => {
      const btn = el("button", "ssd-wr-tagopt") as HTMLButtonElement;
      btn.type = "button";
      btn.tabIndex = -1;
      btn.setAttribute("role", "option");
      const tick = el("span", "ssd-wr-tagopt-tick");
      tick.setAttribute("aria-hidden", "true");
      const name = el("span", "ssd-wr-tagopt-name");
      name.textContent = item.label;
      btn.append(tick, name);
      btn.addEventListener("mousedown", (event) => event.preventDefault());
      btn.addEventListener("mouseenter", () => {
        rootAct = index;
        syncRootRows();
      });
      btn.addEventListener("click", () => {
        draftRoot = item.value;
        closeRootPop();
        paintRootTrigger();
        rootTrigger.focus();
      });
      rootRows.push({ value: item.value, btn });
      rootPop?.appendChild(btn);
    });
    if (rootAct < 0 || rootAct >= rootRows.length) {
      const selectedIndex = options.findIndex((item) => sameRoot(item.value, draftRoot));
      rootAct = selectedIndex >= 0 ? selectedIndex : 0;
    }
    syncRootRows();
  };
  const openRootPop = (): void => {
    if (rootPop !== null) return;
    const panel = el("div", "ssd-wr-tagpop");
    panel.setAttribute("role", "listbox");
    panel.setAttribute("aria-label", tc("根目录", "Root folder"));
    rootPop = panel;
    rootAct = -1;
    paintRootPop();
    document.body.append(panel);
    rootTrigger.setAttribute("aria-expanded", "true");
    placeMenu(rootTrigger, panel);
    const onDoc = (event: Event): void => {
      if (event.type === "mousedown") {
        const target = event.target as Node;
        if (rootPop?.contains(target) === true || rootTrigger.contains(target)) return;
        closeRootPop();
        return;
      }
      if (event.type === "scroll") {
        if (event.target instanceof Node && rootPop?.contains(event.target) === true) return;
        closeRootPop();
        return;
      }
      closeRootPop();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" || event.key === "Esc") {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRootPop();
        rootTrigger.focus();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        if (rootRows.length === 0) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        rootAct =
          rootAct < 0
            ? step > 0
              ? 0
              : rootRows.length - 1
            : (rootAct + step + rootRows.length) % rootRows.length;
        syncRootRows();
        rootRows[rootAct]?.btn.scrollIntoView({ block: "nearest" });
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      if (rootRows.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const row = rootRows[rootAct < 0 ? 0 : rootAct];
      row?.btn.click();
    };
    document.addEventListener("mousedown", onDoc, true);
    document.addEventListener("scroll", onDoc, true);
    window.addEventListener("resize", onDoc, true);
    window.addEventListener("keydown", onKey, true);
    removeRootListeners = () => {
      document.removeEventListener("mousedown", onDoc, true);
      document.removeEventListener("scroll", onDoc, true);
      window.removeEventListener("resize", onDoc, true);
      window.removeEventListener("keydown", onKey, true);
    };
  };
  closeRootPop = (): void => {
    if (rootPop === null) return;
    rootPop.remove();
    rootPop = null;
    rootRows = [];
    rootAct = -1;
    rootTrigger.setAttribute("aria-expanded", "false");
    removeRootListeners?.();
    removeRootListeners = null;
  };
  rootTrigger.addEventListener("click", () => {
    if (rootPop !== null) closeRootPop();
    else openRootPop();
  });
  const paintRoots = (): void => {
    paintRootTrigger();
    if (rootPop !== null) paintRootPop();
  };
  paintRootTrigger();
  const newRootRow = el("div", "ssd-wr-newroot");
  newRootRow.hidden = true;
  const rootInput = document.createElement("input");
  rootInput.type = "text";
  rootInput.className = "ssd-dlg-num ssd-wr-input";
  rootInput.placeholder = tc("Whisparr 侧目录路径", "Root folder path in Whisparr");
  rootInput.setAttribute("aria-label", tc("新根目录路径", "New root folder path"));
  const createRootBtn = el("button", "ssd-dp-btn primary", tc("创建", "Create"));
  createRootBtn.type = "button";
  const cancelRootBtn = el("button", "ssd-dp-btn ghost", tc("取消", "Cancel"));
  cancelRootBtn.type = "button";
  newRootRow.append(rootInput, createRootBtn, cancelRootBtn);
  const rootErr = el("div", "ssd-dlg-hint is-error");
  rootErr.hidden = true;
  rootLine.append(rootSelect, newBtn);
  rootField.append(rootHead, rootLine, newRootRow, rootErr);
  if (String(settings.rootsError ?? "") !== "") {
    rootErr.hidden = false;
    rootErr.textContent =
      tc("根目录读取失败：", "Root folders failed: ") + String(settings.rootsError);
  }

  const mappingField = el("div", "ssd-wr-field");
  const mappingHead = el("div", "ssd-wr-head");
  const mappingTitle = el("div", "ssd-wr-text");
  mappingTitle.append(
    el("span", "ssd-wr-label", tc("路径映射", "Path mapping")),
    el(
      "span",
      "ssd-wr-sub",
      tc(
        "左侧是 Whisparr 根目录，右侧填 Stash 里对应的路径",
        "Left is the Whisparr root, right is its Stash path",
      ),
    ),
  );
  mappingHead.append(mappingTitle);
  const mappingRows = el("div", "ssd-wr-maps");
  mappingField.append(mappingHead, mappingRows);
  const mappingPopClosers: (() => void)[] = [];
  let paintMappings: () => void = () => {
    for (const close of mappingPopClosers.splice(0)) close();
    mappingRows.replaceChildren();
    const entries: { root: string; stashPath: string; probe: boolean }[] = [];
    const seen = new Set<string>();
    for (const path of roots) {
      let saved = draftMappings.find((entry) => sameRoot(entry.root, path));
      const stashPath = saved?.stashPath ?? defaultStashPath;
      if (saved === undefined) {
        saved = { root: path, stashPath, probe: false };
        draftMappings.push(saved);
      }
      entries.push({ root: path, stashPath, probe: saved?.probe ?? false });
      seen.add(path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase());
    }
    for (const entry of draftMappings) {
      const key = entry.root.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      if (entry.root === "" || seen.has(key)) continue;
      entries.push(entry);
      seen.add(key);
    }
    if (entries.length === 0) {
      mappingRows.appendChild(el("div", "ssd-wr-empty", tc("暂无根目录", "No root folders")));
      return;
    }
    for (const entry of entries) {
      const row = el("div", "ssd-wr-line ssd-wr-maprow");
      const rootText = el("span", "ssd-wr-maproot", entry.root);
      rootText.title = entry.root;
      const input = document.createElement("input");
      input.type = "text";
      input.className = "ssd-dlg-num ssd-wr-input";
      input.placeholder = tc("Stash 路径", "Stash path");
      input.setAttribute(
        "aria-label",
        tc(`${entry.root} 的 Stash 路径`, `Stash path for ${entry.root}`),
      );
      input.value = entry.stashPath;
      input.addEventListener("input", () => {
        const value = input.value;
        const saved = draftMappings.find((item) => sameRoot(item.root, entry.root));
        if (saved !== undefined) saved.stashPath = value;
        else draftMappings.push({ root: entry.root, stashPath: value, probe: entry.probe });
      });
      const combo = el("div", "ssd-wr-pathcombo");
      combo.append(input);
      if (stashRoots.length > 0) {
        input.setAttribute("aria-haspopup", "listbox");
        input.setAttribute("aria-expanded", "false");
        input.title = tc("选择 Stash 库路径", "Choose Stash library path");

        let pop: HTMLElement | null = null;
        let removePopListeners: (() => void) | null = null;
        const closePop = (): void => {
          if (pop === null) return;
          pop.remove();
          pop = null;
          input.setAttribute("aria-expanded", "false");
          removePopListeners?.();
          removePopListeners = null;
        };
        mappingPopClosers.push(closePop);
        const openPop = (): void => {
          if (pop !== null) return;
          const panel = el("div", "ssd-wr-tagpop");
          panel.setAttribute("role", "listbox");
          panel.setAttribute("aria-label", tc("Stash 库路径", "Stash library paths"));
          for (const path of stashRoots) {
            const btn = el("button", "ssd-wr-tagopt") as HTMLButtonElement;
            btn.type = "button";
            btn.setAttribute("role", "option");
            const name = el("span", "ssd-wr-tagopt-name");
            name.textContent = path;
            name.title = path;
            btn.append(name);
            btn.addEventListener("mousedown", (event) => event.preventDefault());
            btn.addEventListener("click", () => {
              input.value = path;
              input.dispatchEvent(new Event("input"));
              closePop();
              input.focus();
            });
            panel.appendChild(btn);
          }
          pop = panel;
          document.body.append(panel);
          input.setAttribute("aria-expanded", "true");
          placeMenu(input, panel);
          const onDoc = (event: Event): void => {
            if (event.type === "mousedown") {
              const target = event.target as Node;
              if (pop?.contains(target) === true || combo.contains(target)) return;
              closePop();
              return;
            }
            if (event.type === "scroll") {
              if (event.target instanceof Node && pop?.contains(event.target) === true) return;
              closePop();
              return;
            }
            closePop();
          };
          const onKey = (event: KeyboardEvent): void => {
            if (event.key !== "Escape" && event.key !== "Esc") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            closePop();
            input.focus();
          };
          document.addEventListener("mousedown", onDoc, true);
          document.addEventListener("scroll", onDoc, true);
          window.addEventListener("resize", onDoc, true);
          window.addEventListener("keydown", onKey, true);
          removePopListeners = () => {
            document.removeEventListener("mousedown", onDoc, true);
            document.removeEventListener("scroll", onDoc, true);
            window.removeEventListener("resize", onDoc, true);
            window.removeEventListener("keydown", onKey, true);
          };
        };
        input.addEventListener("click", openPop);
        combo.addEventListener("focusout", (event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && (combo.contains(next) || pop?.contains(next) === true))
            return;
          closePop();
        });
      }
      const probeLabel = el("label", "ssd-wr-probe");
      probeLabel.title = tc(
        "自检时写临时文件确认 Whisparr 可见",
        "Write a temporary marker to verify Whisparr can see it",
      );
      const probe = document.createElement("input");
      probe.type = "checkbox";
      probe.checked = entry.probe;
      probe.addEventListener("change", () => {
        const saved = draftMappings.find((item) => sameRoot(item.root, entry.root));
        if (saved !== undefined) saved.probe = probe.checked;
        else {
          draftMappings.push({
            root: entry.root,
            stashPath: entry.stashPath,
            probe: probe.checked,
          });
        }
      });
      probeLabel.append(probe, el("span", "", tc("探测", "Probe")));
      row.append(rootText, combo, probeLabel);
      mappingRows.appendChild(row);
    }
  };

  newBtn.addEventListener("click", () => {
    newRootRow.hidden = false;
    newBtn.hidden = true;
    rootErr.hidden = true;
    window.setTimeout(() => rootInput.focus(), 0);
  });
  paintMappings();
  cancelRootBtn.addEventListener("click", () => {
    newRootRow.hidden = true;
    newBtn.hidden = false;
    rootInput.value = "";
  });
  let creatingRoot = false;
  const createRoot = (): void => {
    const path = rootInput.value.trim();
    if (path === "" || creatingRoot) {
      if (path === "") rootInput.focus();
      return;
    }
    creatingRoot = true;
    createRootBtn.disabled = true;
    cancelRootBtn.disabled = true;
    createRootBtn.textContent = tc("创建中…", "Creating…");
    rootErr.hidden = true;
    void createBackfillWhisparrRoot(path)
      .then((result) => {
        const next = Array.isArray(result.roots) ? result.roots : roots;
        roots = next.slice();
        const actual = String(result.path || path);
        if (!roots.some((root) => sameRoot(root, actual))) roots.push(actual);
        draftRoot = actual;
        paintRoots();
        paintMappings();
        newRootRow.hidden = true;
        newBtn.hidden = false;
        rootInput.value = "";
        showToast({ text: tc("已创建根目录", "Root folder created") });
      })
      .catch((error: unknown) => {
        rootErr.hidden = false;
        rootErr.textContent = tc("创建失败：", "Create failed: ") + describeError(error);
      })
      .finally(() => {
        creatingRoot = false;
        createRootBtn.disabled = false;
        cancelRootBtn.disabled = false;
        createRootBtn.textContent = tc("创建", "Create");
      });
  };
  createRootBtn.addEventListener("click", createRoot);
  rootInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    createRoot();
  });

  const switchRow = (
    label: string,
    initial: boolean,
    onChange: (on: boolean) => void,
    subtitle = "",
  ): HTMLElement => {
    const row = el("div", "ssd-wr-row");
    const text = el("div", "ssd-wr-text");
    text.append(el("span", "ssd-wr-label", label));
    if (subtitle !== "") text.append(el("span", "ssd-wr-sub", subtitle));
    const toggle = switchToggle(initial, onChange, label);
    row.append(text, toggle);
    return row;
  };
  const monitoredRow = switchRow(
    tc("监控", "Monitored"),
    monitored,
    (on) => {
      monitored = on;
    },
    tc("自动监控该影片的新发布资源", "Automatically monitor new releases for this movie"),
  );
  const searchRow = switchRow(tc("添加后立即搜索", "Search on add"), searchOnAdd, (on) => {
    searchOnAdd = on;
  });

  // 推送标签：从 Whisparr 已有标签中多选，也可以直接在弹窗里新建。
  const tagField = el("div", "ssd-wr-field");
  const tagHead = el("div", "ssd-wr-head");
  const tagLabel = el("span", "ssd-wr-label", tc("推送标签", "Push tags"));
  const newTagBtn = el("button", "ssd-wr-newbtn", tc("新建", "New"));
  newTagBtn.type = "button";
  tagHead.append(tagLabel);
  const tagLine = el("div", "ssd-wr-line");
  const tagNewRow = el("div", "ssd-wr-newroot");
  tagNewRow.hidden = true;
  const tagInput = document.createElement("input");
  tagInput.type = "text";
  tagInput.className = "ssd-dlg-num ssd-wr-input";
  tagInput.placeholder = tc("标签名", "Tag name");
  tagInput.setAttribute("aria-label", tc("新标签名", "New tag name"));
  const createTagBtn = el("button", "ssd-dp-btn primary", tc("创建", "Create"));
  createTagBtn.type = "button";
  const cancelTagBtn = el("button", "ssd-dp-btn ghost", tc("取消", "Cancel"));
  cancelTagBtn.type = "button";
  tagNewRow.append(tagInput, createTagBtn, cancelTagBtn);
  const tagWrap = el("div", "ssd-wr-tags");
  const tagErr = el("div", "ssd-dlg-hint is-error");
  tagErr.hidden = true;
  const tagsLoadError = String(settings.tagsError ?? "");
  if (tagsLoadError !== "") {
    tagErr.hidden = false;
    tagErr.textContent = tc("标签读取失败：", "Tags failed: ") + tagsLoadError;
  }
  let tagList = tagRows(settings.tags, savedTags);
  let paintTags: () => void = () => {};
  let closeTagPop: () => void = () => {};

  if (tagsLoadError === "") {
    const tagSelect = el("div", "ssd-wr-tagselect");
    const tagTrigger = el("button", "ssd-wr-tagbtn") as HTMLButtonElement;
    tagTrigger.type = "button";
    tagTrigger.setAttribute("aria-haspopup", "listbox");
    tagTrigger.setAttribute("aria-expanded", "false");
    tagTrigger.setAttribute("aria-label", tc("选择标签", "Select tags"));
    const tagTriggerText = el("span", "ssd-wr-tagbtn-text");
    tagTrigger.append(tagTriggerText);
    tagSelect.append(tagTrigger);

    let popEl: HTMLElement | null = null;
    let popRows: { id: number; btn: HTMLButtonElement; tick: HTMLElement }[] = [];
    let tagAct = -1;
    let removePopListeners: (() => void) | null = null;

    const selectedLabels = (): string[] =>
      tagList.filter((tag) => draftTags.has(tag.id)).map((tag) => tag.label);
    const paintTrigger = (): void => {
      const labels = selectedLabels();
      tagTriggerText.textContent =
        labels.length > 0
          ? labels.join(", ")
          : tagList.length > 0
            ? tc("选择标签", "Select tags")
            : tc("暂无标签", "No tags");
      tagTriggerText.classList.toggle("is-empty", labels.length === 0);
      tagTrigger.title = labels.join(", ");
    };
    const syncPopRows = (): void => {
      popRows.forEach((row, index) => {
        const on = draftTags.has(row.id);
        row.btn.classList.toggle("is-on", on);
        row.btn.classList.toggle("is-act", index === tagAct);
        row.btn.setAttribute("aria-selected", on ? "true" : "false");
        row.tick.textContent = on ? "✓" : "";
      });
    };
    const toggleTag = (id: number): void => {
      if (draftTags.has(id)) draftTags.delete(id);
      else draftTags.add(id);
      paintTrigger();
      syncPopRows();
    };
    const paintPop = (): void => {
      if (popEl === null) return;
      popEl.replaceChildren();
      popRows = [];
      if (tagList.length === 0) {
        popEl.appendChild(el("div", "ssd-wr-tagempty", tc("暂无标签", "No tags")));
        return;
      }
      tagList.forEach((tag, index) => {
        const btn = el("button", "ssd-wr-tagopt") as HTMLButtonElement;
        btn.type = "button";
        btn.tabIndex = -1;
        btn.setAttribute("role", "option");
        const tick = el("span", "ssd-wr-tagopt-tick");
        tick.setAttribute("aria-hidden", "true");
        const name = el("span", "ssd-wr-tagopt-name");
        name.textContent = tag.label;
        btn.append(tick, name);
        btn.addEventListener("mousedown", (event) => event.preventDefault());
        btn.addEventListener("mouseenter", () => {
          tagAct = index;
          syncPopRows();
        });
        btn.addEventListener("click", () => toggleTag(tag.id));
        popRows.push({ id: tag.id, btn, tick });
        popEl?.appendChild(btn);
      });
      if (tagAct < 0 || tagAct >= popRows.length) tagAct = 0;
      syncPopRows();
    };
    const closePop = (): void => {
      if (popEl === null) return;
      popEl.remove();
      popEl = null;
      popRows = [];
      tagAct = -1;
      tagTrigger.setAttribute("aria-expanded", "false");
      removePopListeners?.();
      removePopListeners = null;
    };
    const placePop = (panel: HTMLElement): void => {
      placeMenu(tagTrigger, panel);
    };
    const openPop = (): void => {
      if (popEl !== null) return;
      const panel = el("div", "ssd-wr-tagpop");
      panel.setAttribute("role", "listbox");
      panel.setAttribute("aria-multiselectable", "true");
      panel.setAttribute("aria-label", tc("选择标签", "Select tags"));
      popEl = panel;
      tagAct = -1;
      paintPop();
      document.body.append(panel);
      tagTrigger.setAttribute("aria-expanded", "true");
      placePop(panel);
      const onDoc = (event: Event): void => {
        if (event.type === "mousedown") {
          const target = event.target as Node;
          if (popEl?.contains(target) === true || tagTrigger.contains(target)) return;
          closePop();
          return;
        }
        if (event.type === "scroll") {
          if (event.target instanceof Node && popEl?.contains(event.target) === true) return;
          closePop();
          return;
        }
        closePop();
      };
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === "Escape" || event.key === "Esc") {
          event.preventDefault();
          event.stopImmediatePropagation();
          closePop();
          tagTrigger.focus();
          return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          if (popRows.length === 0) return;
          const step = event.key === "ArrowDown" ? 1 : -1;
          tagAct =
            tagAct < 0
              ? step > 0
                ? 0
                : popRows.length - 1
              : (tagAct + step + popRows.length) % popRows.length;
          syncPopRows();
          popRows[tagAct]?.btn.scrollIntoView({ block: "nearest" });
          return;
        }
        if (event.key !== "Enter" && event.key !== " ") return;
        if (popRows.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (tagAct < 0) tagAct = 0;
        const row = popRows[tagAct];
        if (row !== undefined) toggleTag(row.id);
      };
      document.addEventListener("mousedown", onDoc, true);
      document.addEventListener("scroll", onDoc, true);
      window.addEventListener("resize", onDoc, true);
      window.addEventListener("keydown", onKey, true);
      removePopListeners = () => {
        document.removeEventListener("mousedown", onDoc, true);
        document.removeEventListener("scroll", onDoc, true);
        window.removeEventListener("resize", onDoc, true);
        window.removeEventListener("keydown", onKey, true);
      };
    };
    closeTagPop = closePop;
    tagTrigger.addEventListener("click", () => {
      if (popEl !== null) closePop();
      else openPop();
    });
    paintTags = (): void => {
      paintTrigger();
      if (popEl !== null) paintPop();
    };
    tagLine.append(tagSelect);
  } else {
    const paintChips = (): void => {
      tagWrap.replaceChildren();
      if (tagList.length === 0) {
        tagWrap.appendChild(el("span", "ssd-wr-empty", tc("暂无标签", "No tags")));
        return;
      }
      for (const tag of tagList) {
        const label = el("label", "ssd-wr-tag");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = draftTags.has(tag.id);
        input.addEventListener("change", () => {
          if (input.checked) draftTags.add(tag.id);
          else draftTags.delete(tag.id);
        });
        const text = document.createElement("span");
        text.textContent = tag.label;
        label.append(input, text);
        tagWrap.appendChild(label);
      }
    };
    paintTags = paintChips;
    tagLine.append(tagWrap);
  }
  paintTags();
  tagLine.append(newTagBtn);
  tagField.append(tagHead, tagLine, tagNewRow, tagErr);

  newTagBtn.addEventListener("click", () => {
    tagNewRow.hidden = false;
    newTagBtn.hidden = true;
    tagErr.hidden = true;
    window.setTimeout(() => tagInput.focus(), 0);
  });
  cancelTagBtn.addEventListener("click", () => {
    tagNewRow.hidden = true;
    newTagBtn.hidden = false;
    tagInput.value = "";
    tagErr.hidden = tagsLoadError === "";
    tagErr.textContent =
      tagsLoadError === "" ? "" : tc("标签读取失败：", "Tags failed: ") + tagsLoadError;
  });
  let creatingTag = false;
  const createTag = (): void => {
    const label = tagInput.value.trim();
    if (label === "" || creatingTag) {
      if (label === "") tagInput.focus();
      return;
    }
    if (!/^[a-z0-9-]+$/.test(label)) {
      tagErr.hidden = false;
      tagErr.textContent = tc("仅支持小写字母、数字和 -", "Use lowercase letters, digits and -");
      tagInput.focus();
      return;
    }
    creatingTag = true;
    createTagBtn.disabled = true;
    cancelTagBtn.disabled = true;
    createTagBtn.textContent = tc("创建中…", "Creating…");
    tagErr.hidden = true;
    void createBackfillWhisparrTag(label)
      .then((result) => {
        const fresh = Array.isArray(result.tags) ? result.tags : [];
        tagList = tagRows(fresh, Array.from(draftTags));
        const resultId = Number(result.tag?.id ?? 0);
        let createdId = Number.isFinite(resultId) && resultId > 0 ? resultId : 0;
        if (createdId <= 0) {
          const matched = fresh.find(
            (tag) => String(tag.label || "").toLowerCase() === label.toLowerCase(),
          );
          const matchedId = Number(matched?.id ?? 0);
          if (Number.isFinite(matchedId) && matchedId > 0) createdId = matchedId;
        }
        if (createdId > 0) draftTags.add(createdId);
        closeTagPop();
        paintTags();
        tagNewRow.hidden = true;
        newTagBtn.hidden = false;
        tagInput.value = "";
        showToast({ text: tc("已创建标签", "Tag created") });
      })
      .catch((error: unknown) => {
        tagErr.hidden = false;
        tagErr.textContent = tc("创建失败：", "Create failed: ") + describeError(error);
      })
      .finally(() => {
        creatingTag = false;
        createTagBtn.disabled = false;
        cancelTagBtn.disabled = false;
        createTagBtn.textContent = tc("创建", "Create");
      });
  };
  createTagBtn.addEventListener("click", createTag);
  tagInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    createTag();
  });

  form.append(rootField, mappingField, monitoredRow, searchRow, tagField);

  const acts = el("div", "ssd-dlg-acts");
  const saveBtn = el("button", "ssd-dp-btn primary", tc("保存", "Save"));
  saveBtn.type = "button";
  const cancelBtn = el("button", "ssd-dp-btn ghost", tc("取消", "Cancel"));
  cancelBtn.type = "button";
  acts.append(saveBtn, cancelBtn);

  body.append(title, form, acts);
  const dialog = openDialog({
    label: tc("Whisparr 设置", "Whisparr settings"),
    body,
    className: "ssd-modal-sm ssd-whisparr-dialog",
    onDestroy: () => {
      closeRootPop();
      closeTagPop();
      for (const close of mappingPopClosers.splice(0)) close();
    },
  });
  cancelBtn.addEventListener("click", () => dialog.close());

  let saving = false;
  saveBtn.addEventListener("click", () => {
    if (saving) return;
    saving = true;
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    saveBtn.textContent = tc("保存中…", "Saving…");
    void saveBackfillSettings({
      whisparrRoot: draftRoot,
      whisparrRoots: draftMappings
        .map((entry) => ({
          root: entry.root.trim(),
          stashPath: entry.stashPath.trim(),
          probe: entry.probe === true,
        }))
        .filter((entry) => entry.root !== ""),
      whisparrMonitored: monitored,
      whisparrSearchOnAdd: searchOnAdd,
      whisparrTags: Array.from(draftTags).sort((a, b) => a - b),
    })
      .then(() => {
        dialog.close();
        showToast({ text: tc("已保存", "Saved") });
        options.onSaved();
      })
      .catch((error: unknown) => {
        saving = false;
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
        saveBtn.textContent = tc("保存", "Save");
        showToast({
          text: tc("保存失败：", "Save failed: ") + describeError(error),
          duration: 7000,
        });
      });
  });
  window.setTimeout(() => rootTrigger.focus(), 0);
}

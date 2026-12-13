/**
 * 详情页 tab 的内容：状态行 + 窗口说明 + 源状态 / 源过滤 + 卡片网格 + 预告块。
 *
 * 内容只在 tab 第一次被点开时才挂载（见 panel/tab.ts），所以打开演员页不会自动扫源。
 * 关联流程是两步弹窗：先在源站按名字找候选，再确认把哪个编号写到哪个源。
 */
import { AppError, describeError } from "../../core/errors";
import { tc } from "../../core/i18n";
import { panelWindowLabel } from "../../domain/panel-window";
import { isPreview, type SceneItem } from "../../domain/scene";
import { SCAN_MAX_PAGES } from "../../domain/scan-budget";
import {
  collectTags,
  isTagActive,
  newTagRules,
  type TagRules,
  tagMatches,
} from "../../domain/tags";
import { readPagePrefs } from "../../store/page-prefs";
import { panelCardGrid } from "../components/tab-cards";
import { openDialog } from "../dialogs/base";
import { showToast } from "../toast";
import { clear, el } from "../dom";
import { mountTagFilter, type TagFilterHandle } from "../toolbar/tag-filter";
import { errorBox, loadingBox, sectionHead, stateBox } from "../views/shared";
import {
  findPerformerCandidates,
  linkPerformerToSource,
  loadPanel,
  type CandidateSearch,
  type PanelKind,
  type PanelResult,
  type PanelSourceState,
  type PanelStop,
  type PerformerCandidate,
} from "./data";

function modalTitle(text: string): HTMLElement {
  const title = el("h3", "ssd-modal-title");
  title.textContent = text;
  return title;
}

function statusItem(text: string, tone: "warn" | "error" | "" = ""): HTMLElement {
  const item = el("span", "ssd-panel-status-item" + (tone === "" ? "" : " is-" + tone));
  item.textContent = text;
  return item;
}

function stopText(stop: PanelStop | null): string | null {
  if (stop === "budget") {
    return tc(
      "本次扫描已到 45 秒上限，已取到的片仍显示",
      "Scan hit the 45s budget — scenes already fetched are shown",
    );
  }
  if (stop === "pages") {
    return tc(
      "已到单源 " + SCAN_MAX_PAGES + " 页上限",
      "Reached the " + SCAN_MAX_PAGES + "-page limit per source",
    );
  }
  return null;
}

export function mountPanel(pane: HTMLElement, kind: PanelKind, id: string): () => void {
  let seq = 0;
  let destroyed = false;
  let result: PanelResult | null = null;
  let loading = true;
  let error: string | null = null;
  let progress: { done: number; total: number } | null = null;
  let hostFilter = "";

  // 标签筛选：按钮显示与「交源站」都读发现页同一份设备偏好（设置页写法在这一页之外）
  const prefs = readPagePrefs();
  const tagButtonOn = prefs.tagButton !== false;
  const askTagsOn = prefs.askTags === true;
  let rules: TagRules = newTagRules();
  /** 上次带标签问源站时「必须有」的签名：规则变了才重查 */
  let loadedSig = "";
  let reloadTimer = 0;

  const includeSig = (): string =>
    (rules.all ? "1|" : "0|") + Object.keys(rules.inc).sort().join("|");

  const root = el("div", "ssd-panel");
  const status = el("div", "ssd-panel-status");
  const bar = el("div", "ssd-panel-bar ssd-panel-toolbar");
  const sourceSlot = el("span", "ssd-panel-srcslot");
  const tagFilter: TagFilterHandle | null = tagButtonOn
    ? mountTagFilter({
        onRules: (next) => {
          rules = next;
          renderToolbar();
          renderBody();
          scheduleTagReload();
        },
      })
    : null;
  if (tagFilter !== null) bar.appendChild(tagFilter.el);
  bar.appendChild(sourceSlot);
  const body = el("div", "ssd-panel-body");
  root.append(status, bar, body);
  clear(pane);
  pane.appendChild(root);

  function renderStatus(): void {
    clear(status);
    if (loading) {
      status.appendChild(
        statusItem(
          progress !== null && progress.total > 0
            ? tc(
                "扫描中 " + progress.done + "/" + progress.total + " 源",
                "Scanning " + progress.done + "/" + progress.total + " sources",
              )
            : tc("正在读取源配置…", "Reading source configuration…"),
        ),
      );
    }

    if (result !== null) {
      const linked = result.sources.filter(
        (source) => source.ids.length > 0 && !source.unsupported,
      ).length;
      status.appendChild(
        statusItem(
          tc(
            "已扫 " + linked + " 个源 · " + result.items.length + " 条",
            linked + " source(s) · " + result.items.length + " scene(s)",
          ),
        ),
      );
      const stopped = stopText(result.stopped);
      if (stopped !== null) status.appendChild(statusItem(stopped, "warn"));
      for (const source of result.sources) {
        if (source.error !== null) {
          status.appendChild(statusItem(source.name + "：" + source.error, "error"));
        }
        if (source.missingTags.length > 0) {
          status.appendChild(
            statusItem(
              tc(
                source.name + "：缺少标签「" + source.missingTags.join("、") + "」· 已跳过",
                source.name + ": no tag " + source.missingTags.join(", ") + " · skipped",
              ),
              "warn",
            ),
          );
        }
      }
    }

    if (error !== null) status.appendChild(statusItem(error, "error"));
  }

  /** 当前源过滤之后的场景（标签筛选之前，标签面板的计数取这一层） */
  function hostFiltered(): SceneItem[] {
    if (result === null) return [];
    return hostFilter === ""
      ? result.items
      : result.items.filter((item) => item.host === hostFilter);
  }

  function tagFiltering(): boolean {
    return tagFilter !== null && isTagActive(rules);
  }

  /** 规则变了：带标签问过源站的那一轮作废，防抖后带新规则重查（排除仍旧本地筛） */
  function scheduleTagReload(): void {
    if (!askTagsOn) return;
    const sig = includeSig();
    if (sig === loadedSig) return;
    window.clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(() => {
      reloadTimer = 0;
      if (destroyed || includeSig() === loadedSig) return;
      void load(true);
    }, 600);
  }

  function renderToolbar(): void {
    clear(sourceSlot);
    const current = result;
    const linkedSources =
      current === null
        ? []
        : current.sources.filter((source) => source.ids.length > 0 && !source.unsupported);
    if (current !== null && linkedSources.length > 1) {
      sourceSlot.appendChild(sourceFilterControl(linkedSources));
    }
    if (tagFilter !== null) {
      tagFilter.update({
        rules,
        options: collectTags(
          hostFiltered().map((item) => item.tags),
          rules,
        ),
      });
    }
    bar.hidden = sourceSlot.childElementCount === 0 && tagFilter === null;
  }

  function sourceStates(sources: readonly PanelSourceState[]): HTMLElement {
    const row = el("div", "ssd-panel-sources");
    for (const source of sources) {
      const linked = source.ids.length > 0;
      const chip = el("span", "ssd-panel-source");
      chip.classList.toggle("is-off", !linked || source.unsupported);
      chip.classList.toggle("is-error", source.error !== null);
      const state = source.unsupported
        ? tc("不支持按工作室查询", "studio queries unsupported")
        : source.missingTags.length > 0
          ? tc("缺少标签 · 已跳过", "tag missing · skipped")
          : (source.error ?? (linked ? tc("已关联", "linked") : tc("未关联", "not linked")));
      chip.textContent = source.name + "：" + state;
      if (source.error !== null) chip.title = source.error;
      else if (source.missingTags.length > 0) {
        chip.title = tc(
          "源上缺少标签「" + source.missingTags.join("、") + "」",
          "Source has no tag " + source.missingTags.join(", "),
        );
      }
      row.appendChild(chip);
    }
    return row;
  }

  function unlinkedBlock(): HTMLElement {
    const box = el("div", "ssd-panel-unlinked");
    const text = el("p", "");
    if (kind === "performer") {
      text.textContent = tc(
        "这位演员还没有 stash-box 编号，无法在源站上找片。",
        "This performer has no stash-box id yet, so the sources can't be searched.",
      );
    } else {
      text.textContent = tc(
        "这个工作室还没有 stash-box 编号。先在 Stash 里给它建好链接，这里就能扫到片。",
        "This studio has no stash-box id yet. Link it in Stash and its scenes will show here.",
      );
    }
    box.appendChild(text);
    if (kind === "performer") {
      const button = el("button", "ssd-panel-link");
      button.type = "button";
      button.textContent = tc("在源上查找", "Find on sources");
      button.addEventListener("click", () => {
        if (result !== null) openCandidates(result);
      });
      box.appendChild(button);
    }
    return box;
  }

  function sourceFilterControl(sources: readonly PanelSourceState[]): HTMLElement {
    const label = el("label", "ssd-panel-filter");
    const text = el("span", "ssd-panel-filter-label");
    text.textContent = tc("源", "Source");
    const select = document.createElement("select");
    select.className = "ssd-panel-select";
    const all = document.createElement("option");
    all.value = "";
    all.textContent = tc("全部源", "All sources");
    select.appendChild(all);
    for (const source of sources) {
      const option = document.createElement("option");
      option.value = source.host;
      option.textContent = source.name + " (" + source.items.length + ")";
      select.appendChild(option);
    }
    select.value = hostFilter;
    select.addEventListener("change", () => {
      hostFilter = select.value;
      renderBody();
    });
    label.append(text, select);
    return label;
  }

  function renderBody(): void {
    clear(body);
    renderToolbar();

    if (loading) {
      body.appendChild(loadingBox(tc("正在扫描源站…", "Scanning the sources…")));
      return;
    }
    if (result === null) {
      body.appendChild(errorBox(error ?? tc("取数失败", "Failed to load"), () => void load()));
      return;
    }

    const current = result;
    const windowLabel = panelWindowLabel(current.window);
    const info = el("div", "ssd-panel-window");
    info.textContent = tc(windowLabel.zh, windowLabel.en);
    body.appendChild(info);

    const linkedSources = current.sources.filter(
      (source) => source.ids.length > 0 && !source.unsupported,
    );
    const anyUnsupported = current.sources.some((source) => source.unsupported);
    const needsSourceState =
      current.sources.length === 0 ||
      current.sources.some(
        (source) => source.ids.length === 0 || source.error !== null || source.unsupported,
      );
    if (needsSourceState) body.appendChild(sourceStates(current.sources));

    if (current.sources.length === 0) {
      body.appendChild(
        stateBox(
          tc(
            "还没有配置 stash-box 源。先在 Stash 设置里添加一个源。",
            "No stash-box source configured yet. Add one in Stash settings.",
          ),
        ),
      );
      return;
    }

    if (current.unlinked) {
      body.appendChild(unlinkedBlock());
      return;
    }

    if (linkedSources.length === 0) {
      body.appendChild(
        stateBox(
          anyUnsupported
            ? tc(
                "已关联的源暂不支持这类查询",
                "The linked sources don't support this kind of query yet",
              )
            : tc("已关联的源上都没有这个工作室", "None of the linked sources has this studio"),
        ),
      );
      return;
    }

    const wanted = hostFiltered();
    const tagOn = tagFiltering();
    const shown = tagOn ? wanted.filter((item) => tagMatches(item.tags, rules)) : wanted;

    const published = shown.filter((item) => !isPreview(item, current.today));
    const previews = shown.filter((item) => isPreview(item, current.today));

    if (published.length === 0 && previews.length === 0) {
      if (tagOn && wanted.length > 0) {
        body.appendChild(
          stateBox(tc("没有符合标签筛选的新作品", "No new scenes match the tag filter")),
        );
        return;
      }
      const failed = linkedSources.every((source) => source.error !== null);
      body.appendChild(
        failed
          ? errorBox(
              tc("源站都没有取到数据", "None of the sources returned data"),
              () => void load(),
            )
          : stateBox(
              tc(
                "已关联的源上没有未拥有的场景",
                "No scenes left to discover on the linked sources",
              ),
            ),
      );
      return;
    }

    const nameOf =
      linkedSources.length > 1
        ? (host: string): string =>
            current.sources.find((source) => source.host === host)?.name ?? host
        : undefined;
    const gridOptions = nameOf === undefined ? {} : { sourceNameOf: nameOf };

    if (published.length > 0) {
      body.appendChild(panelCardGrid(published, current.today, gridOptions));
    }
    if (previews.length > 0) {
      body.appendChild(sectionHead(tc("预告", "Previews"), previews.length));
      body.appendChild(panelCardGrid(previews, current.today, gridOptions));
    }
  }

  async function load(keepHost = false): Promise<void> {
    const current = ++seq;
    loading = true;
    error = null;
    result = null;
    progress = null;
    if (!keepHost) hostFilter = "";
    renderStatus();
    renderBody();

    try {
      const next = await loadPanel(
        kind,
        id,
        {
          onProgress: (done, total) => {
            if (current !== seq) return;
            progress = { done, total };
            renderStatus();
          },
        },
        tagFilter === null ? null : { rules, askTags: askTagsOn },
      );
      if (current !== seq || destroyed) return;
      result = next;
      loading = false;
      loadedSig = includeSig();
    } catch (cause) {
      if (current !== seq || destroyed) return;
      loading = false;
      error = cause instanceof AppError ? cause.message : describeError(cause);
    }
    renderStatus();
    renderBody();
  }

  function candidateRow(
    candidate: PerformerCandidate,
    onPick: (candidate: PerformerCandidate) => void,
  ): HTMLElement {
    const row = el("div", "ssd-candidate");
    const main = el("div", "ssd-candidate-main");
    const name = el("strong", "ssd-candidate-name");
    name.textContent = candidate.performer.name;
    const meta = el("span", "ssd-candidate-meta");
    meta.textContent = [
      candidate.box.name || candidate.box.host || candidate.box.endpoint,
      candidate.box.endpoint,
      candidate.performer.id,
    ]
      .filter((text) => text !== "")
      .join(" · ");
    main.append(name, meta);
    row.appendChild(main);

    const pick = el("button", "ssd-panel-link");
    pick.type = "button";
    pick.textContent = candidate.already ? tc("已关联", "Linked") : tc("选择", "Choose");
    pick.disabled = candidate.already;
    pick.addEventListener("click", () => {
      if (result === null) return;
      onPick(candidate);
    });
    row.appendChild(pick);
    return row;
  }

  function openCandidates(current: PanelResult): void {
    const dialogBody = el("div", "ssd-panel-dialog");
    dialogBody.append(
      modalTitle(tc("在源站上查找「" + current.name + "」", 'Find "' + current.name + '"')),
      loadingBox(tc("正在源站按名字查找…", "Looking up the name on the sources…")),
    );
    const dialog = openDialog({
      label: tc("在源上查找演员", "Find performer on sources"),
      body: dialogBody,
      className: "ssd-panel-candidate-dialog",
    });

    findPerformerCandidates(current.name, current.links)
      .then((search: CandidateSearch) => {
        if (!dialog.element.isConnected) return;
        clear(dialogBody);
        dialogBody.appendChild(modalTitle(tc("选择要关联的源", "Pick the source to link")));
        if (search.candidates.length === 0) {
          dialogBody.appendChild(
            stateBox(tc("没有在源站上找到同名演员", "No performer with this name was found")),
          );
        } else {
          const list = el("div", "ssd-candidate-list");
          for (const candidate of search.candidates) {
            list.appendChild(
              candidateRow(candidate, (picked) => {
                dialog.close();
                openConfirm(current, picked);
              }),
            );
          }
          dialogBody.appendChild(list);
        }
        if (search.errors.length > 0) {
          const errors = el("div", "ssd-panel-candidate-errors");
          for (const item of search.errors) {
            errors.appendChild(statusItem(item.name + "：" + item.message, "error"));
          }
          dialogBody.appendChild(errors);
        }
      })
      .catch((cause: unknown) => {
        if (!dialog.element.isConnected) return;
        clear(dialogBody);
        dialogBody.append(
          modalTitle(tc("查找失败", "Lookup failed")),
          statusItem(cause instanceof AppError ? cause.message : describeError(cause), "error"),
        );
      });
  }

  function openConfirm(current: PanelResult, candidate: PerformerCandidate): void {
    const sourceName = candidate.box.name || candidate.box.host || candidate.box.endpoint;
    const dialogBody = el("div", "ssd-panel-dialog");
    dialogBody.appendChild(modalTitle(tc("确认写入编号", "Confirm the stash-box link")));

    const text = el("p", "ssd-panel-confirm-text");
    text.textContent = tc(
      "将把「" + candidate.performer.name + "」写入为以下源上的演员编号，之后重新扫描：",
      'This will link "' + candidate.performer.name + '" to the performer id below, then rescan:',
    );
    const detail = el("div", "ssd-panel-confirm-id");
    detail.textContent = sourceName + " · " + candidate.box.endpoint;
    const id = el("div", "ssd-panel-confirm-id");
    id.textContent = candidate.performer.id;
    const note = el("p", "ssd-panel-confirm-text");
    note.textContent = tc(
      "其它源已有的关联会保留；取消则不改库。",
      "Links on other sources are kept. Cancel leaves the library untouched.",
    );
    dialogBody.append(text, detail, id, note);

    const acts = el("div", "ssd-panel-acts");
    const cancel = el("button", "ssd-panel-link");
    cancel.type = "button";
    cancel.textContent = tc("取消", "Cancel");
    const confirm = el("button", "ssd-panel-link is-primary");
    confirm.type = "button";
    confirm.textContent = tc("写入", "Write");
    acts.append(cancel, confirm);
    dialogBody.appendChild(acts);

    const dialog = openDialog({
      label: tc("确认关联", "Confirm link"),
      body: dialogBody,
      className: "ssd-panel-confirm-dialog",
    });
    cancel.addEventListener("click", () => dialog.close());

    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      cancel.disabled = true;
      confirm.textContent = tc("写入中…", "Writing…");
      void linkPerformerToSource(current.id, current.links, candidate)
        .then((links) => {
          current.links = links;
          dialog.close();
          showToast({ text: tc("已写入编号，正在重新扫描", "Link saved — rescanning") });
          void load();
        })
        .catch((cause: unknown) => {
          confirm.disabled = false;
          cancel.disabled = false;
          confirm.textContent = tc("写入", "Write");
          showToast({
            text:
              tc("写入失败：", "Write failed: ") +
              (cause instanceof AppError ? cause.message : describeError(cause)),
            duration: 7000,
          });
        });
    });
  }

  const relabel = (): void => {
    tagFilter?.relabel();
    renderStatus();
    renderBody();
  };
  window.addEventListener("ssd:locale-changed", relabel);

  renderToolbar();
  void load();

  return () => {
    destroyed = true;
    seq += 1;
    window.clearTimeout(reloadTimer);
    window.removeEventListener("ssd:locale-changed", relabel);
    tagFilter?.destroy();
    clear(pane);
  };
}

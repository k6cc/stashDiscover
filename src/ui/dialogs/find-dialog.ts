/**
 * 找资源：场景详情弹窗里的搜索区（原版第 4 个 section，点「找资源」才挂载）。
 *
 * 所有请求走后端；这里只做输入、排序折叠与状态展示。搜索词自动判定（番号 /
 * 片商+演员 / 日期+演员 / 标题），并给出备选词按钮。版式照原版 `.ssd-search-*`：
 * 搜索栏 32 高、来源标签贴在输入框右侧、结果是一整块反色面板（行间只留分隔线）。
 */

import { fetchBackfillSettings } from "../../api/backfill";
import {
  pushDownload,
  type SearchArgs,
  type SearchResult,
  searchResources,
  type WhisparrProfile,
  whisparrProfiles,
  whisparrPush,
  whisparrStatus,
} from "../../api/push";
import { readSettings } from "../../api/settings";
import { tc } from "../../core/i18n";
import { rankSearchResults } from "../../domain/match";
import { type QueryTerm, searchQueryAlts, searchQueryFor } from "../../domain/query-terms";
import type { SceneItem } from "../../domain/scene";
import { el } from "../dom";
import { readWhisparrProfile, writeWhisparrProfile } from "../settings/push-profile";
import { showToast } from "../toast";

const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/>' +
  '<path d="M16.5 16.5L21 21"/></svg>';

function kindLabel(kind: QueryTerm["kind"]): string {
  if (kind === "code") return tc("按番号", "by code");
  if (kind === "studio") return tc("片商+演员", "studio + performer");
  if (kind === "date") return tc("日期+演员", "date + performer");
  return tc("按标题", "by title");
}

export interface FindSectionOptions {
  scene: SceneItem;
  endpoint: string;
  /** 搜索进行中状态：原版会同时置灰「找资源」和「搜索」两个按钮 */
  onBusy?: (busy: boolean) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 挂载到场景弹窗的搜索 section；重复点击只聚焦输入框 */
export function mountFindSection(host: HTMLElement, options: FindSectionOptions): void {
  if (host.dataset.ssdFindMounted === "1") {
    host.querySelector<HTMLInputElement>(".ssd-search-input")?.focus({ preventScroll: true });
    return;
  }
  host.dataset.ssdFindMounted = "1";
  const { scene, endpoint } = options;

  const bar = el("div", "ssd-search-bar");
  const wrap = el("div", "ssd-search-inputwrap");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "ssd-search-input";
  input.placeholder = tc("番号 / 日期+演员 / 标题", "code / date+performer / title");
  const chip = el("span", "ssd-search-src");
  wrap.append(input, chip);
  const searchBtn = el("button", "ssd-dp-btn primary");
  searchBtn.type = "button";
  searchBtn.innerHTML = `<span class="ssd-dp-bico">${SEARCH_ICON}</span><span class="ssd-dp-btxt"></span>`;
  const searchText = searchBtn.querySelector(".ssd-dp-btxt");
  if (searchText) searchText.textContent = tc("搜索", "Search");
  bar.append(wrap, searchBtn);

  const altsRow = el("div", "ssd-search-alts");
  const whisperBox = el("div", "ssd-find-whisparr");
  whisperBox.hidden = true;
  const status = el("div", "ssd-search-status");
  status.hidden = true;
  const resultsBox = el("div", "ssd-search-results");
  host.append(bar, altsRow, whisperBox, status, resultsBox);

  const primary = searchQueryFor(scene);
  const alts = searchQueryAlts(scene);
  let currentQuery = primary?.q ?? "";
  let busy = false;
  input.value = currentQuery;
  const sceneDate = scene.releaseDate || scene.productionDate;

  /** 滚动容器是 .ssd-modal-body（外层 fixed 的 scrollIntoView 会滚整页） */
  function revealNode(node: HTMLElement): void {
    const body = host.closest<HTMLElement>(".ssd-modal-body");
    if (body === null || !node.isConnected) return;
    const nb = node.getBoundingClientRect();
    const bb = body.getBoundingClientRect();
    if (nb.top >= bb.top && nb.bottom <= bb.bottom) return;
    let top = body.scrollTop;
    if (nb.bottom > bb.bottom) top += nb.bottom - bb.bottom + 12;
    else if (nb.top < bb.top) top -= bb.top - nb.top + 12;
    body.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  /** 结果出来后把结果区抬头对齐到弹窗滚动区顶部 */
  function scrollResultsToTop(): void {
    const body = host.closest<HTMLElement>(".ssd-modal-body");
    if (body === null || !host.isConnected) return;
    const anchor = resultsBox.firstElementChild as HTMLElement | null;
    if (anchor === null) return;
    const top =
      body.scrollTop + anchor.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
    body.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  function setBusy(next: boolean): void {
    busy = next;
    searchBtn.disabled = next;
    if (searchText !== null) {
      searchText.textContent = next ? tc("搜索中", "Searching") : tc("搜索", "Search");
    }
    options.onBusy?.(next);
  }

  function setChip(query: string, kind: QueryTerm["kind"] | null): void {
    chip.textContent = kind === null ? "" : kindLabel(kind);
    chip.title = query;
  }

  /** 搜索词属于哪一档：主词（不在备选里）也要能标出来 */
  function kindFor(query: string): QueryTerm["kind"] | null {
    if (primary !== null && query === primary.q) return primary.kind;
    return alts.find((alt) => alt.q === query)?.kind ?? null;
  }

  function setStatus(text: string, style: "muted" | "fail" | "loading" = "muted"): void {
    status.hidden = text === "";
    status.className =
      "ssd-search-" + (style === "fail" ? "error" : style === "loading" ? "loading" : "truncated");
    status.textContent = text;
  }

  function cacheBuster(): Promise<Pick<SearchArgs, "indexerUrl" | "indexerApiKey" | "netTimeout">> {
    return readSettings().then((settings) => ({
      indexerUrl: settings.indexerUrl,
      indexerApiKey: settings.indexerApiKey,
      netTimeout: settings.netTimeout,
    }));
  }

  async function copyMagnet(magnet: string, button: HTMLButtonElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(magnet);
      button.textContent = tc("已复制 ✓", "Copied ✓");
      button.classList.add("ok");
      window.setTimeout(() => {
        button.textContent = tc("复制磁力", "Copy magnet");
        button.classList.remove("ok");
      }, 1600);
    } catch {
      showToast({ text: tc("复制失败：剪贴板不可用", "Copy failed: clipboard unavailable") });
    }
  }

  async function pushResult(
    result: SearchResult,
    button: HTMLButtonElement,
    rowStatus: HTMLElement,
  ): Promise<void> {
    const [settings, backfill] = await Promise.all([
      readSettings(),
      fetchBackfillSettings().catch(() => null),
    ]);
    const category = String(backfill?.pushCategory ?? "").trim();
    if (settings.downloaderUrl.trim() === "") {
      rowStatus.textContent = tc("下载器未配置", "Downloader not configured");
      return;
    }
    button.disabled = true;
    button.textContent = tc("推送中…", "Pushing…");
    rowStatus.textContent = "";
    try {
      const outcome = await pushDownload({
        downloaderType: settings.downloaderType,
        downloaderUrl: settings.downloaderUrl,
        downloaderUsername: settings.downloaderUsername,
        downloaderPassword: settings.downloaderPassword,
        downloaderCategory: category,
        magnet: result.magnet,
        link: result.link,
      });
      button.textContent = outcome.duplicate
        ? tc("已在下载器", "Already queued")
        : tc("已推送 ✓", "Pushed ✓");
      rowStatus.textContent = outcome.duplicate
        ? tc("同一种子已在下载器中", "The same torrent is already in the downloader")
        : "";
    } catch (error) {
      button.textContent = tc("推送下载", "Push to DL");
      rowStatus.textContent = errorText(error);
      showToast({ text: tc("推送失败：", "Push failed: ") + errorText(error), duration: 7000 });
    } finally {
      button.disabled = false;
    }
  }

  function buildRow(result: SearchResult): HTMLElement {
    const row = el("div", "ssd-search-item");
    const info = el("div", "ssd-search-item-info");
    const title = el("div", "ssd-search-item-title");
    title.textContent = result.title || tc("无标题", "Untitled");
    title.title = result.title || "";
    const meta = el("div", "ssd-search-item-meta");
    const indexer = result.indexer || "";
    if (indexer !== "") {
      const chipNode = el("span", "ssd-search-item-indexer");
      chipNode.textContent = indexer;
      chipNode.title = indexer;
      meta.appendChild(chipNode);
    }
    const parts = [
      result.size_human,
      result.seeders >= 0 ? tc("种子", "S") + ": " + result.seeders : "",
      result.pub_date,
    ].filter((text) => text !== "");
    meta.appendChild(document.createTextNode(parts.join(" · ")));
    info.append(title, meta);
    row.appendChild(info);

    const actions = el("div", "ssd-search-item-actions");
    const rowStatus = el("span", "ssd-search-status");
    rowStatus.hidden = true;
    actions.appendChild(rowStatus);
    if (result.magnet !== "") {
      const copy = el("button", "ssd-dp-btn ghost sm");
      copy.type = "button";
      copy.textContent = tc("复制磁力", "Copy magnet");
      copy.addEventListener("click", () => void copyMagnet(result.magnet, copy));
      actions.appendChild(copy);
    }
    if (result.magnet !== "" || result.link !== "") {
      const push = el("button", "ssd-dp-btn tonal sm");
      push.type = "button";
      push.textContent = tc("推送下载", "Push to DL");
      push.addEventListener("click", () => {
        rowStatus.hidden = false;
        void pushResult(result, push, rowStatus);
      });
      actions.appendChild(push);
    }
    row.appendChild(actions);
    return row;
  }

  function renderResults(results: readonly SearchResult[], query: string): void {
    resultsBox.replaceChildren();
    const ranked = rankSearchResults(results, query, sceneDate);
    if (ranked.primary.length > 0) {
      const list = el("div", "ssd-search-list");
      for (const result of ranked.primary) list.appendChild(buildRow(result));
      resultsBox.appendChild(list);
    }
    if (ranked.low.length > 0) {
      const low = el("div", "ssd-search-lowmatch");
      const text = el("span");
      text.textContent = tc(
        "另有 " + ranked.low.length + " 条标题匹配度低的结果",
        "Plus " + ranked.low.length + " weak title matches",
      );
      const show = el("button", "ssd-dp-btn ghost sm");
      show.type = "button";
      show.textContent = tc("显示", "Show");
      show.addEventListener("click", () => {
        const list =
          resultsBox.querySelector<HTMLElement>(".ssd-search-list") ?? el("div", "ssd-search-list");
        for (const result of ranked.low) list.appendChild(buildRow(result));
        if (list.parentElement === null) resultsBox.insertBefore(list, low);
        low.remove();
      });
      low.append(text, show);
      resultsBox.appendChild(low);
    }
  }

  async function runSearch(query: string): Promise<void> {
    if (busy) return;
    currentQuery = query.trim() || query;
    input.value = currentQuery;
    setChip(currentQuery, kindFor(currentQuery));
    setBusy(true);
    setStatus(tc("搜索中…", "Searching…"), "loading");
    resultsBox.replaceChildren();
    revealNode(status);
    try {
      const args = await cacheBuster();
      const response = await searchResources({ query: currentQuery, ...args });
      if (response.count === 0) {
        setStatus(tc("未找到资源", "No resources found"));
        revealNode(status);
        return;
      }
      setStatus(
        response.truncated
          ? tc(
              "共 " +
                response.count +
                " 条，仅显示前 " +
                response.results.length +
                " 条，加关键词可缩小范围",
              response.count +
                " results — showing " +
                response.results.length +
                ", refine to narrow",
            )
          : "",
      );
      renderResults(response.results, currentQuery);
      scrollResultsToTop();
    } catch (error) {
      setStatus(tc("搜索失败: ", "Search failed: ") + errorText(error), "fail");
      revealNode(status);
    } finally {
      setBusy(false);
    }
  }

  function paintAlts(): void {
    altsRow.replaceChildren();
    const rest = alts.filter((alt) => alt.q !== currentQuery);
    if (rest.length === 0) {
      altsRow.hidden = true;
      return;
    }
    altsRow.hidden = false;
    altsRow.appendChild(document.createTextNode(tc("换个搜索词：", "Try another query: ")));
    for (const alt of rest) {
      const button = el("button", "ssd-dp-btn ghost sm");
      button.type = "button";
      button.textContent = kindLabel(alt.kind);
      button.title = alt.q;
      button.addEventListener("click", () => {
        void runSearch(alt.q);
        paintAlts();
      });
      altsRow.appendChild(button);
    }
  }

  async function paintWhisparr(): Promise<void> {
    const settings = await readSettings();
    if (settings.whisparrUrl.trim() === "" || settings.whisparrApiKey.trim() === "") {
      whisperBox.hidden = true;
      return;
    }
    whisperBox.hidden = false;
    whisperBox.replaceChildren();
    const isStashdb = /stashdb/i.test(endpoint);
    const label = el("div", "ssd-find-whisparr-title", "Whisparr");
    const state = el("span", "ssd-search-status");
    const send = el("button", "ssd-dp-btn ghost sm");
    send.type = "button";
    send.textContent = tc("发送", "Send");
    if (!isStashdb) {
      send.disabled = true;
      state.textContent = tc(
        "仅 stashdb.org 源可用（Whisparr 只认 TPDB 的 ID）",
        "stashdb.org only — Whisparr only understands TPDB ids",
      );
      whisperBox.append(label, state);
      return;
    }
    const profilesBox = await whisparrProfiles(settings.whisparrUrl, settings.whisparrApiKey);
    const select = document.createElement("select");
    select.className = "ssd-find-select";
    const auto = document.createElement("option");
    auto.value = "";
    auto.textContent = tc("自动（Any / 最小 id）", "Auto (Any / lowest id)");
    select.appendChild(auto);
    const profiles: WhisparrProfile[] = profilesBox.profiles ?? [];
    for (const profile of profiles) {
      const option = document.createElement("option");
      option.value = String(profile.id);
      option.textContent = profile.name || String(profile.id);
      select.appendChild(option);
    }
    select.value = readWhisparrProfile();
    select.addEventListener("change", () => writeWhisparrProfile(select.value));
    whisperBox.append(label, select, send, state);

    try {
      const info = await whisparrStatus(settings.whisparrUrl, settings.whisparrApiKey, scene.id);
      if (info.configured !== true) {
        whisperBox.hidden = true;
        return;
      }
      if (info.ok === false) {
        state.textContent = info.message ?? tc("状态未知", "Unknown status");
      } else if (info.exists === true) {
        state.textContent = info.has_file
          ? tc("已在 Whisparr（已有文件）", "Already in Whisparr (file present)")
          : tc("已在 Whisparr", "Already in Whisparr");
        send.disabled = true;
        send.textContent = tc("已在 Whisparr", "In Whisparr");
      }
    } catch (error) {
      state.textContent = errorText(error);
    }

    send.addEventListener("click", () => {
      if (send.disabled) return;
      send.disabled = true;
      state.textContent = tc("发送中…", "Sending…");
      whisparrPush({
        whisparrUrl: settings.whisparrUrl,
        whisparrApiKey: settings.whisparrApiKey,
        stashId: scene.id,
        title: scene.title || scene.code || scene.id,
        year: scene.releaseDate.slice(0, 4),
        profile: select.value,
      })
        .then((outcome) => {
          state.textContent = outcome.message;
          send.textContent = tc("已发送", "Sent");
          showToast({ text: outcome.message });
        })
        .catch((error) => {
          send.disabled = false;
          state.textContent = errorText(error);
          showToast({
            text: tc("Whisparr 发送失败：", "Whisparr failed: ") + errorText(error),
            duration: 7000,
          });
        });
    });
  }

  searchBtn.addEventListener("click", () => {
    void runSearch(input.value);
    paintAlts();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void runSearch(input.value);
    paintAlts();
  });

  setChip(currentQuery, kindFor(currentQuery));
  paintAlts();
  void paintWhisparr();
  if (primary !== null) {
    void runSearch(primary.q);
  } else {
    setStatus(tc("无法构建搜索词（无番号、日期或标题）", "Cannot build a search query"), "fail");
  }
  input.focus({ preventScroll: true });
}

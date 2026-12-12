/**
 * 找资源弹窗：Jackett 搜索结果、复制磁力、推送下载器、发送 Whisparr。
 *
 * 所有请求走后端；这里只做输入、排序折叠与状态展示。搜索词自动判定（番号 /
 * 片商+演员 / 日期+演员 / 标题），并给出备选词按钮。
 */
import { tc } from "../../core/i18n";
import { readSettings } from "../../api/settings";
import {
  pushDownload,
  searchResources,
  whisparrProfiles,
  whisparrPush,
  whisparrStatus,
  type SearchArgs,
  type SearchResult,
  type WhisparrProfile,
} from "../../api/push";
import { rankSearchResults } from "../../domain/match";
import { searchQueryAlts, searchQueryFor, type QueryTerm } from "../../domain/query-terms";
import type { SceneItem } from "../../domain/scene";
import { readWhisparrProfile, writeWhisparrProfile } from "../settings/push-profile";
import { showToast } from "../toast";
import { el } from "../dom";
import { openDialog, type DialogHandle } from "./base";

function kindLabel(kind: QueryTerm["kind"]): string {
  if (kind === "code") return tc("番号", "code");
  if (kind === "studio") return tc("片商+演员", "studio + performer");
  if (kind === "date") return tc("日期+演员", "date + performer");
  return tc("标题", "title");
}

export interface FindDialogOptions {
  scene: SceneItem;
  endpoint: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function openFindDialog(options: FindDialogOptions): DialogHandle {
  const { scene, endpoint } = options;
  const body = el("div", "ssd-find");

  const head = el("div", "ssd-find-head");
  const title = el("div", "ssd-find-title", tc("找资源", "Find sources"));
  const sub = el("div", "ssd-find-sub");
  sub.textContent = [scene.title || scene.code || scene.id, scene.code]
    .filter((text) => text !== "")
    .join(" · ");
  head.append(title, sub);
  body.appendChild(head);

  const bar = el("div", "ssd-find-bar");
  const input = document.createElement("input");
  input.type = "search";
  input.className = "ssd-find-input";
  input.placeholder = tc("搜索词", "Search query");
  const searchBtn = el("button", "ssd-find-search");
  searchBtn.type = "button";
  searchBtn.textContent = tc("搜索", "Search");
  bar.append(input, searchBtn);
  body.appendChild(bar);

  const altsRow = el("div", "ssd-find-alts");
  body.appendChild(altsRow);

  const whisperBox = el("div", "ssd-find-whisparr");
  whisperBox.hidden = true;
  body.appendChild(whisperBox);

  const status = el("div", "ssd-find-status");
  body.appendChild(status);
  const resultsBox = el("div", "ssd-find-results");
  body.appendChild(resultsBox);

  const primary = searchQueryFor(scene);
  const alts = searchQueryAlts(scene);
  let currentQuery = primary?.q ?? "";
  input.value = currentQuery;
  let sceneDate = scene.releaseDate || scene.productionDate;

  function setStatus(text: string, fail = false): void {
    status.textContent = text;
    status.classList.toggle("is-fail", fail);
  }

  function cacheBuster(): Promise<
    Pick<SearchArgs, "jackettUrl" | "jackettApiKey" | "jackettTimeout">
  > {
    return readSettings().then((settings) => ({
      jackettUrl: settings.jackettUrl,
      jackettApiKey: settings.jackettApiKey,
      jackettTimeout: settings.jackettTimeout,
    }));
  }

  async function copyMagnet(magnet: string, button: HTMLButtonElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(magnet);
      button.textContent = tc("已复制", "Copied");
      window.setTimeout(() => {
        button.textContent = tc("复制磁力", "Copy magnet");
      }, 1200);
    } catch {
      showToast({ text: tc("复制失败：剪贴板不可用", "Copy failed: clipboard unavailable") });
    }
  }

  async function pushResult(
    result: SearchResult,
    button: HTMLButtonElement,
    rowStatus: HTMLElement,
  ): Promise<void> {
    const settings = await readSettings();
    if (settings.downloaderUrl.trim() === "") {
      rowStatus.textContent = tc("下载器未配置", "Downloader not configured");
      return;
    }
    button.disabled = true;
    rowStatus.textContent = tc("推送中…", "Pushing…");
    try {
      const outcome = await pushDownload({
        downloaderType: settings.downloaderType,
        downloaderUrl: settings.downloaderUrl,
        downloaderUsername: settings.downloaderUsername,
        downloaderPassword: settings.downloaderPassword,
        downloaderCategory: settings.downloaderCategory,
        magnet: result.magnet,
        link: result.link,
      });
      rowStatus.textContent = outcome.duplicate
        ? tc("已在下载器中", "Already in downloader")
        : tc("已推送", "Pushed");
    } catch (error) {
      rowStatus.textContent = errorText(error);
      showToast({ text: tc("推送失败：", "Push failed: ") + errorText(error), duration: 7000 });
    } finally {
      button.disabled = false;
    }
  }

  function renderRow(result: SearchResult): HTMLElement {
    const row = el("div", "ssd-find-row");
    const main = el("div", "ssd-find-main");
    const name = el("div", "ssd-find-name");
    name.textContent = result.title || tc("无标题", "Untitled");
    const meta = el("div", "ssd-find-meta");
    meta.textContent = [
      result.indexer,
      result.seeders >= 0 ? tc("做种 " + result.seeders, "S " + result.seeders) : "",
      result.size_human,
      result.pub_date,
    ]
      .filter((text) => text !== "")
      .join(" · ");
    main.append(name, meta);
    row.appendChild(main);

    const actions = el("div", "ssd-find-actions");
    const rowStatus = el("span", "ssd-find-row-status");
    actions.appendChild(rowStatus);
    if (result.magnet !== "") {
      const copy = el("button", "ssd-find-act");
      copy.type = "button";
      copy.textContent = tc("复制磁力", "Copy magnet");
      copy.addEventListener("click", () => void copyMagnet(result.magnet, copy));
      actions.appendChild(copy);
    }
    if (result.magnet !== "" || result.link !== "") {
      const push = el("button", "ssd-find-act primary");
      push.type = "button";
      push.textContent = tc("推送", "Push");
      push.addEventListener("click", () => void pushResult(result, push, rowStatus));
      actions.appendChild(push);
    }
    row.appendChild(actions);
    return row;
  }

  function renderResults(results: readonly SearchResult[], query: string): void {
    resultsBox.replaceChildren();
    const ranked = rankSearchResults(results, query, sceneDate);
    for (const result of ranked.primary) resultsBox.appendChild(renderRow(result));
    if (ranked.low.length > 0) {
      const lowBar = el("div", "ssd-find-low");
      const text = el("span");
      text.textContent = tc(
        "另有 " + ranked.low.length + " 条标题匹配度低的结果",
        "Plus " + ranked.low.length + " weak title matches",
      );
      const show = el("button", "ssd-find-act");
      show.type = "button";
      show.textContent = tc("显示", "Show");
      show.addEventListener("click", () => {
        for (const result of ranked.low) resultsBox.appendChild(renderRow(result));
        lowBar.remove();
      });
      lowBar.append(text, show);
      resultsBox.appendChild(lowBar);
    }
  }

  async function runSearch(query: string): Promise<void> {
    currentQuery = query.trim() || query;
    input.value = currentQuery;
    setStatus(tc("搜索中…", "Searching…"));
    resultsBox.replaceChildren();
    try {
      const args = await cacheBuster();
      const response = await searchResources({ query: currentQuery, ...args });
      if (response.count === 0) {
        setStatus(tc("未找到资源", "No resources found"));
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
          : tc("搜索结果 " + response.count + " 条", response.count + " results"),
      );
      renderResults(response.results, currentQuery);
    } catch (error) {
      setStatus(tc("搜索失败：", "Search failed: ") + errorText(error), true);
    }
  }

  function paintAlts(): void {
    altsRow.replaceChildren();
    const rest = alts.filter((alt) => alt.q !== currentQuery);
    if (rest.length === 0) return;
    altsRow.appendChild(document.createTextNode(tc("换个搜索词：", "Try another query: ")));
    for (const alt of rest) {
      const button = el("button", "ssd-find-act");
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
    const state = el("span", "ssd-find-row-status");
    const send = el("button", "ssd-find-act primary");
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
      const status = await whisparrStatus(settings.whisparrUrl, settings.whisparrApiKey, scene.id);
      if (status.configured !== true) {
        whisperBox.hidden = true;
        return;
      }
      if (status.ok === false) {
        state.textContent = status.message ?? tc("状态未知", "Unknown status");
      } else if (status.exists === true) {
        state.textContent = status.has_file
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

  paintAlts();
  void paintWhisparr();
  if (primary !== null) {
    void runSearch(primary.q);
  } else {
    setStatus(tc("无法构建搜索词（无番号、日期或标题）", "Cannot build a search query"), true);
  }

  return openDialog({
    label: tc("找资源", "Find sources"),
    body,
    className: "ssd-find-dialog",
  });
}

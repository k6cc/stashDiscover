/**
 * 预取设置与状态弹窗（发现页设置「预告和剧照」分组里的按钮打开；仅持久缓存开启可点）。
 */
import {
  mediaCacheClear,
  mediaCacheStatus,
  mediaConfigGet,
  mediaConfigSet,
  mediaPrefetchGet,
  type MediaStats,
  type PrefetchItemState,
  type PrefetchSnapshot,
} from "../../api/media";
import { tc } from "../../core/i18n";
import {
  CACHE_TTL_DAY_PRESETS,
  formatBytes,
  normalizeMediaConfig,
  type MediaConfig,
} from "../../domain/media";
import { el } from "../dom";
import { ICONS } from "../icons";
import {
  ensureMediaPrefetchWorker,
  pauseMediaPrefetch,
  resumeMediaPrefetch,
  rewriteMediaPrefetch,
  subscribeMediaStatus,
} from "../media-prefetch";
import { settingBox, settingRow, switchToggle } from "../settings/common";
import { showToast } from "../toast";
import { openDialog } from "./base";

function numberInput(
  value: number,
  min: number,
  max: number,
  onChange: (value: number) => void,
): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.className = "ssd-set-num";
  input.min = String(min);
  input.max = String(max);
  input.value = String(value);
  input.addEventListener("change", () => {
    const parsed = Number(input.value);
    const safe = Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.trunc(parsed))) : value;
    input.value = String(safe);
    onChange(safe);
  });
  return input;
}

function timeLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const date = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function prefetchStatusLabel(status: string): string {
  if (status === "ok") return tc("成功", "ok");
  if (status === "none") return tc("无数据", "none");
  if (status === "error") return tc("失败", "error");
  if (status === "skip") return tc("跳过", "skip");
  return tc("待处理", "pending");
}

function pct(part: number, whole: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0 || part <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / whole) * 100)));
}

/** 具体条目顺序：正在处理 → 最新标记 → 其余条目 */
function orderPrefetchItems(snapshot: PrefetchSnapshot, currentKey: string): PrefetchItemState[] {
  const byKey = new Map(snapshot.items.map((item) => [item.key, item]));
  const ordered: PrefetchItemState[] = [];
  const used = new Set<string>();
  const push = (item: PrefetchItemState | undefined): void => {
    if (item === undefined || used.has(item.key)) return;
    used.add(item.key);
    ordered.push(item);
  };
  push(
    currentKey !== "" ? byKey.get(currentKey) : snapshot.items.find((item) => item.status === ""),
  );
  const marked = snapshot.markedOrder ?? [];
  for (let index = marked.length - 1; index >= 0; index -= 1) {
    push(byKey.get(marked[index] ?? ""));
  }
  for (const item of snapshot.items) push(item);
  return ordered;
}

function prefetchStateSig(snapshot: PrefetchSnapshot, currentKey: string): string {
  return [
    String(snapshot.createdAt),
    snapshot.signature,
    currentKey,
    snapshot.items.map((item) => `${item.key}:${item.status}`).join(","),
    (snapshot.markedOrder ?? []).join(","),
  ].join("|");
}

export function openPrefetchDialog(options: { onChanged?: () => void } = {}): void {
  const body = el("div", "ssd-prefetch-dialog");
  const title = el("h3", "ssd-dp-title");
  title.textContent = tc("预取设置与状态", "Prefetch settings & status");
  body.appendChild(title);

  const form = settingBox("ssd-prefetch-form");
  body.appendChild(form);

  const statusBox = el("div", "ssd-media-status");
  body.appendChild(statusBox);

  const actions = el("div", "ssd-prefetch-actions");
  body.appendChild(actions);

  let config: MediaConfig = normalizeMediaConfig(null);
  let stats: MediaStats | null = null;
  let snapshot: PrefetchSnapshot | null = null;
  let statusFailed = false;
  let closed = false;
  let rewriting = false;
  let pauseBusy = false;
  let rewriteNote = "";
  let rewriteNoteError = false;
  let rewriteNoteEl: HTMLElement | null = null;
  let rewriteNoteTimer = 0;
  let itemsStateSig = "";
  let refreshTimer = 0;
  let ttlWrap: HTMLElement | null = null;
  let ttlButton: HTMLButtonElement | null = null;
  let ttlMenu: HTMLElement | null = null;
  let capacityHint: HTMLElement | null = null;
  let pauseButton: HTMLButtonElement | null = null;
  let reloadButton: HTMLButtonElement | null = null;

  function closeTtlMenu(): void {
    if (ttlMenu === null || ttlButton === null) return;
    ttlMenu.hidden = true;
    ttlButton.setAttribute("aria-expanded", "false");
  }

  function paintTtl(): void {
    if (ttlButton !== null) {
      ttlButton.textContent = `${config.cacheTtlDays} ${tc("天", "days")}`;
      ttlButton.setAttribute(
        "aria-label",
        `${tc("缓存时效", "Cache retention")}：${config.cacheTtlDays} ${tc("天", "days")}`,
      );
    }
    if (ttlMenu !== null) {
      for (const option of ttlMenu.querySelectorAll<HTMLButtonElement>(".ssd-ttl-opt")) {
        const days = Number(option.dataset.days);
        const active = days === config.cacheTtlDays;
        option.classList.toggle("is-on", active);
        option.setAttribute("aria-checked", active ? "true" : "false");
      }
    }
    if (capacityHint !== null) {
      capacityHint.textContent = tc(
        `短时缓存 24 小时过期，持久缓存 ${config.cacheTtlDays} 天过期；超限按最久未访问淘汰。`,
        `Short cache expires in 24h, persistent in ${config.cacheTtlDays}d; over-limit evicts least recently used.`,
      );
    }
  }

  async function saveConfig(patch: Partial<MediaConfig>): Promise<void> {
    const previous = config;
    try {
      const result = await mediaConfigSet(patch);
      config = normalizeMediaConfig(result.config);
      paintTtl();
      options.onChanged?.();
      await refreshStatus();
    } catch {
      // 保存失败回滚表单，不留下“看起来已开启”的假状态
      config = previous;
      buildForm();
      buildCapacity();
      showToast({ text: tc("保存失败", "Save failed"), duration: 5000 });
    }
  }

  function buildForm(): void {
    form.replaceChildren();
    const enabledRow = settingRow(tc("开启预取", "Enable prefetch"), "ssd-set-inline");
    enabledRow.control.appendChild(
      switchToggle(
        config.prefetchEnabled,
        (on) => {
          config = { ...config, prefetchEnabled: on };
          void saveConfig({ prefetchEnabled: on });
        },
        tc("开启预取", "Enable prefetch"),
      ),
    );
    form.appendChild(enabledRow.row);
    form.appendChild(
      el(
        "div",
        "ssd-set-hint",
        tc(
          "仅持久缓存开启时可预取；一次刷新动作生成/续跑名单，跑完即停，不常驻。",
          "Only available with persistent cache. One snapshot per refresh action; stops when done.",
        ),
      ),
    );

    const downloadRow = settingRow(
      tc("预取时下载文件", "Download files during prefetch"),
      "ssd-set-inline",
    );
    downloadRow.control.appendChild(
      switchToggle(
        config.prefetchDownload,
        (on) => {
          config = { ...config, prefetchDownload: on };
          void saveConfig({ prefetchDownload: on });
        },
        tc("预取时下载文件", "Download files during prefetch"),
      ),
    );
    form.appendChild(downloadRow.row);
    form.appendChild(
      el(
        "div",
        "ssd-set-hint",
        tc(
          "关闭：预取只探测地址，不下载文件；开启：逐条下载预告片与剧照。",
          "Off: prefetch only probes URLs. On: downloads trailers and shots one by one.",
        ),
      ),
    );

    const sourceTitle = el("div", "ssd-set-sub");
    sourceTitle.textContent = tc("预取来源", "Sources");
    form.appendChild(sourceTitle);

    const addSourceRow = (
      label: string,
      on: boolean,
      limit: number,
      onToggle: (value: boolean) => void,
      onLimit: (value: number) => void,
    ): void => {
      const row = settingRow(label, "ssd-prefetch-source-row");
      row.row.insertBefore(switchToggle(on, onToggle, label), row.name);
      row.control.appendChild(numberInput(limit, 1, 200, onLimit));
      form.appendChild(row.row);
    };

    addSourceRow(
      tc("最新发布", "Latest"),
      config.prefetchSourceLatest,
      config.prefetchLimitLatest,
      (on) => {
        config = { ...config, prefetchSourceLatest: on };
        void saveConfig({ prefetchSourceLatest: on });
      },
      (value) => {
        config = { ...config, prefetchLimitLatest: value };
        void saveConfig({ prefetchLimitLatest: value });
      },
    );
    addSourceRow(
      tc("热门", "Trending"),
      config.prefetchSourceTrending,
      config.prefetchLimitTrending,
      (on) => {
        config = { ...config, prefetchSourceTrending: on };
        void saveConfig({ prefetchSourceTrending: on });
      },
      (value) => {
        config = { ...config, prefetchLimitTrending: value };
        void saveConfig({ prefetchLimitTrending: value });
      },
    );
    addSourceRow(
      tc("即将发布", "Upcoming"),
      config.prefetchSourcePreview,
      config.prefetchLimitPreview,
      (on) => {
        config = { ...config, prefetchSourcePreview: on };
        void saveConfig({ prefetchSourcePreview: on });
      },
      (value) => {
        config = { ...config, prefetchLimitPreview: value };
        void saveConfig({ prefetchLimitPreview: value });
      },
    );
    addSourceRow(
      tc("工作室", "Studios"),
      config.prefetchSourceStudios,
      config.prefetchLimitStudios,
      (on) => {
        config = { ...config, prefetchSourceStudios: on };
        void saveConfig({ prefetchSourceStudios: on });
      },
      (value) => {
        config = { ...config, prefetchLimitStudios: value };
        void saveConfig({ prefetchLimitStudios: value });
      },
    );
    addSourceRow(
      tc("关注名单", "Follow list"),
      config.prefetchSourceFollow,
      config.prefetchLimitFollow,
      (on) => {
        config = { ...config, prefetchSourceFollow: on };
        void saveConfig({ prefetchSourceFollow: on });
      },
      (value) => {
        config = { ...config, prefetchLimitFollow: value };
        void saveConfig({ prefetchLimitFollow: value });
      },
    );

    const scopeRow = settingRow(
      tc("关注预取范围", "Follow scope"),
      "ssd-prefetch-scope-row ssd-set-inline",
    );
    const scopeSelect = document.createElement("select");
    scopeSelect.className = "ssd-set-select";
    for (const [value, label] of [
      ["unread", tc("仅未读", "Unread only")],
      ["all", tc("全部", "All")],
    ] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      scopeSelect.appendChild(option);
    }
    scopeSelect.value = config.followScope;
    scopeSelect.addEventListener("change", () => {
      const scope = scopeSelect.value === "unread" ? "unread" : "all";
      config = { ...config, followScope: scope };
      void saveConfig({ followScope: scope });
    });
    scopeRow.control.appendChild(scopeSelect);
    form.appendChild(scopeRow.row);

    const studioScopeRow = settingRow(
      tc("工作室预取范围", "Studio scope"),
      "ssd-prefetch-scope-row ssd-set-inline",
    );
    const studioScopeSelect = document.createElement("select");
    studioScopeSelect.className = "ssd-set-select";
    for (const [value, label] of [
      ["unread", tc("仅未读", "Unread only")],
      ["all", tc("全部", "All")],
      ["list", tc("工作室列表", "Studio list")],
    ] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      studioScopeSelect.appendChild(option);
    }
    studioScopeSelect.value = config.studioScope;
    studioScopeSelect.addEventListener("change", () => {
      const value = studioScopeSelect.value;
      const scope = value === "all" || value === "list" ? value : "unread";
      config = { ...config, studioScope: scope };
      void saveConfig({ studioScope: scope });
    });
    studioScopeRow.control.appendChild(studioScopeSelect);
    form.appendChild(studioScopeRow.row);
    const intervalRow = settingRow(
      tc("探测间隔（秒）", "Probe interval (s)"),
      "ssd-set-inline",
    );
    intervalRow.control.appendChild(
      numberInput(config.prefetchIntervalSec, 1, 60, (value) => {
        config = { ...config, prefetchIntervalSec: value };
        void saveConfig({ prefetchIntervalSec: value });
      }),
    );
    form.appendChild(intervalRow.row);

    const ttlRow = settingRow(tc("缓存时效", "Cache retention"), "ssd-set-inline");
    ttlWrap = el("span", "ssd-ttl-wrap");
    ttlButton = document.createElement("button");
    ttlButton.type = "button";
    ttlButton.className = "ssd-set-btn ssd-ttl-btn";
    ttlButton.setAttribute("aria-haspopup", "menu");
    ttlButton.setAttribute("aria-expanded", "false");
    ttlMenu = el("div", "ssd-ttl-menu");
    ttlMenu.hidden = true;
    ttlMenu.setAttribute("role", "menu");
    const daysOptions = new Set<number>(CACHE_TTL_DAY_PRESETS);
    daysOptions.add(config.cacheTtlDays);
    const sortedDays = [...daysOptions].sort((a, b) => a - b);
    for (const days of sortedDays) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "ssd-ttl-opt";
      option.dataset.days = String(days);
      option.setAttribute("role", "menuitemradio");
      option.setAttribute("aria-checked", "false");
      option.textContent = `${days} ${tc("天", "days")}`;
      option.addEventListener("click", (event) => {
        event.stopPropagation();
        closeTtlMenu();
        config = { ...config, cacheTtlDays: days };
        paintTtl();
        void saveConfig({ cacheTtlDays: days });
      });
      ttlMenu.appendChild(option);
    }
    ttlButton.addEventListener("click", (event) => {
      event.stopPropagation();
      if (ttlMenu === null || ttlButton === null) return;
      const nextHidden = !ttlMenu.hidden;
      ttlMenu.hidden = nextHidden;
      ttlButton.setAttribute("aria-expanded", nextHidden ? "false" : "true");
    });
    ttlWrap.append(ttlButton, ttlMenu);
    ttlRow.control.appendChild(ttlWrap);
    form.appendChild(ttlRow.row);
    paintTtl();
  }

  function buildCapacity(): void {
    const capTitle = el("div", "ssd-set-sub");
    capTitle.textContent = tc("容量与清理", "Capacity & cleanup");
    form.appendChild(capTitle);

    const shortRow = settingRow(
      tc("短时缓存上限（MB）", "Short cache limit (MB)"),
      "ssd-set-inline",
    );
    shortRow.control.appendChild(
      numberInput(config.shortLimitMb, 64, 8192, (value) => {
        config = { ...config, shortLimitMb: value };
        void saveConfig({ shortLimitMb: value });
      }),
    );
    form.appendChild(shortRow.row);

    const persistRow = settingRow(
      tc("持久缓存上限（MB）", "Persistent limit (MB)"),
      "ssd-set-inline",
    );
    persistRow.control.appendChild(
      numberInput(config.persistentLimitMb, 64, 65536, (value) => {
        config = { ...config, persistentLimitMb: value };
        void saveConfig({ persistentLimitMb: value });
      }),
    );
    form.appendChild(persistRow.row);

    capacityHint = el("div", "ssd-set-hint");
    form.appendChild(capacityHint);
    paintTtl();
  }

  function buildOverviewCard(current: MediaStats): HTMLElement {
    const card = el("section", "ssd-media-card ssd-media-overview");
    const head = el("div", "ssd-media-card-head");
    const headTitle = el("span", "ssd-media-card-title");
    headTitle.textContent = tc("缓存占用", "Cache usage");
    const ttlDays = current.config.cacheTtlDays;
    const mode = el(
      "span",
      `ssd-media-mode ${current.mode === "persistent" ? "is-persistent" : "is-short"}`,
    );
    mode.textContent =
      current.mode === "persistent"
        ? tc(`持久缓存（${ttlDays} 天）`, `Persistent (${ttlDays}d)`)
        : tc("短时缓存（24 小时）", "Short (24h)");
    head.append(headTitle, mode);

    const main = el("div", "ssd-media-cap-row");
    const used = el("span", "ssd-media-cap-main");
    used.textContent = `${formatBytes(current.totalBytes)} / ${formatBytes(current.limitBytes)}`;
    const percent = el("span", "ssd-media-cap-pct");
    percent.textContent = `${pct(current.totalBytes, current.limitBytes)}%`;
    main.append(used, percent);

    const bar = el("div", "ssd-media-bar ssd-media-stack");
    const denom = Math.max(current.limitBytes, current.totalBytes, 1);
    const trailerWidth = pct(current.trailerBytes, denom);
    const shotWidth = pct(current.shotBytes, denom);
    if (trailerWidth > 0) {
      const seg = el("span", "ssd-media-seg is-trailer");
      seg.style.width = `${trailerWidth}%`;
      bar.appendChild(seg);
    }
    if (shotWidth > 0) {
      const seg = el("span", "ssd-media-seg is-shot");
      seg.style.width = `${shotWidth}%`;
      bar.appendChild(seg);
    }

    const legend = el("div", "ssd-media-legend");
    const trailerLegend = el("span", "ssd-media-legend-item");
    const trailerDot = el("i", "ssd-media-dot is-trailer");
    trailerLegend.append(
      trailerDot,
      `${tc("预告", "trailers")} ${current.trailerCount} · ${formatBytes(current.trailerBytes)}`,
    );
    const shotLegend = el("span", "ssd-media-legend-item");
    const shotDot = el("i", "ssd-media-dot is-shot");
    shotLegend.append(
      shotDot,
      `${tc("剧照", "shots")} ${current.shotCount} · ${formatBytes(current.shotBytes)}`,
    );
    const entryLegend = el("span", "ssd-media-legend-item is-muted");
    entryLegend.textContent = tc(`已探测 ${current.entryCount} 条`, `${current.entryCount} probed`);
    legend.append(trailerLegend, shotLegend, entryLegend);

    card.append(head, main, bar, legend);
    return card;
  }

  function buildMediaMini(
    kind: "trailer" | "shot",
    count: number,
    bytes: number,
    okEntries: number,
    totalBytes: number,
  ): HTMLElement {
    const mini = el("div", `ssd-media-mini is-${kind}`);
    const head = el("div", "ssd-media-mini-head");
    const label = el("span", "ssd-media-mini-label");
    const dot = el("i", `ssd-media-dot is-${kind}`);
    label.append(dot, kind === "trailer" ? tc("预告片", "Trailers") : tc("剧照", "Shots"));
    const value = el("span", "ssd-media-mini-count");
    value.textContent = String(count);
    head.append(label, value);

    const size = el("div", "ssd-media-mini-size");
    size.textContent = formatBytes(bytes);
    const meta = el("div", "ssd-media-mini-meta");
    meta.textContent = tc(`源站可用 ${okEntries} 条`, `${okEntries} available at source`);
    const bar = el("div", "ssd-media-mini-bar");
    const fill = el("span", `ssd-media-mini-fill is-${kind}`);
    fill.style.width = `${pct(bytes, Math.max(totalBytes, 1))}%`;
    bar.appendChild(fill);
    mini.append(head, size, meta, bar);
    return mini;
  }

  function buildPrefetchBlock(prefetch: MediaStats["prefetch"]): HTMLElement {
    const block = el("div", "ssd-prefetch-block");
    const head = el("div", "ssd-prefetch-head");
    const title = el("span", "ssd-prefetch-title");
    title.textContent = tc("预取状态", "Prefetch status");
    const tools = el("div", "ssd-prefetch-tools");

    const pauseBtn = document.createElement("button");
    pauseBtn.type = "button";
    pauseBtn.className = "ssd-icon-btn ssd-prefetch-icon-btn";
    pauseBtn.addEventListener("click", () => {
      if (pauseBusy) return;
      pauseBusy = true;
      paintActions();
      const paused = stats?.prefetch?.paused === true;
      void (paused ? resumeMediaPrefetch() : pauseMediaPrefetch())
        .catch(() => {
          // 暂停 / 继续失败时以下一次轮询状态为准
        })
        .finally(() => {
          pauseBusy = false;
          if (!closed) void refreshStatus();
        });
    });

    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "ssd-icon-btn ssd-prefetch-icon-btn";
    reloadBtn.innerHTML = ICONS.refresh;
    reloadBtn.title = tc("重写名单", "Rewrite list");
    reloadBtn.setAttribute("aria-label", tc("重写名单", "Rewrite list"));
    reloadBtn.addEventListener("click", () => {
      if (rewriting) return;
      rewriting = true;
      reloadBtn.disabled = true;
      void rewriteMediaPrefetch()
        .then((outcome) => {
          rewriting = false;
          if (closed) return;
          if (outcome.kind === "failed") {
            setRewriteNote(tc("重写名单失败", "Could not rewrite list"), true);
          } else if (outcome.kind === "unchanged") {
            setRewriteNote(tc("名单未变化，无需重写", "List unchanged — no rewrite needed"));
          } else if (outcome.kind === "rebuilt") {
            setRewriteNote(
              outcome.pending > 0
                ? tc(
                    `已重写名单：待处理 ${outcome.pending} 条`,
                    `List rewritten: ${outcome.pending} pending`,
                  )
                : tc("已重写名单：无新增", "List rewritten: no additions"),
            );
          } else if (outcome.kind === "off") {
            setRewriteNote(tc("预取未开启", "Prefetch is off"));
          }
          void refreshStatus();
        })
        .catch(() => {
          rewriting = false;
          if (closed) return;
          setRewriteNote(tc("重写名单失败", "Could not rewrite list"), true);
          void refreshStatus();
        });
    });

    if (rewriteNote !== "") {
      const note = el("span", "ssd-prefetch-note" + (rewriteNoteError ? " is-error" : ""));
      note.textContent = rewriteNote;
      note.title = rewriteNote;
      tools.appendChild(note);
      rewriteNoteEl = note;
    } else {
      rewriteNoteEl = null;
    }
    tools.append(pauseBtn, reloadBtn);
    head.append(title, tools);
    block.append(head, buildPrefetchCard(prefetch));
    pauseButton = pauseBtn;
    reloadButton = reloadBtn;
    return block;
  }

  function buildPrefetchCard(prefetch: MediaStats["prefetch"]): HTMLElement {
    const card = el("section", "ssd-media-card ssd-media-prefetch");

    if (prefetch === null) {
      const empty = el("div", "ssd-media-prefetch-empty");
      if (!stats?.config.persistent) {
        empty.textContent = tc("持久缓存未开启", "Persistent cache is off");
      } else if (!stats.config.prefetchEnabled) {
        empty.textContent = tc("预取未开启", "Prefetch is off");
      } else {
        empty.textContent = tc(
          "尚无预取名单；下一次缓存刷新动作会生成",
          "No snapshot yet — the next cache refresh will create one",
        );
      }
      card.append(empty);
      return card;
    }

    const donePct = pct(prefetch.done, prefetch.total);
    const progressHead = el("div", "ssd-prefetch-progress-head");
    const progressLabel = el("span", "ssd-prefetch-progress-label");
    progressLabel.textContent = `${tc("已处理", "Done")} ${prefetch.done} / ${prefetch.total}`;
    const progressPct = el("span", "ssd-prefetch-progress-pct");
    progressPct.textContent = `${donePct}%`;
    progressHead.append(progressLabel, progressPct);

    const progressBar = el("div", "ssd-media-bar ssd-prefetch-progress");
    const progressFill = el("span", "ssd-media-bar-fill");
    progressFill.style.width = `${donePct}%`;
    progressBar.appendChild(progressFill);

    const segBar = el("div", "ssd-prefetch-seg");
    const counts = prefetch.counts;
    for (const [status, count] of [
      ["ok", counts.ok],
      ["none", counts.none],
      ["error", counts.error],
      ["skip", counts.skip],
    ] as const) {
      const width = pct(count, prefetch.total);
      if (width <= 0) continue;
      const seg = el("span", `ssd-prefetch-seg-part is-${status}`);
      seg.style.width = `${width}%`;
      seg.title = `${prefetchStatusLabel(status)} ${count}`;
      segBar.appendChild(seg);
    }

    const legend = el("div", "ssd-prefetch-legend");
    for (const [status, count] of [
      ["ok", counts.ok],
      ["none", counts.none],
      ["error", counts.error],
      ["skip", counts.skip],
    ] as const) {
      const chip = el("span", `ssd-prefetch-chip is-${status}`);
      const dot = el("i", `ssd-media-dot is-${status}`);
      chip.append(dot, `${prefetchStatusLabel(status)} ${count}`);
      legend.appendChild(chip);
    }

    const meta = el("div", "ssd-media-meta");
    const created = el("span", "ssd-media-meta-item is-created");
    created.textContent = `${tc("生成", "Created")} ${timeLabel(prefetch.createdAt)}`;
    const expires = el("span", "ssd-media-meta-item is-expires");
    expires.textContent = `${tc("有效至", "Valid until")} ${timeLabel(prefetch.expiresAt)}`;
    const current = el(
      "span",
      "ssd-media-meta-item is-current" + (prefetch.current !== "" ? " is-running" : ""),
    );
    current.textContent =
      prefetch.current !== ""
        ? `${tc("正在处理", "Current")} ${prefetch.current}`
        : tc("本份名单已跑完", "List finished");
    meta.append(created, expires, current);

    card.append(progressHead, progressBar, segBar, legend, meta);

    if (snapshot !== null && snapshot.items.length > 0) {
      const itemWrap = el("div", "ssd-prefetch-items");
      for (const item of orderPrefetchItems(snapshot, prefetch.current)) {
        const status = item.status || "pending";
        const chip = el(
          "span",
          `ssd-prefetch-item is-${status}` +
            (prefetch.current !== "" && item.key === prefetch.current ? " is-current" : ""),
        );
        chip.title = `${item.title || item.scene_id}：${prefetchStatusLabel(status)}`;
        const name = el("span", "ssd-prefetch-item-name");
        name.textContent = item.title || item.scene_id;
        const state = el("span", "ssd-prefetch-item-state");
        state.textContent = prefetchStatusLabel(status);
        chip.append(name, state);
        itemWrap.appendChild(chip);
      }
      card.appendChild(itemWrap);
    }
    return card;
  }

  function paintStatus(): void {
    pauseButton = null;
    reloadButton = null;
    const oldItems = statusBox.querySelector<HTMLElement>(".ssd-prefetch-items");
    const oldScrollTop = oldItems?.scrollTop ?? 0;
    statusBox.replaceChildren();
    if (stats === null) {
      statusBox.appendChild(
        el(
          "div",
          "ssd-media-loading",
          statusFailed
            ? tc("读取状态失败，稍后自动重试", "Could not load status — retrying automatically")
            : tc("正在读取状态…", "Loading status…"),
        ),
      );
      return;
    }
    const cards = el("div", "ssd-media-cards");
    const overview = buildOverviewCard(stats);
    const split = el("div", "ssd-media-split");
    split.append(
      buildMediaMini(
        "trailer",
        stats.trailerCount,
        stats.trailerBytes,
        stats.trailerOkEntries,
        stats.totalBytes,
      ),
      buildMediaMini(
        "shot",
        stats.shotCount,
        stats.shotBytes,
        stats.shotsOkEntries,
        stats.totalBytes,
      ),
    );
    const prefetchBlock = buildPrefetchBlock(stats.prefetch);
    cards.append(overview, split, prefetchBlock);
    statusBox.appendChild(cards);
    const newItems = statusBox.querySelector<HTMLElement>(".ssd-prefetch-items");
    if (newItems !== null && snapshot !== null) {
      const sig = prefetchStateSig(snapshot, stats.prefetch?.current ?? "");
      newItems.scrollTop = sig === itemsStateSig ? oldScrollTop : 0;
      itemsStateSig = sig;
    }
  }

  function openClearAllConfirm(): void {
    const body = el("div", "ssd-dlg");
    const head = el("div", "ssd-dlg-title", tc("清理全部缓存？", "Clear all cache?"));
    const text = el("div", "ssd-dlg-hint");
    text.textContent = tc(
      "将删除全部已下载的预告片/剧照文件、探测记录和当前预取名单，保留预取设置。此操作不可撤销。",
      "This deletes all downloaded trailers/shots, probe records and the current prefetch list. Prefetch settings are kept. This cannot be undone.",
    );
    body.append(head, text);
    const acts = el("div", "ssd-dlg-acts");
    const ok = el("button", "ssd-dp-btn primary ssd-dp-btn-danger");
    ok.type = "button";
    ok.textContent = tc("清理全部", "Clear all");
    const cancel = el("button", "ssd-dp-btn ghost");
    cancel.type = "button";
    cancel.textContent = tc("取消", "Cancel");
    acts.append(ok, cancel);
    body.appendChild(acts);
    const dialog = openDialog({
      label: tc("清理全部缓存", "Clear all cache"),
      body,
      className: "ssd-modal-sm ssd-confirm-dialog",
    });
    cancel.addEventListener("click", () => dialog.close());
    ok.addEventListener("click", () => {
      ok.disabled = true;
      cancel.disabled = true;
      ok.textContent = tc("清理中…", "Clearing…");
      void mediaCacheClear()
        .then(() => {
          dialog.close();
          options.onChanged?.();
          void refreshStatus();
          showToast({ text: tc("已清理全部缓存", "All cache cleared") });
        })
        .catch(() => {
          ok.disabled = false;
          cancel.disabled = false;
          ok.textContent = tc("清理全部", "Clear all");
          showToast({ text: tc("清理失败", "Clear failed"), duration: 6000 });
        });
    });
  }

  function paintActions(): void {
    const prefetch = stats?.prefetch ?? null;
    const paused = prefetch?.paused === true;
    const pending = prefetch !== null && prefetch.done < prefetch.total;
    if (pauseButton !== null) {
      const label = paused ? tc("继续预取", "Resume prefetch") : tc("暂停预取", "Pause prefetch");
      pauseButton.innerHTML = paused ? ICONS.play : ICONS.pause;
      pauseButton.title = label;
      pauseButton.setAttribute("aria-label", label);
      pauseButton.disabled = pauseBusy || prefetch === null || (!paused && !pending);
    }
    if (reloadButton !== null) {
      reloadButton.disabled = rewriting;
    }
    actions.replaceChildren();
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "ssd-set-btn is-danger";
    clearBtn.textContent = tc("清理全部缓存", "Clear all cache");
    clearBtn.addEventListener("click", () => openClearAllConfirm());
    actions.appendChild(clearBtn);
  }

  function setRewriteNote(text: string, error = false): void {
    rewriteNote = text;
    rewriteNoteError = error;
    if (rewriteNoteTimer !== 0) window.clearTimeout(rewriteNoteTimer);
    rewriteNoteTimer = window.setTimeout(
      () => {
        rewriteNoteTimer = 0;
        rewriteNote = "";
        rewriteNoteError = false;
        rewriteNoteEl?.remove();
        rewriteNoteEl = null;
      },
      error ? 5000 : 3500,
    );
    paintStatus();
    paintActions();
  }

  async function refreshStatus(): Promise<void> {
    if (closed) return;
    try {
      const [status, snap] = await Promise.all([mediaCacheStatus(), mediaPrefetchGet()]);
      if (closed) return;
      stats = status;
      snapshot = snap.prefetch;
      statusFailed = false;
      paintStatus();
      paintActions();
    } catch {
      if (!closed) {
        statusFailed = true;
        paintStatus();
      }
    }
  }

  const onDocPointerDown = (event: PointerEvent): void => {
    if (ttlWrap === null || ttlMenu === null || ttlMenu.hidden) return;
    const target = event.target instanceof Node ? event.target : null;
    if (target !== null && ttlWrap.contains(target)) return;
    closeTtlMenu();
  };
  const onDocKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || ttlMenu === null || ttlMenu.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    closeTtlMenu();
    ttlButton?.focus();
  };
  document.addEventListener("pointerdown", onDocPointerDown);
  document.addEventListener("keydown", onDocKeyDown, true);

  const unsubscribe = subscribeMediaStatus((next) => {
    if (closed || next === null) return;
    stats = next;
    paintStatus();
    paintActions();
  });

  openDialog({
    label: tc("预取设置与状态", "Prefetch settings & status"),
    body,
    className: "ssd-prefetch-modal",
    onDestroy: () => {
      closed = true;
      if (refreshTimer !== 0) window.clearTimeout(refreshTimer);
      if (rewriteNoteTimer !== 0) window.clearTimeout(rewriteNoteTimer);
      document.removeEventListener("pointerdown", onDocPointerDown);
      document.removeEventListener("keydown", onDocKeyDown, true);
      unsubscribe();
    },
  });

  void (async () => {
    try {
      const result = await mediaConfigGet();
      if (closed) return;
      config = normalizeMediaConfig(result.config);
    } catch {
      config = normalizeMediaConfig(null);
    }
    buildForm();
    buildCapacity();
    void ensureMediaPrefetchWorker();
    await refreshStatus();
    const tick = (): void => {
      if (closed) return;
      void refreshStatus();
      refreshTimer = window.setTimeout(tick, 2500);
    };
    refreshTimer = window.setTimeout(tick, 2500);
  })();
}

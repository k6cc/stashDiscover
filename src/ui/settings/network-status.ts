/**
 * 设置页「网络状态」模块：分块棍状图（各网络链路最近一次真实耗时）+ 网格折线图
 * （近 7 次整轮刷新总耗时）+ 文字指标（本次/平均耗时、网络抖动、按源查询频率）。
 * 只读本地 `SSD:dp:network.v1`；查询频率来自插件后端 `box_stats`。
 */
import { probeServerLatency } from "../../api/server-ping";
import { fetchSourceStats, type SourceStatRow } from "../../api/source-stats";
import { tc } from "../../core/i18n";
import type { DatasetKey } from "../../domain/datasets";
import {
  NETWORK_ROUND_EVENT,
  NETWORK_SHARE_KEYS,
  type NetworkModuleShare,
  type NetworkModuleTiming,
  type NetworkRound,
  type NetworkSideKey,
  type NetworkSideTiming,
  networkModuleShares,
  networkStatsEpoch,
  readNetworkStats,
  recordNetworkSide,
  resetNetworkStats,
  summarizeNetworkStats,
} from "../../store/network-stats";
import { el } from "../dom";
import { ICONS } from "../icons";
import { hint, settingBox } from "./common";

const MODULE_META: Record<DatasetKey, { zh: string; en: string; color: string }> = {
  latest: { zh: "最新", en: "Latest", color: "#34d399" },
  trending: { zh: "近期热门", en: "Trending", color: "#fb923c" },
  popular: { zh: "累计热门", en: "Popular", color: "#f472b6" },
  performers: { zh: "发现演员", en: "Performers", color: "#a78bfa" },
  studios: { zh: "工作室", en: "Studios", color: "#22d3ee" },
};

const SIDE_KEYS: readonly NetworkSideKey[] = ["server", "followPoll", "costars"];

const SIDE_META: Record<NetworkSideKey, { zh: string; en: string }> = {
  server: { zh: "服务端", en: "Server" },
  followPoll: { zh: "关注轮询", en: "Follow poll" },
  costars: { zh: "共同出演", en: "Co-stars" },
};

/** 侧项不用彩色圆点（不代表占比），改用线性图标区分 */
const SIDE_ICON: Record<NetworkSideKey, string> = {
  server:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h5M11 16.5h5"/></svg>',
  followPoll: ICONS.follow,
  costars: ICONS.costars,
};

/** 累计热门仅按需加载，不计占比；延时跟着侧项排在图例下方，用火焰图标区分 */
const POPULAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3s5 4 5 9a5 5 0 0 1-10 0c0-2 1-3.5 2-5 .5 1.5 1.5 2 2.5 2C11 7 11 5 12 3z"/></svg>';

const SVG_NS = "http://www.w3.org/2000/svg";

const SERVER_PROBE_GAP_MS = 30_000;
let serverProbeRunning = false;
let serverProbeAt = 0;
let sourceStatsCache: { endpoint: string; rows: SourceStatRow[] } | null = null;
let sourceStatsLoading: string | null = null;
let sourceStatsFailed: string | null = null;
let activeEndpoint = "";

function refreshSourceBox(endpoint = activeEndpoint): void {
  const current = document.querySelector(".ssd-net-box");
  if (current !== null && current.isConnected) {
    current.replaceWith(networkStatusBox({ probe: false, statsRefresh: false, endpoint }));
  }
}

function latestRoundId(): string {
  const rounds = readNetworkStats().rounds;
  return rounds[rounds.length - 1]?.id ?? "";
}

function loadSourceStats(reset = false, endpoint = activeEndpoint): void {
  const roundId = latestRoundId();
  const key = `${endpoint}|${roundId}`;
  if (sourceStatsLoading === key) return;
  sourceStatsLoading = key;
  sourceStatsFailed = null;
  void fetchSourceStats(reset, endpoint, roundId)
    .then((rows) => {
      if (sourceStatsLoading === key) sourceStatsLoading = null;
      if (activeEndpoint !== endpoint || latestRoundId() !== roundId) return;
      sourceStatsCache = { endpoint, rows };
      refreshSourceBox(endpoint);
    })
    .catch(() => {
      if (sourceStatsLoading === key) sourceStatsLoading = null;
      if (activeEndpoint !== endpoint || latestRoundId() !== roundId) return;
      sourceStatsFailed = endpoint;
      refreshSourceBox(endpoint);
    });
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener(NETWORK_ROUND_EVENT, () => {
    if (activeEndpoint === "") return;
    const current = document.querySelector(".ssd-net-box");
    if (current === null || !current.isConnected) return;
    loadSourceStats(false, activeEndpoint);
  });
}

function scheduleServerProbe(): void {
  if (serverProbeRunning || typeof document === "undefined") return;
  const now = Date.now();
  if (serverProbeAt > 0 && now - serverProbeAt < SERVER_PROBE_GAP_MS) return;
  serverProbeRunning = true;
  serverProbeAt = now;
  const epoch = networkStatsEpoch();
  void probeServerLatency()
    .then((result) => {
      serverProbeRunning = false;
      if (networkStatsEpoch() !== epoch) return;
      recordNetworkSide("server", result.ms, result.ok, result.at);
      const current = document.querySelector(".ssd-net-box");
      if (current !== null && current.isConnected) {
        current.replaceWith(
          networkStatusBox({ probe: false, statsRefresh: false, endpoint: activeEndpoint }),
        );
      }
    })
    .catch(() => {
      serverProbeRunning = false;
    });
}

function moduleTitle(key: DatasetKey): string {
  switch (key) {
    case "latest":
      return tc(
        "后端刷新最新镜像时查询源站的耗时（不含排队、镜像拉块与本地拼装）",
        "Backend source request time for the latest mirror (excludes queue wait, chunk pulls and local assembly)",
      );
    case "studios":
      return tc(
        "后端刷新工作室镜像时查询源站的耗时（仅实际查询时记录，不含排队）",
        "Backend source request time for the studios mirror (only when a source fetch happens; excludes queue wait)",
      );
    case "trending":
      return tc(
        "后端统一查询源站获取近期热门的请求耗时",
        "Backend → source request time for trending scenes",
      );
    case "performers":
      return tc(
        "后端统一查询源站获取发现演员的请求耗时",
        "Backend → source request time for trending performers",
      );
    case "popular":
      return tc(
        "后端统一查询源站获取累计热门的请求耗时（按需加载，不计入占比）",
        "Backend → source request time for popular scenes (on demand, excluded from share)",
      );
  }
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

function moduleDetail(key: DatasetKey, waitMs?: number): string {
  const title = moduleTitle(key);
  if (waitMs === undefined || waitMs <= 0) return title;
  return `${title}${tc(` · 后端等待 ${fmtMs(waitMs)}`, ` · backend wait ${fmtMs(waitMs)}`)}`;
}

function moduleLabel(key: DatasetKey): string {
  const meta = MODULE_META[key];
  return tc(meta.zh, meta.en);
}

function fmtMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)} s`;
  return `${Math.round(ms)} ms`;
}

function fmtAxisMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 10 && !Number.isInteger(ms)) return `${ms.toFixed(1)}ms`;
  return `${Math.round(ms)}ms`;
}

function fmtPct(pct: number): string {
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

function fmtClock(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "—";
  const date = new Date(at);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function fmtAgo(at: number, now: number = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return "—";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return tc("刚刚", "just now");
  if (minutes < 60) return tc(`${minutes} 分钟前`, `${minutes} min ago`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tc(`${hours} 小时前`, `${hours} h ago`);
  return tc(`${Math.floor(hours / 24)} 天前`, `${Math.floor(hours / 24)} d ago`);
}

function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 10;
  const exp = 10 ** Math.floor(Math.log10(value));
  const fraction = value / exp;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * exp;
}

function renderEmpty(text: string): HTMLElement {
  return el("div", "ssd-net-empty", text);
}

function renderBar(
  shares: readonly NetworkModuleShare[],
  side: Partial<Record<NetworkSideKey, NetworkSideTiming>> = {},
  popular?: NetworkModuleTiming,
  costarsSeen = false,
): HTMLElement {
  const wrap = el("div", "ssd-net-bars");
  const sideItems = SIDE_KEYS.filter((key) =>
    key === "costars" ? costarsSeen || side.costars !== undefined : side[key] !== undefined,
  );
  if (shares.length === 0) {
    wrap.appendChild(
      renderEmpty(
        tc(
          "发起源站查询或刷新后，这里会记录各模块的源站查询耗时与占比。",
          "Refresh Discover or query a source to record each module's source request time and share here.",
        ),
      ),
    );
  } else {
    const bar = el("div", "ssd-net-bar");
    bar.dataset.testid = "net-bar";
    bar.setAttribute(
      "aria-label",
      tc("各模块最近一次源站查询耗时占比", "Share of latest source request times"),
    );
    for (const share of shares) {
      const meta = MODULE_META[share.key];
      const label = moduleLabel(share.key);
      const seg = el("span", "ssd-net-seg" + (share.ok ? "" : " is-bad"));
      seg.dataset.key = share.key;
      seg.style.width = `${share.weight * 100}%`;
      seg.style.background = share.ok ? meta.color : "var(--ssd-danger)";
      seg.title = `${label}: ${fmtMs(share.ms)} (${fmtPct(share.pct)})${share.ok ? "" : tc(" · 失败", " · failed")} · ${moduleDetail(share.key, share.waitMs)}`;
      bar.appendChild(seg);
    }
    wrap.appendChild(bar);
  }

  const legend = el("div", "ssd-net-legend");
  for (const share of shares) {
    const meta = MODULE_META[share.key];
    const label = moduleLabel(share.key);
    const row = el("div", "ssd-net-legend-item" + (share.ok ? "" : " is-bad"));
    row.dataset.key = share.key;
    row.title = moduleDetail(share.key, share.waitMs);
    const dot = el("span", "ssd-net-dot");
    dot.style.background = meta.color;
    const name = el("span", "ssd-net-legend-name");
    name.textContent = label;
    const value = el("span", "ssd-net-legend-val");
    value.textContent = `${fmtMs(share.ms)} · ${fmtPct(share.pct)}`;
    row.append(dot, name, value);
    if (!share.ok) {
      const fail = el("span", "ssd-net-fail", tc("失败", "failed"));
      row.appendChild(fail);
    }
    legend.appendChild(row);
  }

  // 服务端 / 关注轮询 / 累计热门：间隔线隔开，只显示耗时，不参与上面的占比与横条
  if (sideItems.length > 0 || popular !== undefined) {
    const divider = el("div", "ssd-net-legend-divider");
    divider.dataset.testid = "net-legend-divider";
    legend.appendChild(divider);
    for (const key of sideItems) {
      const timing = side[key];
      if (timing === undefined && key !== "costars") continue;
      const meta = SIDE_META[key];
      const label = tc(meta.zh, meta.en);
      const recorded = timing !== undefined && timing.at > 0;
      const failed = recorded && timing.ok !== true;
      const row = el("div", "ssd-net-legend-item is-side" + (failed ? " is-bad" : ""));
      row.dataset.key = key;
      const icon = el("span", "ssd-net-sideico");
      icon.innerHTML = SIDE_ICON[key];
      const name = el("span", "ssd-net-legend-name");
      name.textContent = label;
      const value = el("span", "ssd-net-legend-val");
      value.textContent =
        (key === "followPoll" || key === "costars") && !recorded ? "—" : fmtMs(timing?.ms ?? 0);
      if (key === "server") {
        row.title = tc(
          "浏览器与 Stash 服务端最近一次轻量通信往返延迟（不含源站查询）",
          "Latest lightweight round-trip between the browser and the Stash server (excludes source queries)",
        );
      }
      if (key === "followPoll") {
        row.title = recorded
          ? tc(
              `服务端查询源站耗时 · 上次轮询：${fmtAgo(timing.at)} · ${timing.ok ? "成功" : "失败"}`,
              `Server source request time · last poll: ${fmtAgo(timing.at)} · ${timing.ok ? "OK" : "failed"}`,
            )
          : tc("尚未轮询", "Not polled yet");
      }
      if (key === "costars") {
        row.title = recorded
          ? tc(
              `服务端向源站补查演员资料的耗时 · 上次同步：${fmtAgo(timing.at)} · ${timing.ok ? "成功" : "失败"}`,
              `Server source lookup time for performer profiles · last sync: ${fmtAgo(timing.at)} · ${timing.ok ? "OK" : "failed"}`,
            )
          : tc("最近一次同步无需补查演员资料", "The latest sync did not need a profile lookup");
      }
      row.append(icon, name, value);
      if (failed) {
        const fail = el("span", "ssd-net-fail", tc("失败", "failed"));
        row.appendChild(fail);
      }
      legend.appendChild(row);
    }
    if (popular !== undefined) {
      const row = el("div", "ssd-net-legend-item is-side" + (popular.ok ? "" : " is-bad"));
      row.dataset.key = "popular";
      row.title = moduleDetail("popular", popular.waitMs);
      const icon = el("span", "ssd-net-sideico");
      icon.innerHTML = POPULAR_ICON;
      const name = el("span", "ssd-net-legend-name");
      name.textContent = moduleLabel("popular");
      const value = el("span", "ssd-net-legend-val");
      value.textContent = fmtMs(popular.ms);
      row.append(icon, name, value);
      if (!popular.ok) {
        const fail = el("span", "ssd-net-fail", tc("失败", "failed"));
        row.appendChild(fail);
      }
      legend.appendChild(row);
    }
  }

  if (legend.childElementCount > 0) wrap.appendChild(legend);
  return wrap;
}

function renderTrendChart(rounds: readonly NetworkRound[]): HTMLElement {
  const wrap = el("div", "ssd-net-chart-wrap");
  const W = 360;
  const H = 112;
  const padL = 38;
  const padR = 8;
  const padT = 12;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const svg = svgEl("svg", {
    class: "ssd-net-chart",
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-label": tc("近 7 次刷新总耗时折线图", "Total refresh time over the last 7 refreshes"),
    "data-testid": "net-chart",
  });

  const totals = rounds.map((round) => round.totalMs);
  const yMax = niceMax(Math.max(...totals, 10) * 1.08);
  const ticks = [1, 0.75, 0.5, 0.25, 0];

  for (const ratio of ticks) {
    const y = padT + plotH * (1 - ratio);
    svg.appendChild(
      svgEl("line", {
        class: "ssd-net-grid",
        x1: padL,
        x2: W - padR,
        y1: y,
        y2: y,
      }),
    );
    const label = svgEl("text", {
      class: "ssd-net-axis",
      x: padL - 6,
      y: y + 3,
      "text-anchor": "end",
    });
    label.textContent = fmtAxisMs(yMax * ratio);
    svg.appendChild(label);
  }

  if (rounds.length > 0) {
    const n = rounds.length;
    const points = rounds.map((round, index) => ({
      round,
      x: n === 1 ? padL + plotW / 2 : padL + (plotW * index) / (n - 1),
      y: padT + plotH * (1 - round.totalMs / yMax),
    }));

    for (const point of points) {
      svg.appendChild(
        svgEl("line", {
          class: "ssd-net-grid ssd-net-grid-v",
          x1: point.x,
          x2: point.x,
          y1: padT,
          y2: padT + plotH,
        }),
      );
      const label = svgEl("text", {
        class: "ssd-net-axis",
        x: point.x,
        y: H - 6,
        "text-anchor": "middle",
      });
      label.textContent = fmtClock(point.round.at);
      svg.appendChild(label);
    }

    const pointsAttr = points
      .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
      .join(" ");
    const last = points[points.length - 1];
    if (last !== undefined) {
      svg.appendChild(
        svgEl("polygon", {
          class: "ssd-net-area",
          points: `${padL + plotW},${padT + plotH} ${pointsAttr} ${last.x.toFixed(1)},${padT + plotH}`,
        }),
      );
      svg.appendChild(svgEl("polyline", { class: "ssd-net-line", points: pointsAttr }));

      for (let i = 0; i < points.length; i += 1) {
        const point = points[i];
        if (point === undefined) continue;
        const dot = svgEl("circle", {
          class:
            "ssd-net-point" +
            (point.round.background === true ? " is-bg" : "") +
            (point.round.ok ? "" : " is-bad") +
            (i === points.length - 1 ? " is-latest" : ""),
          cx: point.x,
          cy: point.y,
          r: i === points.length - 1 ? 3.6 : 2.8,
        });
        const title = svgEl("title");
        title.textContent = `${fmtClock(point.round.at)} · ${fmtMs(point.round.totalMs)}${
          point.round.background === true ? tc(" · 后台自动更新", " · auto-update") : ""
        }${point.round.ok ? "" : tc(" · 有失败", " · failed")}`;
        dot.appendChild(title);
        svg.appendChild(dot);
      }

      const value = svgEl("text", {
        class: "ssd-net-value",
        x: Math.min(W - padR, Math.max(padL, last.x)),
        y: Math.max(11, last.y - 8),
        "text-anchor": last.x > W - padR - 36 ? "end" : "middle",
      });
      value.textContent = fmtMs(last.round.totalMs);
      svg.appendChild(value);
    }
  } else {
    const empty = svgEl("text", {
      class: "ssd-net-chart-empty",
      x: W / 2,
      y: padT + plotH / 2 + 4,
      "text-anchor": "middle",
    });
    empty.textContent = tc("暂无刷新记录", "No refreshes recorded yet");
    svg.appendChild(empty);
  }

  wrap.appendChild(svg);
  return wrap;
}

export function networkStatusBox(
  options: { probe?: boolean; statsRefresh?: boolean; endpoint?: string } = {},
): HTMLElement {
  if (options.endpoint !== undefined) activeEndpoint = options.endpoint;
  const endpoint = options.endpoint ?? activeEndpoint;
  if (options.probe !== false) scheduleServerProbe();
  if (options.statsRefresh !== false) loadSourceStats(false, endpoint);
  const sourceRows =
    sourceStatsCache !== null && sourceStatsCache.endpoint === endpoint
      ? sourceStatsCache.rows
      : null;
  const sourceFailed = sourceStatsFailed === endpoint;
  const box = settingBox("ssd-net-box");
  const stats = readNetworkStats();
  const summary = summarizeNetworkStats(stats);
  const shares = networkModuleShares(stats);

  const resetBtn = el("button", "ssd-net-reset");
  resetBtn.type = "button";
  resetBtn.textContent = tc("重置", "Reset");
  resetBtn.title = tc("清空网络状态记录", "Clear network stats");
  resetBtn.addEventListener("click", () => {
    resetNetworkStats();
    sourceStatsCache = null;
    sourceStatsFailed = null;
    box.replaceWith(networkStatusBox({ probe: false, statsRefresh: false, endpoint }));
    loadSourceStats(true, endpoint);
  });

  const cards = el("div", "ssd-net-stats");
  const statItems: { key: string; label: string; value: string; sub?: string }[] = [
    {
      key: "latest",
      label: tc("本次耗时", "Latest"),
      value: summary.latestMs === null ? "—" : fmtMs(summary.latestMs),
      sub: tc("最近一次整轮刷新", "Most recent refresh round"),
    },
    {
      key: "avg",
      label: tc("平均耗时", "Average"),
      value: summary.avgMs === null ? "—" : fmtMs(summary.avgMs),
      sub:
        summary.rounds === 0
          ? tc("暂无刷新", "No refreshes yet")
          : tc(`近 ${summary.rounds} 次刷新`, `Last ${summary.rounds} refreshes`),
    },
    {
      key: "jitter",
      label: tc("网络抖动", "Jitter"),
      value: summary.jitterMs === null ? "—" : `±${fmtMs(summary.jitterMs)}`,
      sub: summary.jitterMs === null ? tc("暂无耗时差", "No Δ yet") : tc("耗时差均值", "Mean Δ"),
    },
  ];
  for (const item of statItems) {
    const card = el("div", "ssd-net-stat");
    card.dataset.stat = item.key;
    const label = el("div", "ssd-net-stat-label");
    label.textContent = item.label;
    const value = el("div", "ssd-net-stat-value");
    value.textContent = item.value;
    card.append(label, value);
    if (item.sub) {
      const sub = el("div", "ssd-net-stat-sub");
      sub.textContent = item.sub;
      card.appendChild(sub);
    }
    cards.appendChild(card);
  }

  const rateCard = el("div", "ssd-net-stat is-rate");
  rateCard.dataset.stat = "frequency";
  const rateHead = el("div", "ssd-net-stat-head");
  const rateLabel = el("div", "ssd-net-stat-label");
  rateLabel.textContent = tc("查询频率", "Query rate");
  rateHead.appendChild(rateLabel);
  const rateList = el("div", "ssd-net-rate-list");
  const rateRow = sourceRows?.[0] ?? null;
  if (sourceRows === null) {
    const pending = el("div", "ssd-net-rate-empty", sourceFailed ? "—" : tc("读取中…", "Loading…"));
    rateList.appendChild(pending);
  } else if (rateRow === null) {
    rateList.appendChild(el("div", "ssd-net-rate-empty", "—"));
  } else {
    const now = Date.now();
    const listed = rateRow.penaltyUntil > now;
    const recent429 = !listed && rateRow.last429At > 0 && now - rateRow.last429At < 300_000;
    const source = el("span", "ssd-net-stat-source");
    source.textContent = rateRow.name;
    source.title = rateRow.name;
    rateHead.appendChild(source);
    const line = el("div", "ssd-net-rate-row" + (listed || recent429 ? " is-bad" : ""));
    line.dataset.source = rateRow.key;
    const value = el("span", "ssd-net-rate-val");
    value.textContent = rateRow.roundTracked
      ? tc(
          `${rateRow.roundRequests} 次 · 峰值 ${rateRow.roundPeakRpm}/分`,
          `${rateRow.roundRequests} req · peak ${rateRow.roundPeakRpm}/min`,
        )
      : "—";
    line.append(value);
    if (listed || recent429) {
      const flag = el("span", "ssd-net-rate-flag", listed ? tc("限流", "limited") : "429");
      line.appendChild(flag);
    }
    const meta = [tc("记录最近一轮刷新", "Counts the last refresh")];
    if (rateRow.waitMs > 0) meta.push(`${tc("预计排队", "queue")} ${fmtMs(rateRow.waitMs)}`);
    if (rateRow.capRpm !== null)
      meta.push(`${tc("源站硬上限", "source cap")} ${rateRow.capRpm}${tc("/分", "/min")}`);
    if (rateRow.stashRpm > 0)
      meta.push(`${tc("Stash 设置", "Stash setting")} ${rateRow.stashRpm}${tc("/分", "/min")}`);
    if (listed)
      meta.push(
        `${tc("限流剩余", "limit left")} ${Math.ceil((rateRow.penaltyUntil - now) / 1000)}s`,
      );
    if (rateRow.last429At > 0)
      meta.push(`${tc("最近 429", "last 429")} ${fmtAgo(rateRow.last429At)}`);
    if (rateRow.rateLimited > 0) meta.push(`${tc("累计 429", "429 total")} ${rateRow.rateLimited}`);
    line.title = meta.join(" · ");
    rateList.appendChild(line);
  }
  const rateSub =
    rateRow === null
      ? null
      : el("div", "ssd-net-stat-sub", tc(`上限 ${rateRow.rpm}/分`, `limit ${rateRow.rpm}/min`));
  rateCard.append(rateHead, rateList);
  if (rateSub !== null) rateCard.appendChild(rateSub);
  cards.appendChild(rateCard);
  box.appendChild(cards);

  const latestModule = NETWORK_SHARE_KEYS.map((key) => stats.modules[key]).filter(
    (item) => item !== undefined,
  );
  const barPanel = el("section", "ssd-net-panel");
  const barHead = el("div", "ssd-net-panel-head");
  const barTitle = el(
    "span",
    "ssd-net-panel-title",
    tc("模块网络耗时占比", "Module network share"),
  );
  const barBadge = el("span", "ssd-net-badge");
  barBadge.textContent =
    latestModule.length === 0
      ? tc("尚无记录", "No data")
      : tc(`最近 ${latestModule.length} 个模块`, `Last ${latestModule.length} modules`);
  barHead.append(barTitle, barBadge);
  barPanel.append(
    barHead,
    renderBar(shares, stats.side, stats.modules.popular, stats.costarsSeen === true),
  );

  const trendPanel = el("section", "ssd-net-panel");
  const trendHead = el("div", "ssd-net-panel-head");
  const trendTitle = el(
    "span",
    "ssd-net-panel-title",
    tc("近 7 次刷新总耗时", "Last 7 refresh totals"),
  );
  const trendBadge = el("span", "ssd-net-badge");
  trendBadge.textContent = tc(`${summary.rounds} / 7 次`, `${summary.rounds} / 7`);
  trendHead.append(trendTitle, trendBadge);
  trendPanel.append(trendHead, renderTrendChart(stats.rounds));

  const layout = el("div", "ssd-net-layout");
  layout.append(barPanel, trendPanel);
  box.appendChild(layout);

  const foot = el("div", "ssd-net-foot");
  foot.append(
    hint(
      tc(
        "模块取各链路最近一次源站查询耗时；服务端=浏览器与服务端通信延迟；抖动=相邻同模块刷新耗时差均值。",
        "Modules = latest source request time per path; Server = browser↔server latency; jitter = mean Δ between matching rounds.",
      ),
    ),
    resetBtn,
  );
  box.appendChild(foot);
  return box;
}

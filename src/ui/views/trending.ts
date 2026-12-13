/** 热门：近期热门（原榜顺序 + 名次）/ 累计热度（默认近一个月，可切范围） */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { blockedBy, pagedScenes, stateBox, subtabs } from "./shared";

const RANGES = [
  { days: 7, zh: "近一周", en: "7 days" },
  { days: 30, zh: "近一月", en: "30 days" },
  { days: 365, zh: "近一年", en: "1 year" },
  { days: 0, zh: "不限时间", en: "All time" },
];

export function renderTrendingView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-trending");
  const popular = ctx.trendingTab === "popular";

  const head = el("div", "ssd-dp-subhead");
  head.appendChild(
    subtabs<"recent" | "popular">(
      [
        {
          id: "recent",
          label:
            ctx.degraded.trending && ctx.tpdb
              ? tc("网站上新", "New on site")
              : tc("近期热门", "Trending"),
        },
        { id: "popular", label: tc("累计热度", "All-time") },
      ],
      ctx.trendingTab,
      ctx.onTrendingTab,
    ),
  );
  // 原版把「时间范围」下拉和当前范围文字放在子 tab 同一行
  if (popular) head.append(rangeSelect(ctx), rangeLabel(ctx));

  const key = popular ? "popular" : "trending";
  const blocked = blockedBy(ctx, key);
  if (blocked !== null) {
    wrap.append(head, blocked);
    return wrap;
  }

  // TPDB 没有热度榜：数据层已经用全站最新顶上（带源站位次），这里只管展示
  if (!popular && ctx.degraded.trending && !ctx.tpdb) {
    wrap.append(head, stateBox(tc("这个源不提供热度榜", "This source has no trending list")));
    return wrap;
  }

  const items = popular ? (ctx.popular ?? []) : (ctx.trending ?? []);
  if (items.length === 0) {
    wrap.append(head, stateBox(tc("这个列表还是空的", "This list is empty")));
    return wrap;
  }
  wrap.appendChild(pagedScenes(items, ctx, { showRank: true, head }));
  return wrap;
}

function rangeSelect(ctx: ViewContext): HTMLElement {
  const select = document.createElement("select");
  select.className = "ssd-dp-rangesel";
  select.setAttribute("aria-label", tc("累计热度的时间范围", "Window for all-time popularity"));
  for (const range of RANGES) {
    const option = document.createElement("option");
    option.value = String(range.days);
    option.textContent = tc(range.zh, range.en);
    if (range.days === ctx.popRange) option.selected = true;
    select.appendChild(option);
  }
  select.addEventListener("change", () => ctx.onPopRange(Number.parseInt(select.value, 10)));
  return select;
}

function rangeLabel(ctx: ViewContext): HTMLElement {
  const label = el("span", "ssd-dp-subtime");
  const range = RANGES.find((item) => item.days === ctx.popRange);
  label.textContent = tc(range?.zh ?? "近一月", range?.en ?? "30 days");
  return label;
}

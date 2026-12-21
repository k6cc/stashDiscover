/** 热门：近期热门（原榜顺序 + 名次）/ 累计热度（默认近一个月，可切范围） */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import { relTime } from "../page/status";
import type { ViewContext } from "./context";
import { blockedBy, pagedScenes, stateBox, subtabs } from "./shared";

const RANGES = [
  { key: "7", days: 7, zh: "近一周", en: "Past week" },
  { key: "30", days: 30, zh: "近一个月", en: "Past month" },
  { key: "365", days: 365, zh: "近一年", en: "Past year" },
  { key: "all", days: 0, zh: "不限时间", en: "All time" },
] as const;

/** 第五项不是天数：选它出日期框（原版同款） */
const SINCE_KEY = "since";

/** 原版自选日期模式里替换下拉的展开箭头（双三角，几何同 select 原生箭头） */
const RANGE_CARET =
  '<svg viewBox="1.25 3.0 2.5 4.0" fill="currentColor" aria-hidden="true">' +
  '<polygon points="1.41 4.67 2.48 3.18 3.54 4.67"/>' +
  '<polygon points="3.54 5.33 2.48 6.82 1.41 5.33"/></svg>';

export function renderTrendingView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-trending");
  // TPDB 没有热度数据：原版连子 tab 都不画，整页就是「网站上新」。
  // 偏好里若还存着 popular，也按 recent 渲染，避免落到空列表。
  const popular = !ctx.tpdb && ctx.trendingTab === "popular";

  const head = el("div", "ssd-dp-subhead");
  if (!ctx.tpdb) {
    head.appendChild(
      subtabs<"recent" | "popular">(
        [
          { id: "recent", label: tc("近期热门", "Trending") },
          { id: "popular", label: tc("累计热度", "Popular") },
        ],
        ctx.trendingTab,
        ctx.onTrendingTab,
      ),
    );
  }
  // 原版把「时间范围」下拉、当前范围小字和这份数据的更新时间放在子 tab 同一行
  if (popular) {
    const range = rangeSelect(ctx);
    head.append(range.node);
    if (ctx.popularFetchedAt > 0) {
      const updated = el("span", "ssd-dp-subtime");
      updated.textContent = relTime(ctx.popularFetchedAt);
      head.appendChild(updated);
    }
  }

  const key = popular ? "popular" : "trending";
  const blocked = blockedBy(ctx, key);
  if (blocked !== null) {
    wrap.append(head, blocked);
    return wrap;
  }

  // 累计热度在老源上不可用（能力表判定）：说清楚，不画空列表
  if (popular && ctx.degraded.popular) {
    wrap.append(head, stateBox(tc("这个源不提供热度榜", "This source has no trending list")));
    return wrap;
  }

  // TPDB 的「网站上新」：数据层已经用全站最新顶上（带源站位次），这里只管展示
  if (!popular && ctx.degraded.trending && !ctx.tpdb) {
    wrap.append(head, stateBox(tc("这个源不提供热度榜", "This source has no trending list")));
    return wrap;
  }

  const items = popular ? (ctx.popular ?? []) : (ctx.trending ?? []);
  if (items.length === 0) {
    wrap.append(head, stateBox(tc("这个列表还是空的", "This list is empty")));
    return wrap;
  }
  wrap.appendChild(pagedScenes(items, ctx, { showRank: true, head, unread: false }));
  return wrap;
}

/** 时间范围：4 个相对窗口 + 「自某日起…」（选后者时下拉换成 [▾][日期输入+日历]） */
function rangeSelect(ctx: ViewContext): { node: HTMLElement } {
  const wrap = el("span", "ssd-dp-range-wrap");
  const select = document.createElement("select");
  select.className = "ssd-dp-rangesel";
  select.setAttribute("aria-label", tc("累计热度的时间范围", "Window for all-time popularity"));
  select.title = tc(
    "发行时间（热度仍按全时段的匹配人数排）",
    "Released (popularity counts all-time)",
  );
  for (const range of RANGES) {
    const option = document.createElement("option");
    option.value = range.key;
    option.textContent = tc(range.zh, range.en);
    option.selected = ctx.popSince === "" && range.days === ctx.popRange;
    select.appendChild(option);
  }
  const since = document.createElement("option");
  since.value = SINCE_KEY;
  since.textContent = tc("自某日起…", "Since a date…");
  since.selected = ctx.popSince !== "";
  select.appendChild(since);

  const date = document.createElement("input");
  date.type = "date";
  date.className = "ssd-dp-rangedate";
  date.min = "1900-01-01";
  date.value = ctx.popSince;
  date.hidden = true;
  date.setAttribute("aria-label", tc("发行起始日", "Released since"));
  date.addEventListener("change", () => {
    if (date.value !== "" && date.value !== ctx.popSince) ctx.onPopSince(date.value);
  });

  select.addEventListener("change", () => {
    if (select.value === SINCE_KEY) {
      // 切到「自某日起…」预填当前窗口的起点：窗口没变，卡片就该原样留着
      const fallback =
        (date.value !== "" ? date.value : cutoffDate(ctx.popRange)) || cutoffDate(30);
      if (fallback !== "") ctx.onPopSince(fallback);
      return;
    }
    const range = RANGES.find((item) => item.key === select.value);
    if (range !== undefined) ctx.onPopRange(range.days);
  });

  if (ctx.popSince === "") {
    wrap.append(select, date);
  } else {
    // 原版：选「自某日起…」后原生下拉收起，展开箭头挪到日期框左侧接管换范围，
    // 日期框右侧保留自带的日历下拉按钮。
    const openWrap = el("span", "ssd-dp-since-openwrap");
    const open = el("span", "ssd-dp-since-open");
    open.innerHTML = RANGE_CARET;
    open.title = select.title;
    openWrap.append(open, select);
    date.hidden = false;
    wrap.classList.add("is-since");
    wrap.append(openWrap, date);
  }

  return { node: wrap };
}

/** 时间范围换成「自某日起…」时的预填日期：今天往前 N 天 */
function cutoffDate(days: number): string {
  if (days <= 0) return "";
  const date = new Date();
  date.setDate(date.getDate() - days);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 热门：近期热门（原榜顺序 + 名次）/ 累计热度（默认近一个月，可切范围） */
import { tc } from "../../core/i18n";
import { mountDateRangePicker } from "../components/date-range";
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
  // 近期热门保留已拥有且不按番号去重；累计热度沿用原有口径
  wrap.appendChild(
    pagedScenes(
      items,
      ctx,
      popular
        ? { showRank: true, head, unread: false, keepOwned: true }
        : { showRank: true, head, unread: false, keepOwned: true, codeDedupe: false },
    ),
  );
  return wrap;
}

/** 时间范围：4 个相对窗口 + 「自某日起…」（复刻原版 [▾][日期框][日历] 与自绘月历） */
function rangeSelect(ctx: ViewContext): { node: HTMLElement } {
  const node = mountDateRangePicker({
    range: ctx.popSince !== "" ? SINCE_KEY : String(ctx.popRange),
    since: ctx.popSince,
    options: RANGES,
    onPick: (key, since) => {
      if (key === SINCE_KEY) {
        if (since !== "" && since !== ctx.popSince) ctx.onPopSince(since);
        return;
      }
      const range = RANGES.find((item) => item.key === key);
      if (range !== undefined) ctx.onPopRange(range.days);
    },
  });
  return { node };
}

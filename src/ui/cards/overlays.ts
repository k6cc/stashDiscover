/**
 * 封面角标：在库中（深蓝 #1d6fa5）、榜单名次（橙棕 #c2410c）、预告（紫）、
 * 源（绿）、已忽略（红）。颜色与位置都沿用旧实现，方便差分对比时逐像素核。
 *
 * 容器要求：角标挂在 `.video-section`（而不是预览图那一层）—— 社区「NSFW 模糊」
 * 插件会给预览图整层上 blur，角标在里面会跟着糊掉。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import { formatRank } from "../../domain/format";

function badge(className: string, text: string, title = ""): HTMLSpanElement {
  const node = el("span", className);
  node.textContent = text;
  if (title !== "") node.title = title;
  return node;
}

/** 在库中：`item.inLib` 有值时显示 */
export function libraryBadge(): HTMLSpanElement {
  return badge(
    "ssd-overlay-owned",
    tc("在库中", "In library"),
    tc("库里有这部片（同一个源的编号）", "This scene is already in your library"),
  );
}

/** 已订阅：发现页保留已订阅场景卡片时显示 */
export function subscribedBadge(): HTMLSpanElement {
  return badge(
    "ssd-overlay-subscribed",
    tc("订阅", "Subscribed"),
    tc("这部场景已加入订阅队列", "This scene is subscribed"),
  );
}

/** 榜单名次：只在热门 / 累计热度视图出现；跳号是刻意的（本地过滤会剔条目） */
export function rankBadge(rank: number): HTMLSpanElement | null {
  const text = formatRank(rank);
  if (text === "") return null;
  return badge("ssd-overlay-rank", text, tc("源站榜单名次", "Rank on the source list"));
}

export function previewBadge(): HTMLSpanElement {
  return badge(
    "ssd-overlay-preview",
    tc("预告", "Preview"),
    tc("未来发行的场景", "Future release"),
  );
}

/** 即将发布：距离发行 N 天（原版仅总览预告模块 / 最新-预告 使用） */
export function previewDaysBadge(days: number): HTMLSpanElement {
  return badge(
    "ssd-overlay-days",
    tc(days + " 天后", "in " + days + "d"),
    tc("未来发行的场景", "Future release"),
  );
}

export function ignoredBadge(): HTMLSpanElement {
  return badge(
    "ssd-overlay-ignored",
    tc("已忽略", "Ignored"),
    tc("这条场景在你的忽略名单里", "This scene is on your ignore list"),
  );
}

/** 源名：多源时才有意义（单源写了等于每张卡都重复一遍） */
export function sourceBadge(name: string): HTMLSpanElement {
  return badge("ssd-overlay-box", name);
}

/** 工作室：收藏工作室的筛选 chip 条 + 合并网格（每组最多 6 条硬上限），chip 可钻取 */

import { tc } from "../../core/i18n";
import { appUrl } from "../../core/url";
import { isPreview, type SceneItem } from "../../domain/scene";
import { el } from "../dom";
import type { StudioEmptyReason, StudioGroup } from "../page/view-data";
import type { ViewContext } from "./context";
import { blockedBy, filterScenes, pagedScenes, stateBox } from "./shared";

/** 原版 statItems(g)：关闭时只数已发布，开启时等于全量 */
function statItems(group: StudioGroup, ctx: ViewContext): readonly SceneItem[] {
  if (ctx.previewCounted) return group.items;
  return group.items.filter((item) => !isPreview(item, ctx.today));
}

/**
 * chips 的可见列表 = statItems 再走一遍视图过滤（去已拥有 / 去已忽略 / 标签筛选）。
 * 原版 chip 上的数字也是过滤后的：实测 PRESTIGE 镜像 8 部已发布、chip 显示 6，
 * 差的正是库里已经有的 ABF-397 / ABF-398。
 */
export function studioVisibleItems(group: StudioGroup, ctx: ViewContext): readonly SceneItem[] {
  return filterScenes(statItems(group, ctx), ctx);
}

function newestOf(group: StudioGroup, ctx: ViewContext): string {
  const sorted = [...studioVisibleItems(group, ctx)].sort((a, b) =>
    a.releaseDate === b.releaseDate ? 0 : a.releaseDate < b.releaseDate ? 1 : -1,
  );
  return sorted[0]?.releaseDate ?? "";
}
export function studioChipView(
  group: StudioGroup,
  ctx: ViewContext,
): { name: string; count: number; hasUnread: boolean; label: string } {
  const items = studioVisibleItems(group, ctx);
  const name = group.name || "?";
  return {
    name,
    count: items.length,
    hasUnread: items.some((item) => !ctx.isReadScene(item)),
    label: name + " · " + items.length,
  };
}

function chipNode(group: StudioGroup, ctx: ViewContext): HTMLElement {
  const view = studioChipView(group, ctx);
  const chip = el("button", "ssd-dp-grpchip" + (view.hasUnread ? " has-unread" : ""));
  chip.type = "button";
  if (group.id !== "") chip.dataset.studioId = group.id;
  const namewrap = el("span", "ssd-dp-grpchip-namewrap");
  const name = el("span", "ssd-dp-grpchip-name");
  name.textContent = view.name;
  namewrap.appendChild(name);
  const count = el("span", "ssd-dp-grpchip-count");
  count.textContent = `· ${view.count}`;
  chip.append(namewrap, count, el("span", "ssd-dp-grpchip-dot"));
  chip.title = view.label;
  chip.addEventListener("click", () => ctx.onOpenStudio(group));
  return chip;
}

/** 工作室 tab 列表顺序（chips 同款）：条数降序 → 最新日期降序 */
export function orderedStudioGroups(
  groups: readonly StudioGroup[],
  ctx: ViewContext,
): StudioGroup[] {
  return [...groups].sort((a, b) => {
    const na = studioVisibleItems(a, ctx).length;
    const nb = studioVisibleItems(b, ctx).length;
    if (nb !== na) return nb - na;
    return newestOf(b, ctx).localeCompare(newestOf(a, ctx));
  });
}

export function studioEmptyState(reason: StudioEmptyReason | null): {
  text: string;
  goStudios: boolean;
} {
  if (reason === "no-favorites") {
    return {
      text: tc(
        "还没有收藏工作室：在 Stash 里点 ♥ 收藏后，新作品会出现在这里。",
        "No favorited studios yet — favorite (♥) one in Stash and its new releases show up here.",
      ),
      goStudios: true,
    };
  }
  if (reason === "no-linked-favorites") {
    return {
      text: tc("当前源没有关联的收藏工作室", "No favorite studios linked to this source"),
      goStudios: false,
    };
  }
  return {
    text: tc("没有符合条件的工作室场景", "No matching studio scenes"),
    goStudios: false,
  };
}

export function renderStudiosView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-studios");
  const blocked = blockedBy(ctx, "studios");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }
  const groups = ctx.studios ?? [];
  if (groups.length === 0) {
    const empty = studioEmptyState(ctx.studioEmptyReason);
    const box = stateBox(empty.text);
    if (empty.goStudios) {
      const go = el("button", "ssd-dp-btn primary", tc("去 Stash 查看", "Open Stash studios"));
      go.type = "button";
      go.addEventListener("click", () => window.location.assign(appUrl("/studios")));
      box.appendChild(go);
    }
    wrap.appendChild(box);
    return wrap;
  }

  const strip = el("div", "ssd-dp-grpstrip");
  const merged: SceneItem[] = [];
  // 原版 chips 排序（discover.js:6321）：条数降序 → 最新日期降序；
  // 条数口径跟「预告计入统计」走（关闭时只数已发布，开启时数全量）。
  const ordered = orderedStudioGroups(groups, ctx);
  for (const group of ordered) {
    strip.appendChild(chipNode(group, ctx));
    merged.push(...studioVisibleItems(group, ctx).slice(0, ctx.caps.studioListCapPerStudio));
  }
  wrap.appendChild(pagedScenes(merged, ctx, { head: strip, unread: true }));
  return wrap;
}

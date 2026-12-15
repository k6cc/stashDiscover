/** 工作室：收藏工作室的筛选 chip 条 + 合并网格（每组最多 6 条硬上限），chip 可钻取 */

import { tc } from "../../core/i18n";
import { isPreview, type SceneItem } from "../../domain/scene";
import { el } from "../dom";
import type { StudioGroup } from "../page/view-data";
import type { ViewContext } from "./context";
import { blockedBy, cardGrid, filterScenes, stateBox } from "./shared";

/** 原版 statItems(g)：关闭时只数已发布，开启时等于全量 */
function statItems(group: StudioGroup, ctx: ViewContext): readonly SceneItem[] {
  if (ctx.previewCounted) return group.items;
  return group.items.filter((item) => !isPreview(item, ctx.today));
}

function statCount(group: StudioGroup, ctx: ViewContext): number {
  return statItems(group, ctx).length;
}

function newestOf(group: StudioGroup): string {
  return group.items[0]?.releaseDate ?? "";
}
function chipNode(group: StudioGroup, ctx: ViewContext): HTMLElement {
  const unread = statItems(group, ctx).filter((item) => ctx.isFollowUnread(item));
  const chip = el("button", "ssd-dp-grpchip" + (unread.length > 0 ? " has-unread" : ""));
  chip.type = "button";
  const namewrap = el("span", "ssd-dp-grpchip-namewrap");
  const name = el("span", "ssd-dp-grpchip-name");
  name.textContent = group.name + " · " + statCount(group, ctx);
  namewrap.appendChild(name);
  chip.append(namewrap, el("span", "ssd-dp-grpchip-count"), el("span", "ssd-dp-grpchip-dot"));
  if (unread.length > 0) {
    chip.title = unread
      .slice(0, 4)
      .map((item) => item.title)
      .filter((text) => text !== "")
      .join(" ");
  }
  chip.addEventListener("click", () => ctx.onOpenStudio(group));
  return chip;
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
    wrap.appendChild(
      stateBox(
        tc(
          "还没有收藏工作室：在 Stash 里给工作室建好 stash-box 链接后就会出现",
          "No favorite studios yet — link them to a stash-box in Stash first",
        ),
      ),
    );
    return wrap;
  }

  const strip = el("div", "ssd-dp-grpstrip");
  const merged: SceneItem[] = [];
  // 原版 chips 排序（discover.js:6321）：条数降序 → 最新日期降序；
  // 条数口径跟「预告计入统计」走（关闭时只数已发布，开启时数全量）。
  const ordered = [...groups].sort((a, b) => {
    const na = statCount(a, ctx);
    const nb = statCount(b, ctx);
    if (nb !== na) return nb - na;
    return newestOf(b).localeCompare(newestOf(a));
  });
  for (const group of ordered) {
    strip.appendChild(chipNode(group, ctx));
    merged.push(...filterScenes(statItems(group, ctx), ctx).slice(0, ctx.caps.studioListCapPerStudio));
  }
  const head = el("div", "ssd-dp-headrow");
  head.appendChild(strip);
  wrap.appendChild(head);
  wrap.appendChild(
    merged.length === 0
      ? stateBox(tc("没有匹配的场景", "No matching scenes"))
      : cardGrid(merged, ctx),
  );
  return wrap;
}


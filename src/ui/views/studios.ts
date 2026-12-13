/** 工作室：收藏工作室的筛选 chip 条 + 合并网格（每组最多 6 条硬上限），chip 可钻取 */

import { tc } from "../../core/i18n";
import type { SceneItem } from "../../domain/scene";
import { el } from "../dom";
import type { StudioGroup } from "../page/view-data";
import type { ViewContext } from "./context";
import { blockedBy, cardGrid, filterScenes, sectionHead, stateBox } from "./shared";

/** 总览模块用：单个工作室一行（组头 + 最多 limit 张卡），不是本页的合并网格 */
export function studioSection(group: StudioGroup, ctx: ViewContext, limit: number): HTMLElement {
  const section = el("section", "ssd-studio-group");
  const items = filterScenes(group.items, ctx).slice(0, limit);
  section.appendChild(
    sectionHead(group.name, group.items.length, {
      onMore: () => ctx.onOpenStudio(group),
    }),
  );
  section.appendChild(
    items.length === 0
      ? stateBox(tc("没有匹配的场景", "No matching scenes"))
      : cardGrid(items, ctx),
  );
  return section;
}

function chipNode(group: StudioGroup, ctx: ViewContext): HTMLElement {
  const unread = group.items.filter((item) => ctx.isFollowUnread(item));
  const chip = el("button", "ssd-dp-grpchip" + (unread.length > 0 ? " has-unread" : ""));
  chip.type = "button";
  const namewrap = el("span", "ssd-dp-grpchip-namewrap");
  const name = el("span", "ssd-dp-grpchip-name");
  name.textContent = group.name + " · " + group.items.length;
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
  for (const group of groups) {
    strip.appendChild(chipNode(group, ctx));
    merged.push(...filterScenes(group.items, ctx).slice(0, ctx.caps.studioListCapPerStudio));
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

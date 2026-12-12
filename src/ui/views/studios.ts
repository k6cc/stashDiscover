/** 工作室：收藏工作室的合并列表（每组最多 6 条硬上限），组头可钻取 */
import { tc } from "../../core/i18n";
import { STUDIO_LIST_CAP } from "../../domain/caps";
import type { StudioGroup } from "../page/view-data";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { blockedBy, cardGrid, filterScenes, sectionHead, stateBox } from "./shared";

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
  for (const group of groups) {
    wrap.appendChild(studioSection(group, ctx, STUDIO_LIST_CAP));
  }
  return wrap;
}

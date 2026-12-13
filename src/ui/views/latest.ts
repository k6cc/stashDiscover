/** 最新：按发布日期倒序 + 预告子 tab（默认升序，改排序只在本次会话生效） */
import { tc } from "../../core/i18n";
import { capPerPerformer } from "../../domain/caps";
import { isPreview } from "../../domain/scene";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { blockedBy, pagedScenes, subtabs } from "./shared";

export function renderLatestView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-latest");
  const all = ctx.latest;
  const previews = (all ?? []).filter((item) => isPreview(item, ctx.today));
  const published = (all ?? []).filter(
    (item) =>
      !isPreview(item, ctx.today) &&
      (ctx.lookbackStart === null ||
        item.releaseDate === "" ||
        item.releaseDate >= ctx.lookbackStart),
  );

  const tabs = subtabs<"published" | "preview">(
    [
      { id: "published", label: withCount(tc("已发布", "Released"), all, published.length) },
      { id: "preview", label: withCount(tc("预告", "Preview"), all, previews.length) },
    ],
    ctx.latestTab,
    ctx.onLatestTab,
  );

  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) {
    wrap.appendChild(tabs);
    wrap.appendChild(blocked);
    return wrap;
  }

  const items = ctx.latestTab === "preview" ? previews : published;

  wrap.appendChild(
    pagedScenes(items, ctx, {
      head: tabs,
      cap: (rows) => capPerPerformer(rows, ctx.caps.latestCapPerActor),
    }),
  );
  return wrap;
}

/** 子 tab 文案带计数（原版「已发布 · 201」）；还没取到数据时不写 0 */
function withCount(label: string, data: readonly unknown[] | null, count: number): string {
  return data === null ? label : label + " · " + count;
}

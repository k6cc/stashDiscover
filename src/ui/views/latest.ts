/** 最新：按发布日期倒序 + 预告子 tab（默认升序，改排序只在本次会话生效） */
import { tc } from "../../core/i18n";
import { capPerPerformer } from "../../domain/caps";
import { isPreview } from "../../domain/scene";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { blockedBy, pagedScenes, subtabs } from "./shared";

export function renderLatestView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-latest");
  const tabs = subtabs<"published" | "preview">(
    [
      { id: "published", label: tc("已发布", "Released") },
      { id: "preview", label: tc("预告", "Preview") },
    ],
    ctx.latestTab,
    ctx.onLatestTab,
  );
  wrap.appendChild(tabs);

  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }

  const all = ctx.latest ?? [];
  const items =
    ctx.latestTab === "preview"
      ? all.filter((item) => isPreview(item, ctx.today))
      : all.filter(
          (item) =>
            !isPreview(item, ctx.today) &&
            (ctx.lookbackStart === null ||
              item.releaseDate === "" ||
              item.releaseDate >= ctx.lookbackStart),
        );

  wrap.appendChild(
    pagedScenes(items, ctx, {
      cap: (rows) => capPerPerformer(rows, ctx.caps.latestCapPerActor),
    }),
  );
  return wrap;
}

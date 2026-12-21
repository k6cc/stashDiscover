/** 最新：按发布日期倒序 + 预告子 tab（默认升序，改排序只在本次会话生效） */
import { tc } from "../../core/i18n";
import { capPerLinkedPerformer } from "../../domain/caps";
import { isPreview } from "../../domain/scene";
import type { SceneItem } from "../../domain/scene";
import { el } from "../dom";
import type { ViewContext } from "./context";
import type { PagedOptions } from "./shared";
import { blockedBy, countScenes, pagedScenes, subtabs } from "./shared";

export function renderLatestView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-latest");
  const all = ctx.latest;
  // 原版 latestList 是「先排序、再按库内演员上限裁」的一份列表，子 tab 计数和网格都吃它；
  // 上限不是只裁网格——数字不跟着裁，「共 346 部」翻到最后一页会剩不下东西。
  const cap = (rows: readonly SceneItem[]): SceneItem[] =>
    capPerLinkedPerformer(rows, ctx.caps.latestCapPerActor, ctx.libIds);
  const counts: PagedOptions = { cap };
  // 预告在原版是「按日期升序排完再裁名额」（preview 视图 sort: date-asc），
  // 已发布按倒序裁；顺序不同裁出来的条数就不同，不能共用一套排序。
  const previewCounts: PagedOptions = {
    cap,
    sort: (rows) =>
      rows
        .slice()
        .sort((a, b) =>
          a.releaseDate < b.releaseDate ? -1 : a.releaseDate > b.releaseDate ? 1 : 0,
        ),
  };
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
      {
        id: "published",
        label: withCount(tc("已发布", "Released"), all, countScenes(published, ctx, counts)),
      },
      {
        id: "preview",
        label: withCount(tc("预告", "Preview"), all, countScenes(previews, ctx, previewCounts)),
      },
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
  // 原版最新列表：已发布在「未读场景」排序下标所有未读，其余按关注未读
  const unread =
    ctx.latestTab === "published" && ctx.sort === "unread"
      ? true
      : (item: SceneItem) => ctx.isFollowUnread(item);

  wrap.appendChild(
    pagedScenes(items, ctx, {
      head: tabs,
      cap,
      unread,
      ...(ctx.latestTab === "preview" ? { previewDays: true } : {}),
    }),
  );
  return wrap;
}

/** 子 tab 文案带计数（原版「已发布 · 201」）；还没取到数据时不写 0 */
function withCount(label: string, data: readonly unknown[] | null, count: number): string {
  return data === null ? label : label + " · " + count;
}

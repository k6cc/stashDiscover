/** 最新：按发布日期倒序 + 预告子 tab（默认升序，改排序只在本次会话生效） */
import { tc } from "../../core/i18n";
import { capPerLinkedPerformer } from "../../domain/caps";
import { type SortKey, sortItems, type UnreadMode } from "../../domain/list";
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
  const sortFor =
    (key: SortKey, mode: UnreadMode) =>
    (rows: SceneItem[]): SceneItem[] =>
      sortItems(
        rows,
        key,
        {
          mode,
          isUnread: (item) => !ctx.isReadScene(item),
          isFollowUnread: (item) => ctx.isFollowUnread(item),
        },
        { today: ctx.today, previewCounted: ctx.previewCounted },
      );
  // 子 tab 计数按各自 tab 的排序 + 演员上限口径算，不读当前激活 tab 的 ctx.sort；
  // 否则切到预告（会话升序）后，已发布计数会被另一套排序裁法带偏。
  const publishedCounts: PagedOptions = {
    cap,
    sort: sortFor(ctx.latestPublishedSort, "follow3"),
  };
  const previewCounts: PagedOptions = {
    cap,
    sort: sortFor(ctx.latestPreviewSort, "follow"),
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
        label: withCount(
          tc("已发布", "Released"),
          all,
          countScenes(published, ctx, publishedCounts),
        ),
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

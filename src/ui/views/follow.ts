/**
 * 关注：按演员分组的新作品列表。
 *
 * 规则（与旧实现一致）：
 *   · 有未读的组优先、组内未读优先；末读的组不重排（顺序由外壳每次显式动作重算）；
 *   · 组头文案矩阵：`N 部未读` / `已读` / `M 部预告`（预告不计入统计时单独成段）；
 *   · 组内只铺前「每页」条，不嵌分页；看全部走组头「详情」钻取；
 *   · 「全部已读」二次确认，取消不改任何状态。
 */
import { tc } from "../../core/i18n";
import { appUrl } from "../../core/url";
import type { FollowGroup } from "../../domain/unread";
import type { SceneItem } from "../../domain/scene";
import { createFollowBtn } from "../components/follow-btn";
import { openDialog } from "../dialogs/base";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { blockedBy, cardGrid, filterScenes, sceneRows, stateBox } from "./shared";

function initial(name: string): string {
  const text = name.trim();
  return text === "" ? "?" : text.slice(0, 1).toUpperCase();
}

function avatarNode(group: FollowGroup): HTMLElement {
  const wrap = el("div", "ssd-follow-avatar");
  const src = group.performer.image ?? "";
  if (src === "") {
    wrap.textContent = initial(group.performer.name);
    return wrap;
  }
  const img = document.createElement("img");
  img.loading = "lazy";
  img.alt = group.performer.name;
  img.src = src.startsWith("/") ? appUrl(src) : src;
  img.addEventListener("error", () => {
    img.remove();
    wrap.textContent = initial(group.performer.name);
  });
  wrap.appendChild(img);
  return wrap;
}

function subText(group: FollowGroup, previewCounted: boolean): string {
  if (group.items.length === 0) {
    return tc("回看期内暂无新作品", "No new releases in the lookback window");
  }
  const readText =
    group.unread > 0
      ? tc(group.unread + " 部未读", group.unread + " unread")
      : tc("已读", "all read");
  if (previewCounted) {
    return tc(
      group.items.length + " 部新作品 · " + readText,
      group.items.length + " new · " + readText,
    );
  }
  if (group.published === 0 && group.preview > 0) {
    return tc(group.preview + " 部预告", group.preview + " preview");
  }
  const previewPart =
    group.preview > 0 ? tc(group.preview + " 部预告 · ", group.preview + " preview · ") : "";
  return tc(
    group.published + " 部新作品 · " + previewPart + readText,
    group.published + " new · " + previewPart + readText,
  );
}

/** 组内场景（先搜索/标签过滤；演员名命中搜索时整组保留） */
function groupItems(group: FollowGroup, ctx: ViewContext): SceneItem[] {
  const needle = ctx.search.trim().toLowerCase();
  if (needle !== "" && group.performer.name.toLowerCase().includes(needle)) {
    return group.items;
  }
  return filterScenes(group.items, ctx);
}

function confirmMarkAll(ctx: ViewContext): void {
  const body = el("div", "ssd-confirm");
  const text = el(
    "p",
    "ssd-confirm-text",
    tc(
      "把关注页里所有新作品标记为已读？此操作会同步到其他设备。",
      "Mark every new scene on the follow page as read? This syncs to your other devices.",
    ),
  );
  const acts = el("div", "ssd-confirm-acts");
  const cancel = el("button", "ssd-dialog-act");
  cancel.type = "button";
  cancel.textContent = tc("取消", "Cancel");
  const ok = el("button", "ssd-dialog-act primary");
  ok.type = "button";
  ok.textContent = tc("全部已读", "Mark all read");
  acts.append(cancel, ok);
  body.append(text, acts);

  const dialog = openDialog({
    label: tc("全部标记为已读", "Mark all as read"),
    body,
    className: "ssd-confirm-dialog",
  });
  cancel.addEventListener("click", () => dialog.close());
  ok.addEventListener("click", () => {
    dialog.close();
    ctx.onFollowMarkAll();
  });
}

function importButton(ctx: ViewContext, compact: boolean): HTMLButtonElement {
  const button = el("button", "ssd-follow-import");
  button.type = "button";
  const label = compact
    ? tc("从收藏导入", "Import favorites")
    : tc("从收藏导入关注", "Follow favorites");
  button.innerHTML = '<span class="ssd-follow-import-icon">♥</span><span></span>';
  const text = button.querySelector("span:last-child");
  if (text) text.textContent = ctx.follow.busy ? tc("导入中…", "Importing…") : label;
  button.disabled = ctx.follow.busy;
  button.title = tc(
    "把库内收藏的演员（已关联当前源）加入关注",
    "Follow your library favorites that are linked to the current source",
  );
  button.addEventListener("click", () => ctx.onImportFollow());
  return button;
}

function groupNode(group: FollowGroup, ctx: ViewContext): HTMLElement {
  const wrap = el("section", "ssd-follow-group");
  wrap.dataset.stashId = group.performer.stashId;
  const open = ctx.follow.openKey === group.performer.stashId;
  wrap.classList.toggle("is-open", open);
  wrap.classList.toggle("has-unread", group.unread > 0);

  const head = el("div", "ssd-follow-head");
  head.appendChild(avatarNode(group));

  const info = el("div", "ssd-follow-info");
  const name = el("div", "ssd-follow-name");
  name.textContent = group.performer.name || tc("未知演员", "Unknown");
  const sub = el("div", "ssd-follow-sub");
  sub.textContent = subText(group, ctx.follow.previewCounted);
  if (group.unread > 0) sub.classList.add("has-unread");
  info.append(name, sub);
  head.appendChild(info);

  const acts = el("div", "ssd-follow-acts");
  if (group.items.length > 0) {
    const caret = el("button", "ssd-follow-caret" + (open ? " open" : ""));
    caret.type = "button";
    caret.title = tc("展开 / 收起", "Expand / collapse");
    caret.setAttribute("aria-expanded", open ? "true" : "false");
    caret.innerHTML =
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';
    caret.addEventListener("click", (event) => {
      event.stopPropagation();
      ctx.onFollowToggleGroup(group.performer.stashId);
    });
    acts.appendChild(caret);
  }

  const details = el("button", "ssd-follow-details");
  details.type = "button";
  details.textContent = tc("详情", "Details");
  details.addEventListener("click", (event) => {
    event.stopPropagation();
    ctx.onOpenPerformer({
      id: group.performer.stashId,
      name: group.performer.name,
      gender: "",
      sceneCount: group.items.length,
      image: group.performer.image ?? "",
    });
  });
  acts.appendChild(details);

  const unfollow = createFollowBtn({
    followed: true,
    iconOnly: true,
    onToggle: () => ctx.onFollowUnfollow(group.performer.stashId),
  });
  unfollow.el.classList.add("ssd-follow-unfollow");
  acts.appendChild(unfollow.el);
  head.appendChild(acts);

  if (group.items.length > 0) {
    head.classList.add("is-toggle");
    head.addEventListener("click", () => ctx.onFollowToggleGroup(group.performer.stashId));
  }
  wrap.appendChild(head);

  if (!open || group.items.length === 0) return wrap;

  const body = el("div", "ssd-follow-body");
  const items = groupItems(group, ctx);
  if (items.length === 0) {
    body.appendChild(
      stateBox(
        tc("这个分组里的新作品都不符合筛选", "No new scenes in this group match the filter"),
      ),
    );
    wrap.appendChild(body);
    return wrap;
  }

  const limit = ctx.perPage;
  const page = items.slice(0, limit);
  body.appendChild(ctx.mode === "list" ? sceneRows(page, ctx) : cardGrid(page, ctx));
  if (items.length > limit) {
    const rest = items.length - limit;
    const more = el("button", "ssd-follow-more");
    more.type = "button";
    more.textContent = tc(
      "仅显示前 " + limit + " 部，还有 " + rest + " 部 · 查看全部 →",
      "Showing " + limit + " of " + items.length + " · View all →",
    );
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      ctx.onOpenPerformer({
        id: group.performer.stashId,
        name: group.performer.name,
        gender: "",
        sceneCount: group.items.length,
        image: group.performer.image ?? "",
      });
    });
    body.appendChild(more);
  }
  wrap.appendChild(body);
  return wrap;
}

export function renderFollowView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-follow");
  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }

  const bar = el("div", "ssd-follow-bar");
  const count = el("span", "ssd-follow-count");
  count.textContent = tc(
    ctx.follow.groups.length + " 位关注 · " + ctx.follow.unread + " 部未读",
    ctx.follow.groups.length + " followed · " + ctx.follow.unread + " unread",
  );
  bar.appendChild(count);

  if (ctx.follow.note !== null) {
    const note = el("span", "ssd-follow-note");
    note.textContent = ctx.follow.note;
    bar.appendChild(note);
  }

  const acts = el("div", "ssd-follow-bar-acts");
  if (ctx.follow.unread > 0) {
    const all = el("button", "ssd-follow-allread");
    all.type = "button";
    all.textContent = tc("全部已读", "Mark all read");
    all.title = tc("把关注页里的新作品全部标记为已读", "Mark every new scene as read");
    all.addEventListener("click", () => confirmMarkAll(ctx));
    acts.appendChild(all);
  }
  const ignored = el("button", "ssd-follow-ignored");
  ignored.type = "button";
  ignored.textContent = tc("已忽略 " + ctx.ignoredCount, ctx.ignoredCount + " ignored");
  ignored.title = tc("管理已忽略的场景 / 演员", "Manage ignored scenes and performers");
  ignored.addEventListener("click", () => ctx.onOpenIgnored());
  acts.appendChild(ignored);
  acts.appendChild(importButton(ctx, true));
  bar.appendChild(acts);
  wrap.appendChild(bar);

  if (ctx.follow.groups.length === 0) {
    const empty = el("div", "ssd-follow-empty");
    const text = el("div", "ssd-dp-state");
    text.textContent =
      ctx.follow.allCount === 0
        ? tc(
            "还没有关注的演员：在卡片演员浮窗点 ♥，或从库内收藏导入。",
            "Not following anyone yet — tap ♥ in a card's performer popover, or import your favorites.",
          )
        : tc(
            "当前源下还没有关注的演员：换个源，或从收藏导入。",
            "No followed performers on this source — switch source, or import favorites.",
          );
    empty.append(text, importButton(ctx, false));
    wrap.appendChild(empty);
    return wrap;
  }

  const needle = ctx.search.trim().toLowerCase();
  const visible = ctx.follow.groups.filter(
    (group) =>
      needle === "" ||
      group.performer.name.toLowerCase().includes(needle) ||
      groupItems(group, ctx).length > 0,
  );
  if (visible.length === 0) {
    wrap.appendChild(stateBox(tc("没有匹配的演员或场景", "No matching performers or scenes")));
    return wrap;
  }

  for (const group of visible) wrap.appendChild(groupNode(group, ctx));
  return wrap;
}

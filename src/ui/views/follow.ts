/**
 * 关注：按演员分组的新作品列表。
 *
 * 规则：
 *   · 有未读的组优先、组内未读优先；末读的组不重排（顺序由外壳每次显式动作重算）；
 *   · 组头文案矩阵：`N 部未读` / `已读` / `M 部预告`（预告不计入统计时单独成段）；
 *   · 组内只铺前「每页」条，不嵌分页；看全部走组头「详情」或尾部「查看全部」钻取（用镜像已有窗口内场景，不问源站）；
 *   · 「全部已读」二次确认，取消不改任何状态。
 */
import { tc } from "../../core/i18n";
import { appUrl } from "../../core/url";
import type { SceneItem } from "../../domain/scene";
import { matchesPerformerQuery } from "../../domain/performers";
import type { FollowGroup } from "../../domain/unread";
import { createFollowBtn } from "../components/follow-btn";
import { openDialog } from "../dialogs/base";
import { el } from "../dom";
import { ICONS } from "../icons";
import type { ViewContext } from "./context";
import { blockedBy, cardGrid, filterScenes, noLinkedBox, sceneRows, stateBox } from "./shared";

function initial(name: string): string {
  const text = name.trim();
  return text === "" ? "?" : text.slice(0, 1).toUpperCase();
}

function avatarNode(group: FollowGroup, ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-dp-fgrp-ava");
  const localId =
    group.performer.localId ?? ctx.libLocalIds?.get(group.performer.stashId.toLowerCase()) ?? "";
  const candidates: string[] = [];
  if (localId !== "") {
    candidates.push(appUrl("/performer/" + encodeURIComponent(localId) + "/image"));
  }
  const raw = group.performer.image ?? "";
  if (raw !== "") {
    const src = raw.startsWith("/") ? appUrl(raw) : raw;
    if (!candidates.includes(src)) candidates.push(src);
  }
  if (candidates.length === 0) {
    wrap.textContent = initial(group.performer.name);
    return wrap;
  }
  const img = document.createElement("img");
  img.loading = "lazy";
  img.alt = group.performer.name;
  img.src = candidates[0] ?? "";
  let nextCandidate = 1;
  img.addEventListener("error", () => {
    const next = candidates[nextCandidate];
    if (next !== undefined) {
      nextCandidate += 1;
      img.src = next;
      return;
    }
    img.remove();
    wrap.textContent = initial(group.performer.name);
  });
  wrap.appendChild(img);
  return wrap;
}

function subParts(group: FollowGroup, previewCounted: boolean): string[] {
  if (group.items.length === 0) {
    return [tc("回看期内暂无新作品", "No new releases in the lookback window")];
  }
  const readText =
    group.unread > 0
      ? tc(group.unread + " 部未读", group.unread + " unread")
      : tc("已读", "all read");
  if (previewCounted) {
    return [tc(group.items.length + " 部新作品", group.items.length + " new"), readText];
  }
  if (group.published === 0 && group.preview > 0) {
    return [tc(group.preview + " 部预告", group.preview + " preview")];
  }
  const parts = [tc(group.published + " 部新作品", group.published + " new")];
  if (group.preview > 0) {
    parts.push(tc(group.preview + " 部预告", group.preview + " preview"));
  }
  parts.push(readText);
  return parts;
}

function performerAliases(group: FollowGroup, ctx: ViewContext): readonly string[] {
  return ctx.libAliases?.get(group.performer.stashId.toLowerCase()) ?? [];
}

/** 组内场景（先搜索/标签过滤；演员名或别名命中搜索时整组保留） */
function groupItems(group: FollowGroup, ctx: ViewContext): SceneItem[] {
  const needle = ctx.search.trim().toLowerCase();
  if (
    needle !== "" &&
    matchesPerformerQuery(group.performer.name, performerAliases(group, ctx), ctx.search)
  ) {
    return group.items;
  }
  return filterScenes(group.items, ctx);
}

function confirmMarkAll(ctx: ViewContext): void {
  const body = el("div", "ssd-dlg");
  const title = el("div", "ssd-dlg-title", tc("全部标记为已读", "Mark all as read"));
  const text = el(
    "div",
    "ssd-dlg-hint",
    tc(
      "把关注页里所有新作品标记为已读？此操作会同步到其他设备。",
      "Mark every new scene on the follow page as read? This syncs to your other devices.",
    ),
  );
  const acts = el("div", "ssd-dlg-acts");
  const ok = el("button", "ssd-dp-btn primary");
  ok.type = "button";
  ok.textContent = tc("全部已读", "Mark all read");
  const cancel = el("button", "ssd-dp-btn ghost");
  cancel.type = "button";
  cancel.textContent = tc("取消", "Cancel");
  acts.append(ok, cancel);
  body.append(title, text, acts);

  const dialog = openDialog({
    label: tc("全部标记为已读", "Mark all as read"),
    body,
    className: "ssd-modal-sm ssd-confirm-dialog",
  });
  cancel.addEventListener("click", () => dialog.close());
  ok.addEventListener("click", () => {
    dialog.close();
    ctx.onFollowMarkAll();
  });
}

function importButton(ctx: ViewContext, compact: boolean): HTMLButtonElement {
  const face = ctx.follow.importFace;
  const idle = compact
    ? tc("从收藏导入", "Import favorites")
    : tc("从收藏导入关注", "Follow favorites");
  const button = el(
    "button",
    "ssd-dp-btn ghost ssd-follow-import" + (face === null ? "" : " " + face),
  );
  button.dataset.idleLabel = idle;
  button.type = "button";
  const label = ctx.follow.importLabel ?? idle;
  button.innerHTML = ICONS.heartFill + "<span></span>";
  const text = button.querySelector("span");
  if (text) text.textContent = label;
  button.disabled = face === "busy";
  if (face === "ok") button.setAttribute("aria-disabled", "true");
  if (face === "err") {
    button.title = tc(
      "关注名单没能保存到服务器，这次修改没有生效",
      "The follow list could not be saved to the server — the change did not apply",
    );
  } else if (face === "ok" && label === tc("均已关注", "Already followed")) {
    button.title = tc(
      "库内收藏均已关注，或未关联当前数据源",
      "Favorites already followed, or not linked to the current source",
    );
  } else {
    button.title = tc(
      "把库内收藏的演员（已关联当前源）加入关注",
      "Follow your library favorites that are linked to the current source",
    );
  }
  button.addEventListener("click", () => ctx.onImportFollow());
  return button;
}

function groupNode(group: FollowGroup, ctx: ViewContext): HTMLElement {
  const wrap = el("section", "ssd-dp-fgrp");
  wrap.dataset.stashId = group.performer.stashId;
  const open = ctx.follow.openKey === group.performer.stashId;
  wrap.classList.toggle("is-open", open);
  wrap.classList.toggle("has-unread", group.unread > 0);

  const head = el("div", "ssd-dp-fgrp-head");
  head.appendChild(avatarNode(group, ctx));

  const info = el("div", "ssd-dp-fgrp-info");
  const name = el("div", "ssd-dp-mini-name");
  name.textContent = group.performer.name || tc("未知演员", "Unknown");
  const sub = el("div", "ssd-dp-mini-sub ssd-dp-fgrp-sub");
  const parts = subParts(group, ctx.follow.previewCounted);
  parts.forEach((part, index) => {
    const seg = document.createElement("span");
    seg.className = "ssd-dp-fgrp-seg";
    seg.textContent = part + (index < parts.length - 1 ? " · " : "");
    sub.appendChild(seg);
    if (index < parts.length - 1) sub.appendChild(document.createElement("wbr"));
  });
  if (group.unread > 0) sub.classList.add("has-unread");
  info.append(name, sub);
  head.appendChild(info);

  const acts = el("div", "ssd-dp-fgrp-acts");
  if (group.items.length > 0) {
    const caret = el("button", "ssd-dp-fgrp-caret" + (open ? " open" : ""));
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

  const details = el("button", "ssd-dp-btn tonal");
  details.type = "button";
  details.textContent = tc("详情", "Details");
  details.addEventListener("click", (event) => {
    event.stopPropagation();
    openPerformer(group, ctx);
  });
  acts.appendChild(details);

  const unfollow = createFollowBtn({
    followed: true,
    iconOnly: true,
    onToggle: () => ctx.onFollowUnfollow(group.performer.stashId),
  });
  unfollow.el.classList.add("ssd-dp-btn", "tonal", "danger", "icon-only");
  acts.appendChild(unfollow.el);
  head.appendChild(acts);

  if (group.items.length > 0) {
    head.classList.add("is-toggle");
    head.addEventListener("click", () => ctx.onFollowToggleGroup(group.performer.stashId));
  }
  wrap.appendChild(head);

  if (!open || group.items.length === 0) return wrap;

  const body = el("div", "ssd-dp-fgrp-body");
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

  const page = items.slice(0, ctx.perPage);
  body.appendChild(ctx.mode === "list" ? sceneRows(page, ctx) : cardGrid(page, ctx));
  if (items.length > ctx.perPage) {
    const rest = items.length - ctx.perPage;
    const more = el("button", "ssd-dp-fgrp-more");
    more.type = "button";
    more.title = tc("查看全部 " + items.length + " 部", "View all " + items.length);
    const line = el("span", "ssd-dp-fgrp-more-text");
    line.appendChild(
      document.createTextNode(
        tc(
          "仅显示前 " + ctx.perPage + " 部，还有 " + rest + " 部・",
          "Showing " + ctx.perPage + " of " + items.length + " · ",
        ),
      ),
    );
    const link = el("span", "ssd-dp-fgrp-more-link");
    link.textContent = tc("查看全部 →", "View all →");
    line.appendChild(link);
    more.appendChild(line);
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      openPerformer(group, ctx);
    });
    body.appendChild(more);
  }
  wrap.appendChild(body);
  return wrap;
}

function openPerformer(group: FollowGroup, ctx: ViewContext): void {
  ctx.onOpenPerformer({
    id: group.performer.stashId,
    name: group.performer.name,
    gender: "",
    sceneCount: group.items.length,
    image: group.performer.image ?? "",
  });
}

export function renderFollowView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-follow");
  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }

  const bar = el("div", "ssd-dp-followbar");
  const count = el("span", "ssd-dp-pcount");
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

  const acts = el("div", "ssd-dp-followbar-acts");
  if (ctx.follow.unread > 0) {
    const all = el("button", "ssd-dp-btn primary icon-only ssd-dp-allread");
    all.type = "button";
    all.innerHTML = ICONS.checks;
    all.title = tc("全部标记为已读", "Mark all as read");
    all.setAttribute("aria-label", tc("全部标记为已读", "Mark all as read"));
    all.addEventListener("click", () => confirmMarkAll(ctx));
    acts.appendChild(all);
  }
  acts.appendChild(importButton(ctx, true));
  bar.appendChild(acts);
  wrap.appendChild(bar);
  wrap.appendChild(renderFollowBody(ctx));
  return wrap;
}

/** 关注页动态列表主体：导入关注成功后只替换这一块，不重建顶栏与导入按钮。 */
export function renderFollowBody(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-follow-body");
  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }
  if (ctx.noLinkedPerformers) {
    wrap.appendChild(noLinkedBox());
    return wrap;
  }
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

  const visible = ctx.follow.groups.filter(
    (group) =>
      matchesPerformerQuery(group.performer.name, performerAliases(group, ctx), ctx.search) ||
      groupItems(group, ctx).length > 0,
  );
  if (visible.length === 0) {
    wrap.appendChild(stateBox(tc("没有匹配的演员或场景", "No matching performers or scenes")));
    return wrap;
  }

  for (const group of visible) wrap.appendChild(groupNode(group, ctx));
  return wrap;
}

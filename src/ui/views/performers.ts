/** 发现演员：热门演员榜（性别偏好已在取数层剔除；TPDB 空态要说清楚） */
import { tc } from "../../core/i18n";
import { clampPage, pageCount } from "../../domain/list";
import { buildPager } from "../components/pager";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { blockedBy, stateBox } from "./shared";
import type { PerformerItem } from "../page/view-data";

function genderLabel(gender: string): string {
  switch (gender.toUpperCase()) {
    case "FEMALE":
      return tc("女", "F");
    case "MALE":
      return tc("男", "M");
    case "TRANSGENDER_FEMALE":
      return tc("跨女", "TF");
    case "TRANSGENDER_MALE":
      return tc("跨男", "TM");
    case "NON_BINARY":
      return tc("非二元", "NB");
    default:
      return tc("未知", "?");
  }
}

export function performerCard(
  performer: PerformerItem,
  ctx: ViewContext,
  mini = false,
): HTMLElement {
  const card = el("div", "ssd-perf-card" + (mini ? " mini" : ""));
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", performer.name);

  const avatar = el("div", "ssd-perf-card-avatar");
  if (performer.image !== "") {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = performer.name;
    img.src = performer.image;
    img.addEventListener("error", () => {
      img.remove();
      avatar.textContent = (performer.name || "?").slice(0, 1);
    });
    avatar.appendChild(img);
  } else {
    avatar.textContent = (performer.name || "?").slice(0, 1);
  }

  const body = el("div", "ssd-perf-card-body");
  const name = el("div", "ssd-perf-card-name");
  name.textContent = performer.name || "—";
  const meta = el("div", "ssd-perf-card-meta");
  meta.textContent = [
    genderLabel(performer.gender),
    performer.sceneCount > 0
      ? tc(performer.sceneCount + " 部", performer.sceneCount + " scenes")
      : "",
  ]
    .filter((text) => text !== "")
    .join(" · ");
  body.append(name, meta);
  card.append(avatar, body);

  const open = (): void => ctx.onOpenPerformer(performer);
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  });
  return card;
}

export function renderPerformersView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-performers");
  const blocked = blockedBy(ctx, "performers");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }
  if (ctx.degraded.performers) {
    wrap.appendChild(
      stateBox(
        ctx.tpdb
          ? tc("该源不提供热门演员榜", "This source has no trending performers")
          : tc("这个源暂时没有演员榜数据", "No performer ranking from this source yet"),
      ),
    );
    return wrap;
  }

  const items = ctx.performers ?? [];
  if (items.length === 0) {
    wrap.appendChild(stateBox(tc("这个列表还是空的", "This list is empty")));
    return wrap;
  }

  const pages = pageCount(items.length, ctx.perPage);
  const page = clampPage(ctx.page, pages);
  const start = (page - 1) * ctx.perPage;
  const grid = el("div", "ssd-perf-grid");
  for (const performer of items.slice(start, start + ctx.perPage)) {
    grid.appendChild(performerCard(performer, ctx));
  }
  wrap.appendChild(grid);
  if (pages > 1) wrap.appendChild(buildPager({ page, pages, onGo: ctx.onPage }));
  return wrap;
}

/**
 * 发现演员：本地有更新 / 共同出演 / 热门演员榜。
 *
 * 前两个子源的数据都在外壳里按 latest 场景派生（域规则在 domain/performers.ts）；
 * 这里只负责排序、分页、卡片与空态。热门榜仍取源站榜单，不分页（名次有意义）。
 */
import { tc } from "../../core/i18n";
import { appUrl } from "../../core/url";
import { clampPage, pageCount } from "../../domain/list";
import {
  type CoStarGroup,
  type PerformerSceneGroup,
  type PerformerTab,
  TRENDING_POOL,
  TRENDING_SHOW,
} from "../../domain/performers";
import { buildPager } from "../components/pager";
import { el } from "../dom";
import { ICONS } from "../icons";
import type { PerformerItem } from "../page/view-data";
import type { ViewContext } from "./context";
import { blockedBy, loadingBox, stateBox, subtabs } from "./shared";

/** 搜索命中时一次铺完的上限（原版 SEL_MAX） */
const SEARCH_LIMIT = 96;
/** 子 tab 与网格之间那行的分页是窄屏补位，宽屏只留底部 */
const NARROW_ONLY = "ssd-dp-headrow-pager is-narrow-only";

export function genderLabel(gender: string): string {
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

/** 原版性别符号的路径（buildPerfHead 的性别行用） */
const GENDER_ICON: Record<string, string> = {
  FEMALE: '<g><circle cx="12" cy="9" r="4.5"/><path d="M12 13.5v7"/><path d="M9 17.5h6"/></g>',
  MALE: '<g><circle cx="10" cy="14" r="4.5"/><path d="M13.2 10.8L20 4"/><path d="M14 4h6v6"/></g>',
  TRANSGENDER_FEMALE:
    '<g><circle cx="12" cy="11" r="4"/><path d="M12 15v6"/><path d="M9.5 18.5h5"/>' +
    '<path d="M9.1 8.1L5 4"/><path d="M5 4h3.5M5 4v3.5"/></g>',
  TRANSGENDER_MALE:
    '<g><circle cx="10" cy="14" r="4"/><path d="M12.8 11.2L20 4"/><path d="M14 4h6v6"/>' +
    '<path d="M14.5 9.5l3 3"/></g>',
  NON_BINARY: '<g><circle cx="12" cy="12" r="4"/><path d="M12 3v5"/><path d="M12 16v5"/></g>',
};

/** 性别符号（13px 描边）：女粉 / 男蓝 / 跨性别与非二元紫；没有 SVG 的枚举返回 null */
export function genderIcon(gender: string): HTMLElement | null {
  const upper = String(gender ?? "").toUpperCase();
  const body = GENDER_ICON[upper];
  if (body === undefined) return null;
  const hue = upper === "FEMALE" ? "gm-f" : upper === "MALE" ? "gm-m" : "gm-x";
  const wrap = el("span", "ssd-dp-gm " + hue);
  wrap.title = upper;
  wrap.innerHTML =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    body +
    "</svg>";
  return wrap;
}

export interface PerformerCardOptions {
  /** 总览模块里的卡（is-module 更窄） */
  module?: boolean;
  /** 「发现演员」视图与总览演员小卡的多选态 */
  selectable?: boolean;
  sub?: string | Node;
  badge?: string;
  badgeTitle?: string;
  badgeKind?: "co" | "hot";
  /** 新作全都读过：角标转中性色 */
  badgeRead?: boolean;
  followed?: boolean;
  image?: string;
  onOpen?: () => void;
}

export function performerCard(
  performer: PerformerItem,
  ctx: ViewContext,
  options: PerformerCardOptions = {},
): HTMLElement {
  const classes = ["ssd-dp-mini"];
  if (options.module === true) classes.push("is-module");
  if (options.followed === true) classes.push("is-followed");
  const selectable = options.selectable === true;
  const selected = selectable && ctx.isSelectedPerformer(performer);
  if (selectable && ctx.selecting) classes.push("is-selecting");
  if (selected) classes.push("is-selected");
  const card = el("div", classes.join(" "));
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", performer.name);
  if (selectable) {
    card.dataset.perfId = performer.id;
    card.dataset.perfName = performer.name;
    card.dataset.perfGender = performer.gender;
    card.dataset.perfCount = String(performer.sceneCount);
    if (performer.rank !== undefined) card.dataset.perfRank = String(performer.rank);
  }

  const avatar = el("div", "ssd-dp-mini-ava");
  const source = options.image ?? performer.image;
  if (source !== "") {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = performer.name;
    img.src = source;
    img.addEventListener("error", () => {
      img.remove();
      avatar.textContent = (performer.name || "?").slice(0, 1);
    });
    avatar.appendChild(img);
  } else {
    avatar.textContent = (performer.name || "?").slice(0, 1);
  }
  if (options.followed === true) {
    const heart = el("span", "ssd-mini-heart", ICONS.heartFill);
    heart.setAttribute("aria-hidden", "true");
    avatar.appendChild(heart);
  }

  const body = el("div", "ssd-dp-mini-body");
  const name = el("div", "ssd-dp-mini-name");
  name.textContent = performer.name || "—";
  const sub = el("div", "ssd-dp-mini-sub");
  if (options.sub !== undefined) {
    if (typeof options.sub === "string") sub.textContent = options.sub;
    else sub.appendChild(options.sub);
  } else {
    sub.textContent = [
      genderLabel(performer.gender),
      performer.sceneCount > 0
        ? tc(performer.sceneCount + " 部", performer.sceneCount + " scenes")
        : "",
    ]
      .filter((text) => text !== "")
      .join(" · ");
  }
  body.append(name, sub);
  card.append(avatar, body);

  if (selectable) {
    const check = el("span", "ssd-mini-check");
    check.setAttribute("aria-hidden", "true");
    card.appendChild(check);
  }

  if (options.badge !== undefined) {
    const badge = el(
      "span",
      "ssd-dp-mini-badge" + (options.badgeKind ? " " + options.badgeKind : ""),
    );
    if (options.badgeRead === true) badge.classList.add("is-read");
    badge.textContent = options.badge;
    if (options.badgeTitle !== undefined) badge.title = options.badgeTitle;
    card.appendChild(badge);
  }

  const open = options.onOpen ?? ((): void => ctx.onOpenPerformer(performer));
  const activate = (): void => {
    if (selectable && ctx.selecting) {
      const img = card.querySelector<HTMLImageElement>(".ssd-dp-mini-ava img");
      ctx.onToggleSelectPerformer({ ...performer, image: img?.src ?? performer.image });
      return;
    }
    open();
  };
  card.addEventListener("click", activate);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    activate();
  });
  return card;
}

/** 「最新 <日期>」：日期整体不可断行 */
export function latestSub(date: string): Node {
  const frag = document.createDocumentFragment();
  frag.append(tc("最新 ", "last "), el("span", "ssd-dp-nw", date || "—"));
  return frag;
}

/** 共演副标题：只负责「和谁」，类型由角标交代 */
export function coSub(group: CoStarGroup): string {
  const first = group.coWith[0];
  if (first === undefined) return tc("共同出演", "Co-star");
  const more = group.coWith.length - 1;
  return more > 0
    ? tc("与 " + first.name + " +" + more, "with " + first.name + " +" + more)
    : tc("与 " + first.name, "with " + first.name);
}

/** 头像后补：镜像只有 id/名字/性别，按需批量补图（视图挂载前写入，不能依赖 isConnected） */
export function applyCardImage(card: HTMLElement | undefined, name: string, url: string): void {
  if (card === undefined) return;
  const avatar = card.querySelector(".ssd-dp-mini-ava");
  if (avatar === null) return;
  let img = avatar.querySelector("img");
  if (img === null) {
    img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    avatar.replaceChildren(img);
  }
  img.alt = name;
  img.onerror = () => {
    const host = img.parentElement;
    if (host !== null) host.textContent = (name || "?").slice(0, 1);
  };
  img.src = url;
}

export function renderPerformersView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-performers");
  const headrow = el("div", "ssd-dp-headrow");
  headrow.appendChild(
    subtabs<PerformerTab>(
      [
        { id: "local", label: tc("本地有更新", "Local") },
        { id: "co", label: tc("共同出演", "Co-starred") },
        { id: "hot", label: tc("热门演员榜", "Trending") },
      ],
      ctx.perfSrc,
      ctx.onPerfSrc,
    ),
  );
  wrap.appendChild(headrow);

  if (ctx.perfSrc === "hot") return renderHotTab(wrap, ctx);
  return renderDerivedTab(wrap, headrow, ctx);
}

/**
 * 榜单池 → 展示用的那批（原版 `trendingPerfMinis` 同口径）：
 * 已忽略 / 已在库的从榜上摘掉、后面的顶上来，但**角标保留原始名次**
 * （所以会跳号，例如 #27 出现在第 3 张是正常的）。
 */
export function trendingPool(ctx: ViewContext, limit: number): PerformerItem[] {
  const out: PerformerItem[] = [];
  for (const performer of (ctx.performers ?? []).slice(0, TRENDING_POOL)) {
    if (out.length >= limit) break;
    if (ctx.libIds?.has(performer.id) === true) continue;
    if (ctx.isIgnoredPerformer(performer.id)) continue;
    out.push(performer);
  }
  return out;
}

/** 热门演员榜：固定一屏，不分页，角标带原始位次 */
function renderHotTab(wrap: HTMLElement, ctx: ViewContext): HTMLElement {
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
  if ((ctx.performers ?? []).length === 0) {
    wrap.appendChild(stateBox(tc("这个列表还是空的", "This list is empty")));
    return wrap;
  }
  const grid = el("div", "ssd-perf-grid mini");
  for (const performer of trendingPool(ctx, TRENDING_SHOW)) {
    grid.appendChild(
      performerCard(performer, ctx, {
        selectable: true,
        sub: tc((performer.sceneCount || 0) + " 部作品", (performer.sceneCount || 0) + " scenes"),
        badge: tc("热门榜 #" + (performer.rank ?? "?"), "#" + (performer.rank ?? "?")),
        badgeKind: "hot",
        badgeTitle: tc(
          "热门榜第 " + (performer.rank ?? "?") + " 位",
          "Trending #" + (performer.rank ?? "?"),
        ),
        // 榜单演员都不在库：开演员详情弹窗，场景按 id 问源站
        onOpen: () => ctx.onOpenPerformerModal(performer, null),
      }),
    );
  }
  wrap.appendChild(grid);
  return wrap;
}

/** 本地有更新 / 共同出演：最新场景派生 + 按「每页」分页 */
function renderDerivedTab(wrap: HTMLElement, headrow: HTMLElement, ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }
  if (ctx.performerGroups === null || ctx.coStars === null) {
    wrap.appendChild(loadingBox());
    return wrap;
  }

  const local = ctx.perfSrc === "local";
  const all: (PerformerSceneGroup | CoStarGroup)[] = local ? ctx.performerGroups : ctx.coStars;
  const needle = ctx.search.trim().toLowerCase();
  const matched =
    needle === "" ? all : all.filter((group) => group.name.toLowerCase().includes(needle));
  const paged = needle === "";
  const capped = paged ? matched : matched.slice(0, SEARCH_LIMIT);

  if (capped.length === 0) {
    wrap.appendChild(
      stateBox(
        local
          ? ctx.performerPreviewOnly
            ? tc("仅有预告内容（未计入统计）", "Preview-only releases (not counted in stats)")
            : tc("回看期内没有新作品", "No new releases in the lookback window")
          : tc("暂无可发现的演员", "No performers to discover"),
      ),
    );
    return wrap;
  }

  const pages = paged ? pageCount(capped.length, ctx.perPage) : 1;
  const page = paged ? clampPage(ctx.page, pages) : 1;
  const start = paged ? (page - 1) * ctx.perPage : 0;
  const shown = paged ? capped.slice(start, start + ctx.perPage) : capped;

  if (paged && pages > 1) {
    const top = el("div", NARROW_ONLY);
    top.appendChild(buildPager({ page, pages, count: false, onGo: ctx.onPage }));
    headrow.appendChild(top);
  }

  const grid = el("div", "ssd-perf-grid mini");
  const cards = new Map<string, HTMLElement>();
  for (const group of shown) {
    let card: HTMLElement;
    const performer: PerformerItem = {
      id: group.id,
      name: group.name,
      gender: group.gender,
      sceneCount: group.count,
      image: "",
      ...(local ? {} : { coWith: (group as CoStarGroup).coWith }),
    };
    const followed = ctx.isFollowed({ id: group.id, name: group.name, gender: group.gender });
    card = performerCard(performer, ctx, {
      selectable: true,
      ...(local
        ? {
            sub: latestSub((group as PerformerSceneGroup).newest),
            badge: tc("新作 " + group.count, group.count + " new"),
            badgeTitle: tc(group.count + " 部新作品", group.count + " new"),
            badgeRead: group.scenes.every((scene) => ctx.isReadScene(scene)),
          }
        : {
            sub: coSub(group as CoStarGroup),
            badge: (group as CoStarGroup).fallback
              ? tc("补充共演", "Co-star+")
              : tc("共同出演", "Co-star"),
            badgeKind: "co" as const,
          }),
      followed,
      onOpen: () => {
        const img = card.querySelector<HTMLImageElement>(".ssd-dp-mini-ava img");
        const item = { ...performer, image: img?.src ?? "" };
        // 本地有更新有库内档案 → 钻取页；共同出演不在库 → 演员详情弹窗
        if (local) ctx.onOpenPerformerScenes(item, group.scenes.slice());
        else ctx.onOpenPerformerModal(item, group.scenes.slice());
      },
    });
    cards.set(group.id, card);
    grid.appendChild(card);
  }
  wrap.appendChild(grid);

  if (local) {
    // 本地有更新：直接读库内头像，不向源站查
    for (const group of shown) {
      const localId = ctx.libLocalIds?.get(group.id.toLowerCase());
      if (localId === undefined || localId === "") continue;
      applyCardImage(
        cards.get(group.id),
        group.name,
        appUrl(`/performer/${encodeURIComponent(localId)}/image`),
      );
    }
  } else {
    // 共同出演是外部演员：镜像只有 id/名字/性别，按需批量补源站头像
    const ids = shown.filter((group) => group.id !== "").map((group) => group.id);
    void ctx.performerImages(ids).then((map) => {
      for (const group of shown) {
        const url = map[group.id];
        if (url !== undefined && url !== "") applyCardImage(cards.get(group.id), group.name, url);
      }
    });
  }

  if (!paged && matched.length > SEARCH_LIMIT) {
    wrap.appendChild(
      stateBox(
        tc(
          "命中 " + matched.length + " 位，此处只列前 " + SEARCH_LIMIT + " 位，请细化关键词",
          matched.length + " matches — showing the first " + SEARCH_LIMIT + "; narrow the keyword",
        ),
      ),
    );
  }
  if (paged && pages > 1) {
    wrap.appendChild(buildPager({ page, pages, count: false, dock: true, onGo: ctx.onPage }));
  }
  return wrap;
}

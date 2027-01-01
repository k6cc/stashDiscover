/**
 * 发现演员：本地有更新 / 共同出演 / 热门演员榜。
 *
 * 前两个子源的数据都在外壳里按 latest 场景派生（域规则在 domain/performers.ts）；
 * 这里只负责排序、分页、卡片与空态。热门榜取源站榜单，本地过滤后按发现页「每页」偏好分页。
 */
import { tc } from "../../core/i18n";
import { ageFromBirth, countryIso } from "../../domain/format";
import { appUrl } from "../../core/url";
import { clampPage, pageCount } from "../../domain/list";
import {
  type CoStarGroup,
  matchesPerformerQuery,
  type PerformerSceneGroup,
  type PerformerSortKey,
  type PerformerTab,
} from "../../domain/performers";
import { buildPager } from "../components/pager";
import { el } from "../dom";
import { ICONS } from "../icons";
import type { PerformerItem } from "../page/view-data";
import type { ViewContext } from "./context";
import {
  blockedBy,
  coStarStatusBox,
  createListColumnsMenu,
  type ListColumnDef,
  loadingBox,
  noLinkedBox,
  stateBox,
  subtabs,
} from "./shared";

function topPagerClass(ctx: ViewContext): string {
  return ctx.mode !== "list" && ctx.csize === 0
    ? "ssd-dp-headrow-pager is-narrow-only"
    : "ssd-dp-headrow-pager";
}

function appendTopPerformerPager(
  ctx: ViewContext,
  headrow: HTMLElement,
  page: number,
  pages: number,
  total: number,
): void {
  const top = el("div", topPagerClass(ctx));
  top.appendChild(
    buildPager({
      page,
      pages,
      total,
      totalLabel: (count) => tc("共 " + count + " 位", count + " performers"),
      buttons: pages > 1,
      onGo: ctx.onPage,
    }),
  );
  headrow.appendChild(top);
}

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
    '<svg class="gender-icon" data-gender="' +
    upper +
    '" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    body +
    "</svg>";
  return wrap;
}

/** 共同出演封面徽章图案：两个圆横向摆放相交 */
const CO_BADGE_ICON =
  '<svg class="ssd-dp-mini-badge-svg" viewBox="0 0 24 14" fill="none" stroke="currentColor" ' +
  'stroke-width="2.2" aria-hidden="true"><circle cx="9" cy="7" r="4.2"/>' +
  '<circle cx="15" cy="7" r="4.2"/></svg>';

/** 共同出演角标：所有档位统一用「双圆相交 + 同场数」 */
export function coBadgeOptions(group: CoStarGroup): {
  badge: string;
  badgeIcon: string;
  badgeTitle: string;
  badgeKind: "co" | "co-plus";
} {
  const prefix = group.fallback ? tc("补充共演", "Co-star+") : tc("共同出演", "Co-starred");
  return {
    badge: String(group.count),
    badgeIcon: CO_BADGE_ICON,
    badgeTitle: prefix + tc(" · 同场 " + group.count + " 部", " · " + group.count + " scenes"),
    badgeKind: group.fallback ? "co-plus" : "co",
  };
}

export interface PerformerCardOptions {
  /** 总览模块里的卡（is-module 更窄） */
  module?: boolean;
  /** 「发现演员」视图与总览演员小卡的多选态 */
  selectable?: boolean;
  sub?: string | Node;
  badge?: string;
  /** 徽章内前置图案（如共同出演的两圆相交） */
  badgeIcon?: string;
  badgeTitle?: string;
  badgeKind?: "co" | "co-plus" | "hot";
  /** 新作全都读过：角标转中性色 */
  badgeRead?: boolean;
  /** 热门榜里已在库的演员：中/大卡左上角徽章区叠放「在库中」，小卡显示左上角回形针 */
  inLibrary?: boolean;
  followed?: boolean;
  image?: string;
  /** 打开时回传带当前头像的条目（大档封面 / 小卡头像 / 列表缩略图都适用） */
  onOpen?: (item: PerformerItem) => void;
}

function paintImageHost(host: HTMLElement, name: string, source: string): void {
  if (source === "") {
    host.textContent = (name || "?").slice(0, 1);
    return;
  }
  const img = document.createElement("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = name;
  img.src = source;
  img.addEventListener("error", () => {
    img.remove();
    host.prepend((name || "?").slice(0, 1));
  });
  host.replaceChildren(img);
}

function cardImageHost(node: HTMLElement): HTMLElement | null {
  return node.querySelector<HTMLElement>(".ssd-dp-mini-ava, .ssd-dp-mini-pic, .ssd-perf-row-pic");
}

/** 卡片 / 列表行当前已加载的头像地址（点击打开时随条目回传） */
export function cardImageSrc(node: HTMLElement | null | undefined): string {
  return (
    node?.querySelector<HTMLImageElement>(
      ".ssd-dp-mini-ava > img, .ssd-dp-mini-pic > img, .ssd-perf-row-pic > img",
    )?.src ?? ""
  );
}

function posterMeta(performer: PerformerItem): HTMLElement | null {
  const age = ageFromBirth(performer.birthdate ?? "");
  const iso = countryIso(performer.country ?? "");
  if (age === null && iso === "") return null;
  const meta = el("div", "ssd-mini-meta");
  if (age !== null) {
    const ageEl = el("span", "ssd-mini-meta-age performer-card__age", tc(age + " 岁", age + " yo"));
    ageEl.title = tc("年龄 " + age + " 岁", "Age " + age);
    meta.appendChild(ageEl);
  }
  if (iso !== "") {
    const flag = el("span", "ssd-mini-meta-flag");
    flag.title = performer.country ?? iso;
    // 复用 Stash 原生国旗类名（fi + fi-<iso>），方便主题统一覆盖
    const fi = el("span", "performer-card__country-flag fi fi-" + iso.toLowerCase());
    fi.setAttribute("aria-label", iso);
    flag.appendChild(fi);
    meta.appendChild(flag);
  }
  return meta;
}

export function performerCard(
  performer: PerformerItem,
  ctx: ViewContext,
  options: PerformerCardOptions = {},
): HTMLElement {
  // 中档 / 大档共用原生演员卡布局（2:3 封面 + 底部信息区）；中档 `.is-sm` 为缩小版
  const poster = ctx.csize >= 1;
  const medium = ctx.csize === 1;
  const classes = ["ssd-dp-mini"];
  if (options.module === true) classes.push("is-module");
  if (poster) classes.push("is-poster");
  if (medium) classes.push("is-sm");
  if (options.followed === true) classes.push("is-followed");
  const selectable = options.selectable === true;
  const selected = selectable && ctx.isSelectedPerformer(performer);
  if (selectable && ctx.selecting) classes.push("is-selecting");
  if (selected) classes.push("is-selected");
  if (poster) {
    // 同步复用 Stash 原生演员卡类名，方便第三方主题按原生选择器适配
    classes.push("performer-card", "grid-card", "card");
  }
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

  const source = options.image ?? performer.image;
  if (poster) {
    // 中档 / 大档：原生 Stash 演员卡（2:3 封面 + 底部信息区）
    const pic = el("div", "ssd-dp-mini-pic thumbnail-section");
    paintImageHost(pic, performer.name, source);
    pic.querySelector<HTMLImageElement>(":scope > img")?.classList.add("performer-card-image");
    const meta = posterMeta(performer);
    if (meta !== null) pic.appendChild(meta);
    card.appendChild(pic);
  } else {
    const avatar = el("div", "ssd-dp-mini-ava");
    paintImageHost(avatar, performer.name, source);
    if (options.followed === true) {
      const heart = el("span", "ssd-mini-heart", ICONS.heartFill);
      heart.setAttribute("aria-hidden", "true");
      avatar.appendChild(heart);
    }
    card.appendChild(avatar);
  }
  if (poster && options.followed === true) {
    const heart = el("span", "ssd-mini-heart", ICONS.heartFill);
    heart.setAttribute("aria-hidden", "true");
    card.appendChild(heart);
  }
  const isLocalPerformer =
    ctx.libLocalIds?.has(performer.id.toLowerCase()) === true ||
    ctx.libIds?.has(performer.id) === true;
  if (poster && isLocalPerformer && ctx.onToggleFollowPerformer !== undefined) {
    // 桌面端悬停中/大卡头像时，在已关注爱心同一位置显示中性色快捷关注按钮；
    // 仅在支持悬停的精确指针设备上由 CSS 显示（移动端无悬停逻辑，不显示）。
    const quick = el(
      "button",
      "ssd-mini-qfollow favorite-button" +
        (options.followed === true ? " is-on favorite" : " not-favorite"),
    );
    quick.type = "button";
    const paintQuick = (on: boolean): void => {
      quick.classList.toggle("is-on", on);
      quick.classList.toggle("favorite", on);
      quick.classList.toggle("not-favorite", !on);
      quick.innerHTML = on ? ICONS.heartFill : ICONS.follow;
      const label = on
        ? tc("取消关注这位演员", "Unfollow this performer")
        : tc("关注这位演员", "Follow this performer");
      quick.title = label;
      quick.setAttribute("aria-label", label);
    };
    paintQuick(options.followed === true);
    quick.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (quick.disabled || card.classList.contains("is-selecting")) return;
      quick.disabled = true;
      void Promise.resolve(ctx.onToggleFollowPerformer?.(performer))
        .then((on) => {
          if (quick.isConnected) paintQuick(on === true);
        })
        .catch(() => {
          // 失败保持原状态；外壳负责提示
        })
        .finally(() => {
          quick.disabled = false;
        });
    });
    card.appendChild(quick);
  }

  const body = el("div", "ssd-dp-mini-body" + (poster ? " card-section" : ""));
  const name = el("div", "ssd-dp-mini-name" + (poster ? " card-section-title flex-aligned" : ""));
  if (poster) {
    const icon = genderIcon(performer.gender);
    if (icon !== null) name.appendChild(icon);
    const text = el("span", "ssd-dp-mini-name-text performer-name");
    text.textContent = performer.name || "—";
    name.appendChild(text);
  } else {
    name.textContent = performer.name || "—";
  }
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
  card.appendChild(body);

  if (selectable) {
    const check = el("span", "ssd-mini-check");
    check.setAttribute("aria-hidden", "true");
    card.appendChild(check);
  }

  const makeBadge = (): HTMLElement => {
    const badge = el(
      "span",
      "ssd-dp-mini-badge" + (options.badgeKind ? " " + options.badgeKind : ""),
    );
    if (options.badgeRead === true) badge.classList.add("is-read");
    if (options.badgeIcon !== undefined) {
      badge.classList.add("has-ico");
      const ico = el("span", "ssd-dp-mini-badge-ico");
      ico.innerHTML = options.badgeIcon;
      badge.appendChild(ico);
    }
    badge.appendChild(document.createTextNode(options.badge ?? ""));
    if (options.badgeTitle !== undefined) badge.title = options.badgeTitle;
    return badge;
  };
  if (options.badge !== undefined || options.inLibrary === true) {
    if (poster) {
      const stack = el("div", "ssd-dp-mini-badges");
      if (options.badge !== undefined) stack.appendChild(makeBadge());
      if (options.inLibrary === true) {
        const libBadge = el("span", "ssd-dp-mini-badge inlib", tc("在库中", "In library"));
        libBadge.title = tc("库里有这位演员", "This performer is in your library");
        stack.appendChild(libBadge);
      }
      card.appendChild(stack);
    } else {
      if (options.badge !== undefined) card.appendChild(makeBadge());
      if (options.inLibrary === true) {
        const clip = el("span", "ssd-perf-libclip");
        clip.innerHTML = ICONS.paperclip;
        clip.title = tc("库里有这位演员", "This performer is in your library");
        clip.setAttribute("role", "img");
        clip.setAttribute("aria-label", tc("在库中", "In library"));
        card.appendChild(clip);
      }
    }
  }

  const open = options.onOpen ?? ((item: PerformerItem): void => ctx.onOpenPerformer(item));
  const currentItem = (): PerformerItem => {
    const image = cardImageSrc(card);
    return image === "" ? performer : { ...performer, image };
  };
  const activate = (): void => {
    if (card.classList.contains("is-selecting")) {
      ctx.onToggleSelectPerformer(currentItem());
      return;
    }
    open(currentItem());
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
  const host = cardImageHost(card);
  if (host === null) return;
  let img = host.querySelector<HTMLImageElement>(":scope > img");
  if (img === null) {
    img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    // 去掉占位首字等文本节点，但保留年龄/国旗元信息；只补头像不能整块替换
    for (const node of [...host.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) node.remove();
    }
    host.prepend(img);
  }
  if (host.classList.contains("ssd-dp-mini-pic")) {
    img.classList.add("performer-card-image");
  }
  img.alt = name;
  img.onerror = () => {
    const parent = img?.parentElement;
    if (parent != null) {
      img.remove();
      parent.prepend((name || "?").slice(0, 1));
    }
  };
  if (img.getAttribute("src") !== url) img.src = url;
}

/** 别名单元格 / 列表行文本：多个别名逗号拼接，空值显示破折号 */
function aliasText(aliases: readonly string[] | undefined): string {
  return (aliases ?? [])
    .map((alias) => alias.trim())
    .filter((alias) => alias !== "")
    .join(", ");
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

  if (ctx.perfSrc === "hot") return renderHotTab(wrap, headrow, ctx);
  return renderDerivedTab(wrap, headrow, ctx);
}

/**
 * 榜单池 → 展示用的那批：
 * 只剔除已忽略演员（已在库的仍保留，另标「在库中」徽章），**角标保留原始名次**
 * （所以会跳号）。不传 limit 返回全部。
 */
export function trendingPool(ctx: ViewContext, limit = Number.POSITIVE_INFINITY): PerformerItem[] {
  const out: PerformerItem[] = [];
  for (const performer of ctx.performers ?? []) {
    if (out.length >= limit) break;
    if (ctx.isIgnoredPerformer(performer.id)) continue;
    out.push(performer);
  }
  return out;
}

export function isPerformerInLibrary(ctx: ViewContext, performer: PerformerItem): boolean {
  return (
    ctx.libLocalIds?.has(performer.id.toLowerCase()) === true ||
    ctx.libIds?.has(performer.id) === true
  );
}

export function inLibraryTag(): HTMLElement {
  const tag = el("span", "ssd-perf-inlib", tc("在库中", "In library"));
  tag.title = tc("库里有这位演员", "This performer is in your library");
  return tag;
}

interface PerformerRowEntry {
  performer: PerformerItem;
  followed?: boolean;
  count: number;
  latest?: string;
  coWith?: string;
  rank?: number;
  owned?: boolean;
  onOpen: (item: PerformerItem) => void;
}

const PERF_LIST_COLUMNS_KEY = "ssd3:perfListColumns";

/** 发现演员三个子 tab 各自独立保存字段开关，避免互相覆盖 */
export function perfListColumnsStorageKey(tab: PerformerTab): string {
  return `${PERF_LIST_COLUMNS_KEY}:${tab}`;
}
const PERF_COL_IMAGE: ListColumnDef = { name: "image", zh: "图片", en: "Image" };
const PERF_COL_NAME: ListColumnDef = { name: "name", zh: "名称", en: "Name", locked: true };
const PERF_COL_FOLLOW: ListColumnDef = { name: "follow", zh: "关注", en: "Following" };
const PERF_COL_ALIASES: ListColumnDef = { name: "aliases", zh: "别名", en: "Aliases" };
const PERF_COL_GENDER: ListColumnDef = { name: "gender", zh: "性别", en: "Gender" };
const PERF_COL_BIRTH: ListColumnDef = { name: "birth", zh: "出生", en: "Birth" };
const PERF_COL_AGE: ListColumnDef = { name: "age", zh: "年龄", en: "Age" };
const PERF_COL_COUNTRY: ListColumnDef = { name: "country", zh: "国家", en: "Country" };
const PERF_COL_HEIGHT: ListColumnDef = { name: "height", zh: "身高", en: "Height" };
const PERF_COL_WORKS: ListColumnDef = { name: "works", zh: "作品", en: "Scenes" };
const PERF_COL_LATEST: ListColumnDef = { name: "latest", zh: "最新", en: "Newest" };
const PERF_COL_CO: ListColumnDef = { name: "co", zh: "共演", en: "Co-starred" };
const PERF_COL_RANK: ListColumnDef = { name: "rank", zh: "热门榜", en: "Rank" };

/** 由本地库出生日期计算周岁；缺失或非法返回 null（纯本地计算，不发请求） */
function ageFromBirthdate(raw: string | undefined): number | null {
  const matched = /^(\d{4})-(\d{2})-(\d{2})/.exec((raw ?? "").trim());
  if (matched === null) return null;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const birth = new Date(year, month - 1, day);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - year;
  if (
    now.getMonth() < birth.getMonth() ||
    (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())
  ) {
    age -= 1;
  }
  return age >= 0 && age < 130 ? age : null;
}

function sortHotPerformers(
  pool: readonly PerformerItem[],
  sort: PerformerSortKey,
  ctx: ViewContext,
): PerformerItem[] {
  const out = pool.slice();
  const sourceOrder = new Map(pool.map((performer, index) => [performer.id, index]));
  const bySource = (a: PerformerItem, b: PerformerItem): number =>
    (sourceOrder.get(a.id) ?? 0) - (sourceOrder.get(b.id) ?? 0);
  const ageOf = (performer: PerformerItem): number | null => ageFromBirthdate(performer.birthdate);
  const countryOf = (performer: PerformerItem): string =>
    perfDisplayCountry(performer.country).trim();
  switch (sort) {
    case "name":
      out.sort((a, b) => a.name.localeCompare(b.name));
      break;
    case "works-desc":
      out.sort((a, b) => (b.sceneCount || 0) - (a.sceneCount || 0) || a.name.localeCompare(b.name));
      break;
    case "age-asc":
      out.sort((a, b) => {
        const left = ageOf(a);
        const right = ageOf(b);
        if (left === null && right === null) return bySource(a, b);
        if (left === null) return 1;
        if (right === null) return -1;
        return left - right || bySource(a, b);
      });
      break;
    case "country-asc":
      out.sort((a, b) => {
        const left = countryOf(a);
        const right = countryOf(b);
        if (left === "" && right === "") return bySource(a, b);
        if (left === "") return 1;
        if (right === "") return -1;
        return left.localeCompare(right) || bySource(a, b);
      });
      break;
    case "inlib":
      out.sort((a, b) => {
        const left = isPerformerInLibrary(ctx, a) ? 1 : 0;
        const right = isPerformerInLibrary(ctx, b) ? 1 : 0;
        return right - left || bySource(a, b);
      });
      break;
    case "not-inlib":
      out.sort((a, b) => {
        const left = isPerformerInLibrary(ctx, a) ? 1 : 0;
        const right = isPerformerInLibrary(ctx, b) ? 1 : 0;
        return left - right || bySource(a, b);
      });
      break;
    default:
      break;
  }
  return out;
}

function sortDerivedGroups<T extends PerformerSceneGroup | CoStarGroup>(
  groups: readonly T[],
  sort: PerformerSortKey,
  local: boolean,
  ctx: ViewContext,
): T[] {
  const out = groups.slice();
  const byName = (a: T, b: T): number => a.name.localeCompare(b.name);
  const ageOf = (group: T): number => {
    const raw = local
      ? ctx.libMeta?.get(group.id.toLowerCase())?.birthdate
      : (group as CoStarGroup).birthdate;
    const age = ageFromBirthdate(raw);
    return age === null ? Number.POSITIVE_INFINITY : age;
  };
  const countryOf = (group: T): string => {
    const raw = local
      ? ctx.libMeta?.get(group.id.toLowerCase())?.country
      : (group as CoStarGroup).country;
    return perfDisplayCountry(raw).trim();
  };
  const followedOf = (group: T): number =>
    ctx.isFollowed({ id: group.id, name: group.name, gender: group.gender }) ? 0 : 1;
  const worksOf = (group: T): number => {
    if (!local) return group.count;
    const meta = ctx.libMeta?.get(group.id.toLowerCase());
    return meta?.sceneTotal ?? group.count;
  };
  switch (sort) {
    case "name":
      out.sort(byName);
      break;
    case "age-asc":
      out.sort((a, b) => {
        const left = ageOf(a);
        const right = ageOf(b);
        if (left !== right) {
          if (left === Number.POSITIVE_INFINITY) return 1;
          if (right === Number.POSITIVE_INFINITY) return -1;
          return left - right;
        }
        return byName(a, b);
      });
      break;
    case "country-asc":
      out.sort((a, b) => {
        const left = countryOf(a);
        const right = countryOf(b);
        if (left === "" && right === "") return byName(a, b);
        if (left === "") return 1;
        if (right === "") return -1;
        return left.localeCompare(right) || byName(a, b);
      });
      break;
    case "followed":
      out.sort(
        (a, b) =>
          followedOf(a) - followedOf(b) ||
          b.count - a.count ||
          b.newest.localeCompare(a.newest) ||
          byName(a, b),
      );
      break;
    case "new-desc":
    case "count-desc":
      out.sort((a, b) => b.count - a.count || b.newest.localeCompare(a.newest) || byName(a, b));
      break;
    case "latest-desc":
      out.sort((a, b) => b.newest.localeCompare(a.newest) || b.count - a.count || byName(a, b));
      break;
    case "works-desc":
      out.sort((a, b) => worksOf(b) - worksOf(a) || b.count - a.count || byName(a, b));
      break;
    case "co-desc":
      out.sort((a, b) => {
        const left = (b as CoStarGroup).coWith?.length ?? 0;
        const right = (a as CoStarGroup).coWith?.length ?? 0;
        return left - right || b.count - a.count || byName(a, b);
      });
      break;
    case "default":
    default:
      break;
  }
  return out;
}

function perfDisplayCountry(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!/^[a-z]{2}$/i.test(value)) return value;
  const code = value.toUpperCase();
  try {
    const zh = new Intl.DisplayNames(["zh-Hans"], { type: "region" }).of(code) ?? code;
    const en = new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
    return tc(zh, en);
  } catch {
    return code;
  }
}

function perfListColumns(tab: PerformerTab): ListColumnDef[] {
  const count: ListColumnDef =
    tab === "local"
      ? { name: "count", zh: "新作", en: "New" }
      : tab === "co"
        ? { name: "count", zh: "同场", en: "Together" }
        : { name: "count", zh: "作品", en: "Scenes" };
  const cols = [PERF_COL_IMAGE, PERF_COL_NAME];
  if (tab === "local") cols.push(PERF_COL_FOLLOW);
  cols.push(PERF_COL_ALIASES, PERF_COL_GENDER);
  if (tab === "local") {
    cols.push(
      PERF_COL_BIRTH,
      PERF_COL_AGE,
      PERF_COL_COUNTRY,
      PERF_COL_HEIGHT,
      count,
      PERF_COL_WORKS,
      PERF_COL_LATEST,
    );
  } else if (tab === "hot") {
    cols.push(PERF_COL_AGE, PERF_COL_COUNTRY, count, PERF_COL_RANK);
  } else {
    cols.push(PERF_COL_AGE, PERF_COL_COUNTRY, count, PERF_COL_CO, PERF_COL_LATEST);
  }
  return cols;
}

/**
 * 演员列表模式：复刻 Stash 原生 `.table-list.performer-table`（select-col + 图片 + 名称 + 数值列），
 * 字段按我们的关注点换成 新作/同场/作品、最新、共演、热门榜；字段开关沿用场景列表的
 * `.ssd-list-cols` 样式与持久化口径（键 `ssd3:perfListColumns:<tab>`，名称列锁定）。
 */
export function performerTable(
  entries: readonly PerformerRowEntry[],
  ctx: ViewContext,
  tab: PerformerTab,
): { el: HTMLElement; nodes: Map<string, HTMLElement> } {
  const rows = el("div", "ssd-dp-rows is-list perf" + (tab === "local" ? " is-local-rich" : ""));
  rows.dataset.csize = String(ctx.csize);
  const wrap = el("div", "table-list performer-table ssd-perf-table");
  const cols = perfListColumns(tab);
  const storageKey = perfListColumnsStorageKey(tab);
  // 旧版三个 tab 共用一份列偏好：每个 tab 首次使用时迁移一次，之后各存各的
  try {
    if (localStorage.getItem(storageKey) === null) {
      const raw = localStorage.getItem(PERF_LIST_COLUMNS_KEY);
      const parsed: unknown = raw === null ? null : JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const names = parsed.filter(
          (name): name is string =>
            typeof name === "string" && cols.some((col) => col.name === name),
        );
        // 新字段「关注」上线：老偏好未包含它时补一次，之后尊重用户手动隐藏
        const marker = "ssd3:perfListFollowAdopted";
        if (tab === "local" && !names.includes("follow") && localStorage.getItem(marker) === null) {
          names.push("follow");
        }
        if (names.length > 0) localStorage.setItem(storageKey, JSON.stringify(names));
        if (tab === "local") localStorage.setItem(marker, "1");
      }
    }
    if (tab === "co" || tab === "hot") {
      const marker = "ssd3:perfListAgeCountryAdopted:" + tab;
      if (localStorage.getItem(marker) === null) {
        const raw = localStorage.getItem(storageKey);
        const parsed: unknown = raw === null ? null : JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const names = parsed.filter(
            (name): name is string =>
              typeof name === "string" && cols.some((col) => col.name === name),
          );
          for (const extra of ["age", "country"]) {
            if (!names.includes(extra)) names.push(extra);
          }
          localStorage.setItem(storageKey, JSON.stringify(names));
        }
        localStorage.setItem(marker, "1");
      }
    }
  } catch {
    // 忽略损坏/不可用的存储
  }
  const colHandle = createListColumnsMenu({
    storageKey,
    columns: cols,
    wrap,
  });
  const visibleCols = colHandle.visible;
  const table = el("table", "table table-striped table-bordered");
  const thead = el("thead");
  const headRow = el("tr");
  const selectTh = el("th", "select-col ssd-list-cols-head");
  selectTh.appendChild(colHandle.details);
  headRow.appendChild(selectTh);
  for (const col of cols) {
    const th = el("th", `${col.name}-head`);
    th.textContent = tc(col.zh, col.en);
    if (!visibleCols.has(col.name)) th.classList.add("ssd-col-hidden");
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  const tbody = el("tbody");
  const nodes = new Map<string, HTMLElement>();

  for (const entry of entries) {
    const performer = entry.performer;
    const selected = ctx.isSelectedPerformer(performer);
    const row = el(
      "tr",
      "ssd-perf-row" + (ctx.selecting ? " is-selecting" : "") + (selected ? " is-selected" : ""),
    );
    row.dataset.perfId = performer.id;
    row.dataset.perfName = performer.name;
    row.dataset.perfGender = performer.gender;
    row.dataset.perfCount = String(performer.sceneCount);
    if (performer.rank !== undefined) row.dataset.perfRank = String(performer.rank);
    const rowItem = (): PerformerItem => {
      const image = cardImageSrc(row);
      return image === "" ? performer : { ...performer, image };
    };
    const activate = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
      if (row.classList.contains("is-selecting")) ctx.onToggleSelectPerformer(rowItem());
      else entry.onOpen(rowItem());
    };
    row.addEventListener("click", () => {
      if (row.classList.contains("is-selecting")) ctx.onToggleSelectPerformer(rowItem());
    });

    const selectCell = el("td", "select-col");
    const check = el("span", "ssd-scene-card-check");
    check.setAttribute("aria-hidden", "true");
    check.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      ctx.onToggleSelectPerformer(rowItem());
    });
    selectCell.appendChild(check);

    const imageCell = el("td", "image-data");
    const imageLink = el("a", "ssd-perf-row-imagelink");
    imageLink.href = "javascript:void(0)";
    imageLink.title = performer.name;
    const pic = el("span", "ssd-perf-row-pic");
    paintImageHost(pic, performer.name, performer.image);
    imageLink.appendChild(pic);
    imageLink.addEventListener("click", activate);
    imageCell.appendChild(imageLink);

    const nameCell = el("td", "name-data");
    const nameLink = el("a", "ssd-perf-row-namelink");
    nameLink.href = "javascript:void(0)";
    const nameText = el("span", "ellips-data");
    nameText.textContent = performer.name || "—";
    nameText.title = performer.name;
    nameLink.appendChild(nameText);
    nameLink.addEventListener("click", activate);
    nameCell.appendChild(nameLink);
    if (entry.owned === true) {
      const badges = el("div", "ssd-perf-row-badges");
      badges.appendChild(inLibraryTag());
      nameCell.appendChild(badges);
    }

    const followed = entry.followed === true;
    const followCell = el("td", "follow-data");
    const paintFollow = (node: HTMLElement, on: boolean): void => {
      node.classList.toggle("is-on", on);
      node.classList.toggle("is-off", !on);
      node.classList.toggle("favorite", on);
      node.classList.toggle("not-favorite", !on);
      const label = on
        ? tc("已关注，点击取消关注", "Following — click to unfollow")
        : tc("未关注，点击关注", "Not following — click to follow");
      node.title = label;
      node.setAttribute("aria-label", label);
    };
    let followHeart: HTMLElement;
    if (ctx.onToggleFollowPerformer !== undefined) {
      const btn = el("button", "ssd-perf-row-follow", ICONS.heartFill);
      btn.type = "button";
      paintFollow(btn, followed);
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (row.classList.contains("is-selecting") || btn.disabled) return;
        btn.disabled = true;
        void Promise.resolve(ctx.onToggleFollowPerformer?.(performer))
          .then((on) => {
            if (btn.isConnected) paintFollow(btn, on === true);
          })
          .catch(() => {
            // 失败保持原状态；外壳负责提示
          })
          .finally(() => {
            btn.disabled = false;
          });
      });
      followHeart = btn;
    } else {
      const span = el("span", "ssd-perf-row-follow", ICONS.heartFill);
      paintFollow(span, followed);
      span.setAttribute("aria-hidden", "true");
      followHeart = span;
    }
    followCell.appendChild(followHeart);

    const aliasesCell = el("td", "aliases-data");
    const aliasesJoined = aliasText(performer.aliases);
    const aliasesText = el("span", "ellips-data");
    aliasesText.textContent = aliasesJoined || "—";
    aliasesText.title = aliasesJoined;
    aliasesCell.appendChild(aliasesText);

    const genderCell = el("td", "gender-data");
    const genderWrap = el("span", "ssd-perf-gender");
    const icon = genderIcon(performer.gender);
    if (icon !== null) genderWrap.appendChild(icon);
    const genderText = el("span");
    genderText.textContent = genderLabel(performer.gender);
    genderWrap.appendChild(genderText);
    genderCell.appendChild(genderWrap);

    const birthValue = (performer.birthdate ?? "").trim();
    const birthCell = el("td", "birth-data");
    const birthText = el("span", "ellips-data");
    birthText.textContent = birthValue || "—";
    birthText.title = birthValue;
    birthCell.appendChild(birthText);

    const age = ageFromBirthdate(performer.birthdate);
    const ageCell = el("td", "age-data");
    ageCell.textContent = age !== null ? String(age) : "—";
    ageCell.title = birthValue ? tc("周岁 " + (age ?? "—"), "Age " + (age ?? "—")) : "";

    const countryValue = perfDisplayCountry(performer.country);
    const countryCell = el("td", "country-data");
    const countryText = el("span", "ellips-data");
    countryText.textContent = countryValue || "—";
    countryText.title = countryValue;
    countryCell.appendChild(countryText);

    const heightCell = el("td", "height-data");
    heightCell.textContent =
      performer.heightCm !== undefined && performer.heightCm !== null && performer.heightCm > 0
        ? performer.heightCm + " cm"
        : "—";

    const worksCell = el("td", "works-data");
    worksCell.textContent = performer.sceneTotal !== undefined ? String(performer.sceneTotal) : "—";

    const countCell = el("td", "count-data");
    countCell.textContent = String(entry.count);
    if (tab === "local" || tab === "co") countCell.classList.add("ssd-perf-strong");

    const latestCell = el("td", "latest-data");
    const latestText = el("span", "ellips-data");
    latestText.textContent = entry.latest ?? "—";
    latestCell.appendChild(latestText);

    const coCell = el("td", "co-data");
    const coText = el("span", "ellips-data");
    coText.textContent = entry.coWith ?? "—";
    coText.title = entry.coWith ?? "";
    coCell.appendChild(coText);

    const rankCell = el("td", "rank-data");
    const rankValue = entry.rank ?? performer.rank;
    rankCell.textContent = rankValue !== undefined ? "#" + rankValue : "—";
    if (tab === "hot") rankCell.classList.add("ssd-perf-strong");

    const cells: Record<string, HTMLElement> = {
      image: imageCell,
      name: nameCell,
      follow: followCell,
      aliases: aliasesCell,
      gender: genderCell,
      birth: birthCell,
      age: ageCell,
      country: countryCell,
      height: heightCell,
      count: countCell,
      works: worksCell,
      latest: latestCell,
      co: coCell,
      rank: rankCell,
    };
    row.appendChild(selectCell);
    for (const col of cols) {
      const cell = cells[col.name];
      if (cell === undefined) continue;
      if (!visibleCols.has(col.name)) cell.classList.add("ssd-col-hidden");
      row.appendChild(cell);
    }
    tbody.appendChild(row);
    nodes.set(performer.id, row);
  }
  table.append(thead, tbody);
  wrap.appendChild(table);
  rows.appendChild(wrap);
  return { el: rows, nodes };
}

/** 热门演员榜：本地过滤后展示全部结果，按「每页」偏好分页，角标带原始位次 */
function renderHotTab(wrap: HTMLElement, headrow: HTMLElement, ctx: ViewContext): HTMLElement {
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
  const searchActive = ctx.search.trim() !== "";
  const pool = trendingPool(ctx);
  const filtered = searchActive
    ? pool.filter((performer) =>
        matchesPerformerQuery(performer.name, performer.aliases, ctx.search),
      )
    : pool;
  const all = sortHotPerformers(filtered, ctx.perfSort, ctx);
  if (all.length === 0) {
    wrap.appendChild(
      stateBox(
        searchActive
          ? tc("没有匹配的演员", "No matching performers")
          : tc("这个列表还是空的", "This list is empty"),
      ),
    );
    return wrap;
  }
  const pages = pageCount(all.length, ctx.perPage);
  const page = clampPage(ctx.page, pages);
  const start = (page - 1) * ctx.perPage;
  const shown = all.slice(start, start + ctx.perPage);
  appendTopPerformerPager(ctx, headrow, page, pages, all.length);
  const openPerformer = (item: PerformerItem): void => {
    if (isPerformerInLibrary(ctx, item)) ctx.onOpenPerformer(item);
    else ctx.onOpenPerformerModal(item, null);
  };
  if (ctx.mode === "list") {
    const table = performerTable(
      shown.map((performer) => ({
        performer,
        count: performer.sceneCount || 0,
        ...(performer.rank !== undefined ? { rank: performer.rank } : {}),
        ...(isPerformerInLibrary(ctx, performer) ? { owned: true } : {}),
        onOpen: openPerformer,
      })),
      ctx,
      "hot",
    );
    wrap.appendChild(table.el);
  } else {
    const grid = el("div", "ssd-perf-grid mini");
    grid.dataset.csize = String(ctx.csize);
    for (const performer of shown) {
      const inLibrary = isPerformerInLibrary(ctx, performer);
      grid.appendChild(
        performerCard(performer, ctx, {
          selectable: true,
          sub: tc((performer.sceneCount || 0) + " 部作品", (performer.sceneCount || 0) + " scenes"),
          inLibrary,
          followed: inLibrary && ctx.isFollowed(performer),
          badge: tc("热门榜 #" + (performer.rank ?? "?"), "#" + (performer.rank ?? "?")),
          badgeKind: "hot",
          badgeTitle: tc(
            "热门榜第 " + (performer.rank ?? "?") + " 位",
            "Trending #" + (performer.rank ?? "?"),
          ),
          onOpen: openPerformer,
        }),
      );
    }
    wrap.appendChild(grid);
  }
  if (pages > 1) {
    wrap.appendChild(buildPager({ page, pages, count: false, dock: true, onGo: ctx.onPage }));
  }
  return wrap;
}

/** 本地有更新 / 共同出演：最新场景派生 + 按「每页」分页 */
function renderDerivedTab(wrap: HTMLElement, headrow: HTMLElement, ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) {
    wrap.appendChild(blocked);
    return wrap;
  }
  if (ctx.noLinkedPerformers) {
    wrap.appendChild(noLinkedBox());
    return wrap;
  }
  const local = ctx.perfSrc === "local";
  if (local) {
    if (ctx.performerGroups === null) {
      wrap.appendChild(loadingBox());
      return wrap;
    }
  } else if (ctx.coStars === null) {
    wrap.appendChild(coStarStatusBox(ctx, false) ?? loadingBox());
    return wrap;
  }
  const all: (PerformerSceneGroup | CoStarGroup)[] | null = local
    ? ctx.performerGroups
    : ctx.coStars;
  if (all === null) {
    wrap.appendChild(loadingBox());
    return wrap;
  }
  if (!local) {
    const status = coStarStatusBox(ctx, all.length > 0);
    if (status !== null) {
      wrap.appendChild(status);
      if (all.length === 0) return wrap;
    }
  }
  const searchActive = ctx.search.trim() !== "";
  const aliasesOf = (group: PerformerSceneGroup | CoStarGroup): readonly string[] =>
    local
      ? (ctx.libAliases?.get(group.id.toLowerCase()) ?? [])
      : ((group as CoStarGroup).aliases ?? []);
  const matched = sortDerivedGroups(
    all.filter((group) => matchesPerformerQuery(group.name, aliasesOf(group), ctx.search)),
    ctx.perfSort,
    local,
    ctx,
  );

  if (matched.length === 0) {
    wrap.appendChild(
      stateBox(
        searchActive && all.length > 0
          ? tc("没有匹配的演员", "No matching performers")
          : local
            ? ctx.performerPreviewOnly
              ? tc("仅有预告内容（未计入统计）", "Preview-only releases (not counted in stats)")
              : tc("回看期内没有新作品", "No new releases in the lookback window")
            : tc("暂无共同出演的演员", "No co-starred performers yet"),
      ),
    );
    return wrap;
  }

  const pages = pageCount(matched.length, ctx.perPage);
  const page = clampPage(ctx.page, pages);
  const start = (page - 1) * ctx.perPage;
  const shown = matched.slice(start, start + ctx.perPage);

  appendTopPerformerPager(ctx, headrow, page, pages, matched.length);

  const cards = new Map<string, HTMLElement>();
  const models = shown.map((group) => {
    const meta = local ? ctx.libMeta?.get(group.id.toLowerCase()) : undefined;
    const localGender =
      meta?.gender !== undefined && meta.gender !== "" ? meta.gender : group.gender;
    const performer: PerformerItem = {
      id: group.id,
      name: group.name,
      aliases: local
        ? (ctx.libAliases?.get(group.id.toLowerCase()) ?? [])
        : ((group as CoStarGroup).aliases ?? []),
      gender: localGender,
      sceneCount: group.count,
      image: local ? "" : ((group as CoStarGroup).image ?? ""),
      ...(local
        ? {}
        : {
            images: (group as CoStarGroup).images ?? [],
            detailCached: true,
          }),
      ...(local && meta !== undefined
        ? {
            birthdate: meta.birthdate,
            country: meta.country,
            heightCm: meta.heightCm,
            sceneTotal: meta.sceneTotal,
          }
        : {}),
      ...(local
        ? {}
        : {
            birthdate: (group as CoStarGroup).birthdate ?? "",
            country: (group as CoStarGroup).country ?? "",
            coWith: (group as CoStarGroup).coWith,
          }),
    };
    const followed =
      local && ctx.isFollowed({ id: group.id, name: group.name, gender: localGender });
    const open = (item: PerformerItem): void => {
      // 本地有更新有库内档案 → 钻取页；共同出演不在库 → 演员详情弹窗
      if (local) ctx.onOpenPerformer(item);
      else ctx.onOpenPerformerModal(item, group.scenes.slice());
    };
    return { group, performer, followed, open };
  });

  if (ctx.mode === "list") {
    const table = performerTable(
      models.map(({ group, performer, followed, open }) => ({
        performer,
        followed,
        count: group.count,
        latest: (group as PerformerSceneGroup).newest,
        ...(local ? {} : { coWith: (group as CoStarGroup).coWith.map((c) => c.name).join(", ") }),
        onOpen: open,
      })),
      ctx,
      local ? "local" : "co",
    );
    for (const { group } of models) {
      const node = table.nodes.get(group.id);
      if (node !== undefined) cards.set(group.id, node);
    }
    wrap.appendChild(table.el);
  } else {
    const grid = el("div", "ssd-perf-grid mini");
    grid.dataset.csize = String(ctx.csize);
    for (const { group, performer, followed, open } of models) {
      const card = performerCard(performer, ctx, {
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
              ...coBadgeOptions(group as CoStarGroup),
            }),
        followed,
        onOpen: open,
      });
      cards.set(group.id, card);
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
  }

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
  }

  if (pages > 1) {
    wrap.appendChild(buildPager({ page, pages, count: false, dock: true, onGo: ctx.onPage }));
  }
  return wrap;
}

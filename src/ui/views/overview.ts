/**
 * 总览：六个模块（有新发布的演员 / 最新发布 / 热门 / 即将发布 / 工作室新发布 / 发现演员）。
 * 每个模块独立成败：一个数据集挂了只在它自己的位置报错 + 重试，不顶整页。
 *
 * P11：模块的开关与顺序来自设置（`ctx.overview`），上限来自 `ctx.caps`。
 * 版式照原版：标题 15/650 + 模块图标、旁边一行 12px 统计说明、右侧「查看更多 →」。
 */
import { boxBrandName } from "../../core/endpoints";
import { appUrl } from "../../core/url";
import { tc } from "../../core/i18n";
import { capPerLinkedPerformer } from "../../domain/caps";
import type { OverviewModule } from "../../domain/datasets";
import { sortOverviewItems, type UnreadSort } from "../../domain/list";
import { TRENDING_POOL } from "../../domain/performers";
import { isPreview, type SceneItem } from "../../domain/scene";
import { matchesQuery } from "../../domain/search";
import { enabledOverviewModules, OVERVIEW_ROW_MAX_COLS } from "../../domain/settings-prefs";
import { el } from "../dom";
import { ICONS } from "../icons";
import type { PerformerItem } from "../page/view-data";
import type { ViewContext } from "./context";
import {
  applyCardImage,
  coBadgeOptions,
  coSub,
  latestSub,
  performerCard,
  trendingPool,
} from "./performers";
import {
  blockedBy,
  cardGrid,
  coStarStatusBox,
  filterScenes,
  loadingBox,
  noLinkedBox,
  sectionHead,
  stateBox,
} from "./shared";
import { orderedStudioGroups, studioVisibleItems } from "./studios";

/** 单行最多铺多少张（宽屏最小档最多 14 列；行数由设置决定，乘出来就是上限） */
const ROW_CAP = OVERVIEW_ROW_MAX_COLS;

type TrimJob = { grid: HTMLElement; rows: number };
const trimQueue: TrimJob[] = [];

/** 行数裁剪要等真实布局（列数由 CSS 决定），挂在下一帧统一做 */
function queueTrim(grid: HTMLElement, rows: number): void {
  trimQueue.push({ grid, rows });
}

/** 按实际列数把网格裁到 N 行（原版 trimRows 同口径） */
function trimGridRows(grid: HTMLElement, rows: number): void {
  const kids = [...grid.children] as HTMLElement[];
  if (kids.length === 0) return;
  const top = kids[0]?.offsetTop ?? 0;
  let cols = 0;
  for (const kid of kids) {
    if (kid.offsetTop !== top) break;
    cols += 1;
  }
  const keep = Math.max(1, cols) * Math.max(1, rows);
  for (const kid of kids.slice(keep)) kid.remove();
}

/** 把排队中的行数裁剪统一放到下一帧执行（局部刷新模块后由调用方触发） */
export function flushOverviewTrims(): void {
  if (trimQueue.length === 0) return;
  const jobs = trimQueue.splice(0);
  requestAnimationFrame(() => {
    for (const job of jobs) trimGridRows(job.grid, job.rows);
  });
}

function moduleShell(
  title: string,
  note: string | Node | null,
  icon: string,
  onMore: () => void,
  noteX = false,
): {
  section: HTMLElement;
  body: HTMLElement;
} {
  const section = el("section", "ssd-overview-module");
  section.appendChild(
    sectionHead(title, null, {
      onMore,
      icon,
      ...(note === null ? {} : { note }),
      ...(noteX ? { noteX } : {}),
    }),
  );
  const body = el("div", "ssd-overview-body");
  section.appendChild(body);
  return { section, body };
}

function inLookback(item: SceneItem, ctx: ViewContext): boolean {
  if (ctx.lookbackStart === null) return true;
  return item.releaseDate === "" || item.releaseDate >= ctx.lookbackStart;
}

/**
 * 三个走排序的模块共用的未读判据：档位（follow3 / all / follow）由
 * `sortOverviewItems` 按模块决定，这里只给「是否未读」「是否关注未读」。
 */
function unreadSortOf(ctx: ViewContext): UnreadSort {
  return {
    mode: "all",
    isUnread: (item) => !ctx.isReadScene(item),
    isFollowUnread: (item) => ctx.isFollowUnread(item),
  };
}

/** 模块副标里的源品牌名（原版 brandNameForEndpoint：JAVStash / StashDB / TPDB） */
function sourceBrand(ctx: ViewContext): string {
  const current = ctx.settings.sources.find((source) => source.host === ctx.settings.host);
  if (current !== undefined) {
    const brand = boxBrandName(current.endpoint);
    if (brand !== "") return brand;
    if (current.name !== "") return current.name;
  }
  return ctx.boxName;
}

/** 有新发布的演员：迷你卡（新作 N 角标 + 最新日期），点击开演员钻取 */
function actorsBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "latest");
  // 原版 notifyItems(g)：预告不计入统计时只数已发布；一个人只有预告就整组不出现。
  // 「人次」也是这些已发布条数之和，不是分组里的全部条数。
  const showPreview = ctx.previewCounted;
  const groups =
    blocked === null
      ? (ctx.performerGroups ?? [])
          .map((group) => {
            const shown = showPreview
              ? group.scenes
              : group.scenes.filter((item) => !isPreview(item, ctx.today));
            return { group, shown };
          })
          .filter((entry) => entry.shown.length > 0)
          .map((entry) => ({ ...entry.group, count: entry.shown.length }))
      : [];
  const appearances = groups.reduce((sum, group) => sum + group.count, 0);
  const note =
    blocked === null && ctx.performerGroups !== null
      ? [
          tc(groups.length + " 位演员", groups.length + " performers"),
          tc(appearances + " 人次", appearances + " appearances"),
          ctx.lookbackDays > 0
            ? tc("回看 " + ctx.lookbackDays + " 天", "lookback " + ctx.lookbackDays + "d")
            : tc("回看：不限", "lookback: unlimited"),
        ].join(" · ")
      : null;
  const { section, body } = moduleShell(
    tc("有新发布的演员", "Performers with releases"),
    note,
    ICONS.star,
    () => ctx.onOverviewMore("performers-local"),
  );
  if (blocked !== null) {
    body.appendChild(blocked);
    return section;
  }
  if (ctx.noLinkedPerformers) {
    body.appendChild(noLinkedBox());
    return section;
  }
  if (ctx.performerGroups === null) {
    body.appendChild(loadingBox());
    return section;
  }
  if (groups.length === 0) {
    body.appendChild(
      stateBox(
        ctx.performerPreviewOnly
          ? tc("仅有预告内容（未计入统计）", "Preview-only releases (not counted in stats)")
          : tc("回看期内没有新作品", "No new releases in the lookback window"),
      ),
    );
    return section;
  }

  const grid = el("div", "ssd-perf-grid mini");
  grid.dataset.csize = String(ctx.csize);
  const cards = new Map<string, HTMLElement>();
  for (const group of groups.slice(0, ctx.overview.rows.actors * ROW_CAP)) {
    const meta = ctx.libMeta?.get(group.id.toLowerCase());
    const performer: PerformerItem = {
      id: group.id,
      name: group.name,
      gender: group.gender,
      sceneCount: group.count,
      image: "",
      ...(meta === undefined ? {} : { birthdate: meta.birthdate, country: meta.country }),
    };
    const card = performerCard(performer, ctx, {
      selectable: true,
      sub: latestSub(group.newest),
      badge: tc("新作 " + group.count, group.count + " new"),
      badgeTitle: tc(group.count + " 部新作品", group.count + " new"),
      badgeRead: group.scenes.every((scene) => ctx.isReadScene(scene)),
      followed: ctx.isFollowed({ id: group.id, name: group.name, gender: group.gender }),
      onOpen: (item) => ctx.onOpenPerformerScenes(item, group.scenes.slice()),
    });
    cards.set(group.id, card);
    grid.appendChild(card);
  }
  body.appendChild(grid);

  const cap = ctx.overview.rows.actors * ROW_CAP;
  queueTrim(grid, ctx.overview.rows.actors);
  // 本地有更新的演员：直接用库内头像，不再向源站查头像
  for (const group of groups.slice(0, cap)) {
    const localId = ctx.libLocalIds?.get(group.id.toLowerCase());
    if (localId === undefined || localId === "") continue;
    applyCardImage(
      cards.get(group.id),
      group.name,
      appUrl(`/performer/${encodeURIComponent(localId)}/image`),
    );
  }
  return section;
}

function latestBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "latest");
  const unread = unreadSortOf(ctx);
  // 名额按**日期倒序**那一份裁（原版在数据层就是先用 date-desc 排好再 capByActor），
  // 裁完再按模块自己的排序铺卡；反过来先排序再裁，条数就和原版对不上。
  const base = blocked
    ? []
    : filterScenes(ctx.latest ?? [], ctx)
        .filter((item) => !isPreview(item, ctx.today) && inLookback(item, ctx))
        .slice()
        .sort((a, b) =>
          a.releaseDate === b.releaseDate ? 0 : a.releaseDate < b.releaseDate ? 1 : -1,
        );
  const capped = capPerLinkedPerformer(base, ctx.caps.overviewCapPerActor, ctx.libIds);
  const all = blocked
    ? []
    : sortOverviewItems("latest", capped, ctx.sort, unread, { today: ctx.today });
  const items = all.slice(0, ctx.overview.rows.latest * ROW_CAP);
  const note =
    blocked === null && ctx.latest !== null
      ? tc(capped.length + " 部未拥有", capped.length + " unowned")
      : null;
  const { section, body } = moduleShell(tc("最新发布", "New releases"), note, ICONS.latest, () =>
    ctx.onOverviewMore("latest-published"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (ctx.noLinkedPerformers) body.appendChild(noLinkedBox());
  else if (items.length === 0) body.appendChild(stateBox(tc("还没有数据", "No data yet")));
  else {
    const grid = cardGrid(items, ctx, {
      // 原版：默认只标关注演员未读；选「未读场景」时标出所有未读（三档排序）
      unread:
        ctx.sort === "unread"
          ? (item) => !ctx.isReadScene(item)
          : (item) => ctx.isFollowUnread(item),
    });
    body.appendChild(grid);
    queueTrim(grid, ctx.overview.rows.latest);
  }
  return section;
}

function trendingBlock(ctx: ViewContext): HTMLElement {
  const degraded = ctx.degraded.trending;
  const title = degraded && ctx.tpdb ? tc("网站上新", "New on site") : tc("热门", "Trending");
  const blocked = blockedBy(ctx, "trending");
  const skip = degraded && !ctx.tpdb;
  const items =
    blocked === null && !skip
      ? filterScenes(ctx.trending ?? [], ctx).slice(0, ctx.overview.rows.trending * ROW_CAP)
      : [];
  // 副标交代榜单口径：全站榜（不限库内）/ TPDB 没有热度榜时按入库时间
  const note = document.createDocumentFragment();
  if (blocked === null && !skip && ctx.trending !== null) {
    note.append(
      ctx.tpdb && degraded
        ? tc(sourceBrand(ctx) + " 无热度榜", "No popularity ranking")
        : tc(sourceBrand(ctx) + " 全站榜", "Site-wide ranking"),
    );
    const scope = el(
      "span",
      "ssd-dp-sec-x",
      " · " +
        (ctx.tpdb && degraded
          ? tc("按入库时间", "newest first")
          : tc("不限库内", "not library-filtered")),
    );
    note.appendChild(scope);
  }
  const { section, body } = moduleShell(
    title,
    note.childNodes.length > 0 ? note : null,
    ICONS.trending,
    () => ctx.onOverviewMore("trending-recent"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (skip)
    body.appendChild(stateBox(tc("这个源不提供热度榜", "No trending list on this source")));
  else if (items.length === 0)
    body.appendChild(stateBox(tc("这个列表还是空的", "This list is empty")));
  else {
    // 热门模块是榜单：不标红框，点开也不写已读（原版 readable:false）
    const grid = cardGrid(items, ctx, { showRank: true, unread: false, readable: false });
    body.appendChild(grid);
    queueTrim(grid, ctx.overview.rows.trending);
  }
  return section;
}

function previewBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "latest");
  // 副标同样是全量预告数，网格才按每个演员的上限裁
  const unread = unreadSortOf(ctx);
  const all = blocked
    ? []
    : sortOverviewItems(
        "preview",
        filterScenes(ctx.latest ?? [], ctx).filter((item) => isPreview(item, ctx.today)),
        ctx.sort,
        unread,
        { today: ctx.today },
      );
  const items = capPerLinkedPerformer(
    all,
    ctx.caps.overviewCapPerActor,
    ctx.libIds,
    ctx.overview.rows.preview * ROW_CAP,
  );
  const { section, body } = moduleShell(
    tc("即将发布", "Coming soon"),
    blocked === null && ctx.latest !== null
      ? tc(
          capPerLinkedPerformer(all, ctx.caps.overviewCapPerActor, ctx.libIds).length + " 部",
          capPerLinkedPerformer(all, ctx.caps.overviewCapPerActor, ctx.libIds).length + " scenes",
        )
      : null,
    ICONS.calendar,
    () => ctx.onOverviewMore("latest-preview"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (ctx.latest === null) body.appendChild(loadingBox());
  else if (ctx.noLinkedPerformers) body.appendChild(noLinkedBox());
  else if (items.length === 0) body.appendChild(stateBox(tc("暂无预告", "No upcoming releases")));
  else {
    const grid = cardGrid(items, ctx, {
      previewDays: true,
      // 原版：仅开启「预告也计入统计」后标关注演员未读，关闭时不标
      unread: ctx.previewCounted ? (item) => ctx.isFollowUnread(item) : false,
    });
    body.appendChild(grid);
    queueTrim(grid, ctx.overview.rows.preview);
  }
  return section;
}

function performersBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "performers");
  const blockedLatest = blockedBy(ctx, "latest");
  const needle = ctx.search.trim().toLowerCase();
  const matchName = (name: string): boolean =>
    needle === "" || matchesQuery({ ...emptyScene(), title: name }, ctx.search);
  // 原版总览「发现演员」：先共同出演（按每源名额截断），名额不满再拿热门演员榜补位
  const coGroups = blocked === null && blockedLatest === null ? (ctx.coStars ?? []) : [];
  const coList = coGroups.filter((group) => matchName(group.name));
  const pool =
    blocked === null && blockedLatest === null && !ctx.degraded.performers
      ? trendingPool(ctx, TRENDING_POOL)
      : [];
  const hotPool = pool.filter((performer) => matchName(performer.name));
  const cap = ctx.overview.rows.performers * ROW_CAP;
  const chosenCo = coList.slice(0, cap);
  const coIds = new Set(chosenCo.map((group) => group.id));
  const chosenHot = hotPool
    .filter((performer) => !coIds.has(performer.id))
    .slice(0, Math.max(0, cap - chosenCo.length));
  const note =
    blocked === null && blockedLatest === null && ctx.performers !== null
      ? tc("不在库", "Not in library")
      : null;
  const { section, body } = moduleShell(
    tc("发现演员", "Performers"),
    note,
    ICONS.performers,
    () => ctx.onOverviewMore("performers-co"),
    true,
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (blockedLatest !== null) body.appendChild(blockedLatest);
  else if (ctx.noLinkedPerformers) body.appendChild(noLinkedBox());
  else {
    const hasContent = chosenCo.length > 0 || chosenHot.length > 0;
    const status = coStarStatusBox(ctx, hasContent);
    if (status !== null) body.appendChild(status);
    if (!hasContent) {
      if (status === null) {
        body.appendChild(
          stateBox(
            ctx.degraded.performers
              ? tc(
                  "该源不提供热门演员榜；共同出演暂无可发现演员",
                  "No trending list on this source; no co-starred performers to discover",
                )
              : tc("暂无可发现的演员", "No performers to discover"),
          ),
        );
      }
    } else {
      const grid = el("div", "ssd-perf-grid mini");
      grid.dataset.csize = String(ctx.csize);
      for (const group of chosenCo) {
        const performer: PerformerItem = {
          id: group.id,
          name: group.name,
          aliases: group.aliases ?? [],
          gender: group.gender,
          sceneCount: group.count,
          image: group.image ?? "",
          images: group.images ?? [],
          detailCached: true,
          birthdate: group.birthdate ?? "",
          country: group.country ?? "",
          // 总览「发现演员」里的共演演员也是外部演员（不在本地库），按 0 占位让
          // selectionProfile 归入外部演员（多选给「入库 / 忽略」而不是「关注 / 忽略」）
          rank: 0,
          coWith: group.coWith,
        };
        const card = performerCard(performer, ctx, {
          module: true,
          selectable: true,
          sub: coSub(group),
          ...coBadgeOptions(group),
          onOpen: (item) => ctx.onOpenPerformerModal(item, group.scenes.slice()),
        });
        grid.appendChild(card);
      }
      for (const performer of chosenHot) {
        grid.appendChild(
          performerCard(performer, ctx, {
            module: true,
            selectable: true,
            sub: tc(
              (performer.sceneCount || 0) + " 部作品",
              (performer.sceneCount || 0) + " scenes",
            ),
            badge: tc("热门榜 #" + (performer.rank ?? "?"), "#" + (performer.rank ?? "?")),
            badgeKind: "hot",
            badgeTitle: tc(
              "热门榜第 " + (performer.rank ?? "?") + " 位",
              "Trending #" + (performer.rank ?? "?"),
            ),
            // 发现演员模块列的是榜单演员（不在库）：开演员详情弹窗
            onOpen: (item) => ctx.onOpenPerformerModal(item, null),
          }),
        );
      }
      body.appendChild(grid);
      queueTrim(grid, ctx.overview.rows.performers);
    }
  }
  return section;
}

function studiosBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "studios");
  const groups = blocked === null ? (ctx.studios ?? []) : [];
  const cap = ctx.caps.overviewCapPerStudio;
  // 原版是平铺：每个工作室先按上限截断，再拼成一张网格，最后按行数裁
  // unread 默认只参与排序（未读优先、已读沉底）；选「未读场景」时先筛未读再截断
  const unread = unreadSortOf(ctx);
  const isUnread = (item: SceneItem): boolean => !ctx.isReadScene(item);
  const flat: SceneItem[] = [];
  // 工作室顺序与工作室 tab 列表的 chips 一致（条数降序 → 最新日期降序）
  for (const group of orderedStudioGroups(groups, ctx)) {
    let list = studioVisibleItems(group, ctx);
    // 「未读场景」：从未截断的全量里先筛未读再排序、再按工作室上限截断
    if (ctx.sort === "unread") list = list.filter(isUnread);
    flat.push(
      ...sortOverviewItems("studios", list, ctx.sort, unread, { today: ctx.today }).slice(0, cap),
    );
  }
  const items = flat.slice(0, ctx.overview.rows.studios * ROW_CAP);
  const { section, body } = moduleShell(
    tc("工作室新发布", "Studio releases"),
    blocked === null && ctx.studios !== null
      ? tc(groups.length + " 个工作室", groups.length + " studios")
      : null,
    ICONS.studios,
    () => ctx.onNavigate("studios"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (ctx.studios === null) body.appendChild(loadingBox());
  else if (groups.length === 0) {
    const reason = ctx.studioEmptyReason ?? "no-scenes";
    body.appendChild(
      stateBox(
        reason === "no-favorites"
          ? tc(
              "还没有收藏工作室，先在本地库里收藏工作室",
              "No favorite studios yet — favorite some in your library",
            )
          : reason === "no-linked-favorites"
            ? tc("当前源没有关联的收藏工作室", "No favorite studios linked to this source")
            : tc("收藏的工作室暂无新作品", "No new releases from favorite studios"),
      ),
    );
  } else if (items.length === 0)
    body.appendChild(
      stateBox(tc("收藏的工作室暂无新作品", "No new releases from favorite studios")),
    );
  else {
    // 原版工作室新发布：标所有未读（收藏工作室范围内）
    const grid = cardGrid(items, ctx, { unread: isUnread });
    body.appendChild(grid);
    queueTrim(grid, ctx.overview.rows.studios);
  }
  return section;
}

const BLOCKS: Record<OverviewModule, (ctx: ViewContext) => HTMLElement> = {
  actors: actorsBlock,
  latest: latestBlock,
  trending: trendingBlock,
  preview: previewBlock,
  performers: performersBlock,
  studios: studiosBlock,
};

/** 渲染单个总览模块：根节点带 data-mod，供外壳按数据集局部替换 */
export function renderOverviewModule(id: OverviewModule, ctx: ViewContext): HTMLElement {
  const section = BLOCKS[id](ctx);
  section.dataset.mod = id;
  section.classList.toggle("is-busy", ctx.busyModules.has(id));
  return section;
}

export function renderOverviewView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-overview");
  const ids = enabledOverviewModules(ctx.overview);
  let index = 0;
  while (index < ids.length) {
    const id = ids[index];
    const next = ids[index + 1];
    if (id === undefined) break;
    // 热门 ∥ 即将发布相邻时并排（关掉并排或被排序拆开就各自全宽）
    const paired =
      ctx.overview.merge &&
      next !== undefined &&
      ((id === "trending" && next === "preview") || (id === "preview" && next === "trending"));
    if (paired && next !== undefined) {
      const duo = el("div", "ssd-dp-duo");
      duo.appendChild(renderOverviewModule(id, ctx));
      duo.appendChild(renderOverviewModule(next, ctx));
      wrap.appendChild(duo);
      index += 2;
      continue;
    }
    wrap.appendChild(renderOverviewModule(id, ctx));
    index += 1;
  }
  if (wrap.childElementCount === 0) {
    wrap.appendChild(
      stateBox(
        tc(
          "总览模块都已关闭，可在设置里重新打开",
          "All overview modules are off — re-enable them in Settings",
        ),
      ),
    );
  }
  flushOverviewTrims();
  return wrap;
}

/** 只为复用 matchesQuery 的字段拼接；演员只有名字可搜 */
function emptyScene() {
  return {
    id: "",
    host: "",
    title: "",
    code: "",
    details: "",
    releaseDate: "",
    productionDate: "",
    duration: 0,
    director: "",
    studio: "",
    performers: [],
    tags: [],
    images: [],
    urls: [],
  };
}

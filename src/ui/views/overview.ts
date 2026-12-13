/**
 * 总览：六个模块（有新发布的演员 / 最新发布 / 热门 / 即将发布 / 工作室新发布 / 发现演员）。
 * 每个模块独立成败：一个数据集挂了只在它自己的位置报错 + 重试，不顶整页。
 *
 * P11：模块的开关与顺序来自设置（`ctx.overview`），上限来自 `ctx.caps`。
 * 版式照原版：标题 15/650 + 模块图标、旁边一行 12px 统计说明、右侧「查看更多 →」。
 */
import { tc } from "../../core/i18n";
import { capPerPerformer } from "../../domain/caps";
import type { OverviewModule } from "../../domain/datasets";
import type { PerformerSceneGroup } from "../../domain/performers";
import { isPreview, type SceneItem } from "../../domain/scene";
import { matchesQuery } from "../../domain/search";
import { el } from "../dom";
import { ICONS } from "../icons";
import type { PerformerItem } from "../page/view-data";
import type { ViewContext } from "./context";
import { applyCardImage, latestSub, performerCard } from "./performers";
import { blockedBy, cardGrid, filterScenes, loadingBox, sectionHead, stateBox } from "./shared";
import { studioSection } from "./studios";

const MODULE_LIMIT = 12;

function moduleShell(
  title: string,
  note: string | null,
  icon: string,
  onMore: () => void,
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

/** 有新发布的演员：迷你卡（新作 N 角标 + 最新日期），点击开演员钻取 */
function actorsBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "latest");
  const groups = blocked === null ? (ctx.performerGroups ?? []) : [];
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
    ICONS.follow,
    () => {
      ctx.onPerfSrc("local");
      ctx.onNavigate("performers");
    },
  );
  if (blocked !== null) {
    body.appendChild(blocked);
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
  const cards = new Map<string, HTMLElement>();
  for (const group of groups.slice(0, MODULE_LIMIT)) {
    const performer: PerformerItem = {
      id: group.id,
      name: group.name,
      gender: group.gender,
      sceneCount: group.count,
      image: "",
    };
    let card: HTMLElement;
    card = performerCard(performer, ctx, {
      sub: latestSub(group.newest),
      badge: tc("新作 " + group.count, group.count + " new"),
      badgeTitle: tc(group.count + " 部新作品", group.count + " new"),
      badgeRead: group.scenes.every((scene) => ctx.isReadScene(scene)),
      followed: ctx.isFollowed({ id: group.id, name: group.name, gender: group.gender }),
      onOpen: () => {
        const img = card.querySelector<HTMLImageElement>(".ssd-dp-mini-ava img");
        ctx.onOpenPerformerScenes({ ...performer, image: img?.src ?? "" }, group.scenes.slice());
      },
    });
    cards.set(group.id, card);
    grid.appendChild(card);
  }
  body.appendChild(grid);

  const ids = groups
    .slice(0, MODULE_LIMIT)
    .filter((group: PerformerSceneGroup) => group.id !== "")
    .map((group) => group.id);
  void ctx.performerImages(ids).then((map) => {
    for (const group of groups.slice(0, MODULE_LIMIT)) {
      const url = map[group.id];
      if (url !== undefined && url !== "") applyCardImage(cards.get(group.id), group.name, url);
    }
  });
  return section;
}

function latestBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "latest");
  const items = blocked
    ? []
    : capPerPerformer(
        filterScenes(ctx.latest ?? [], ctx).filter((item) => inLookback(item, ctx)),
        ctx.caps.overviewCapPerActor,
        MODULE_LIMIT,
      );
  const note =
    blocked === null
      ? tc(
          items.length + " 部 · 回看 " + ctx.lookbackDays + " 天",
          items.length + " scenes · " + ctx.lookbackDays + "d window",
        )
      : null;
  const { section, body } = moduleShell(tc("最新发布", "New releases"), note, ICONS.latest, () =>
    ctx.onNavigate("latest"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else
    body.appendChild(
      items.length === 0 ? stateBox(tc("还没有数据", "No data yet")) : cardGrid(items, ctx),
    );
  return section;
}

function trendingBlock(ctx: ViewContext): HTMLElement {
  const degraded = ctx.degraded.trending;
  const title = degraded && ctx.tpdb ? tc("网站上新", "New on site") : tc("热门", "Trending");
  const blocked = blockedBy(ctx, "trending");
  const skip = degraded && !ctx.tpdb;
  const items =
    blocked === null && !skip ? filterScenes(ctx.trending ?? [], ctx).slice(0, MODULE_LIMIT) : [];
  const note =
    blocked === null && !skip ? tc(items.length + " 部", items.length + " scenes") : null;
  const { section, body } = moduleShell(title, note, ICONS.trending, () =>
    ctx.onNavigate("trending"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (skip)
    body.appendChild(stateBox(tc("这个源不提供热度榜", "No trending list on this source")));
  else
    body.appendChild(
      items.length === 0
        ? stateBox(tc("这个列表还是空的", "This list is empty"))
        : cardGrid(items, ctx, { showRank: true }),
    );
  return section;
}

function previewBlock(ctx: ViewContext): HTMLElement {
  const items = capPerPerformer(
    filterScenes(ctx.latest ?? [], ctx)
      .filter((item) => isPreview(item, ctx.today))
      .sort((a, b) => (a.releaseDate < b.releaseDate ? -1 : 1)),
    ctx.caps.overviewCapPerActor,
    MODULE_LIMIT,
  );
  const { section, body } = moduleShell(
    tc("即将发布", "Coming soon"),
    tc(items.length + " 部预告", items.length + " previews"),
    ICONS.calendar,
    () => ctx.onNavigate("latest"),
  );
  body.appendChild(
    items.length === 0 ? stateBox(tc("暂无预告", "No upcoming releases")) : cardGrid(items, ctx),
  );
  return section;
}

function performersBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "performers");
  const needle = ctx.search.trim().toLowerCase();
  const list =
    blocked === null && !ctx.degraded.performers
      ? (ctx.performers ?? [])
          .filter(
            (performer) =>
              needle === "" || matchesQuery({ ...emptyScene(), title: performer.name }, ctx.search),
          )
          .slice(0, MODULE_LIMIT)
      : [];
  const note =
    blocked === null && !ctx.degraded.performers
      ? tc(list.length + " 位演员", list.length + " performers")
      : null;
  const { section, body } = moduleShell(tc("发现演员", "Performers"), note, ICONS.performers, () =>
    ctx.onNavigate("performers"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (ctx.degraded.performers)
    body.appendChild(stateBox(tc("该源不提供热门演员榜", "No trending performers on this source")));
  else if (list.length === 0)
    body.appendChild(stateBox(tc("这个列表还是空的", "This list is empty")));
  else {
    const grid = el("div", "ssd-perf-grid mini");
    for (const performer of list) grid.appendChild(performerCard(performer, ctx, { module: true }));
    body.appendChild(grid);
  }
  return section;
}

function studiosBlock(ctx: ViewContext): HTMLElement {
  const blocked = blockedBy(ctx, "studios");
  const groups = blocked === null ? (ctx.studios ?? []).slice(0, 3) : [];
  const { section, body } = moduleShell(
    tc("工作室新发布", "Studio releases"),
    blocked === null ? tc(groups.length + " 个工作室", groups.length + " studios") : null,
    ICONS.studios,
    () => ctx.onNavigate("studios"),
  );
  if (blocked !== null) body.appendChild(blocked);
  else if (groups.length === 0)
    body.appendChild(stateBox(tc("还没有收藏工作室", "No favorite studios yet")));
  else
    for (const group of groups)
      body.appendChild(studioSection(group, ctx, ctx.caps.overviewCapPerStudio));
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

export function renderOverviewView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-overview");
  for (const id of ctx.overview.order) {
    if (ctx.overview.enabled[id] === false) continue;
    wrap.appendChild(BLOCKS[id](ctx));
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

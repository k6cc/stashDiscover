/**
 * 总览：五个模块（最新发布 / 热门 / 即将发布 / 发现演员 / 工作室）。
 * 每个模块独立成败：一个数据集挂了只在它自己的位置报错 + 重试，不顶整页。
 *
 * P11：模块的开关与顺序来自设置（`ctx.overview`），上限来自 `ctx.caps`。
 */
import { tc } from "../../core/i18n";
import { capPerPerformer } from "../../domain/caps";
import type { OverviewModule } from "../../domain/datasets";
import { isPreview, type SceneItem } from "../../domain/scene";
import { matchesQuery } from "../../domain/search";
import { el } from "../dom";
import type { ViewContext } from "./context";
import { performerCard } from "./performers";
import { blockedBy, cardGrid, filterScenes, sectionHead, stateBox } from "./shared";
import { studioSection } from "./studios";

const MODULE_LIMIT = 12;

function moduleShell(
  title: string,
  count: number | null,
  onMore: () => void,
): {
  section: HTMLElement;
  body: HTMLElement;
} {
  const section = el("section", "ssd-overview-module");
  section.appendChild(sectionHead(title, count, { onMore }));
  const body = el("div", "ssd-overview-body");
  section.appendChild(body);
  return { section, body };
}

function inLookback(item: SceneItem, ctx: ViewContext): boolean {
  if (ctx.lookbackStart === null) return true;
  return item.releaseDate === "" || item.releaseDate >= ctx.lookbackStart;
}

function latestBlock(ctx: ViewContext): HTMLElement {
  const { section, body } = moduleShell(tc("最新发布", "New releases"), null, () =>
    ctx.onNavigate("latest"),
  );
  const blocked = blockedBy(ctx, "latest");
  if (blocked !== null) body.appendChild(blocked);
  else {
    const items = capPerPerformer(
      filterScenes(ctx.latest ?? [], ctx).filter((item) => inLookback(item, ctx)),
      ctx.caps.overviewCapPerActor,
      MODULE_LIMIT,
    );
    body.appendChild(
      items.length === 0 ? stateBox(tc("还没有数据", "No data yet")) : cardGrid(items, ctx),
    );
  }
  return section;
}

function trendingBlock(ctx: ViewContext): HTMLElement {
  const degraded = ctx.degraded.trending;
  const title = degraded && ctx.tpdb ? tc("网站上新", "New on site") : tc("热门", "Trending");
  const { section, body } = moduleShell(title, null, () => ctx.onNavigate("trending"));
  const blocked = blockedBy(ctx, "trending");
  if (blocked !== null) body.appendChild(blocked);
  else if (degraded && !ctx.tpdb)
    body.appendChild(stateBox(tc("这个源不提供热度榜", "No trending list on this source")));
  else {
    const source = degraded ? (ctx.latest ?? []) : (ctx.trending ?? []);
    const items = filterScenes(source, ctx).slice(0, MODULE_LIMIT);
    body.appendChild(
      items.length === 0
        ? stateBox(tc("这个列表还是空的", "This list is empty"))
        : cardGrid(items, ctx, degraded ? {} : { showRank: true }),
    );
  }
  return section;
}

function previewBlock(ctx: ViewContext): HTMLElement {
  const { section, body } = moduleShell(tc("即将发布", "Coming soon"), null, () =>
    ctx.onNavigate("latest"),
  );
  const items = capPerPerformer(
    filterScenes(ctx.latest ?? [], ctx)
      .filter((item) => isPreview(item, ctx.today))
      .sort((a, b) => (a.releaseDate < b.releaseDate ? -1 : 1)),
    ctx.caps.overviewCapPerActor,
    MODULE_LIMIT,
  );
  body.appendChild(
    items.length === 0 ? stateBox(tc("暂无预告", "No upcoming releases")) : cardGrid(items, ctx),
  );
  return section;
}

function performersBlock(ctx: ViewContext): HTMLElement {
  const { section, body } = moduleShell(tc("发现演员", "Performers"), null, () =>
    ctx.onNavigate("performers"),
  );
  const blocked = blockedBy(ctx, "performers");
  if (blocked !== null) body.appendChild(blocked);
  else if (ctx.degraded.performers)
    body.appendChild(stateBox(tc("该源不提供热门演员榜", "No trending performers on this source")));
  else {
    const needle = ctx.search.trim().toLowerCase();
    const list = (ctx.performers ?? [])
      .filter(
        (performer) =>
          needle === "" || matchesQuery({ ...emptyScene(), title: performer.name }, ctx.search),
      )
      .slice(0, MODULE_LIMIT);
    if (list.length === 0) body.appendChild(stateBox(tc("这个列表还是空的", "This list is empty")));
    else {
      const grid = el("div", "ssd-perf-grid mini");
      for (const performer of list) grid.appendChild(performerCard(performer, ctx, true));
      body.appendChild(grid);
    }
  }
  return section;
}

function studiosBlock(ctx: ViewContext): HTMLElement {
  const { section, body } = moduleShell(tc("工作室", "Studios"), null, () =>
    ctx.onNavigate("studios"),
  );
  const blocked = blockedBy(ctx, "studios");
  if (blocked !== null) body.appendChild(blocked);
  else {
    const groups = (ctx.studios ?? []).slice(0, 3);
    if (groups.length === 0)
      body.appendChild(stateBox(tc("还没有收藏工作室", "No favorite studios yet")));
    else
      for (const group of groups)
        body.appendChild(studioSection(group, ctx, ctx.caps.overviewCapPerStudio));
  }
  return section;
}

const BLOCKS: Record<OverviewModule, (ctx: ViewContext) => HTMLElement> = {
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

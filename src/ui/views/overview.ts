/**
 * 总览：五个模块（最新发布 / 热门 / 即将发布 / 发现演员 / 工作室）。
 * 每个模块独立成败：一个数据集挂了只在它自己的位置报错 + 重试，不顶整页。
 */
import { tc } from "../../core/i18n";
import {
  capPerPerformer,
  OVERVIEW_CAP_PER_ACTOR,
  OVERVIEW_CAP_PER_STUDIO,
} from "../../domain/caps";
import { isPreview } from "../../domain/scene";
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

export function renderOverviewView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-view ssd-view-overview");

  // 最新发布
  {
    const { section, body } = moduleShell(tc("最新发布", "New releases"), null, () =>
      ctx.onNavigate("latest"),
    );
    const blocked = blockedBy(ctx, "latest");
    if (blocked !== null) body.appendChild(blocked);
    else {
      const items = capPerPerformer(
        filterScenes(ctx.latest ?? [], ctx),
        OVERVIEW_CAP_PER_ACTOR,
        MODULE_LIMIT,
      );
      body.appendChild(
        items.length === 0 ? stateBox(tc("还没有数据", "No data yet")) : cardGrid(items, ctx),
      );
    }
    wrap.appendChild(section);
  }

  // 热门
  {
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
    wrap.appendChild(section);
  }

  // 即将发布
  {
    const { section, body } = moduleShell(tc("即将发布", "Coming soon"), null, () =>
      ctx.onNavigate("latest"),
    );
    const items = capPerPerformer(
      filterScenes(ctx.latest ?? [], ctx)
        .filter((item) => isPreview(item, ctx.today))
        .sort((a, b) => (a.releaseDate < b.releaseDate ? -1 : 1)),
      OVERVIEW_CAP_PER_ACTOR,
      MODULE_LIMIT,
    );
    body.appendChild(
      items.length === 0 ? stateBox(tc("暂无预告", "No upcoming releases")) : cardGrid(items, ctx),
    );
    wrap.appendChild(section);
  }

  // 发现演员
  {
    const { section, body } = moduleShell(tc("发现演员", "Performers"), null, () =>
      ctx.onNavigate("performers"),
    );
    const blocked = blockedBy(ctx, "performers");
    if (blocked !== null) body.appendChild(blocked);
    else if (ctx.degraded.performers)
      body.appendChild(
        stateBox(tc("该源不提供热门演员榜", "No trending performers on this source")),
      );
    else {
      const needle = ctx.search.trim().toLowerCase();
      const list = (ctx.performers ?? [])
        .filter(
          (performer) =>
            needle === "" || matchesQuery({ ...emptyScene(), title: performer.name }, ctx.search),
        )
        .slice(0, MODULE_LIMIT);
      if (list.length === 0)
        body.appendChild(stateBox(tc("这个列表还是空的", "This list is empty")));
      else {
        const grid = el("div", "ssd-perf-grid mini");
        for (const performer of list) grid.appendChild(performerCard(performer, ctx, true));
        body.appendChild(grid);
      }
    }
    wrap.appendChild(section);
  }

  // 工作室
  {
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
          body.appendChild(studioSection(group, ctx, OVERVIEW_CAP_PER_STUDIO));
    }
    wrap.appendChild(section);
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

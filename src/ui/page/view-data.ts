/**
 * 视图数据编排：把源站调用、镜像与领域规则拼成五份数据集。
 *
 * 放在 ui/ 而不是 api/：分层规则里 api 不认识 domain，而这里必须用名次 / 性别 /
 * 去重 / 上限这些纯规则。每个数据集自己抛错，外壳按数据集独立记失败。
 */

import {
  performerDetail as boxPerformerDetail,
  performerScenes as boxPerformerScenes,
  performerPortraits,
  type PerformerPortraitLookup,
  type SourcePerformer,
  type SourcePerformerDetail,
} from "../../api/box";
import { createSourceContext, type SourceContext } from "../../api/context";
import { createPerfDetailCache } from "../../api/perf-cache";
import {
  createMirrorData,
  type Dataset,
  type DiscoverData,
  type DiscoverSource,
  type RefreshOutcome,
} from "../../api/mirror-data";
import { callSourceOp } from "../../api/source-op";
import { runPluginOp } from "../../api/plugin-op";
import { favoriteStudioRows, localPerformerRows } from "../../api/stash";
import { sameBoxEndpoint } from "../../core/endpoints";
import { AppError } from "../../core/errors";
import { discoveryTimeout } from "../../core/timeouts";
import { dedupeByCode } from "../../domain/dedupe";
import { DEFAULT_GENDERS, scenePassesGender } from "../../domain/gender";
import { rankScenePreferences, rankScenes } from "../../domain/rank";
import { fromSourceScene, hydrateScenes, type SceneItem } from "../../domain/scene";
import { matchFavoriteStudios } from "../../domain/studio-favorites";
import { addDays, windowStart } from "../../domain/window";
import {
  assemble,
  getSharedDb,
  localInfo,
  MIRROR_FRESH_MS,
  type MirrorDeps,
} from "../../store/mirror";
import {
  moduleDim,
  syncModule,
  type ModuleName,
  type ModuleSyncBody,
} from "../../store/module-sync";
import { networkStatsEpoch, recordSyncFetchModule } from "../../store/network-stats";
import type { RequestMeter } from "../../api/transport";

export interface SceneDataset {
  host: string;
  sourceName: string;
  items: SceneItem[];
  fetchedAt: number;
  /** 源不提供这份数据（TPDB 没有热度榜 / 演员榜） */
  degraded: boolean;
}

export interface PerformerItem {
  id: string;
  name: string;
  /** 源站 / 本地库别名；列表模式「别名」列使用 */
  aliases?: readonly string[];
  /** 本地演员详情（本地有更新 tab 的列表列使用；随本地库同一次请求取回） */
  birthdate?: string;
  country?: string;
  heightCm?: number | null;
  /** 本地库内参演作品总数（区别于「新作」） */
  sceneTotal?: number;
  gender: string;
  sceneCount: number;
  image: string;
  /** 共演缓存里的全部头像 URL；弹窗头像翻页直接使用，不再回源查详情 */
  images?: readonly string[];
  /** 弹窗所需字段已由共演缓存给全，打开时不再后台查源站详情 */
  detailCached?: boolean;
  /** 源站榜单位次（1 起，取数时按返回顺序记）：补位后角标仍用它，不重编号 */
  rank?: number;
  /** 共同出演弹窗统计行：与谁共演（first 等 coWith.length 位演员） */
  coWith?: readonly { name: string }[];
}

export interface PerformerDataset {
  items: PerformerItem[];
  degraded: boolean;
}

export interface StudioGroup {
  /** 分组键：studio id，缺失时退回名字 */
  id: string;
  name: string;
  /** 本地收藏工作室头像（源站 stash_id → 本地 image_path）；没有收藏 / 无图时为空 */
  image: string;
  /** 本地收藏工作室数字 id；有才能打开站内主页、拼默认封面地址 */
  localId: string;
  items: SceneItem[];
}

export type StudioEmptyReason = "no-favorites" | "no-linked-favorites" | "no-scenes";

export interface StudioDataset {
  groups: StudioGroup[];
  generatedAt: number;
  emptyReason?: StudioEmptyReason | null;
}

export interface GenderOptions {
  genders: readonly string[];
  /** 番号去重开关（设置 codeDedupe） */
  codeDedupe: boolean;
}

export interface ViewData {
  mirror: DiscoverData;
  sources(): Promise<DiscoverSource[]>;
  trending(
    host: string | null,
    options: GenderOptions,
    meter?: RequestMeter,
  ): Promise<SceneDataset>;
  /**
   * 近期热门原始榜（未按偏好过滤 / 未排名）：浏览器 IDB 缓存这份原榜，
   * 读取时再用 shapeSceneDataset 按当前偏好本地裁剪（原版 trending 口径）。
   */
  trendingRaw(host: string | null, meter?: RequestMeter, force?: boolean): Promise<SceneDataset>;
  popular(
    host: string | null,
    options: GenderOptions & { dateAfter?: string; force?: boolean },
    meter?: RequestMeter,
  ): Promise<SceneDataset>;
  performers(
    host: string | null,
    options: { genders: readonly string[]; force?: boolean },
    meter?: RequestMeter,
  ): Promise<PerformerDataset>;
  studios(
    host: string | null,
    options: {
      windowDays: number;
      genders: readonly string[];
      force?: boolean;
      statsRound?: string;
    },
  ): Promise<StudioDataset>;
  performerScenes(
    host: string | null,
    performerId: string,
    options: { genders: readonly string[]; codeDedupe: boolean; windowDays: number },
  ): Promise<SceneItem[]>;
  /** 手动刷新 / 切源 / 本地演员库变更时作废演员钻取页源站兜底缓存 */
  clearPerformerScenes(): void;
  /**
   * 当前源上「库内已关联」的演员：本地有更新 / 共同出演的分组锚点。
   * 只读一次库内演员表（findPerformers）：
   *   · `ids` —— 源的 stash_id 集合（锚点按它匹配镜像里的演员）；
   *   · `total` —— 关联演员的**本地条数**（原版 `d.linkedCount` 口径；两条本地档案
   *     共用同一个 stash_id 时它是 2，集合大小是 1）。
   */
  libraryPerformers(host: string | null): Promise<LibraryPerformers>;
  /** 批量补演员头像与别名（镜像里没有头像 / 别名；同一条 findPerformer 批查） */
  performerSideInfo(host: string | null, ids: readonly string[]): Promise<PerformerPortraitLookup>;
  /** 源站演员全字段：详情弹窗补全与「加入库」预览共用（TPDB 暂不支持 → null） */
  performerDetail(host: string | null, stashId: string): Promise<SourcePerformerDetail | null>;
}

/** 库内关联演员：锚点集合 + 本地条数（原版 linkedCount 口径） */
/** 本地演员库随 `findPerformers` 同一次请求取回的展示字段 */
export interface LocalPerformerMeta {
  gender: string;
  birthdate: string;
  country: string;
  heightCm: number | null;
  sceneTotal: number;
}

export interface LibraryPerformers {
  ids: Set<string>;
  total: number;
  /** 源站 stashId（小写）→ 本地演员档案 id：卡片演员浮窗头像/跳转用 */
  localIds: Map<string, string>;
  /** 源站 stashId（小写）→ 本地演员别名列表：演员列表别名列直接用，不额外查 */
  aliases: Map<string, string[]>;
  /** 源站 stashId（小写）→ 本地演员详情字段：本地列表列直接用，不额外查 */
  meta: Map<string, LocalPerformerMeta>;
}

/** 批量补图 / 补别名返回的一项（源站 findPerformer 同一次查询） */
export interface PerformerSideInfo {
  image: string;
  aliases: string[];
}

/** 演员钻取头的本地档案（原版 fillPerfDetail 那一份数据） */
export interface PerformerLocalInfo {
  localId: string;
  gender: string;
  birthdate: string;
  country: string;
  aliases: string[];
}

interface SyncFetchResult {
  sources?: { ok?: boolean; error?: string; rows?: number; fetchMs?: number }[];
  skipped?: { host?: string; reason?: string }[];
}

function isTpdbHost(host: string): boolean {
  return host.includes("theporndb");
}

function sceneKeyOf(code: string): string {
  return String(code ?? "")
    .trim()
    .toLowerCase();
}

/** 原榜（缓存里的 SceneItem[]）按当前性别偏好本地排名（近期热门不做番号去重），不重查源站 */
export function shapeSceneDataset(dataset: SceneDataset, options: GenderOptions): SceneDataset {
  const ranked = rankScenePreferences(dataset.items, {
    genders: options.genders,
    codeDedupe: false,
    allowUnknown: isTpdbHost(dataset.host),
  });
  return {
    ...dataset,
    items: ranked.map(({ item, rank }) => ({ ...item, rank })),
  };
}

export function createViewData(): ViewData {
  const mirror = createMirrorData();
  const ctx: SourceContext = createSourceContext();
  let deps: MirrorDeps | null = null;
  let sources: DiscoverSource[] | null = null;

  async function readSources(): Promise<DiscoverSource[]> {
    if (sources === null) sources = await mirror.sources();
    return sources;
  }

  async function boxOf(host: string | null): Promise<DiscoverSource> {
    const list = await readSources();
    const picked = host === null ? list[0] : list.find((source) => source.host === host);
    if (picked === undefined) throw new AppError("source", "还没有可用的数据源");
    if ((picked.apiKey ?? "") === "") throw new AppError("auth", "这个源没有配置 API Key");
    return picked;
  }

  async function mirrorDeps(): Promise<MirrorDeps> {
    if (deps === null) {
      const db = await getSharedDb();
      if (db === null) throw new AppError("unknown", "本机浏览器存储不可用（隐私模式？）");
      deps = { db };
    }
    return deps;
  }

  async function syncModuleFor(
    box: DiscoverSource,
    module: ModuleName,
    options: {
      dim: string;
      dateAfter?: string;
      meter?: RequestMeter;
      force?: boolean;
    },
  ) {
    const local = await mirrorDeps();
    return syncModule(
      local,
      {
        host: box.host,
        endpoint: box.endpoint,
        apiKey: box.apiKey,
        module,
        dim: options.dim,
        ...(options.dateAfter === undefined ? {} : { dateAfter: options.dateAfter }),
        ...(options.force === true ? { force: true } : {}),
      },
      async (args) => (await callSourceOp(ctx, args, options.meter)) as ModuleSyncBody,
    );
  }

  // 演员钻取页的源站兜底短缓存：非空 10 分钟、空结果 3 分钟，同 key 并发去重。
  const PERF_SCENE_TTL_MS = 10 * 60 * 1000;
  const PERF_SCENE_EMPTY_TTL_MS = 3 * 60 * 1000;
  const PERF_SCENE_CACHE_MAX = 96;
  const perfSceneCache = new Map<string, { at: number; items: SceneItem[] }>();
  const perfSceneInflight = new Map<string, Promise<SceneItem[]>>();
  let perfSceneGen = 0;

  function clearPerformerScenes(): void {
    perfSceneGen += 1;
    perfSceneCache.clear();
    perfSceneInflight.clear();
  }

  function todayLocalIso(): string {
    const now = new Date();
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  // 演员详情 10 分钟缓存：弹窗补全与「加入库」预览共用一次请求（原版同口径）
  const perfDetailCached = createPerfDetailCache<SourcePerformerDetail>(async (key) => {
    const cut = key.indexOf("|");
    if (cut <= 0) return null;
    const endpoint = key.slice(0, cut);
    const stashId = key.slice(cut + 1);
    const list = await readSources();
    const box = list.find((source) => source.endpoint === endpoint);
    if (box === undefined) return null;
    return boxPerformerDetail(box, stashId, { ctx, timeoutMs: discoveryTimeout(true) });
  });

  function rankAndShape(
    host: string,
    sourceName: string,
    rawScenes: Parameters<typeof fromSourceScene>[0][],
    options: GenderOptions,
  ): SceneItem[] {
    const allowUnknown = isTpdbHost(host);
    const ranked = rankScenes(rawScenes, {
      keep: (scene) =>
        scenePassesGender(
          (scene.performers ?? []).map((entry) => ({ gender: entry.performer?.gender ?? "" })),
          options.genders,
          allowUnknown,
        ),
      ...(options.codeDedupe
        ? { keyOf: (scene: Parameters<typeof fromSourceScene>[0]) => sceneKeyOf(scene.code ?? "") }
        : {}),
    });
    return ranked.map(({ item, rank }) => {
      const scene = fromSourceScene(item, host, sourceName);
      scene.rank = rank;
      return scene;
    });
  }

  async function trendingRaw(
    host: string | null,
    meter?: RequestMeter,
    force = false,
  ): Promise<SceneDataset> {
    const box = await boxOf(host);
    const snapshot = await syncModuleFor(box, "trending", {
      dim: moduleDim("trending"),
      ...(meter === undefined ? {} : { meter }),
      force,
    });
    const scenes = snapshot.scenes as Parameters<typeof fromSourceScene>[0][];
    return {
      host: box.host,
      sourceName: box.name,
      items: scenes.map((scene) => fromSourceScene(scene, box.host, box.name)),
      fetchedAt: Date.now(),
      degraded: snapshot.degraded,
    };
  }

  return {
    mirror,
    sources: readSources,

    async trending(host, options, meter) {
      return shapeSceneDataset(await trendingRaw(host, meter), options);
    },
    trendingRaw,

    async popular(host, options, meter) {
      const box = await boxOf(host);
      const snapshot = await syncModuleFor(box, "popular", {
        dim: moduleDim("popular", options.dateAfter),
        ...(options.dateAfter === undefined ? {} : { dateAfter: options.dateAfter }),
        ...(meter === undefined ? {} : { meter }),
        force: options.force === true,
      });
      if (snapshot.degraded) {
        return { host: box.host, sourceName: box.name, items: [], fetchedAt: 0, degraded: true };
      }
      const rawScenes = snapshot.scenes as Parameters<typeof fromSourceScene>[0][];
      const items = rankAndShape(box.host, box.name, rawScenes, options);
      return {
        host: box.host,
        sourceName: box.name,
        items,
        fetchedAt: Date.now(),
        degraded: false,
      };
    },

    async performers(host, options, meter) {
      const box = await boxOf(host);
      const snapshot = await syncModuleFor(box, "performers", {
        dim: moduleDim("performers"),
        ...(meter === undefined ? {} : { meter }),
        force: options.force === true,
      });
      if (snapshot.degraded) {
        return { items: [], degraded: true };
      }
      const genders = options.genders.length === 0 ? DEFAULT_GENDERS : options.genders;
      const allowed = new Set(genders.map((gender) => gender.toUpperCase()));
      const rows: SourcePerformer[] = [];
      for (const raw of snapshot.performers) {
        if (raw === null || typeof raw !== "object") continue;
        const entry = raw as SourcePerformer;
        if (String(entry.id ?? "") === "") continue;
        rows.push(entry);
      }
      // 名次取快照原始顺序（过滤/去重之前），性别过滤只剔除条目、不重排不重编号
      const ranked = rankScenes(rows, {
        keep: (row) => row.gender !== null && allowed.has(String(row.gender).toUpperCase()),
        keyOf: (row) => String(row.id ?? ""),
      });
      return {
        items: ranked.map(({ item: performer, rank }) => ({
          id: performer.id,
          name: performer.name,
          aliases: performer.aliases,
          ...(performer.birth_date !== null && performer.birth_date !== ""
            ? { birthdate: performer.birth_date }
            : {}),
          ...(performer.country !== null && performer.country !== ""
            ? { country: performer.country }
            : {}),
          gender: String(performer.gender ?? "").toUpperCase(),
          sceneCount: performer.scene_count,
          image: performer.images[0]?.url ?? "",
          rank,
        })),
        degraded: false,
      };
    },

    async studios(host, options) {
      const statsEpoch = networkStatsEpoch();
      const box = await boxOf(host);
      const favoriteRows = await favoriteStudioRows();
      if (favoriteRows.length === 0) {
        return { groups: [], generatedAt: 0, emptyReason: "no-favorites" };
      }
      const favorite = matchFavoriteStudios(favoriteRows, box.endpoint);
      if (favorite.linkedCount === 0) {
        return { groups: [], generatedAt: 0, emptyReason: "no-linked-favorites" };
      }
      const local = await mirrorDeps();
      const scope = "studios";
      const before = await localInfo(local, box.host, scope);
      let didFullPull = before.chunks === 0;
      const synced = await mirror.syncScope(box.host, scope);
      let info = await localInfo(local, box.host, scope);
      const stale = info.generatedAt <= 0 || Date.now() - info.generatedAt > MIRROR_FRESH_MS;
      const favChanged = info.favSig !== favorite.sig;
      const windowExpanded = info.windowDays > 0 && options.windowDays > info.windowDays;
      const needFull = !synced.hasCatalog || favChanged || windowExpanded;

      if (needFull || stale || options.force === true) {
        const result = await runPluginOp<SyncFetchResult>({
          mode: "sync_fetch",
          host: box.host,
          scope,
          syncMode: needFull ? "full" : "incr",
          windowDays: options.windowDays,
          ...(options.statsRound ? { statsRound: options.statsRound } : {}),
        });
        const row = result.sources?.[0];
        // 「工作室」模块只记服务端实际回源耗时；镜像新鲜未发 sync_fetch 不记
        recordSyncFetchModule("studios", row, statsEpoch);
        if (row === undefined) {
          const reason = String(result.skipped?.[0]?.reason ?? "");
          // 没有收藏工作室不是错误：空列表 + 说明
          if (reason === "no-favorite-studios") {
            return { groups: [], generatedAt: 0, emptyReason: "no-linked-favorites" };
          }
          throw new AppError(
            "source",
            "这个源取不到工作室新发布（" + (reason || "原因未知") + "）",
          );
        }
        if (row.ok === false) throw new AppError("source", String(row.error ?? "工作室取数失败"));
        if (needFull) didFullPull = true;
        await mirror.syncScope(box.host, scope, { full: needFull, fresh: true });
        info = await localInfo(local, box.host, scope);
      }

      let assembled = await assemble(local, box.host, scope);
      // 本地块缺失 / 损坏但 catalog 仍有块：强制全量重拉一次再拼
      if (
        (assembled === null || assembled.scenes.length === 0) &&
        info.chunks > 0 &&
        !didFullPull
      ) {
        await mirror.syncScope(box.host, scope, { full: true, fresh: true });
        info = await localInfo(local, box.host, scope);
        assembled = await assemble(local, box.host, scope);
      }
      // 原版 buildStudio 的组名优先取本地收藏工作室（`Prestige`），
      // 镜像里场景自带的 `studio.name` 大小写常不一样（`PRESTIGE`），只作兜底。
      const studioMeta = favorite.meta;
      const grouped = new Map<string, StudioGroup>();
      for (const item of hydrateScenes(assembled, box.host, box.name)) {
        // 性别偏好按场景剪（与原版 buildStudio 同一处）：全无演员的条目不拦
        if (!scenePassesGender(item.performers, options.genders)) continue;
        // 按 studio id 分组：TPDB 的「母厂牌」下挂一堆子站，按名字分会把一个工作室拆成几十组
        const key = item.studioId ?? item.studio.trim().toLowerCase() ?? "";
        const group = grouped.get(key) ?? {
          id: item.studioId ?? key,
          name: item.studio || "—",
          image: "",
          localId: "",
          items: [],
        };
        group.items.push(item);
        grouped.set(key, group);
      }
      const groups = [...grouped.values()];
      for (const group of groups) {
        group.items.sort((a, b) =>
          a.releaseDate === b.releaseDate ? 0 : a.releaseDate < b.releaseDate ? 1 : -1,
        );
        const localFav = studioMeta.get(group.id.trim().toLowerCase());
        if (localFav === undefined) continue;
        if (localFav.name !== "") group.name = localFav.name;
        group.image = localFav.image;
        group.localId = localFav.localId;
      }
      // 组顺序按最新日期降序；chips 的「按条数降序」在视图层再做一次（原版同处）
      groups.sort((a, b) => {
        const da = a.items[0]?.releaseDate ?? "";
        const db = b.items[0]?.releaseDate ?? "";
        if (da !== db) return da < db ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
      const now = await localInfo(local, box.host, scope);
      return {
        groups,
        generatedAt: now.generatedAt,
        emptyReason: groups.length === 0 ? "no-scenes" : null,
      };
    },

    async performerScenes(host, performerId, options) {
      const box = await boxOf(host);
      const since = windowStart(options.windowDays, todayLocalIso());
      const key = [
        box.endpoint,
        performerId,
        since ?? "",
        [...options.genders].sort().join(","),
        options.codeDedupe ? "1" : "0",
      ].join("|");
      const hit = perfSceneCache.get(key);
      if (hit !== undefined) {
        const ttl = hit.items.length > 0 ? PERF_SCENE_TTL_MS : PERF_SCENE_EMPTY_TTL_MS;
        if (Date.now() - hit.at < ttl) return hit.items;
      }
      const running = perfSceneInflight.get(key);
      if (running !== undefined) return running;
      const gen = perfSceneGen;
      const task = (async (): Promise<SceneItem[]> => {
        const page = await boxPerformerScenes(box, performerId, {
          ctx,
          timeoutMs: discoveryTimeout(true),
          perPage: 100,
          ...(since === null ? {} : { since }),
        });
        const allowUnknown = isTpdbHost(box.host);
        const kept = page.scenes.filter((scene) =>
          scenePassesGender(
            (scene.performers ?? []).map((entry) => ({
              gender: entry.performer?.gender ?? "",
            })),
            options.genders,
            allowUnknown,
          ),
        );
        const deduped = dedupeByCode(kept, (scene) => scene.code ?? "", options.codeDedupe);
        return deduped.map((scene) => fromSourceScene(scene, box.host, box.name));
      })();
      perfSceneInflight.set(key, task);
      try {
        const items = await task;
        if (gen === perfSceneGen) {
          perfSceneCache.delete(key);
          perfSceneCache.set(key, { at: Date.now(), items });
          if (perfSceneCache.size > PERF_SCENE_CACHE_MAX) {
            const oldest = perfSceneCache.keys().next().value;
            if (oldest !== undefined) perfSceneCache.delete(oldest);
          }
        }
        return items;
      } finally {
        if (perfSceneInflight.get(key) === task) perfSceneInflight.delete(key);
      }
    },
    clearPerformerScenes,

    async libraryPerformers(host) {
      const box = await boxOf(host);
      const endpoint = box.endpoint.trim();
      const rows = await localPerformerRows();
      const ids = new Set<string>();
      const localIds = new Map<string, string>();
      const aliases = new Map<string, string[]>();
      const meta = new Map<string, LocalPerformerMeta>();
      let total = 0;
      for (const row of rows) {
        for (const link of row.stashIds) {
          if (sameBoxEndpoint(link.endpoint, endpoint)) {
            const key = link.stashId.toLowerCase();
            ids.add(link.stashId);
            localIds.set(key, row.id);
            aliases.set(key, row.aliases);
            meta.set(key, {
              gender: row.gender,
              birthdate: row.birthdate,
              country: row.country,
              heightCm: row.heightCm,
              sceneTotal: row.sceneTotal,
            });
            total += 1;
            break;
          }
        }
      }
      return { ids, total, localIds, aliases, meta };
    },

    async performerSideInfo(host, ids) {
      const box = await boxOf(host);
      return performerPortraits(box, ids, { ctx, timeoutMs: discoveryTimeout(true) });
    },

    async performerDetail(host, stashId) {
      const box = await boxOf(host);
      return perfDetailCached(`${box.endpoint}|${stashId}`);
    },
  };
}

/** 累计热度的时间窗：天数 → 源站 date 条件的「严格大于」值 */
export function popularDateAfter(days: number, today: string): string | undefined {
  if (days <= 0) return undefined;
  return addDays(today, -days - 1);
}

/** 累计热度选「自某日起…」：起始日 → 源站 date 条件的「严格大于」值（含当天） */
export function popularSinceDateAfter(since: string): string | undefined {
  return /^\d{4}-\d{2}-\d{2}$/.test(since) ? addDays(since, -1) : undefined;
}

export type { Dataset, RefreshOutcome };

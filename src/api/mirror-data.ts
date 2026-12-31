/**
 * 发现页的数据适配器：把镜像层接到页面上。
 *
 * 只做「一个源、一个口径（演员维度）」的取数与读回，视图口径（总览/热门/演员/工作室）
 * 由 view-data 拼装。打开页面先对一次 catalog 指纹、按哈希拉变化块（只发 chunk_get，
 * 不发源站查询），再读本机镜像；只有 catalog 超过 12 小时才让服务端回源站补一轮（在外壳里判）。
 */
import { hostOf } from "../core/endpoints";
import { AppError } from "../core/errors";
import { type BackendBadge, normalizeBackendBadge } from "../core/poll";
import type { Assembled, Scope } from "../store/mirror";
import {
  assemble,
  getSharedDb,
  localInfo,
  pullScopes,
  stats,
  type Catalog,
  type MirrorDeps,
  type PullInfo,
} from "../store/mirror";
import { hydrateScenes, type SceneItem } from "../domain/scene";
import { DEFAULT_MIRROR_WINDOW_DAYS, needsFullRefetch } from "../domain/window";
import { networkStatsEpoch, recordSyncFetchModule } from "../store/network-stats";
import { runPluginOp } from "./plugin-op";
import { gql } from "./stash";

/** 同一源的刷新串行：发现页与角标轮询可能同时触发，别让服务端写两次 */
const inflightRefresh = new Map<
  string,
  { promise: Promise<RefreshOutcome>; windowDays: number; force: boolean }
>();

export interface DiscoverSource {
  host: string;
  endpoint: string;
  name: string;
  /** 源站 API Key：只有配置面拿得到，取数（trending/performers）要用 */
  apiKey: string;
}

export interface Dataset {
  host: string;
  sourceName: string;
  items: SceneItem[];
  /** 镜像真实生成时间（毫秒）：页头相对时间显示的就是它 */
  generatedAt: number;
  /** 服务端不可达、读的是本机旧镜像 */
  stale: boolean;
}

export interface RefreshOutcome extends Dataset {
  added: number;
  changed: number;
  /** 当前源没有关联演员：旧分块缓存保留但不展示，发现页显示空态 */
  noLinkedPerformers?: boolean;
  /** sync_fetch 成功后后端重算并重置 6 小时计时后的共享角标快照 */
  badge?: BackendBadge;
}

export interface DiscoverData {
  sources(): Promise<DiscoverSource[]>;
  /** 读本机镜像（不发任何请求）；没有镜像返回 null */
  load(host: string | null): Promise<Dataset | null>;
  /** 同步某个口径的 catalog/变化块（10 秒内复用上一次结果，避免首屏重复拉） */
  syncScope(
    host: string | null,
    scope: Scope,
    options?: { full?: boolean; fresh?: boolean },
  ): Promise<{ hasCatalog: boolean }>;
  /** 让服务端补一轮，再按指纹拉变化块 */
  refresh(
    host: string | null,
    options?: { force?: boolean; windowDays?: number; statsRound?: string },
  ): Promise<RefreshOutcome>;
  /** 重建本源镜像：服务端整份重取，成功后再整份重拉本机块 */
  rebuild(host: string | null, windowDays: number): Promise<RefreshOutcome>;
}

interface BoxesQuery {
  configuration?: {
    general?: {
      stashBoxes?: { name?: string; endpoint?: string; api_key?: string }[];
    };
  };
}

interface SyncFetchResult {
  sources?: {
    ok?: boolean;
    error?: string;
    rows?: number;
    written?: string[];
    fetchMs?: number;
  }[];
  skipped?: { host?: string; reason?: string }[];
  badge?: unknown;
}

function classifySourceError(text: string): AppError {
  const message = String(text ?? "");
  if (/429|rate.?limit|限流/i.test(message)) return new AppError("rate-limit", message);
  if (/401|403|api.?key|鉴权/i.test(message)) return new AppError("auth", message);
  if (/timeout|timed out|超时/i.test(message)) return new AppError("timeout", message);
  if (/unreachable|failed to fetch|connect|连不上|network/i.test(message)) {
    return new AppError("unreachable", message);
  }
  return new AppError("source", message);
}

/** 未配置源 / 没有关联演员：不是网络问题，文案要分开说 */
function skippedReason(reason: string): AppError {
  if (reason === "no-linked-performers") {
    return new AppError("source", "这个源上没有与库内演员关联的场景（先给演员建 stash-box 链接）");
  }
  if (reason === "no-api-key") return new AppError("auth", "这个源没有配置 API Key");
  return new AppError("source", "这个源暂时没有可取的数据（" + reason + "）");
}

export function createMirrorData(): DiscoverData {
  let deps: MirrorDeps | null = null;
  let boxes: DiscoverSource[] | null = null;
  const pulledAt = new Map<string, { at: number; hasCatalog: boolean }>();

  async function mirrorDeps(): Promise<MirrorDeps> {
    if (deps === null) {
      const db = await getSharedDb();
      if (db === null) throw new AppError("unknown", "本机浏览器存储不可用（隐私模式？）");
      deps = { db };
    }
    return deps;
  }

  async function readSources(): Promise<DiscoverSource[]> {
    if (boxes !== null) return boxes;
    const data = await gql<BoxesQuery>(
      "query{configuration{general{stashBoxes{name endpoint api_key}}}}",
    );
    const rows = data.configuration?.general?.stashBoxes ?? [];
    boxes = rows
      .filter((box) => typeof box.endpoint === "string" && box.endpoint !== "")
      .map((box) => {
        const endpoint = String(box.endpoint);
        const host = hostOf(endpoint);
        return {
          host,
          endpoint,
          name: String(box.name ?? "") || host,
          apiKey: String(box.api_key ?? ""),
        };
      });
    return boxes;
  }

  async function sourceNameOf(host: string): Promise<string> {
    try {
      const list = await readSources();
      return list.find((source) => source.host === host)?.name ?? host;
    } catch {
      return host;
    }
  }

  /** 没有指定源时：本机镜像里已存在的那个（多源时按 host 排序取第一个） */
  async function pickHost(): Promise<string | null> {
    const local = await stats(await mirrorDeps());
    const hosts = Object.keys(local.hosts)
      .map((key) => key.replace(/#studios$/, ""))
      .filter((host, index, all) => all.indexOf(host) === index)
      .sort();
    return hosts[0] ?? null;
  }

  async function readLocal(host: string, stale: boolean): Promise<Dataset | null> {
    const local = await mirrorDeps();
    const assembled: Assembled | null = await assemble(local, host, "perf");
    if (assembled === null) return null;
    const info = await localInfo(local, host, "perf");
    const sourceName = await sourceNameOf(host);
    return {
      host,
      sourceName,
      items: hydrateScenes(assembled, host, sourceName),
      generatedAt: info.generatedAt,
      stale,
    };
  }

  async function catalogOf(host: string): Promise<Catalog | null> {
    const result = await runPluginOp<{ catalog?: Catalog | null }>({ mode: "chunk_get", host });
    return result.catalog ?? null;
  }

  async function syncScopes(
    target: string,
    scopes: Scope[],
    full: boolean,
    fresh: boolean,
  ): Promise<{
    info: Partial<Record<Scope, PullInfo>>;
    hasCatalog: Partial<Record<Scope, boolean>>;
  }> {
    const cacheKeyOf = (scope: Scope): string => `${target}|${scope}`;
    if (!fresh && !full) {
      const rows = scopes.map((scope) => pulledAt.get(cacheKeyOf(scope)));
      if (rows.every((row) => row !== undefined && Date.now() - row.at < 10_000)) {
        const hasCatalog: Partial<Record<Scope, boolean>> = {};
        for (const scope of scopes) {
          hasCatalog[scope] = pulledAt.get(cacheKeyOf(scope))?.hasCatalog === true;
        }
        return { info: {}, hasCatalog };
      }
    }
    const local = await mirrorDeps();
    const result = await pullScopes(local, target, { scopes, full });
    for (const scope of scopes) {
      pulledAt.set(cacheKeyOf(scope), {
        at: Date.now(),
        hasCatalog: result.hasCatalog[scope] === true,
      });
    }
    return result;
  }

  return {
    sources: readSources,

    async syncScope(host, scope, options = {}) {
      const target = host ?? (await pickHost());
      if (target === null) return { hasCatalog: false };
      const result = await syncScopes(
        target,
        [scope],
        options.full === true,
        options.fresh === true,
      );
      return { hasCatalog: result.hasCatalog[scope] === true };
    },

    async load(host) {
      const target = host ?? (await pickHost());
      if (target === null) return null;
      // 打开页面 = 先对一次 catalog 指纹再拉变化块（原版 readSyncScenes → SSD.sync.refresh）：
      // 只发 mirror_get、按块哈希取差异，不发源站查询；别的设备或轮询刷新过镜像时，
      // 这里打开就能跟上。
      // 服务端不可达 / 还没建镜像 → 退回纯本机拼装，并标 stale（页头照实说）。
      let stale = false;
      try {
        const result = await syncScopes(target, ["perf", "studios"], false, true);
        if (result.hasCatalog.perf !== true) stale = true;
      } catch {
        stale = true;
      }
      return readLocal(target, stale);
    },

    async refresh(host, options = {}) {
      const target = host ?? (await pickHost());
      if (target === null) throw new AppError("source", "还没有可用的数据源");
      const windowDays = options.windowDays ?? DEFAULT_MIRROR_WINDOW_DAYS;
      const force = options.force === true;
      // 同参复用；参数不同（窗口变了 / 强制刷新）等上一轮落地后按新参数重跑。
      // 直接并行会让两次 sync_fetch 同时读改写同一份 catalog。
      for (;;) {
        const running = inflightRefresh.get(target);
        if (running === undefined) break;
        if (running.windowDays === windowDays && running.force === force) return running.promise;
        try {
          await running.promise;
        } catch {
          // 上一轮的失败与本次无关
        }
      }
      const task = refreshTarget(target, { ...options, windowDays }).finally(() => {
        if (inflightRefresh.get(target)?.promise === task) inflightRefresh.delete(target);
      });
      inflightRefresh.set(target, { promise: task, windowDays, force });
      return task;
    },

    async rebuild(host, windowDays) {
      const target = host ?? (await pickHost());
      if (target === null) throw new AppError("source", "还没有可用的数据源");
      // 先让服务端把整棵 sync 删掉，再按 full 重取；本机块此时一个都没动
      await runPluginOp({ mode: "maintenance_reset", host: target });
      return refreshTarget(target, { force: true, windowDays });
    },
  };

  async function refreshTarget(
    target: string,
    options: { force?: boolean; windowDays?: number; statsRound?: string },
  ): Promise<RefreshOutcome> {
    const statsEpoch = networkStatsEpoch();
    const local = await mirrorDeps();
    const before = await assemble(local, target, "perf");
    const beforeRows = before?.scenes.length ?? 0;

    const catalog = await catalogOf(target);
    const windowDays = options.windowDays ?? DEFAULT_MIRROR_WINDOW_DAYS;
    const cachedDays = Number(catalog?.windowDays ?? 0);
    const mode =
      options.force === true || catalog === null || needsFullRefetch(cachedDays, windowDays)
        ? "full"
        : "incr";

    const result = await runPluginOp<SyncFetchResult>({
      mode: "sync_fetch",
      host: target,
      syncMode: mode,
      windowDays,
      ...(options.statsRound ? { statsRound: options.statsRound } : {}),
    });
    const row = result.sources?.[0];
    // 「最新」模块只记服务端实际回源耗时；没有发起源站请求（无关联演员/插件调用失败）不记
    recordSyncFetchModule("latest", row, statsEpoch);
    if (!row) {
      const skipped = result.skipped?.[0];
      if (skipped?.reason === "no-linked-performers") {
        return {
          host: target,
          sourceName: await sourceNameOf(target),
          items: [],
          generatedAt: 0,
          stale: false,
          added: 0,
          changed: 0,
          noLinkedPerformers: true,
          ...(result.badge === undefined || result.badge === null
            ? {}
            : { badge: normalizeBackendBadge(result.badge) }),
        };
      }
      throw skipped === undefined
        ? new AppError("source", "这个源这一轮没有取到数据")
        : skippedReason(String(skipped.reason ?? ""));
    }
    if (row.ok === false) throw classifySourceError(String(row.error ?? ""));

    const full = catalog === null || options.force === true;
    const pulled = await syncScopes(target, ["perf"], full, true);
    const info = pulled.info.perf;
    if (info === undefined || pulled.hasCatalog.perf !== true) {
      throw new AppError("source", "镜像生成失败");
    }
    const dataset = await readLocal(target, false);
    const items = dataset?.items ?? [];
    return {
      host: target,
      sourceName: dataset?.sourceName ?? target,
      items,
      generatedAt: dataset?.generatedAt ?? info.generatedAt,
      stale: false,
      added: Math.max(0, items.length - beforeRows),
      changed: info.changed.length,
      ...(result.badge === undefined || result.badge === null
        ? {}
        : { badge: normalizeBackendBadge(result.badge) }),
    };
  }
}

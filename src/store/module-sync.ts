/**
 * 发现页模块快照的浏览器镜像（近期热门 / 累计热度 / 热门演员榜）。
 *
 * 服务端按 `(源, 模块, 维度)` 保存权威分块快照；浏览器把同一份快照存进
 * `ssdDiscoverSync`，按块哈希只拉变化块，组装时再从本地块还原。
 */
import {
  ST_CHUNK,
  ST_META,
  catalogTime,
  chunkKey,
  decodeChunk,
  saveChunk,
  type Catalog,
  type CatalogChunk,
  type MirrorDeps,
} from "./mirror";

export type ModuleName = "trending" | "popular" | "performers";

export interface ModuleSyncRequest {
  host: string;
  endpoint: string;
  apiKey: string;
  module: ModuleName;
  dim: string;
  dateAfter?: string;
  force?: boolean;
}

export interface ModuleSyncBody {
  catalog?: unknown;
  chunks?: Record<string, Record<string, unknown>>;
  refreshed?: boolean;
  stale?: boolean;
}

export interface ModuleCatalog {
  fm: number;
  host?: string;
  module?: string;
  dim?: string;
  rev?: number;
  generatedAt?: number;
  ttlMs?: number;
  degraded?: boolean;
  chunks: CatalogChunk[];
  ranks?: string[];
  itemCount?: number;
  [field: string]: unknown;
}

export interface ModuleSnapshot {
  catalog: ModuleCatalog;
  scenes: unknown[];
  performers: unknown[];
  degraded: boolean;
  generatedAt: number;
  refreshed: boolean;
}

export function moduleDim(module: ModuleName, dateAfter?: string): string {
  if (module === "popular") return dateAfter ? `after:${dateAfter}` : "all";
  if (module === "performers") return "top100";
  return "base";
}

export function moduleNs(host: string, module: ModuleName, dim: string): string {
  return `m:${host}:${module}:${dim}`;
}

function asChunkList(value: unknown): CatalogChunk[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is CatalogChunk =>
      entry !== null &&
      typeof entry === "object" &&
      typeof (entry as CatalogChunk).key === "string" &&
      typeof (entry as CatalogChunk).hash === "string",
  );
}

function hashMap(value: unknown): Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, string>;
}

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

async function pruneOldPopular(deps: MirrorDeps, host: string, keepNs: string): Promise<void> {
  const start = startOfToday();
  const rows = await deps.db.getAll(ST_META);
  const prefix = `m:${host}:popular:`;
  for (const row of rows) {
    if (row.kind !== "module" || row.module !== "popular") continue;
    const key = String(row.key ?? "");
    if (key === keepNs || !key.startsWith(prefix)) continue;
    const generatedAt = Number(row.generatedAt ?? 0);
    if (generatedAt <= 0 || generatedAt >= start) continue;
    const chunks = await deps.db.byIndex(ST_CHUNK, "host", key);
    for (const chunk of chunks) await deps.db.delete(ST_CHUNK, String(chunk.key ?? ""));
    await deps.db.delete(ST_META, key);
  }
}

/** 通知服务端 ensure 一次，并把返回的变化块合并进本地镜像，返回拼好的快照内容。 */
export async function syncModule(
  deps: MirrorDeps,
  request: ModuleSyncRequest,
  invoke: (args: Record<string, unknown>) => Promise<ModuleSyncBody>,
): Promise<ModuleSnapshot> {
  const ns = moduleNs(request.host, request.module, request.dim);
  const meta = await deps.db.get(ST_META, ns);
  const oldHashes = meta && meta.kind === "module" ? hashMap(meta.chunks) : {};
  const body = await invoke({
    mode: "module_sync",
    host: request.host,
    endpoint: request.endpoint,
    apiKey: request.apiKey,
    module: request.module,
    dim: request.dim,
    ...(request.dateAfter === undefined ? {} : { dateAfter: request.dateAfter }),
    ...(request.force === true ? { force: true } : {}),
    known: oldHashes,
  });
  const rawCatalog = body?.catalog;
  if (rawCatalog === null || typeof rawCatalog !== "object") {
    throw new Error("模块快照返回无效");
  }
  const catalog = rawCatalog as ModuleCatalog;
  catalog.chunks = asChunkList(catalog.chunks);
  const incoming = body?.chunks ?? {};
  const newHashes: Record<string, string> = {};
  const newKeys = new Set<string>();
  for (const desc of catalog.chunks) {
    newKeys.add(desc.key);
    newHashes[desc.key] = desc.hash;
    const chunk = incoming[desc.key];
    if (chunk !== undefined && chunk !== null && typeof chunk === "object") {
      await saveChunk(deps, ns, chunk as Record<string, unknown>);
    }
  }
  for (const key of Object.keys(oldHashes)) {
    if (!newKeys.has(key)) await deps.db.delete(ST_CHUNK, chunkKey(ns, key));
  }
  const generatedAt = catalogTime(catalog as unknown as Catalog);
  const degraded = catalog.degraded === true;
  const ranks = Array.isArray(catalog.ranks)
    ? catalog.ranks.filter((entry): entry is string => typeof entry === "string")
    : [];
  await deps.db.put(ST_META, {
    key: ns,
    kind: "module",
    fm: 1,
    host: request.host,
    module: request.module,
    dim: request.dim,
    rev: Number(catalog.rev ?? 0),
    generatedAt,
    at: Date.now(),
    degraded,
    ranks,
    chunks: newHashes,
  });
  if (request.module === "popular") await pruneOldPopular(deps, request.host, ns);

  const records = await deps.db.byIndex(ST_CHUNK, "host", ns);
  const decoded = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    const ck = String(record.ck ?? "");
    const value = await decodeChunk(record);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      decoded.set(ck, value as Record<string, unknown>);
    }
  }
  const scenes: unknown[] = [];
  const performers: unknown[] = [];
  if (request.module === "performers") {
    const byId = new Map<string, unknown>();
    for (const desc of catalog.chunks) {
      const chunk = decoded.get(desc.key);
      const entry = chunk?.entry;
      if (entry === null || typeof entry !== "object") continue;
      const id = String((entry as { id?: unknown }).id ?? "");
      if (id !== "") byId.set(id, entry);
    }
    const order = ranks.length > 0 ? ranks : [...byId.keys()];
    const seen = new Set<string>();
    for (const id of order) {
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = byId.get(id);
      if (entry !== undefined) performers.push(entry);
    }
  } else {
    for (const desc of catalog.chunks) {
      const chunk = decoded.get(desc.key);
      const rows = chunk?.scenes;
      if (!Array.isArray(rows)) continue;
      for (const scene of rows) scenes.push(scene);
    }
  }
  return {
    catalog,
    scenes,
    performers,
    degraded,
    generatedAt,
    refreshed: body?.refreshed === true,
  };
}

/**
 * 浏览器镜像：`ssdDiscoverSync`（store `chunks` / `meta`）。
 *
 * 服务端是写者（按 ISO 周分块 + 算指纹 + 写 catalog），这里是读者：
 * 对指纹 → 只拉变化块 → 存块 → 拼成渲染用结构。只存块，不存「拼好的全量」。
 * 分块键、哈希、catalog 字段名固定。
 */
import { runPluginOp } from "../api/plugin-op";
import { type ByteRecord, estimateQuota, evictOldest, mirrorLimit } from "./capacity";
import { type Db, type DbRecord, openDb } from "./idb";

export const SYNC_FMT = 1;
export const DB_NAME = "ssdDiscoverSync";
export const DB_VER = 1;
export const ST_CHUNK = "chunks";
export const ST_META = "meta";
/** 共享镜像（演员 / 工作室）多久算旧：打开发现页时超过该值才触发后台增量刷新 */
export const MIRROR_FRESH_MS = 12 * 60 * 60 * 1000;
const PULL_BATCH_BYTES = 4 * 1024 * 1024;

export type Scope = "perf" | "studios";

export interface CatalogChunk {
  key: string;
  hash: string;
  rows?: number;
  bytes?: number;
  minDate?: string;
  maxDate?: string;
}

export interface Catalog {
  fm: number;
  host?: string;
  scope?: string;
  rev?: number;
  windowDays?: number;
  spillDays?: number;
  favSig?: string;
  generatedAt?: number;
  chunks: CatalogChunk[];
  [field: string]: unknown;
}

export interface PullOptions {
  scope?: Scope;
  full?: boolean;
  /** 调用方刚问过服务端 catalog 时直接给，别为同一份 1KB 再发一次 */
  catalog?: Catalog | null;
}

export interface PullInfo {
  host: string;
  scope: Scope;
  rev: number;
  changed: string[];
  removed: string[];
  bytes: number;
  rows: number;
  reused: boolean;
  /** 镜像真实生成时间（毫秒）；服务端不可达时页头要靠它说「这份镜像什么时候生成的」 */
  generatedAt: number;
}

export interface Assembled {
  host: string;
  scenes: SlimScene[];
  perfIndex: Record<string, { n?: string; g?: string }>;
  tagDict: string[];
  chunks: number;
}

export interface SlimScene {
  id: string;
  [field: string]: unknown;
  tags?: number[];
}

export interface MirrorDeps {
  db: Db;
  runOp?: typeof runPluginOp;
  /** 镜像上限（字节）；默认按浏览器配额推 */
  limitBytes?: () => Promise<number>;
}

let sharedDb: Promise<Db | null> | null = null;

/** 真实运行用的默认库（只在这里开一次） */
export function getSharedDb(): Promise<Db | null> {
  if (!sharedDb) {
    sharedDb = openDb(DB_NAME, DB_VER, [
      {
        name: ST_CHUNK,
        indexes: [
          { name: "host", keyPath: "host" },
          { name: "at", keyPath: "at" },
        ],
      },
      { name: ST_META },
    ]);
  }
  return sharedDb;
}

export function normalizeScope(scope: string | undefined): Scope {
  return scope === "studios" ? "studios" : "perf";
}

/** 每源每个口径一份命名空间：演员维度用 host，工作室维度用 host#studios */
export function nsKey(host: string, scope?: string): string {
  const s = normalizeScope(scope);
  return s === "perf" ? String(host) : `${host}#${s}`;
}

export function chunkKey(ns: string, ck: string): string {
  return `${ns}|${ck}`;
}

/** catalog.generatedAt 是秒（py 用 int(time.time())）→ 统一换成毫秒 */
export function catalogTime(catalog: Catalog | null | undefined): number {
  const value = Number(catalog?.generatedAt ?? 0);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value < 1e12 ? value * 1000 : value;
}

async function gzipText(text: string): Promise<Uint8Array | null> {
  if (typeof CompressionStream !== "function" || typeof Blob !== "function") return null;
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

async function gunzipText(payload: Uint8Array): Promise<string> {
  const part = payload.buffer.slice(
    payload.byteOffset,
    payload.byteOffset + payload.byteLength,
  ) as ArrayBuffer;
  const stream = new Blob([part]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

export async function decodeChunk(record: DbRecord): Promise<unknown | null> {
  try {
    if (record.gz === true && record.payload instanceof Uint8Array) {
      return JSON.parse(await gunzipText(record.payload)) as unknown;
    }
    return JSON.parse(String(record.payload)) as unknown;
  } catch {
    return null;
  }
}

export async function saveChunk(
  deps: MirrorDeps,
  ns: string,
  chunk: Record<string, unknown>,
): Promise<void> {
  const text = JSON.stringify(chunk);
  const packed = await gzipText(text);
  await deps.db.put(ST_CHUNK, {
    key: chunkKey(ns, String(chunk.key ?? "")),
    host: ns,
    ck: String(chunk.key ?? ""),
    hash: String(chunk.hash ?? ""),
    rows: Number(chunk.rows ?? 0),
    fm: Number(chunk.fm ?? SYNC_FMT),
    at: Date.now(),
    bytes: packed ? packed.byteLength : text.length,
    gz: packed !== null,
    payload: packed ?? text,
  });
}

async function readMeta(deps: MirrorDeps, ns: string): Promise<DbRecord | null> {
  const meta = await deps.db.get(ST_META, ns);
  if (!meta || meta.fm !== SYNC_FMT) return null;
  return meta && typeof meta.chunks === "object" && meta.chunks !== null ? meta : null;
}

async function writeMeta(
  deps: MirrorDeps,
  ns: string,
  catalog: Catalog,
  hashes: Record<string, string>,
): Promise<void> {
  await deps.db.put(ST_META, {
    key: ns,
    fm: SYNC_FMT,
    host: ns,
    scope: normalizeScope(catalog.scope),
    rev: Number(catalog.rev ?? 0),
    windowDays: Number(catalog.windowDays ?? 0),
    spillDays: Number(catalog.spillDays ?? 0),
    favSig: String(catalog.favSig ?? ""),
    generatedAt: catalogTime(catalog),
    at: Date.now(),
    chunks: hashes,
  });
}

async function limitOf(deps: MirrorDeps): Promise<number> {
  if (deps.limitBytes) return deps.limitBytes();
  return mirrorLimit(await estimateQuota());
}

export async function enforceCapacity(
  deps: MirrorDeps,
): Promise<{ evicted: number; remainingBytes: number }> {
  const rows = await deps.db.getAll(ST_CHUNK);
  const records: (ByteRecord & { dbKey: string })[] = rows.map((row) => ({
    key: String(row.key),
    dbKey: String(row.key),
    bytes: Number(row.bytes ?? 0),
    at: Number(row.at ?? 0),
  }));
  const evicted: string[] = [];
  const result = await evictOldest(records, await limitOf(deps), async (key) => {
    evicted.push(String(key));
    await deps.db.delete(ST_CHUNK, key);
  });
  // 淘汰掉的块必须从 meta 的指纹表里同步删掉：否则下一次 pull 认为「无变化」，
  // assemble 会长期拿缺块的数据（条数静默变少），而且再也不会补回来。
  if (evicted.length > 0) await pruneMetaChunks(deps, evicted);
  return result;
}

/** 把一批被淘汰的块从对应命名空间的 meta.chunks 里删掉（每个命名空间只写一次） */
async function pruneMetaChunks(deps: MirrorDeps, keys: readonly string[]): Promise<void> {
  const byNs = new Map<string, Set<string>>();
  for (const key of keys) {
    const cut = key.lastIndexOf("|");
    if (cut <= 0) continue;
    const ns = key.slice(0, cut);
    const ck = key.slice(cut + 1);
    const bag = byNs.get(ns) ?? new Set<string>();
    bag.add(ck);
    byNs.set(ns, bag);
  }
  for (const [ns, dropped] of byNs) {
    const meta = await deps.db.get(ST_META, ns);
    if (!meta || typeof meta.chunks !== "object" || meta.chunks === null) continue;
    const chunks = { ...(meta.chunks as Record<string, string>) };
    let changed = false;
    for (const ck of dropped) {
      if (ck in chunks) {
        delete chunks[ck];
        changed = true;
      }
    }
    if (!changed) continue;
    await deps.db.put(ST_META, { ...meta, chunks, at: Date.now() });
  }
}

/** 按 catalog 体积把待拉块键切批，单批不超过 4MB */
function batchKeysByBytes(keys: readonly string[], remote: Map<string, CatalogChunk>): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let batchBytes = 0;
  for (const key of keys) {
    const size = remote.get(key)?.bytes ?? 0;
    if (batch.length > 0 && batchBytes + size > PULL_BATCH_BYTES) {
      batches.push(batch);
      batch = [];
      batchBytes = 0;
    }
    batch.push(key);
    batchBytes += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** 对指纹、拉变化块、写 meta；返回这一轮发生了什么 */
export async function pull(
  deps: MirrorDeps,
  host: string,
  options: PullOptions = {},
): Promise<PullInfo> {
  const scope = normalizeScope(options.scope);
  const ns = nsKey(host, scope);
  const runOp = deps.runOp ?? runPluginOp;

  const catalog =
    options.catalog ??
    (await runOp<{ catalog?: Catalog }>({ mode: "chunk_get", host, scope })).catalog ??
    null;
  if (!catalog || !Array.isArray(catalog.chunks)) {
    throw new Error("服务端没有这个口径的镜像（先跑一次取数）");
  }
  if (catalog.fm !== SYNC_FMT) {
    throw new Error(`catalog 格式 ${catalog.fm} 与本端 ${SYNC_FMT} 不一致`);
  }

  const remote = new Map<string, CatalogChunk>();
  let rows = 0;
  let bytes = 0;
  for (const chunk of catalog.chunks) {
    if (!chunk?.key) continue;
    remote.set(chunk.key, chunk);
    rows += chunk.rows ?? 0;
    bytes += chunk.bytes ?? 0;
  }

  const local = await readMeta(deps, ns);
  const localHashes = (local?.chunks as Record<string, string> | undefined) ?? {};
  const needFull = options.full === true || local === null;

  const changed: string[] = [];
  for (const [key, chunk] of remote) {
    if (needFull || localHashes[key] !== chunk.hash) changed.push(key);
  }
  const removed = Object.keys(localHashes).filter((key) => !remote.has(key));
  const generatedAt = catalogTime(catalog);

  if (changed.length === 0 && removed.length === 0) {
    // 没有变化也把 catalog 元信息写回：generatedAt 要能读到
    await writeMeta(deps, ns, catalog, localHashes);
    return {
      host,
      scope,
      rev: Number(catalog.rev ?? 0),
      changed: [],
      removed: [],
      bytes,
      rows,
      reused: true,
      generatedAt,
    };
  }

  for (const key of removed) await deps.db.delete(ST_CHUNK, chunkKey(ns, key));

  const hashes: Record<string, string> = {};
  for (const [key, chunk] of remote) {
    if (!changed.includes(key)) hashes[key] = chunk.hash;
  }

  // 按体积分批，单次不超过 4MB
  for (const keys of batchKeysByBytes(changed, remote)) {
    const got = await runOp<{ chunks?: Record<string, Record<string, unknown>> }>({
      mode: "chunk_get",
      host,
      scope,
      keys,
    });
    for (const key of keys) {
      const chunk = got.chunks?.[key];
      if (!chunk) continue;
      await saveChunk(deps, ns, chunk);
      hashes[key] = String(chunk.hash ?? remote.get(key)?.hash ?? "");
    }
  }

  await writeMeta(deps, ns, catalog, hashes);
  await enforceCapacity(deps);
  return {
    host,
    scope,
    rev: Number(catalog.rev ?? 0),
    changed,
    removed,
    bytes,
    rows,
    reused: false,
    generatedAt,
  };
}

interface MirrorScopePayload {
  catalog?: Catalog | null;
  chunks?: Record<string, Record<string, unknown>>;
  missing?: string[];
  /** 本次预算内没放下全部变化块，余下用 chunk_get 分批补齐 */
  more?: boolean;
}

export interface PullScopesOptions {
  scopes?: Scope[];
  /** true/对象：对应口径忽略本端哈希整份拉（首次没有本地 meta 或强制重建） */
  full?: boolean | Partial<Record<Scope, boolean>>;
}

export interface PullScopesResult {
  info: Partial<Record<Scope, PullInfo>>;
  hasCatalog: Partial<Record<Scope, boolean>>;
}

/**
 * 一次后端 op 拉多个口径的 catalog + 变化块（`mirror_get`），替代每口径
 * catalog + keys 两三次串行 Python。`pull` 保留给旧调用/单测。
 */
export async function pullScopes(
  deps: MirrorDeps,
  host: string,
  options: PullScopesOptions = {},
): Promise<PullScopesResult> {
  const scopes = (options.scopes ?? ["perf", "studios"]).map(normalizeScope);
  const runOp = deps.runOp ?? runPluginOp;
  const localMeta = new Map<Scope, DbRecord | null>();
  const locals = new Map<Scope, Record<string, string>>();
  const requested: Record<string, Record<string, string>> = {};
  for (const scope of scopes) {
    const local = await readMeta(deps, nsKey(host, scope));
    localMeta.set(scope, local);
    const hashes = (local?.chunks as Record<string, string> | undefined) ?? {};
    locals.set(scope, hashes);
    const wantFull =
      typeof options.full === "boolean" ? options.full : options.full?.[scope] === true;
    requested[scope] = wantFull || local === null ? {} : hashes;
  }
  const response = await runOp<{ scopes?: Record<string, MirrorScopePayload> }>({
    mode: "mirror_get",
    host,
    scopes: requested,
    // 与 pull / V2 同口径：单次响应里的变化块合计不超过 4MB
    maxChunkBytes: PULL_BATCH_BYTES,
  });
  const info: Partial<Record<Scope, PullInfo>> = {};
  const hasCatalog: Partial<Record<Scope, boolean>> = {};
  let wrote = false;

  for (const scope of scopes) {
    const ns = nsKey(host, scope);
    const payload = response.scopes?.[scope];
    const catalog = payload?.catalog ?? null;
    hasCatalog[scope] = Boolean(catalog && Array.isArray(catalog.chunks));
    if (!catalog || !Array.isArray(catalog.chunks)) {
      info[scope] = {
        host,
        scope,
        rev: 0,
        changed: [],
        removed: [],
        bytes: 0,
        rows: 0,
        reused: true,
        generatedAt: 0,
      };
      continue;
    }
    if (catalog.fm !== SYNC_FMT) {
      throw new Error(`catalog 格式 ${catalog.fm} 与本端 ${SYNC_FMT} 不一致`);
    }
    const remote = new Map<string, CatalogChunk>();
    let rows = 0;
    let bytes = 0;
    for (const chunk of catalog.chunks) {
      if (!chunk?.key) continue;
      remote.set(chunk.key, chunk);
      rows += chunk.rows ?? 0;
      bytes += chunk.bytes ?? 0;
    }
    const local = localMeta.get(scope) ?? null;
    const localHashes = locals.get(scope) ?? {};
    const wantFull =
      typeof options.full === "boolean" ? options.full : options.full?.[scope] === true;
    const needFull = wantFull || local === null;
    const changed: string[] = [];
    for (const [key, chunk] of remote) {
      if (needFull || localHashes[key] !== chunk.hash) changed.push(key);
    }
    const removed = Object.keys(localHashes).filter((key) => !remote.has(key));
    const generatedAt = catalogTime(catalog);
    const changedSet = new Set(changed);
    const hashes: Record<string, string> = {};
    for (const [key, chunk] of remote) {
      if (!changedSet.has(key)) hashes[key] = chunk.hash;
    }
    if (changed.length === 0 && removed.length === 0) {
      await writeMeta(deps, ns, catalog, localHashes);
      info[scope] = {
        host,
        scope,
        rev: Number(catalog.rev ?? 0),
        changed: [],
        removed: [],
        bytes,
        rows,
        reused: true,
        generatedAt,
      };
      continue;
    }
    for (const key of removed) await deps.db.delete(ST_CHUNK, chunkKey(ns, key));
    const chunks = payload?.chunks ?? {};
    for (const key of changed) {
      const chunk = chunks[key];
      if (!chunk) continue;
      await saveChunk(deps, ns, chunk);
      hashes[key] = String(chunk.hash ?? remote.get(key)?.hash ?? "");
    }
    // mirror_get 按 4MB 预算只回了一部分时，剩余块继续按 4MB 分批用 chunk_get 补齐
    const leftovers = changed.filter((key) => chunks[key] === undefined);
    for (const keys of batchKeysByBytes(leftovers, remote)) {
      const got = await runOp<{ chunks?: Record<string, Record<string, unknown>> }>({
        mode: "chunk_get",
        host,
        scope,
        keys,
      });
      for (const key of keys) {
        const chunk = got.chunks?.[key];
        if (!chunk) continue;
        await saveChunk(deps, ns, chunk);
        hashes[key] = String(chunk.hash ?? remote.get(key)?.hash ?? "");
      }
    }
    await writeMeta(deps, ns, catalog, hashes);
    wrote = true;
    info[scope] = {
      host,
      scope,
      rev: Number(catalog.rev ?? 0),
      changed,
      removed,
      bytes,
      rows,
      reused: false,
      generatedAt,
    };
  }
  if (wrote) await enforceCapacity(deps);
  return { info, hasCatalog };
}

/** 把块拼成渲染结构：块内标签下标重映射到全局 tagDict，场景按日期倒序 */
export async function assemble(
  deps: MirrorDeps,
  host: string,
  scope?: string,
): Promise<Assembled | null> {
  const ns = nsKey(host, scope);
  const records = await deps.db.byIndex(ST_CHUNK, "host", ns);
  if (records.length === 0) return null;

  records.sort((a, b) => String(a.ck ?? "").localeCompare(String(b.ck ?? "")));
  const chunks: Record<string, unknown>[] = [];
  for (const record of records) {
    const chunk = await decodeChunk(record);
    if (chunk && typeof chunk === "object") chunks.push(chunk as Record<string, unknown>);
  }

  const tagDict: string[] = [];
  const tagIndex = new Map<string, number>();
  const perfIndex: Assembled["perfIndex"] = {};
  const scenes: SlimScene[] = [];
  const seen = new Set<string>();

  for (const chunk of chunks) {
    const dict = Array.isArray(chunk.tagDict) ? (chunk.tagDict as string[]) : [];
    const map = dict.map((name) => {
      const found = tagIndex.get(name);
      if (found !== undefined) return found;
      const next = tagDict.length;
      tagDict.push(name);
      tagIndex.set(name, next);
      return next;
    });

    const index = (chunk.perfIndex ?? {}) as Assembled["perfIndex"];
    for (const [id, record] of Object.entries(index)) {
      if (!perfIndex[id]) perfIndex[id] = record;
    }

    const rows = Array.isArray(chunk.scenes) ? (chunk.scenes as SlimScene[]) : [];
    for (const scene of rows) {
      if (!scene || !scene.id || seen.has(scene.id)) continue;
      seen.add(scene.id);
      if (Array.isArray(scene.tags) && scene.tags.length > 0) {
        scene.tags = scene.tags.map((tag) =>
          typeof tag === "number" && map[tag] !== undefined ? map[tag] : tag,
        );
      }
      scenes.push(scene);
    }
  }

  // 只按日期倒序、同日期保持块内插入顺序（原版 assemble 不排 id，后续「每人上限」
  // 是顺序敏感的软上限：同日期若按 id 改了先后，被裁掉的条数就和原版对不上）。
  scenes.sort((a, b) => {
    const da = String(a.release_date ?? "");
    const db = String(b.release_date ?? "");
    if (da === db) return 0;
    return da < db ? 1 : -1;
  });

  return { host: ns, scenes, perfIndex, tagDict, chunks: records.length };
}

/** 本机 meta 记着的 catalog 元信息（生成时间、收藏指纹、窗口、块数） */
export async function localInfo(
  deps: MirrorDeps,
  host: string,
  scope?: string,
): Promise<{
  generatedAt: number;
  at: number;
  favSig: string;
  windowDays: number;
  chunks: number;
}> {
  const meta = await readMeta(deps, nsKey(host, scope));
  const rawChunks = meta?.chunks;
  const chunks =
    rawChunks !== null && typeof rawChunks === "object"
      ? Object.keys(rawChunks as Record<string, string>).length
      : 0;
  return {
    generatedAt: Number(meta?.generatedAt ?? 0),
    at: Number(meta?.at ?? 0),
    favSig: String(meta?.favSig ?? ""),
    windowDays: Number(meta?.windowDays ?? 0),
    chunks,
  };
}

export async function stats(deps: MirrorDeps): Promise<{
  limitBytes: number;
  total: number;
  hosts: Record<string, { chunks: number; rows: number; bytes: number }>;
}> {
  const rows = await deps.db.getAll(ST_CHUNK);
  const hosts: Record<string, { chunks: number; rows: number; bytes: number }> = {};
  for (const row of rows) {
    const key = String(row.host ?? "?");
    const entry = hosts[key] ?? { chunks: 0, rows: 0, bytes: 0 };
    entry.chunks += 1;
    entry.rows += Number(row.rows ?? 0);
    entry.bytes += Number(row.bytes ?? 0);
    hosts[key] = entry;
  }
  return { limitBytes: await limitOf(deps), total: rows.length, hosts };
}

/**
 * 忽略名单：本机只存**判断用的 id 集**（`SSD:dp:ignore.v3`），服务端
 * `meta-ignore.json` 是权威副本（记录带标题 / 封面等管理页字段）。
 *
 * 为什么本地不存快照：1 万场景 + 1 万演员的完整快照约 4.7MB，localStorage 装不下；
 * id 集约 400KB，打开页面同步可读，列表过滤每帧都要问它。管理页的标题 / 搜索
 * 走服务端 `meta_query`（一次 96 行）。
 *
 * 写：只把「这次新增 / 删除」排队，`meta_merge` 增量合并（300KB 切批）；
 * stale 时 adopt 服务端 id 集后重放本批；条数上限由服务端按 `at` 淘汰，
 * 它回传 `droppedKeys`，这里照着从本地删掉。
 */
import { type BootstrapOptions, bootstrapIgnoreSnapshot } from "../api/bootstrap";
import { type IgnoreIds, metaMerge, metaQuery } from "../api/meta";
import { sameBoxEndpoint, sourceIdKey, splitSourceIdKey } from "../core/endpoints";
import { readJson, writeJson } from "./prefs-local";

export const IGNORE_KEY = "SSD:dp:ignore.v3";
export const IGNORE_CHANGED = "ssd:ignore-changed";
export const IGNORE_BATCH_BYTES = 300_000;
export const IGNORE_FLUSH_MS = 500;
/** 与原版同键：同标签页 5 分钟内不再问服务端忽略名单，且记住上次对齐的 rev */
const IGNORE_SYNC_KEY = "SSD:ign:syncedAt";
const IGNORE_REV_KEY = "SSD:ign:rev";
const IGNORE_SYNC_MS = 5 * 60 * 1000;
const UTF8 = new TextEncoder();

function sessionGet(key: string): string | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function sessionSet(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") window.sessionStorage.setItem(key, value);
  } catch {
    // 隐私模式 / 配额：忽略
  }
}

function sessionIgnoreRev(): number | null {
  const raw = sessionGet(IGNORE_REV_KEY);
  if (raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
}

function ignoreSyncedRecently(now = Date.now()): boolean {
  const at = Number(sessionGet(IGNORE_SYNC_KEY) ?? 0);
  const rv = sessionGet(IGNORE_REV_KEY);
  return at > 0 && now - at < IGNORE_SYNC_MS && rv !== null && rv !== "";
}

function rememberIgnoreSynced(nextRev: number): void {
  sessionSet(IGNORE_REV_KEY, String(nextRev));
  sessionSet(IGNORE_SYNC_KEY, String(Date.now()));
}

function rememberIgnoreRev(nextRev: number): void {
  sessionSet(IGNORE_REV_KEY, String(nextRev));
}

/**
 * 发现页首帧 `bootstrap_get` 的忽略参数：5 分钟节流命中直接跳过忽略；
 * 否则带上本机已落盘的 rev，服务端文件头一致就不回完整 id 集。
 */
export function ignorePrefetchOptions(): BootstrapOptions {
  if (ignoreSyncedRecently()) return { skip: ["ignore"] };
  const localRev = ignoreState().rev;
  return localRev > 0 ? { revs: { ignore: localRev } } : {};
}

export type IgnoreKind = "scenes" | "performers";

export interface IgnoreRecord {
  at: number;
  title?: string;
  code?: string;
  studio?: string;
  date?: string;
  /** 前几位演员名（服务端搜索用） */
  p?: string[];
  /** 演员总数：卡片 / 弹窗的「+N」用它算（p 只存前 4 个） */
  pn?: number;
  /** 封面快照（管理页卡片 / 弹窗直接显示，不再回源站） */
  cover?: string;
  name?: string;
  alias_list?: string[];
  /** 别名总数（alias_list 最多存 12 个） */
  an?: number;
  /** 演员头像快照 */
  image?: string;
  birthdate?: string;
  country?: string;
  gender?: string;
}

interface IgnoreState {
  scenes: Record<string, 1>;
  performers: Record<string, 1>;
  trimmed: number;
  rev: number;
}

export interface PendingOps {
  scenes: Record<string, IgnoreRecord>;
  performers: Record<string, IgnoreRecord>;
  /** 键 = `kind\0endpoint:id` */
  del: Record<string, 1>;
}

let memo: IgnoreState | null = null;
let rev = 0;
let pending: PendingOps = emptyPending();
let timer = 0;
let chain: Promise<void> = Promise.resolve();
let booted: Promise<void> | null = null;
/** id（小写）→ 本机忽略键里出现过的端点；按需重建，兼容 `javastash` ↔ `javastash.org` */
let aliasIndex: Record<IgnoreKind, Map<string, string[]>> | null = null;

function invalidateAliasIndex(): void {
  aliasIndex = null;
}

function endpointIndex(kind: IgnoreKind): Map<string, string[]> {
  if (aliasIndex === null) {
    aliasIndex = { scenes: new Map(), performers: new Map() };
    const state = ignoreState();
    for (const target of ["scenes", "performers"] as const) {
      const map = aliasIndex[target];
      for (const key of Object.keys(state[target])) {
        const parsed = splitSourceIdKey(key);
        if (parsed === null || parsed.id === "" || parsed.endpoint === "") continue;
        const list = map.get(parsed.id) ?? [];
        if (!list.includes(parsed.endpoint)) list.push(parsed.endpoint);
        map.set(parsed.id, list);
      }
    }
  }
  return aliasIndex[kind];
}

function equivalentIgnoreKeys(kind: IgnoreKind, endpoint: string, id: string): string[] {
  const state = ignoreState()[kind];
  const idLower = String(id ?? "")
    .trim()
    .toLowerCase();
  const endpoints = endpointIndex(kind).get(idLower) ?? [];
  const out: string[] = [];
  for (const ep of endpoints) {
    if (!sameBoxEndpoint(ep, endpoint)) continue;
    const key = sourceIdKey(ep, idLower);
    if (state[key] === 1 && !out.includes(key)) out.push(key);
  }
  const direct = ignoreKey(endpoint, id);
  if (state[direct] === 1 && !out.includes(direct)) out.unshift(direct);
  return out;
}

function emptyPending(): PendingOps {
  return { scenes: {}, performers: {}, del: {} };
}

export function ignoreKey(endpoint: string, id: string): string {
  return sourceIdKey(endpoint, id);
}

function splitKey(key: string): [string, string] {
  const cut = key.lastIndexOf(":");
  return cut > 0 ? [key.slice(0, cut), key.slice(cut + 1)] : ["", key];
}

function clip(value: unknown, max: number): string {
  const text = String(value ?? "").trim();
  return text.length > max ? text.slice(0, max) : text;
}

/** 场景忽略记录的最小集（管理页显示 + 服务端搜索） */
export function sceneIgnoreRecord(scene: {
  title: string;
  code: string;
  studio: string;
  releaseDate: string;
  performers: readonly { name: string }[];
  images?: readonly string[];
}): IgnoreRecord {
  return {
    at: Date.now(),
    title: clip(scene.title, 200),
    code: clip(scene.code, 40),
    studio: clip(scene.studio, 80),
    date: clip(scene.releaseDate, 20),
    p: scene.performers
      .map((performer) => clip(performer.name, 120))
      .filter((name) => name !== "")
      .slice(0, 4),
    pn: scene.performers.length,
    cover: clip(scene.images?.[0] ?? "", 300),
  };
}

export function performerIgnoreRecord(performer: {
  name: string;
  aliases?: readonly string[];
  image?: string;
  birthdate?: string;
  country?: string;
  gender?: string;
}): IgnoreRecord {
  const aliases = performer.aliases ?? [];
  return {
    at: Date.now(),
    name: clip(performer.name, 120),
    alias_list: aliases
      .map((alias) => clip(alias, 60))
      .filter((alias) => alias !== "")
      .slice(0, 12),
    an: aliases.length,
    image: clip(performer.image ?? "", 300),
    birthdate: clip(performer.birthdate ?? "", 20),
    country: clip(performer.country ?? "", 40),
    gender: clip(performer.gender ?? "", 20),
  };
}

function flatIds(map: Record<string, string[]> | undefined, slot: Record<string, 1>): void {
  for (const [endpoint, ids] of Object.entries(map ?? {})) {
    for (const id of ids) {
      if (id !== "") slot[ignoreKey(endpoint, id)] = 1;
    }
  }
}

function parseLocal(raw: unknown, state: IgnoreState): IgnoreState {
  if (typeof raw !== "object" || raw === null) return state;
  const row = raw as Record<string, unknown>;
  const eps = row.eps;
  if (typeof eps === "object" && eps !== null && Number(row.v) === 3) {
    for (const [endpoint, group] of Object.entries(eps as Record<string, unknown>)) {
      const entry = (group ?? {}) as { s?: unknown; p?: unknown };
      for (const id of Array.isArray(entry.s) ? entry.s : []) {
        if (typeof id === "string" && id !== "") state.scenes[ignoreKey(endpoint, id)] = 1;
      }
      for (const id of Array.isArray(entry.p) ? entry.p : []) {
        if (typeof id === "string" && id !== "") state.performers[ignoreKey(endpoint, id)] = 1;
      }
    }
  } else {
    // 兼容更早的扁平快照（只取键）
    for (const kind of ["scenes", "performers"] as const) {
      const bag = row[kind];
      if (typeof bag === "object" && bag !== null) {
        for (const key of Object.keys(bag)) state[kind][key] = 1;
      }
    }
  }
  const trimmed = Number(row.trimmed ?? 0);
  if (Number.isFinite(trimmed) && trimmed > 0) state.trimmed = Math.trunc(trimmed);
  const storedRev = Number(row.rev ?? 0);
  if (Number.isFinite(storedRev) && storedRev > 0) state.rev = Math.trunc(storedRev);
  return state;
}

function serialize(state: IgnoreState): Record<string, unknown> {
  const eps: Record<string, { s: string[]; p: string[] }> = {};
  const put = (key: string, slot: "s" | "p"): void => {
    const [endpoint, id] = splitKey(key);
    if (endpoint === "" || id === "") return;
    const group = eps[endpoint] ?? { s: [], p: [] };
    group[slot].push(id);
    eps[endpoint] = group;
  };
  for (const key of Object.keys(state.scenes)) put(key, "s");
  for (const key of Object.keys(state.performers)) put(key, "p");
  return { v: 3, rev: state.rev, trimmed: state.trimmed, eps };
}

/** 同步读本机 id 集（首屏列表过滤每帧都会问） */
export function ignoreState(): IgnoreState {
  if (memo !== null) return memo;
  const state: IgnoreState = { scenes: {}, performers: {}, trimmed: 0, rev: 0 };
  parseLocal(readJson<unknown>(IGNORE_KEY, null), state);
  if (state.rev > 0) rev = state.rev;
  memo = state;
  invalidateAliasIndex();
  return state;
}

function saveLocal(): void {
  const state = ignoreState();
  state.rev = rev;
  writeJson(IGNORE_KEY, serialize(state));
  invalidateAliasIndex();
}

export function isSceneIgnored(endpoint: string, sceneId: string): boolean {
  return equivalentIgnoreKeys("scenes", endpoint, sceneId).length > 0;
}

export function isPerformerIgnored(endpoint: string, stashId: string): boolean {
  return equivalentIgnoreKeys("performers", endpoint, stashId).length > 0;
}

export function ignoreCount(): number {
  const state = ignoreState();
  return Object.keys(state.scenes).length + Object.keys(state.performers).length;
}

/** 管理页两个 tab 的计数（本机 id 集，与原版同口径） */
export function ignoreCountByKind(): { scenes: number; performers: number } {
  const state = ignoreState();
  return {
    scenes: Object.keys(state.scenes).length,
    performers: Object.keys(state.performers).length,
  };
}

/** 恢复某类全部：本地一次删完、服务端一次批量删（逐条 unignore 会写 N 次本地） */
export function unignoreAll(kind: IgnoreKind): number {
  const state = ignoreState();
  const keys = Object.keys(state[kind]);
  if (keys.length === 0) return 0;
  for (const key of keys) {
    delete state[kind][key];
    markDel(kind, key);
  }
  saveLocal();
  emitChanged();
  scheduleFlush();
  return keys.length;
}

/** 导出：只带键（`endpoint:id`），换设备导入即可恢复忽略状态 */
export function exportIgnoreKeys(): { scenes: string[]; performers: string[] } {
  const state = ignoreState();
  return {
    scenes: Object.keys(state.scenes),
    performers: Object.keys(state.performers),
  };
}

/**
 * 导入：只补本地没有的键，不覆盖已有记录与忽略时间。
 * 导入的键没有标题等展示字段（管理页会显示成「已忽略的记录」），
 * 之后在管理页恢复 / 重新忽略一次即可补全。
 */
export function importIgnoreKeys(input: {
  scenes?: readonly string[];
  performers?: readonly string[];
}): number {
  let added = 0;
  const state = ignoreState();
  for (const kind of ["scenes", "performers"] as const) {
    for (const raw of input[kind] ?? []) {
      const key = String(raw ?? "").trim();
      if (key === "" || !key.includes(":") || state[kind][key] === 1) continue;
      state[kind][key] = 1;
      markAdd(kind, key, { at: Date.now() });
      added++;
    }
  }
  if (added > 0) {
    saveLocal();
    emitChanged();
    scheduleFlush();
  }
  return added;
}

function emitChanged(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(IGNORE_CHANGED));
  } catch {
    // 老浏览器：下一次交互重绘
  }
}

/** 服务端 id 集覆盖本地（bootstrap / stale 用） */
export function adoptIgnoreIds(ids: IgnoreIds | undefined, nextRev: number, trimmed = 0): void {
  const state: IgnoreState = { scenes: {}, performers: {}, trimmed, rev: nextRev };
  flatIds(ids?.scenes, state.scenes);
  flatIds(ids?.performers, state.performers);
  memo = state;
  rev = nextRev;
  saveLocal();
}

function markAdd(kind: IgnoreKind, key: string, record: IgnoreRecord): void {
  delete pending.del[kind + "\u0000" + key];
  pending[kind][key] = record;
}

function markDel(kind: IgnoreKind, key: string): void {
  delete pending[kind][key];
  pending.del[kind + "\u0000" + key] = 1;
}

function pendingCount(ops: PendingOps = pending): number {
  return (
    Object.keys(ops.scenes).length +
    Object.keys(ops.performers).length +
    Object.keys(ops.del).length
  );
}

function scheduleFlush(): void {
  if (timer !== 0) return;
  timer = globalThis.setTimeout(() => {
    timer = 0;
    void flushIgnore();
  }, IGNORE_FLUSH_MS);
}

/** 立即生效：先改内存 / 本地镜像，再排队合并到服务端 */
export function ignoreScene(endpoint: string, sceneId: string, record: IgnoreRecord): void {
  const existing = equivalentIgnoreKeys("scenes", endpoint, sceneId)[0];
  const key = existing ?? ignoreKey(endpoint, sceneId);
  ignoreState().scenes[key] = 1;
  markAdd("scenes", key, { ...record, at: record.at || Date.now() });
  saveLocal();
  emitChanged();
  scheduleFlush();
}

export function ignorePerformer(endpoint: string, stashId: string, record: IgnoreRecord): void {
  const existing = equivalentIgnoreKeys("performers", endpoint, stashId)[0];
  const key = existing ?? ignoreKey(endpoint, stashId);
  ignoreState().performers[key] = 1;
  markAdd("performers", key, { ...record, at: record.at || Date.now() });
  saveLocal();
  emitChanged();
  scheduleFlush();
}

export function unignore(kind: IgnoreKind, key: string): void {
  const parsed = splitSourceIdKey(key);
  const targets = parsed === null ? [key] : equivalentIgnoreKeys(kind, parsed.endpoint, parsed.id);
  if (parsed !== null && targets.length === 0) targets.push(key);
  for (const target of targets) {
    delete ignoreState()[kind][target];
    markDel(kind, target);
  }
  saveLocal();
  emitChanged();
  scheduleFlush();
}

function dropLocalKeys(keys: readonly string[] | undefined): void {
  if (keys === undefined || keys.length === 0) return;
  const state = ignoreState();
  for (const text of keys) {
    const head = text.startsWith("scenes:")
      ? "scenes"
      : text.startsWith("performers:")
        ? "performers"
        : null;
    if (head === null) continue;
    delete state[head][text.slice(head.length + 1)];
  }
  saveLocal();
}

/** 把一批待写操作重新叠回本地（stale adopt 之后，界面不能丢这次操作） */
function reapplyLocal(ops: PendingOps): void {
  const state = ignoreState();
  for (const key of Object.keys(ops.scenes)) state.scenes[key] = 1;
  for (const key of Object.keys(ops.performers)) state.performers[key] = 1;
  for (const text of Object.keys(ops.del)) {
    const [kind, key] = text.split("\u0000") as [IgnoreKind, string];
    if (kind === "scenes" || kind === "performers") delete state[kind][key];
  }
  saveLocal();
}

/** 把服务端快照 adopt 之后，尚未同步的新增 / 删除重新叠回本地（界面不能丢操作） */
function reapplyPendingLocal(): void {
  if (pendingCount() === 0) return;
  reapplyLocal(pending);
}

export interface IgnoreBatch {
  del: string[];
  add: { scenes: Record<string, IgnoreRecord>; performers: Record<string, IgnoreRecord> };
}

/**
 * 按 300KB 切批（反代默认 1MB body，留三倍余量）；删除先发 —— 删比加便宜，
 * 先让「恢复」落地。按每条实际 JSON 的 UTF-8 字节估算（中文更准）。纯函数，
 * 供单测与 flush 共用。
 */
export function batchIgnoreOps(ops: PendingOps): IgnoreBatch[] {
  const batches: IgnoreBatch[] = [];
  let current: IgnoreBatch = {
    del: [],
    add: {
      scenes: {} as Record<string, IgnoreRecord>,
      performers: {} as Record<string, IgnoreRecord>,
    },
  };
  let size = 2;
  const flush = (): void => {
    if (
      current.del.length > 0 ||
      Object.keys(current.add.scenes).length > 0 ||
      Object.keys(current.add.performers).length > 0
    ) {
      batches.push(current);
    }
    current = { del: [], add: { scenes: {}, performers: {} } };
    size = 2;
  };
  for (const text of Object.keys(ops.del)) {
    const [kind, key] = text.split("\u0000") as [IgnoreKind, string];
    const item = kind + ":" + key;
    const bytes = UTF8.encode(JSON.stringify(item)).byteLength + 1;
    if (size + bytes > IGNORE_BATCH_BYTES) flush();
    current.del.push(item);
    size += bytes;
  }
  for (const kind of ["scenes", "performers"] as const) {
    for (const [key, record] of Object.entries(ops[kind])) {
      let bytes = 400;
      try {
        bytes =
          UTF8.encode(JSON.stringify(key)).byteLength +
          1 +
          UTF8.encode(JSON.stringify(record)).byteLength +
          1;
      } catch {
        // 序列化异常（循环引用等）：退回粗估，至少不会死循环
      }
      if (size + bytes > IGNORE_BATCH_BYTES) flush();
      current.add[kind][key] = record;
      size += bytes;
    }
  }
  flush();
  return batches;
}

async function submitSnapshot(ops: PendingOps, allowStale: boolean): Promise<boolean> {
  for (const batch of batchIgnoreOps(ops)) {
    try {
      const result = await metaMerge("ignore", rev, batch.add, batch.del);
      if (result.ok) {
        rev = Number(result.rev ?? rev + 1);
        const state = ignoreState();
        if (typeof result.trimmed === "number") state.trimmed = result.trimmed;
        saveLocal();
        rememberIgnoreRev(rev);
        dropLocalKeys(result.droppedKeys);
        continue;
      }
      if (result.stale === true && allowStale) {
        // 别的设备先写过：服务端 id 集为准，叠回这批后带新 rev 重发一次
        const nextRev = Number(result.rev ?? 0);
        adoptIgnoreIds(result.ids, nextRev);
        rememberIgnoreRev(nextRev);
        reapplyLocal(ops);
        reapplyPendingLocal();
        return submitSnapshot(ops, false);
      }
      return false;
    } catch {
      return false;
    }
  }
  return true;
}

function mergePendingBack(ops: PendingOps): void {
  for (const [key, record] of Object.entries(ops.scenes)) {
    if (pending.scenes[key] === undefined) pending.scenes[key] = record;
  }
  for (const [key, record] of Object.entries(ops.performers)) {
    if (pending.performers[key] === undefined) pending.performers[key] = record;
  }
  for (const text of Object.keys(ops.del)) {
    if (pending.del[text] === undefined) pending.del[text] = 1;
  }
}

/** 是否还有未成功写到服务端的忽略变更 */
export function ignoreHasPending(): boolean {
  return pendingCount() > 0;
}

/** 把排队的新增 / 删除合并到服务端；失败保留 pending，下次触发再试 */
export function flushIgnore(): Promise<void> {
  if (timer !== 0) {
    globalThis.clearTimeout(timer);
    timer = 0;
  }
  if (pendingCount() === 0) return chain;
  chain = chain
    .then(async () => {
      const snapshot = pending;
      pending = emptyPending();
      if (pendingCount(snapshot) === 0) return;
      const ok = await submitSnapshot(snapshot, true);
      if (!ok) mergePendingBack(snapshot);
    })
    .catch(() => {
      // submitSnapshot 内部已兜住失败
    });
  return chain;
}

/**
 * 首屏对齐服务端：同标签页 5 分钟内直接复用上次结果；否则只问 rev（很小），
 * 版本不同才拉 id 集重建本地；服务端为空而本地有记录时增量补推一次（幂等）。
 */
export function bootstrapIgnore(): Promise<void> {
  if (booted !== null) return booted;
  booted = (async () => {
    try {
      const local = ignoreState();
      if (ignoreSyncedRecently()) {
        rev = sessionIgnoreRev() ?? local.rev;
        return;
      }
      const snap = await bootstrapIgnoreSnapshot();
      const peek: { ok: boolean; error?: string; rev?: number; trimmed?: number; peek?: boolean } =
        snap !== null
          ? { ok: true, rev: snap.rev, trimmed: snap.trimmed }
          : await metaQuery({ kind: "scenes", limit: 0 });
      if (peek.ok !== true) return;
      const serverRev = Number(peek.rev ?? 0);
      const localCount = Object.keys(local.scenes).length + Object.keys(local.performers).length;

      // 服务端确认本机 rev 已是最新（未回 ids）：直接用本地 id 集
      if (snap?.unchanged === true) {
        if (serverRev === local.rev && localCount > 0) {
          rev = serverRev;
          saveLocal();
          rememberIgnoreSynced(serverRev);
          return;
        }
        const ids = (await metaQuery({ kind: "scenes", idsOnly: true })).ids;
        if (ids === undefined) return;
        adoptIgnoreIds(ids, serverRev, local.trimmed);
        reapplyPendingLocal();
        emitChanged();
        rememberIgnoreSynced(serverRev);
        return;
      }

      const trimmed =
        snap !== null
          ? Number(snap.trimmed ?? 0) || 0
          : peek.peek === true
            ? local.trimmed
            : Number(peek.trimmed ?? 0) || 0;
      if (serverRev === 0) {
        rev = 0;
        if (localCount > 0) {
          // 服务端没有文件、本地却有：补推一次（写入失败或服务器被清）
          for (const key of Object.keys(local.scenes)) {
            markAdd("scenes", key, { at: Date.now() });
          }
          for (const key of Object.keys(local.performers)) {
            markAdd("performers", key, { at: Date.now() });
          }
          await flushIgnore();
        }
        if (pendingCount() === 0) rememberIgnoreSynced(rev);
        return;
      }
      rev = serverRev;
      if (local.rev === serverRev && localCount > 0) {
        local.trimmed = trimmed;
        saveLocal();
        rememberIgnoreSynced(serverRev);
        return;
      }
      const ids = snap?.ids ?? (await metaQuery({ kind: "scenes", idsOnly: true })).ids;
      if (ids === undefined) return;
      adoptIgnoreIds(ids, serverRev, trimmed);
      reapplyPendingLocal();
      emitChanged();
      rememberIgnoreSynced(serverRev);
    } catch {
      // 通道不可用：继续用本机 id 集；写入时 stale 会再对一次
    }
  })().catch(() => {});
  return booted;
}

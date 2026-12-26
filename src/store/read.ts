/**
 * 已读记录：本机镜像 `SSD:dp:read.v1` + 服务端 `meta-read.json`。
 *
 * 键格式：`<endpoint>:<sceneId>`（两段都转小写）。
 * 过期规则 = max(7 天, (回看窗口 + 7) 天)，窗口不限（0）给 10 年；清理必须挂在
 * **读**路径上，否则一批过期记录会一直把未读算成已读。
 *
 * 写入是最热的一条路径（快速翻场景时一秒十几条）：内存先记、本机镜像**立刻落盘**
 * （不留合并写窗口，崩溃/关标签也不丢刚看过的场景），服务端 1.5 秒静默后批量
 * `meta_patch` 合并；失败静默、保留本机记录，等下一次触发再发（不弹提示）。
 */
import { bootstrapMetaGet } from "../api/bootstrap";
import { metaGet, metaPatch, metaPut } from "../api/meta";
import { sameBoxEndpoint, sourceIdKey, splitSourceIdKey } from "../core/endpoints";
import { normalizeLookbackDays } from "../domain/settings-prefs";
import { readPagePrefs } from "./page-prefs";
import { readJson, readRaw, writeJson, writeRaw } from "./prefs-local";

export const READ_KEY = "SSD:dp:read.v1";
export const READ_SEEDED_KEY = "SSD:dp:read.seeded.v1";
export const READ_FLUSH_MS = 1500;
export const READ_TTL_MIN_MS = 7 * 24 * 3600 * 1000;
/** 服务端合并时拿不到窗口：按镜像默认窗口（30 天）算 TTL */
const READ_DEFAULT_WINDOW_DAYS = 30;

export interface ReadStore {
  marks: Record<string, number>;
}

let cache: ReadStore | null = null;
let rev = 0;
let batch: Record<string, number> = {};
let dirty = false;
let timer = 0;
let chain: Promise<void> = Promise.resolve();
let booted: Promise<void> | null = null;
/** sceneId（小写）→ 已读键里出现过的端点；兼容 `javastash` ↔ `javastash.org` */
let aliasIndex: Map<string, string[]> | null = null;

function invalidateReadIndex(): void {
  aliasIndex = null;
}

export function readSceneKey(endpoint: string, sceneId: string): string {
  return sourceIdKey(endpoint, sceneId);
}

/** 过期时间：窗口 + 7 天；窗口不限（0）时给 10 年（等于不过期，但留个上限） */
export function readTtlMs(windowDays: number): number {
  const days = Number.isFinite(windowDays) ? Math.trunc(windowDays) : 0;
  if (days <= 0) return 3650 * 24 * 3600 * 1000;
  return Math.max(READ_TTL_MIN_MS, (days + 7) * 24 * 3600 * 1000);
}

/** 就地清过期项；返回是否真的删了东西（调用方决定要不要落盘） */
export function pruneReadMarks(store: ReadStore, windowDays: number, now = Date.now()): boolean {
  const ttl = readTtlMs(windowDays);
  let dirtyNow = false;
  for (const key of Object.keys(store.marks)) {
    const at = store.marks[key] ?? 0;
    if (now - at > ttl) {
      delete store.marks[key];
      dirtyNow = true;
    }
  }
  return dirtyNow;
}

function marksOf(data: unknown): Record<string, number> {
  if (typeof data !== "object" || data === null) return {};
  const obj = data as Record<string, unknown>;
  const out: Record<string, number> = {};
  const add = (key: unknown, value: unknown, colonOnly: boolean): void => {
    const name = String(key);
    if (name === "" || (colonOnly && !name.includes(":"))) return;
    const at = Number(value);
    if (Number.isFinite(at) && at > 0) out[name] = at;
  };
  const wrapped = obj.marks;
  if (typeof wrapped === "object" && wrapped !== null) {
    for (const [key, value] of Object.entries(wrapped as Record<string, unknown>)) {
      add(key, value, false);
    }
    // 兼容旧数据形状：扁平 key 可能落在 data 顶层
    for (const [key, value] of Object.entries(obj)) {
      if (key !== "marks") add(key, value, true);
    }
    return out;
  }
  for (const [key, value] of Object.entries(obj)) add(key, value, false);
  return out;
}

/** 本机镜像（首次读会整片解析一次；解析不了就当空） */
export function readMarksStore(): ReadStore {
  if (cache !== null) return cache;
  const raw = readJson<unknown>(READ_KEY, null);
  cache = { marks: marksOf(raw) };
  invalidateReadIndex();
  return cache;
}

function writeMarks(store: ReadStore): void {
  cache = store;
  writeJson(READ_KEY, store);
  invalidateReadIndex();
}

/** localStorage 立即写：已读是最热的一条路径，但一次 stringify 就几毫秒，
 * 拖 300ms 去抖会在崩溃/关标签时丢掉刚看过的场景（300ms 窗口内的记录只活在内存里）。
 * 宁可每次多写一次盘，也不留这个窗口。 */
function persistMarks(store: ReadStore): void {
  cache = store;
  writeJson(READ_KEY, store);
  invalidateReadIndex();
}

function endpointIndex(store: ReadStore): Map<string, string[]> {
  if (aliasIndex === null) {
    aliasIndex = new Map();
    for (const key of Object.keys(store.marks)) {
      const parsed = splitSourceIdKey(key);
      if (parsed === null || parsed.id === "" || parsed.endpoint === "") continue;
      const list = aliasIndex.get(parsed.id) ?? [];
      if (!list.includes(parsed.endpoint)) list.push(parsed.endpoint);
      aliasIndex.set(parsed.id, list);
    }
  }
  return aliasIndex;
}

function matchingReadKey(
  endpoint: string,
  sceneId: string,
  store = readMarksStore(),
): string | null {
  const direct = readSceneKey(endpoint, sceneId);
  if (store.marks[direct] !== undefined) return direct;
  const id = String(sceneId ?? "")
    .trim()
    .toLowerCase();
  for (const ep of endpointIndex(store).get(id) ?? []) {
    if (!sameBoxEndpoint(ep, endpoint)) continue;
    const key = sourceIdKey(ep, id);
    if (store.marks[key] !== undefined) return key;
  }
  return null;
}

export function isRead(endpoint: string, sceneId: string): boolean {
  return matchingReadKey(endpoint, sceneId) !== null;
}

function scheduleFlush(): void {
  if (timer !== 0) return;
  timer = globalThis.setTimeout(() => {
    timer = 0;
    void flushRead();
  }, READ_FLUSH_MS);
}

/** 记一条已读（同步生效 + 立刻落盘；服务器提交在 1.5 秒后合并发送） */
export function markRead(endpoint: string, sceneId: string): void {
  const store = readMarksStore();
  const key = matchingReadKey(endpoint, sceneId, store) ?? readSceneKey(endpoint, sceneId);
  const now = Date.now();
  store.marks[key] = now;
  batch[key] = now;
  dirty = true;
  persistMarks(store);
  scheduleFlush();
}

/** 全部已读：一次遍历 + 一次落盘（几百条也只 stringify 一次） */
export function markReadAll(pairs: ReadonlyArray<readonly [string, string]>): void {
  if (pairs.length === 0) return;
  const store = readMarksStore();
  const now = Date.now();
  for (const [endpoint, sceneId] of pairs) {
    const key = matchingReadKey(endpoint, sceneId, store) ?? readSceneKey(endpoint, sceneId);
    if (store.marks[key] === undefined) invalidateReadIndex();
    store.marks[key] = now;
    batch[key] = now;
  }
  dirty = true;
  persistMarks(store);
  void flushRead();
}

/** 当前回看窗口（天）：已读记录 TTL 与轮询/页面共用同一份本机偏好 */
function currentWindowDays(): number {
  return normalizeLookbackDays(readPagePrefs().lookbackDays);
}

async function submitRead(
  snapshot: Record<string, number>,
  allowStale: boolean,
  cut: number,
  windowDays: number,
): Promise<boolean> {
  try {
    const result = await metaPatch("read", rev, snapshot, cut > 0 ? cut : undefined);
    if (result.ok) {
      rev = Number(result.rev ?? rev + 1);
      // 服务端已收下这一批：把快照并回本机（bootstrap 可能刚用服务端版本覆盖过缓存），
      // 顺手裁掉过期项，别让服务端整份接管把本地 TTL 又顶回去
      const store = readMarksStore();
      for (const [key, at] of Object.entries(snapshot)) {
        if ((store.marks[key] ?? 0) < at) store.marks[key] = at;
      }
      pruneReadMarks(store, windowDays);
      writeMarks(store);
      return true;
    }
    if (result.stale === true && allowStale) {
      // 别的设备先写过：并集（取更大时间戳）后带新 rev 重发本批，只重来一次
      const server = await metaGet<{ marks?: Record<string, number> }>("read");
      const merged: Record<string, number> = { ...marksOf(server.data) };
      for (const [key, at] of Object.entries(readMarksStore().marks)) {
        if ((merged[key] ?? 0) < at) merged[key] = at;
      }
      rev = server.rev;
      writeMarks({ marks: merged });
      return submitRead(snapshot, false, cut, windowDays);
    }
    return false;
  } catch {
    return false;
  }
}

async function submit(): Promise<void> {
  if (!dirty) return;
  const windowDays = currentWindowDays();
  await bootstrapRead(windowDays);
  if (!dirty) return;
  const snapshot = batch;
  batch = {};
  dirty = false;
  if (Object.keys(snapshot).length === 0) return;
  const cut = Date.now() - readTtlMs(windowDays);
  const ok = await submitRead(snapshot, true, cut, windowDays);
  if (!ok) {
    // 失败：本机记录保留，本批放回去等下一次触发；不自动重试、不弹提示
    batch = { ...snapshot, ...batch };
    dirty = true;
  }
}

/** 立即提交攒着的这批（页面隐藏 / 关闭 / 全部已读时调用） */
export function flushRead(): Promise<void> {
  if (timer !== 0) {
    globalThis.clearTimeout(timer);
    timer = 0;
  }
  if (!dirty) return chain;
  chain = chain.then(submit).catch(() => {
    // submit 自己已兜住失败；这里只防链断掉
  });
  return chain;
}

/**
 * 首屏对齐服务端：服务端有数据就整份接管（本机多出来的不合并）；服务端为空、
 * 本机有旧记录且没迁移过时，用 meta_put 一次性上传（换装迁移）。
 * 失败不抛：通道不可用时继续用本机镜像，提交时再对 rev。
 */
export function bootstrapRead(windowDays = READ_DEFAULT_WINDOW_DAYS): Promise<void> {
  if (booted !== null) return booted;
  booted = (async () => {
    const local = readMarksStore();
    if (pruneReadMarks(local, windowDays)) writeMarks(local);
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", () => void flushRead());
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") void flushRead();
      });
    }
    try {
      const server = await bootstrapMetaGet<{ marks?: Record<string, number> }>("read");
      rev = server.rev;
      const serverMarks = marksOf(server.data);
      // 服务端还没裁过的旧记录不能原样接管：先按当前窗口 TTL 裁一遍，
      // 否则本地刚裁掉的过期项会被这份整份写回，TTL 等于失效。
      pruneReadMarks({ marks: serverMarks }, windowDays);
      const localKeys = Object.keys(local.marks);
      if (
        Object.keys(serverMarks).length === 0 &&
        localKeys.length > 0 &&
        readRaw(READ_SEEDED_KEY) !== "1"
      ) {
        writeRaw(READ_SEEDED_KEY, "1");
        const result = await metaPut("read", rev, { marks: { ...local.marks } });
        if (result.ok) rev = Number(result.rev ?? rev + 1);
        return;
      }
      writeMarks({ marks: serverMarks });
    } catch {
      // 通道不可用：保留本机
    }
  })().catch(() => {});
  return booted;
}

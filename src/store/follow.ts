/**
 * 关注名单：本机缓存 `SSD:dp:follow.v1` + 服务端 `meta-follow.json`。
 *
 * 数据结构：
 *   { performers: { "<stashId>": { stashId, endpoint, name, image, localId, addedAt } } }
 * 写：先服务器成功、再落本地；stale（别的设备先改）→ 重新拉服务端那份并提示。
 */
import { bootstrapMetaGet } from "../api/bootstrap";
import { metaGet, metaPut } from "../api/meta";
import { favoritePerformers } from "../api/stash";
import { pruneFollowPerformers } from "../domain/follow-prune";
import { planImport } from "../domain/import-following";
import { readJson, writeJson } from "./prefs-local";

export const FOLLOW_KEY = "SSD:dp:follow.v1";

export interface FollowRecord {
  stashId: string;
  endpoint: string;
  name: string;
  image: string | null;
  localId: string | null;
  addedAt: number;
}

export interface FollowStore {
  performers: Record<string, FollowRecord>;
}

export function emptyFollow(): FollowStore {
  return { performers: {} };
}

export function readFollowLocal(): FollowStore {
  const raw = readJson<unknown>(FOLLOW_KEY, null);
  if (typeof raw !== "object" || raw === null) return emptyFollow();
  const map = (raw as { performers?: unknown }).performers;
  if (typeof map !== "object" || map === null) return emptyFollow();
  const performers: Record<string, FollowRecord> = {};
  for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    const row = value as Record<string, unknown>;
    const stashId = String(row.stashId ?? key);
    if (stashId === "") continue;
    performers[stashId] = {
      stashId,
      endpoint: String(row.endpoint ?? ""),
      name: String(row.name ?? ""),
      image: typeof row.image === "string" ? row.image : null,
      localId: typeof row.localId === "string" ? row.localId : null,
      addedAt: Number(row.addedAt ?? 0) || 0,
    };
  }
  return { performers };
}

export function writeFollowLocal(store: FollowStore): void {
  writeJson(FOLLOW_KEY, store);
}

export function isFollowed(store: FollowStore, stashId: string): boolean {
  return store.performers[String(stashId)] !== undefined;
}

export interface FollowSync {
  store: FollowStore;
  rev: number;
}

let loading: Promise<FollowSync> | null = null;

/**
 * 首屏：服务端有就以服务端为准；服务端为空才把本机这份传上去（一次性迁移）。
 * 失败不抛给调用方：关注是增强功能，读不到就当空名单，别把页面顶成错误。
 * 并发调用共享同一轮（入口轮询与页面启动同时触发时只发一次请求）。
 */
export function loadFollow(): Promise<FollowSync> {
  if (loading !== null) return loading;
  loading = loadFollowOnce().finally(() => {
    loading = null;
  });
  return loading;
}

async function loadFollowOnce(): Promise<FollowSync> {
  const local = readFollowLocal();
  try {
    const server = await bootstrapMetaGet<FollowStore>("follow");
    const serverStore =
      server.data !== null && typeof server.data === "object" && server.data.performers
        ? normalize(server.data)
        : null;
    if (serverStore !== null && Object.keys(serverStore.performers).length > 0) {
      writeFollowLocal(serverStore);
      return { store: serverStore, rev: server.rev };
    }
    if (Object.keys(local.performers).length > 0) {
      const result = await metaPut("follow", server.rev, local);
      if (result.ok) return { store: local, rev: Number(result.rev ?? server.rev + 1) };
    }
    return { store: emptyFollow(), rev: server.rev };
  } catch {
    return { store: local, rev: 0 };
  }
}

function normalize(data: FollowStore): FollowStore {
  const performers: Record<string, FollowRecord> = {};
  for (const [key, value] of Object.entries(data.performers ?? {})) {
    if (value === null || typeof value !== "object") continue;
    const stashId = String(value.stashId ?? key);
    if (stashId === "") continue;
    performers[stashId] = {
      stashId,
      endpoint: String(value.endpoint ?? ""),
      name: String(value.name ?? ""),
      image: typeof value.image === "string" ? value.image : null,
      localId: typeof value.localId === "string" ? value.localId : null,
      addedAt: Number(value.addedAt ?? 0) || 0,
    };
  }
  return { performers };
}

export type ToggleOutcome = "on" | "off" | "fail" | "stale";

/** 关注 / 取消关注：先写服务器，成功才落本地；返回新状态 */
export async function toggleFollow(
  current: FollowSync,
  record: Omit<FollowRecord, "addedAt"> & { addedAt?: number },
): Promise<{ outcome: ToggleOutcome; sync: FollowSync }> {
  const key = String(record.stashId);
  const next: FollowStore = { performers: { ...current.store.performers } };
  let on: boolean;
  if (next.performers[key] !== undefined) {
    delete next.performers[key];
    on = false;
  } else {
    next.performers[key] = {
      stashId: key,
      endpoint: record.endpoint,
      name: record.name,
      image: record.image,
      localId: record.localId,
      addedAt: record.addedAt ?? Date.now(),
    };
    on = true;
  }

  try {
    const result = await metaPut("follow", current.rev, next);
    if (result.ok) {
      writeFollowLocal(next);
      return {
        outcome: on ? "on" : "off",
        sync: { store: next, rev: Number(result.rev ?? current.rev + 1) },
      };
    }
    if (result.stale === true) {
      // 别的设备先改过：拉最新覆盖本地，让用户重来
      const server = await metaGet<FollowStore>("follow");
      const store = server.data === null ? emptyFollow() : normalize(server.data);
      writeFollowLocal(store);
      return { outcome: "stale", sync: { store, rev: server.rev } };
    }
    return { outcome: "fail", sync: current };
  } catch {
    return { outcome: "fail", sync: current };
  }
}

export interface PruneOutcome {
  removed: number;
  failed: boolean;
  sync: FollowSync;
}

/**
 * 本地演员删除或移除当前源 stash_id 后，清理该源下已失效的关注记录。
 * 走服务端优先：stale 时取最新名单重算一次；失败不改本地缓存。
 */
export async function pruneFollows(
  current: FollowSync,
  endpoint: string,
  hasLocal: (stashId: string) => boolean,
): Promise<PruneOutcome> {
  let sync = current;
  let removed = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const plan = pruneFollowPerformers(sync.store.performers, endpoint, hasLocal);
    if (plan.removed === 0) return { removed, failed: false, sync };
    const next: FollowStore = { performers: plan.performers };
    try {
      const result = await metaPut("follow", sync.rev, next);
      if (result.ok) {
        writeFollowLocal(next);
        removed += plan.removed;
        return {
          removed,
          failed: false,
          sync: { store: next, rev: Number(result.rev ?? sync.rev + 1) },
        };
      }
      if (result.stale === true) {
        const server = await metaGet<FollowStore>("follow");
        const store = server.data === null ? emptyFollow() : normalize(server.data);
        writeFollowLocal(store);
        sync = { store, rev: server.rev };
        continue;
      }
      return { removed, failed: true, sync };
    } catch {
      return { removed, failed: true, sync };
    }
  }
  return { removed, failed: true, sync };
}

export interface ImportOutcome {
  imported: number;
  skipped: number;
  noId: number;
  failed: boolean;
  sync: FollowSync;
}

/**
 * 库内收藏演员 → 关注（增量导入，已关注的跳过）。
 * 先写服务器、成功后才落本地；stale 时拉服务端最新名单再合并一次。
 */
export async function importFollowing(
  current: FollowSync,
  endpoint: string,
): Promise<ImportOutcome> {
  let favorites: Awaited<ReturnType<typeof favoritePerformers>>;
  try {
    favorites = await favoritePerformers();
  } catch {
    return { imported: 0, skipped: 0, noId: 0, failed: true, sync: current };
  }

  const first = planImport(favorites, current.store.performers, endpoint);
  if (first.imported === 0) {
    return { imported: 0, skipped: first.skipped, noId: first.noId, failed: false, sync: current };
  }

  const next: FollowStore = { performers: first.performers };
  try {
    const result = await metaPut("follow", current.rev, next);
    if (result.ok) {
      writeFollowLocal(next);
      return {
        imported: first.imported,
        skipped: first.skipped,
        noId: first.noId,
        failed: false,
        sync: { store: next, rev: Number(result.rev ?? current.rev + 1) },
      };
    }
    if (result.stale === true) {
      // 别的设备先改过：拿最新名单再合并一次（只重来一次）
      const server = await metaGet<FollowStore>("follow");
      const serverStore =
        server.data === null || typeof server.data !== "object" || !server.data.performers
          ? emptyFollow()
          : normalize(server.data);
      writeFollowLocal(serverStore);
      const again = planImport(favorites, serverStore.performers, endpoint);
      if (again.imported === 0) {
        return {
          imported: 0,
          skipped: again.skipped,
          noId: again.noId,
          failed: false,
          sync: { store: serverStore, rev: server.rev },
        };
      }
      const retry: FollowStore = { performers: again.performers };
      const retryResult = await metaPut("follow", server.rev, retry);
      if (retryResult.ok) {
        writeFollowLocal(retry);
        return {
          imported: again.imported,
          skipped: again.skipped,
          noId: again.noId,
          failed: false,
          sync: { store: retry, rev: Number(retryResult.rev ?? server.rev + 1) },
        };
      }
    }
  } catch {
    // 网络失败：这次导入不生效，调用方按 failed 展示
  }
  return { imported: 0, skipped: first.skipped, noId: first.noId, failed: true, sync: current };
}

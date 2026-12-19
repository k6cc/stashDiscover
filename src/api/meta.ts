/**
 * 共享元数据通道（plugin-data/stashDiscover/meta-*.json）的前端客户端。
 *
 * 关注 / 已读 / 性别偏好 / 设置都走这一条：服务端是唯一真相，写一律「先服务器、
 * 成功后再落本地」。失败不做离线队列 —— 「看着成功其实没写」比慢一点糟得多。
 */
import { runPluginOp } from "./plugin-op";

export type MetaName = "follow" | "ignore" | "gender" | "read" | "prefs";

export interface MetaRecord<T = unknown> {
  rev: number;
  updatedAt: number;
  data: T | null;
}

export interface MetaWriteResult {
  ok: boolean;
  rev?: number;
  error?: string;
  /** 另一台设备先改过（rev 更高），需要重新拉取 */
  stale?: boolean;
}

export async function metaGet<T = unknown>(name: MetaName): Promise<MetaRecord<T>> {
  const result = await runPluginOp<MetaRecord<T> & { ok?: boolean }>({ mode: "meta_get", name });
  return {
    rev: Number(result.rev ?? 0),
    updatedAt: Number(result.updatedAt ?? 0),
    data: (result.data ?? null) as T | null,
  };
}

export async function metaPut<T>(name: MetaName, rev: number, data: T): Promise<MetaWriteResult> {
  return runPluginOp<MetaWriteResult>({ mode: "meta_put", name, rev, data });
}

/** 合并写（已读记录）：服务端按「值更大者胜」合并，批量小请求用它。
    `cut`（毫秒）非空时服务端顺手裁掉更早的记录，与本地 TTL 同口径。 */
export async function metaPatch<T>(
  name: MetaName,
  rev: number,
  data: T,
  cut?: number,
): Promise<MetaWriteResult> {
  return runPluginOp<MetaWriteResult>({
    mode: "meta_patch",
    name,
    rev,
    data,
    ...(cut === undefined ? {} : { cut }),
  });
}

/** 忽略名单的 id 集：按源分组（服务端 `_ignore_ids` 的形状） */
export interface IgnoreIds {
  scenes: Record<string, string[]>;
  performers: Record<string, string[]>;
}

export interface MetaMergeResult {
  ok: boolean;
  rev?: number;
  error?: string;
  stale?: boolean;
  ids?: IgnoreIds;
  added?: number;
  deleted?: number;
  dropped?: number;
  droppedKeys?: string[];
  trimmed?: number;
}

/** 忽略名单增量合并：只传本批新增 / 删除，服务端读旧文件合并后写回 */
export async function metaMerge(
  name: "ignore",
  rev: number,
  add: { scenes: Record<string, unknown>; performers: Record<string, unknown> },
  del: string[],
): Promise<MetaMergeResult> {
  return runPluginOp<MetaMergeResult>({ mode: "meta_merge", name, rev, add, del });
}

export interface MetaQueryArgs {
  kind: "scenes" | "performers";
  q?: string;
  offset?: number;
  limit?: number;
  idsOnly?: boolean;
}

export interface MetaQueryResult {
  ok: boolean;
  error?: string;
  rev?: number;
  trimmed?: number;
  total?: number;
  offset?: number;
  limit?: number;
  ids?: IgnoreIds;
  rows?: Record<string, unknown>[];
  /** limit=0 只读文件头拿 rev（不解析整份）：trimmed / total 不保证真值 */
  peek?: boolean;
}

/** 忽略管理页分块读：offset / limit 切片 + 服务端搜索 */
export async function metaQuery(args: MetaQueryArgs): Promise<MetaQueryResult> {
  return runPluginOp<MetaQueryResult>({ mode: "meta_query", name: "ignore", ...args });
}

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

/** 合并写（已读记录）：服务端按「值更大者胜」合并，批量小请求用它 */
export async function metaPatch<T>(name: MetaName, rev: number, data: T): Promise<MetaWriteResult> {
  return runPluginOp<MetaWriteResult>({ mode: "meta_patch", name, rev, data });
}

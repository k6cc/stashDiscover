/** 维护入口：初始化插件（服务端 meta + sync/，再清本机）。 */
import { runPluginOp } from "./plugin-op";
import { clearPluginLocal } from "../store/reset";

export interface InitPluginResult {
  metas: number;
  syncFiles: number;
}

/**
 * 先让服务端删五份 meta 与整棵 sync/，成功后再清本机。
 * 服务端失败就原样抛错，本机数据保持可重试。
 */
export async function initPlugin(): Promise<InitPluginResult> {
  const result = await runPluginOp<{ metas?: number; syncFiles?: number; ok?: boolean }>({
    mode: "maintenance_init",
  });
  await clearPluginLocal();
  return {
    metas: Number(result.metas ?? 0),
    syncFiles: Number(result.syncFiles ?? 0),
  };
}

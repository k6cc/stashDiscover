/** 共演榜单同步：浏览器只通知核对，服务端返回 96 位变化块。 */
import { runPluginOp } from "./plugin-op";

export interface CostarSyncArgs {
  host: string;
  endpoint: string;
  known: Record<string, string>;
  ranksHash: string;
  force?: boolean;
}

export async function costarsSync(args: CostarSyncArgs): Promise<Record<string, unknown>> {
  const result = await runPluginOp<Record<string, unknown>>({
    mode: "costars_sync",
    host: args.host,
    endpoint: args.endpoint,
    known: args.known,
    ranksHash: args.ranksHash,
    ...(args.force === true ? { force: true } : {}),
  });
  if (result.ok === false) {
    throw new Error(String(result.error ?? "共演榜单同步失败"));
  }
  return result;
}

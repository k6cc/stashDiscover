/**
 * runPluginOperation 客户端：后端的 ops（sync_fetch / chunk_get / sync_put / meta_*）
 * 都从这一个出口走。界面语言随参数带上，省得每个调用点各传一次。
 */
import { isZh } from "../core/i18n";
import { recordServerOperation } from "../store/network-stats";
import { gql } from "./stash";

export const PLUGIN_ID = "stashDiscover";

export interface PluginOpArgs {
  mode: string;
  [key: string]: unknown;
}

export async function runPluginOp<T = Record<string, unknown>>(
  args: PluginOpArgs,
  options: { signal?: AbortSignal } = {},
): Promise<T> {
  const payload = { ...args, lang: isZh() ? "zh" : "en" };
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  let ok = true;
  try {
    const data = await gql<{ runPluginOperation?: T }>(
      "mutation($id:ID!,$a:Map!){runPluginOperation(plugin_id:$id,args:$a)}",
      { id: PLUGIN_ID, a: payload },
      options,
    );
    if (data.runPluginOperation === undefined || data.runPluginOperation === null) {
      throw new Error("runPluginOperation 没有返回结果");
    }
    return data.runPluginOperation;
  } catch (error) {
    ok = false;
    throw error;
  } finally {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    recordServerOperation(Math.max(0, now - startedAt), ok);
  }
}

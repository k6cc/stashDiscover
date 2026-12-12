/**
 * 服务端不可达时的兜底：用本机块拼装，带 stale 标记与**镜像生成时间**。
 *
 * 注意 generatedAt 取的是镜像 meta 里的时间，不是「刚刚」—— 页头要说清楚这份数据
 * 是什么时候生成的。一条块都没有才报错（交给调用方走空态）。
 */
import {
  type Assembled,
  type MirrorDeps,
  type PullOptions,
  assemble,
  localInfo,
  pull,
} from "./mirror";

export interface MirrorLoad {
  data: Assembled;
  generatedAt: number;
  stale: boolean;
}

/** 只读本机块；没有块返回 null */
export async function loadStaleMirror(
  deps: MirrorDeps,
  host: string,
  scope?: string,
): Promise<MirrorLoad | null> {
  const data = await assemble(deps, host, scope);
  if (!data) return null;
  const info = await localInfo(deps, host, scope);
  return { data, generatedAt: info.generatedAt, stale: true };
}

/**
 * 正常路径：对指纹 + 拉块；失败（服务端不可达 / runPluginOperation 报错）就退回本机块。
 * 本机也没有时再把原始错误抛出去，避免把「没数据」伪装成「有数据」。
 */
export async function loadMirrorWithFallback(
  deps: MirrorDeps,
  host: string,
  options: PullOptions = {},
): Promise<MirrorLoad> {
  try {
    await pull(deps, host, options);
    const data = await assemble(deps, host, options.scope);
    if (!data) throw new Error("镜像为空");
    const info = await localInfo(deps, host, options.scope);
    return { data, generatedAt: info.generatedAt, stale: false };
  } catch (error) {
    const stale = await loadStaleMirror(deps, host, options.scope);
    if (stale) return stale;
    throw error;
  }
}

/**
 * 首屏持久化状态预热：一次 `bootstrap_get` 读齐 prefs / gender / follow / read /
 * ignore id 集，后续各 store 的首读直接消费这份快照，避免启动时连开 5 个 Python。
 *
 * 只在入口脚本调用 `primeBootstrap()` 后生效；单测不预热时各 store 自动回退原有
 * `meta_get` / `meta_query`。快照按 name 一次性消费：首读之后的读取（刷新、写冲突
 * 重试）仍走实时接口，避免拿到过期快照。
 */
import { type IgnoreIds, type MetaName, type MetaRecord, metaGet } from "./meta";
import { runPluginOp } from "./plugin-op";

interface BootstrapMeta {
  prefs?: { rev?: number; updatedAt?: number; data?: unknown };
  gender?: { rev?: number; updatedAt?: number; data?: unknown };
  follow?: { rev?: number; updatedAt?: number; data?: unknown };
  read?: { rev?: number; updatedAt?: number; data?: unknown };
  ignore?: { rev?: number; updatedAt?: number; trimmed?: number; ids?: IgnoreIds };
}

export interface BootstrapIgnoreSnapshot {
  rev: number;
  trimmed: number;
  ids: IgnoreIds;
}

let priming: Promise<void> | null = null;
let started = false;
let cache: BootstrapMeta | null = null;
const used = new Set<MetaName>();

export function primeBootstrap(): Promise<void> {
  if (priming !== null) return priming;
  started = true;
  priming = runPluginOp<{ meta?: BootstrapMeta }>({ mode: "bootstrap_get" })
    .then((result) => {
      if (result && typeof result.meta === "object" && result.meta !== null) {
        cache = result.meta;
      } else {
        cache = null;
      }
    })
    .catch(() => {
      cache = null;
    });
  return priming;
}

async function snapshot(): Promise<BootstrapMeta | null> {
  if (!started) return null;
  try {
    await priming;
  } catch {
    return null;
  }
  return cache;
}

/**
 * 首读优先用预热快照；未预热 / 预热失败 / 已消费过 → 回退实时 `metaGet`。
 * `name` 只支持 bootstrap_get 覆盖的 4 份完整 meta。
 */
export async function bootstrapMetaGet<T = unknown>(
  name: Exclude<MetaName, "ignore">,
): Promise<MetaRecord<T>> {
  if (!used.has(name)) {
    const snap = await snapshot();
    const entry = snap?.[name];
    if (entry !== undefined && entry !== null) {
      used.add(name);
      return {
        rev: Number(entry.rev ?? 0),
        updatedAt: Number(entry.updatedAt ?? 0),
        data: (entry.data ?? null) as T | null,
      };
    }
  }
  return metaGet<T>(name);
}

/** 忽略名单首读快照：没有预热/已消费返回 null，由调用方走原 metaQuery 路径。 */
export async function bootstrapIgnoreSnapshot(): Promise<BootstrapIgnoreSnapshot | null> {
  if (used.has("ignore")) return null;
  const snap = await snapshot();
  const entry = snap?.ignore;
  if (entry === undefined || entry === null) return null;
  used.add("ignore");
  return {
    rev: Number(entry.rev ?? 0),
    trimmed: Number(entry.trimmed ?? 0) || 0,
    ids: entry.ids ?? { scenes: {}, performers: {} },
  };
}

export function resetBootstrapForTest(): void {
  priming = null;
  started = false;
  cache = null;
  used.clear();
}

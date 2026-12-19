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

interface BootstrapEntry {
  rev?: number;
  updatedAt?: number;
  data?: unknown;
  /** 服务端确认本机 rev 已是最新：不回 data，调用方保留本机镜像 */
  unchanged?: boolean;
  /** 本轮明确跳过该项 */
  skipped?: boolean;
}
interface BootstrapMeta {
  prefs?: BootstrapEntry;
  gender?: BootstrapEntry;
  follow?: BootstrapEntry;
  read?: BootstrapEntry;
  ignore?: BootstrapEntry & { trimmed?: number; ids?: IgnoreIds };
}

export interface BootstrapOptions {
  /** 本机已知 rev：服务端文件头一致时只回 rev，不回 data/ids */
  revs?: Partial<Record<MetaName, number>>;
  /** 本轮不需要的名字：后端不读文件也不回传 */
  skip?: MetaName[];
}

export interface BootstrapIgnoreSnapshot {
  rev: number;
  trimmed: number;
  ids?: IgnoreIds;
  unchanged?: boolean;
}

let priming: Promise<void> | null = null;
let started = false;
let cache: BootstrapMeta | null = null;
const used = new Set<MetaName>();

export function primeBootstrap(options: BootstrapOptions = {}): Promise<void> {
  if (priming !== null) return priming;
  started = true;
  const args: { mode: string; [key: string]: unknown } = { mode: "bootstrap_get" };
  if (options.revs !== undefined && Object.keys(options.revs).length > 0) {
    args.revs = options.revs;
  }
  if (options.skip !== undefined && options.skip.length > 0) args.skip = options.skip;
  priming = runPluginOp<{ meta?: BootstrapMeta }>(args)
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
      // unchanged / skipped 没有 data；完整 meta 只有 4 份小文件，安全回退实时读取
      if (entry.unchanged !== true && entry.skipped !== true) {
        return {
          rev: Number(entry.rev ?? 0),
          updatedAt: Number(entry.updatedAt ?? 0),
          data: (entry.data ?? null) as T | null,
        };
      }
    }
  }
  return metaGet<T>(name);
}

/** 忽略名单首读快照：没有预热/已消费/被跳过返回 null，由调用方走原 metaQuery 路径。 */
export async function bootstrapIgnoreSnapshot(): Promise<BootstrapIgnoreSnapshot | null> {
  if (used.has("ignore")) return null;
  const snap = await snapshot();
  const entry = snap?.ignore;
  if (entry === undefined || entry === null || entry.skipped === true) return null;
  used.add("ignore");
  if (entry.unchanged === true) {
    return { rev: Number(entry.rev ?? 0), trimmed: 0, unchanged: true };
  }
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

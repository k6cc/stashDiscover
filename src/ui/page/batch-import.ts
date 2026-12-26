/**
 * 场景批量入库（发现页多选与详情页「发现」tab 共用）。
 *
 * 与原版同口径：不弹预览，按设置页默认字段写；库内番号一次取回先跳过，
 * stash_id / 番号判重交给 planSceneImport；逐条 150ms 间隔，失败不中断整批。
 * 标已读、写 owned 这类页面级副作用交给调用方的 onImported。
 */
import { localSceneCodes } from "../../api/stash";
import type { SceneItem } from "../../domain/scene";
import { loadPlanIndexes, pickFromPrefs, planSceneImport, submitSceneImport } from "./scene-import";

export interface BatchSceneImportOptions {
  codeDedupe: boolean;
  /** 已知在库的键（`endpoint:id`）：命中就省掉一次判重查询 */
  ownedKeys: ReadonlySet<string>;
  /** 已在库的源场景 id（小写）→ 端点列表；命中端点别名也跳过判重 */
  ownedEndpoints?: ReadonlyMap<string, readonly string[]>;
  /** 每条成功 / 已在库时调用；localId 为空串表示只知「已知在库」 */
  onImported?: (item: SceneItem, localId: string) => void;
  /** 开始处理第 done 条（1 起）：用于「n/N 入库中…」进度 */
  onProgress?: (done: number, total: number) => void;
  /** 每条之间的间隔，默认 150ms（原版同款） */
  gapMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface BatchSceneImportResult {
  ok: number;
  skip: number;
  failed: SceneItem[];
  lastError: string;
  /** 已处理完（成功或跳过）的条目：调用方用来从选中集移除 */
  done: SceneItem[];
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** throws：本地索引都读不到时整批无法开始，由调用方提示失败 */
export async function importScenesBatch(
  items: readonly SceneItem[],
  endpointOf: (item: SceneItem) => string,
  options: BatchSceneImportOptions,
): Promise<BatchSceneImportResult> {
  const indexes = await loadPlanIndexes();
  let codes = new Set<string>();
  if (options.codeDedupe) {
    try {
      codes = await localSceneCodes();
    } catch {
      // 拉不到就只按 stash_id 判重，不挡入库（原版同口径）
    }
  }

  const gap = options.gapMs ?? 150;
  const sleep = options.sleep ?? defaultSleep;
  let ok = 0;
  let skip = 0;
  let lastError = "";
  const failed: SceneItem[] = [];
  const done: SceneItem[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    options.onProgress?.(index + 1, items.length);
    const endpoint = endpointOf(item);
    const code = item.code.trim().toLowerCase();
    if (options.codeDedupe && code !== "" && codes.has(code)) {
      skip += 1;
      done.push(item);
      await sleep(gap);
      continue;
    }
    try {
      const plan = await planSceneImport(item, endpoint, {
        codeDedupe: options.codeDedupe,
        ownedKeys: options.ownedKeys,
        ...(options.ownedEndpoints !== undefined ? { ownedEndpoints: options.ownedEndpoints } : {}),
        indexes,
      });
      let existingId = plan.existingId;
      if (existingId === null) {
        const result = await submitSceneImport(plan, pickFromPrefs(plan, options.codeDedupe), {
          skipDedupe: true,
        });
        if (result.existed) skip += 1;
        else ok += 1;
        existingId = result.id;
      } else {
        skip += 1;
      }
      options.onImported?.(item, existingId);
      done.push(item);
    } catch (error) {
      console.warn("[SSD] batch import failed:", item.id, error);
      lastError = errorText(error);
      failed.push(item);
    }
    await sleep(gap);
  }
  options.onProgress?.(items.length, items.length);
  return { ok, skip, failed, lastError, done };
}

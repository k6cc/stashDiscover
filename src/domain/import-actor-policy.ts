/**
 * 演员入库三态（纯逻辑）：全写 / 只关联库里已有的 / 不写。
 *
 * 判定顺序与旧实现一致：先按 `endpoint + stash_id` 认人；再按名字。
 * 同名保护：库里有同名档案、但它的同源 stash_id 是**另一个人**（或同名不止一份）
 * 时标成 ambiguous —— 全写时按新建处理，只关联时跳过，等用户事后合并。
 */
export type PerformerPolicy = "all" | "existing" | "none";
export type PerformerHow = "id" | "name" | "ambiguous" | "new";

export interface SourcePerformer {
  id: string;
  name: string;
}

export interface LocalPerformerRef {
  id: string;
  name: string;
  aliases: string[];
  stashIds: { endpoint: string; stashId: string }[];
}

export interface PerformerPlanEntry {
  name: string;
  stashId: string;
  localId: string | null;
  how: PerformerHow;
  /** 这次是否要写进场景（策略决定） */
  write: boolean;
  /** 写入时需要新建演员档案 */
  create: boolean;
}

export interface PerformerPlanSummary {
  linked: number;
  create: number;
  ambiguous: number;
  skipped: number;
}

export function planPerformers(
  endpoint: string,
  performers: readonly SourcePerformer[],
  local: readonly LocalPerformerRef[],
  policy: PerformerPolicy,
): PerformerPlanEntry[] {
  const wanted = String(endpoint).toLowerCase();
  const byStash = new Map<string, LocalPerformerRef>();
  const byName = new Map<string, LocalPerformerRef[]>();
  for (const record of local) {
    for (const link of record.stashIds) {
      if (String(link.endpoint).toLowerCase() === wanted && link.stashId !== "") {
        byStash.set(String(link.stashId).toLowerCase(), record);
      }
    }
    const key = record.name.trim().toLowerCase();
    if (key !== "") {
      const list = byName.get(key) ?? [];
      list.push(record);
      byName.set(key, list);
    }
  }

  const out: PerformerPlanEntry[] = [];
  for (const performer of performers) {
    const stashId = String(performer.id ?? "");
    const name = String(performer.name ?? "").trim();
    const linked = byStash.get(stashId.toLowerCase());
    if (linked !== undefined) {
      out.push({
        name: name || linked.name,
        stashId,
        localId: linked.id,
        how: "id",
        write: policy !== "none",
        create: false,
      });
      continue;
    }

    const sameName = byName.get(name.toLowerCase()) ?? [];
    if (sameName.length === 1 && sameName[0] !== undefined) {
      const record = sameName[0];
      const conflict = record.stashIds.some(
        (link) =>
          String(link.endpoint).toLowerCase() === wanted &&
          String(link.stashId).toLowerCase() !== stashId.toLowerCase(),
      );
      if (!conflict) {
        out.push({
          name: name || record.name,
          stashId,
          localId: record.id,
          how: "name",
          write: policy !== "none",
          create: false,
        });
      } else {
        out.push({
          name,
          stashId,
          localId: null,
          how: "ambiguous",
          write: policy === "all",
          create: true,
        });
      }
      continue;
    }

    if (sameName.length > 1) {
      out.push({
        name,
        stashId,
        localId: null,
        how: "ambiguous",
        write: policy === "all",
        create: true,
      });
      continue;
    }

    out.push({
      name,
      stashId,
      localId: null,
      how: "new",
      write: policy === "all",
      create: true,
    });
  }
  return out;
}

export function summarizePerformerPlan(plan: readonly PerformerPlanEntry[]): PerformerPlanSummary {
  let linked = 0;
  let create = 0;
  let ambiguous = 0;
  let skipped = 0;
  for (const entry of plan) {
    if (!entry.write) {
      skipped++;
      continue;
    }
    if (entry.create) create++;
    else linked++;
    if (entry.how === "ambiguous") ambiguous++;
  }
  return { linked, create, ambiguous, skipped };
}

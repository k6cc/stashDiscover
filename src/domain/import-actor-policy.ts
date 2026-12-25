/**
 * 演员入库三态（纯逻辑）：全写 / 只关联库里已有的 / 不写。
 *
 * 判定顺序：先按 `endpoint + stash_id` 认人；再按名字。
 * 同名保护：库里有同名档案、但它的同源 stash_id 是**另一个人**（或同名不止一份）
 * 时标成 ambiguous —— 全写时按新建处理，只关联时跳过，等用户事后合并。
 */
import { sameBoxEndpoint } from "../core/endpoints";

export type PerformerPolicy = "all" | "existing" | "none";
export type PerformerHow = "id" | "name" | "alias" | "ambiguous" | "new";

export interface SourcePerformer {
  id: string;
  name: string;
  aliases?: string[];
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
  const wanted = String(endpoint).trim();
  const byStash = new Map<string, LocalPerformerRef>();
  const byName = new Map<string, LocalPerformerRef[]>();
  const byAlias = new Map<string, LocalPerformerRef[]>();
  for (const record of local) {
    for (const link of record.stashIds) {
      if (sameBoxEndpoint(link.endpoint, wanted) && link.stashId !== "") {
        byStash.set(String(link.stashId).toLowerCase(), record);
      }
    }
    const key = record.name.trim().toLowerCase();
    if (key !== "") {
      const list = byName.get(key) ?? [];
      list.push(record);
      byName.set(key, list);
    }
    // 别名单里常是「An Mitsumi, 蜜美杏」这种整串，拆开才认得到
    for (const alias of record.aliases) {
      for (const part of String(alias ?? "").split(/[,、;/]/)) {
        const aliasKey = part.trim().toLowerCase();
        if (aliasKey === "") continue;
        const list = byAlias.get(aliasKey) ?? [];
        if (!list.includes(record)) list.push(record);
        byAlias.set(aliasKey, list);
      }
    }
  }

  const sameSourceConflict = (record: LocalPerformerRef, stashId: string): boolean =>
    record.stashIds.some(
      (link) =>
        sameBoxEndpoint(link.endpoint, wanted) &&
        String(link.stashId).toLowerCase() !== stashId.toLowerCase(),
    );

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

    const nameHits = (byName.get(name.toLowerCase()) ?? []).filter(
      (record) => !sameSourceConflict(record, stashId),
    );
    if (nameHits.length === 1 && nameHits[0] !== undefined) {
      const record = nameHits[0];
      out.push({
        name: name || record.name,
        stashId,
        localId: record.id,
        how: "name",
        write: policy !== "none",
        create: false,
      });
      continue;
    }
    if (nameHits.length > 1) {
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

    // 名字对不上：再按本地别名的并集试一次（源名本身也算一条别名变体）
    const aliasHits: LocalPerformerRef[] = [];
    for (const alias of [performer.name ?? "", ...(performer.aliases ?? [])]) {
      for (const part of String(alias ?? "").split(/[,、;/]/)) {
        for (const record of byAlias.get(part.trim().toLowerCase()) ?? []) {
          if (!aliasHits.includes(record) && !sameSourceConflict(record, stashId)) {
            aliasHits.push(record);
          }
        }
      }
    }
    if (aliasHits.length === 1 && aliasHits[0] !== undefined) {
      const record = aliasHits[0];
      out.push({
        name: name || record.name,
        stashId,
        localId: record.id,
        how: "alias",
        write: policy !== "none",
        create: false,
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

/**
 * 标签筛选规则（纯逻辑，不碰 DOM）。
 *
 * 三态循环与旧实现一致：未选 → 必须有（inc）→ 排除（exc）→ 未选。
 * 键用「去空白 + 小写」的名字：同一标签在不同源上大小写可能不同，显示用哪种写法由
 * `collectTags` 决定（取出现次数最多的那种），规则只认键。
 */

export interface TagRules {
  /** 必须有：key → 显示名 */
  inc: Record<string, string>;
  /** 排除 */
  exc: Record<string, string>;
  /** true = 必须全部具备；false = 具备任一个即可 */
  all: boolean;
}

export type TagState = "" | "inc" | "exc";

export function newTagRules(): TagRules {
  return { inc: {}, exc: {}, all: false };
}

export function tagKey(name: string): string {
  return String(name ?? "")
    .trim()
    .toLowerCase();
}

export function tagState(rules: TagRules, name: string): TagState {
  const key = tagKey(name);
  if (key === "") return "";
  if (rules.inc[key] !== undefined) return "inc";
  if (rules.exc[key] !== undefined) return "exc";
  return "";
}

function without(map: Record<string, string>, key: string): Record<string, string> {
  const next = { ...map };
  delete next[key];
  return next;
}

/** 点一下走下一个状态；返回新对象（调用方拿它去重绘，不改内存里的旧规则） */
export function cycleTag(rules: TagRules, name: string): TagRules {
  const key = tagKey(name);
  if (key === "") return rules;
  const state = tagState(rules, name);
  const shown = String(name ?? "").trim();
  if (state === "inc") {
    return { ...rules, inc: without(rules.inc, key), exc: { ...rules.exc, [key]: shown } };
  }
  if (state === "exc") {
    return { ...rules, exc: without(rules.exc, key) };
  }
  return { ...rules, inc: { ...rules.inc, [key]: shown } };
}

export function clearTags(rules: TagRules): TagRules {
  return { ...rules, inc: {}, exc: {} };
}

export function setTagsAll(rules: TagRules, all: boolean): TagRules {
  return { ...rules, all };
}

export function activeTagCount(rules: TagRules): number {
  return Object.keys(rules.inc).length + Object.keys(rules.exc).length;
}

export function isTagActive(rules: TagRules): boolean {
  return activeTagCount(rules) > 0;
}

/** 一条场景是否通过规则：先看排除，再按 any/all 看必须有 */
export function tagMatches(tags: readonly string[], rules: TagRules): boolean {
  if (!isTagActive(rules)) return true;
  const have = new Set<string>();
  for (const tag of tags) {
    const key = tagKey(tag);
    if (key !== "") have.add(key);
  }
  for (const key of Object.keys(rules.exc)) {
    if (have.has(key)) return false;
  }
  const must = Object.keys(rules.inc);
  if (must.length === 0) return true;
  let hits = 0;
  for (const key of must) {
    if (have.has(key)) hits += 1;
  }
  return rules.all ? hits === must.length : hits > 0;
}

export interface TagOption {
  key: string;
  name: string;
  count: number;
  state: TagState;
}

export interface SourceTagPlan {
  /** 这个源上不可能有结果（「必须有」的标签一个都解析不到，或 all 模式凑不齐） */
  skip: boolean;
  /** 源上缺少的标签显示名（skip 时用来写清原因） */
  missing: string[];
  /** 交源站的条件；null = 不带标签查（只靠本地筛，含「排除」） */
  criterion: { value: string[]; modifier: "INCLUDES" | "INCLUDES_ALL" } | null;
}

/**
 * 「必须有」的标签 → 源站条件。
 *
 * `ids` 是「标签 key → 该源上的 tag id」；解析不到记空串（或不存在）。
 * 「排除」不交源站，仍旧本地筛（与原版设置说明一致）；TPDB 由调用方直接跳过。
 * all 模式要求凑齐全部「必须有」的标签，凑不齐就跳过这个源（不静默）。
 */
export function sourceTagPlan(rules: TagRules, ids: Record<string, string>): SourceTagPlan {
  const keys = Object.keys(rules.inc);
  if (keys.length === 0) return { skip: false, missing: [], criterion: null };
  const known = keys
    .map((key) => ids[key])
    .filter((id): id is string => typeof id === "string" && id !== "");
  if (known.length === 0) {
    return {
      skip: true,
      missing: keys.map((key) => rules.inc[key] ?? key),
      criterion: null,
    };
  }
  if (rules.all && known.length < keys.length) {
    return {
      skip: true,
      missing: keys.filter((key) => !ids[key]).map((key) => rules.inc[key] ?? key),
      criterion: null,
    };
  }
  return {
    skip: false,
    missing: [],
    criterion: {
      value: known,
      modifier: rules.all && known.length > 1 ? "INCLUDES_ALL" : "INCLUDES",
    },
  };
}

/**
 * 面板列表：只统计传进来的场景（调用方传「搜索之后、标签之前」那一批）。
 * 已选但这一批里没有的标签排最前（计数 0），否则用户取消不掉；
 * 其余按数量降序、同数按名字。顺序在点选时不变，行不会在手指下跳走。
 */
export function collectTags(scenes: readonly (readonly string[])[], rules: TagRules): TagOption[] {
  const map = new Map<string, { key: string; count: number; spell: Map<string, number> }>();
  for (const tags of scenes) {
    const seen = new Set<string>();
    for (const raw of tags) {
      const name = String(raw ?? "").trim();
      const key = tagKey(name);
      if (key === "" || seen.has(key)) continue;
      seen.add(key);
      let entry = map.get(key);
      if (entry === undefined) {
        entry = { key, count: 0, spell: new Map() };
        map.set(key, entry);
      }
      entry.count += 1;
      entry.spell.set(name, (entry.spell.get(name) ?? 0) + 1);
    }
  }

  const out: TagOption[] = [];
  for (const entry of map.values()) {
    let best = "";
    let bestCount = -1;
    for (const [name, count] of entry.spell) {
      if (count > bestCount) {
        best = name;
        bestCount = count;
      }
    }
    out.push({ key: entry.key, name: best, count: entry.count, state: "" });
  }

  for (const side of [rules.inc, rules.exc]) {
    for (const [key, name] of Object.entries(side)) {
      if (!map.has(key)) out.push({ key, name: name || key, count: 0, state: "" });
    }
  }

  out.sort(
    (a, b) =>
      (a.count > 0 ? 1 : 0) - (b.count > 0 ? 1 : 0) ||
      b.count - a.count ||
      a.name.localeCompare(b.name),
  );
  return out.map((option) => ({ ...option, state: tagState(rules, option.key) }));
}

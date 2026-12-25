/**
 * 详情页 tab 的取数编排。
 *
 * 与发现页共用「源配置 + 镜像」的接线，但窗口和预算走自己的一套：
 *   · 窗口：yml 的 recentDays / previewDays（domain/panel-window）；
 *   · 预算：单页 15s、整次扫描 45s、单源 50 页（domain/scan-budget）；
 *   · 只展示「库里还没有」的场景，多源合并在 `codeDedupe` 打开时按番号、关闭时按源身份。
 *
 * 取数失败不吞掉：每个源各自带一条错误，已取到的片照常返回。
 */
import { createSourceContext } from "../../api/context";
import {
  findPerformer,
  isTpdb,
  sceneList,
  searchTag,
  studioTree,
  type SceneQueryInput,
  type SourcePerformer,
  type SourceScene,
  type SourceTag,
} from "../../api/box";
import type { SourceBox } from "../../domain/source";
import { createMirrorData, type DiscoverSource } from "../../api/mirror-data";
import { readSettings } from "../../api/settings";
import {
  findPerformerById,
  findStudioById,
  localSceneTitleRows,
  ownedSceneIndex,
  updatePerformerStashIds,
  type LocalEntityStashId,
  type LocalStudioChildDetail,
} from "../../api/stash";
import { boxBrandName, hostOf, sameBoxEndpoint } from "../../core/endpoints";
import { sourceKind } from "../../core/capabilities";
import { AppError, boxErrorText, classifyError, describeError } from "../../core/errors";
import { tc } from "../../core/i18n";
import { tabPageTimeout } from "../../core/timeouts";
import {
  dedupeMergedScenes,
  isOwnedCode,
  mergeSceneKey,
  type OwnedSceneIndex,
} from "../../domain/dedupe";
import {
  panelWindowFromSettings,
  withinPanelWindow,
  type PanelWindow,
} from "../../domain/panel-window";
import { fromSourceScene, type SceneItem } from "../../domain/scene";
import { type LocalSceneTitleRow, matchLocalSceneByTitle } from "../../domain/in-library";
import { SCAN_TOTAL_BUDGET_MS, createScanBudget } from "../../domain/scan-budget";
import { isTagActive, sourceTagPlan, type TagRules, tagKey } from "../../domain/tags";

export type PanelKind = "performer" | "studio";

export type PanelStop = "budget" | "pages";

export interface PanelSourceState {
  host: string;
  name: string;
  endpoint: string;
  /** 这个源上匹配到的编号（工作室含子厂牌 / box 母厂牌） */
  ids: string[];
  items: SceneItem[];
  error: string | null;
  /** budget = 45 秒到点；pages = 单源 50 页上限 */
  stopped: PanelStop | null;
  /** 源本身不支持这类查询（TPDB 的工作室过滤）：不算错误，也不计入已扫源数 */
  unsupported: boolean;
  /** 「带标签问源站」时源上缺少的「必须有」标签（这个源被跳过） */
  missingTags: string[];
  pages: number;
  /** 这一轮实际参与查询（通过首选源规则、标签规则等） */
  queried: boolean;
}

export interface PanelResult {
  kind: PanelKind;
  id: string;
  name: string;
  today: string;
  /** 这一轮实际用的窗口（可能被 tab 的「发行时间」临时改过） */
  window: PanelWindow;
  /** 设置里的默认窗口：tab 的「默认」范围按它描文案，恢复时也回到它 */
  defaultWindow: PanelWindow;
  sources: PanelSourceState[];
  /** 多源合并后的全部条目（codeDedupe 打开时按番号去重，关闭时按源身份去重） */
  items: SceneItem[];
  /** 本地现有的 stash-box 关联：关联流程在此基础上合并 */
  links: LocalEntityStashId[];
  stopped: PanelStop | null;
  /** 已配置的源里没有一条本地关联 */
  unlinked: boolean;
  /** 首选源没有编号，自动改查了其他有编号的源 */
  preferredFallback: boolean;
  preferredBoxLabel: string;
}

/** 取数选项：窗口覆盖（「发现」tab 的发行时间范围）+ 源端排序 */
export interface PanelLoadOptions {
  window?: PanelWindow;
  /** 排序字段：照原版 serverSortField，PERFORMERS 下发 DATE 再本地排，其余原样下发 */
  sort?: PanelSort;
  direction?: "ASC" | "DESC";
  /** 用户主动刷新 / 重试：忽略并清掉会话快照（原版 loadMissingScenes(true)） */
  force?: boolean;
}

/**
 * 发现 tab 会话快照（原版 v2.7.10 起：`TAB_SNAP_TTL_MS = 10 分钟`、`_tabSnap`）。
 *
 * 离开演员/工作室页时 Stash 会销毁 tab DOM，单靠面板常驻只能覆盖「本页切原生 tab」。
 * 这里只留最近一位实体的完整结果：切走其他页面后回到同一位、且窗口/源集合/标签规则
 * 都没变时直接复用，不碰源站；换到另一位实体后旧快照被替换，再回原实体重新查询。
 * 恢复时仍按当前本地在库键重新过滤，所以期间刚入库的场景不会重复露出。
 */
export const PANEL_SNAPSHOT_TTL_MS = 10 * 60 * 1000;

interface PanelSnapshot {
  at: number;
  signature: string;
  result: PanelResult;
}

let panelSnapshot: PanelSnapshot | null = null;

function panelPlanSignature(
  kind: PanelKind,
  id: string,
  window: PanelWindow,
  defaultWindow: PanelWindow,
  sort: PanelSort,
  direction: "ASC" | "DESC",
  preferred: string,
  tags: PanelTagOptions | null,
  codeDedupe: boolean,
  queryLinked: readonly {
    box: SourceBox;
    ids: readonly string[];
    tags?: SceneQueryInput["tags"];
  }[],
): string {
  const rules = tags?.rules;
  return JSON.stringify({
    kind,
    id,
    window: [window.since, window.recentDays],
    defaultWindow: [defaultWindow.since, defaultWindow.recentDays],
    sort,
    direction,
    preferred,
    codeDedupe,
    tagAsk: tags?.askTags === true,
    tagAll: rules?.all === true,
    tagInc: rules === undefined ? [] : Object.keys(rules.inc).sort(),
    tagExc: rules === undefined ? [] : Object.keys(rules.exc).sort(),
    plan: queryLinked
      .map((entry) => ({
        endpoint: entry.box.endpoint.toLowerCase(),
        ids: [...entry.ids].sort(),
        tags: entry.tags === undefined ? null : JSON.stringify(entry.tags),
      }))
      .sort((a, b) => a.endpoint.localeCompare(b.endpoint)),
  });
}

/** 详情页 tab 的排序字段（原版 §sortField：热度只能由源端排） */
export type PanelSort = "DATE" | "TITLE" | "DURATION" | "PERFORMERS" | "POPULARITY";

export interface PanelLoadingSource {
  /** 在 source 列表里的下标（完成后回传同一下标） */
  index: number;
  name: string;
}

export interface PanelLoadHooks {
  /** 已扫完的源数 / 需要扫的源数 */
  onProgress?: (done: number, total: number) => void;
  /** 已读完配置、开始并发查询前：本次实际会查的源（用于原版加载态逐源行） */
  onSources?: (sources: readonly PanelLoadingSource[]) => void;
  /** 单个源查询完成（成功或失败），更新加载态对应行 */
  onSourceDone?: (index: number, outcome: { count: number; error: string | null }) => void;
}

/** 「发现」tab 的标签筛选：规则与「交源站」开关（设置页同一份偏好） */
export interface PanelTagOptions {
  rules: TagRules;
  askTags: boolean;
}

export interface PerformerCandidate {
  box: SourceBox;
  performer: SourcePerformer;
  /** 这个源已经关联过同一个人 */
  already: boolean;
}

export interface CandidateSearch {
  candidates: PerformerCandidate[];
  errors: { name: string; message: string }[];
}

interface PanelEntity {
  name: string;
  stashIds: LocalEntityStashId[];
  children: LocalStudioChildDetail[];
}

/** 源站取数共用一份上下文：端点自愈、限流惩罚、TPDB per_page 学习都在里面 */
const sourceCtx = createSourceContext();

function todayIso(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function unique(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function sourceErrorText(error: unknown): string {
  return boxErrorText(classifyError(error));
}

function matchedIds(links: readonly LocalEntityStashId[], endpoint: string): string[] {
  return links
    .filter((link) => sameBoxEndpoint(link.endpoint, endpoint))
    .map((link) => link.stashId);
}

async function loadEntity(kind: PanelKind, id: string): Promise<PanelEntity> {
  if (kind === "performer") {
    const row = await findPerformerById(id);
    if (row === null) throw new AppError("source", tc("库里找不到这位演员", "Performer not found"));
    return { name: row.name, stashIds: row.stashIds, children: [] };
  }
  const row = await findStudioById(id);
  if (row === null) throw new AppError("source", tc("库里找不到这个工作室", "Studio not found"));
  return { name: row.name, stashIds: row.stashIds, children: row.children };
}

function boxHost(box: SourceBox): string {
  return box.host ?? hostOf(box.endpoint);
}

interface PanelOwnedIndex {
  /** 本地 scene id（= 源站 stash_id）→ 存过它的源端点 */
  ids: Map<string, string[]>;
  /** 库内归一后的番号集合 */
  codes: ReadonlySet<string>;
}

/** 已拥有索引：源站 id 映射 + 番号集合 */
function buildOwnedIndex(owned: OwnedSceneIndex): PanelOwnedIndex {
  const ids = new Map<string, string[]>();
  for (const key of owned.ids) {
    const cut = key.lastIndexOf(":");
    if (cut <= 0) continue;
    const endpoint = key.slice(0, cut);
    const id = key.slice(cut + 1);
    if (id === "") continue;
    const list = ids.get(id);
    if (list) list.push(endpoint);
    else ids.set(id, [endpoint]);
  }
  return { ids, codes: owned.codes };
}

function isOwnedScene(
  index: PanelOwnedIndex,
  endpoint: string,
  sceneId: string,
  code: string,
  codeDedupe: boolean,
): boolean {
  if (index.ids.get(sceneId.toLowerCase())?.some((item) => sameBoxEndpoint(item, endpoint))) {
    return true;
  }
  return isOwnedCode(index.codes, code, codeDedupe);
}

/** 工作室在 box 上的母厂牌编号（stash-box 支持时才查；失败不影响主流程） */
async function boxParentIds(
  box: SourceBox,
  ownIds: readonly string[],
  deadline: number,
): Promise<string[]> {
  const out: string[] = [];
  for (const id of ownIds) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    try {
      const node = await studioTree(box, id, {
        ctx: sourceCtx,
        timeoutMs: Math.min(tabPageTimeout(), left),
        budgetMs: left,
      });
      if (node?.parent?.id) out.push(node.parent.id);
    } catch {
      // 层级查询是加分项：取不到就只按本地编号查
    }
  }
  return out;
}

interface ScanOutcome {
  items: SceneItem[];
  error: string | null;
  stopped: PanelStop | null;
  pages: number;
}

/**
 * 标签名 → 源上 tag id 的缓存（按端点；"" = 源上没有这个标签）。
 * 标签词典跨演员 / 工作室复用，同一会话内只问一次。
 */
const tagIdCache = new Map<string, Map<string, string>>();

function tagIdMap(endpoint: string): Map<string, string> {
  let map = tagIdCache.get(endpoint);
  if (map === undefined) {
    map = new Map();
    tagIdCache.set(endpoint, map);
  }
  return map;
}

/** 从已加载的场景里学标签 id：正常使用能省掉 searchTag，也避开词典搜不到的情况 */
function rememberTagIds(endpoint: string, scenes: readonly SourceScene[]): void {
  const map = tagIdMap(endpoint);
  for (const scene of scenes) {
    for (const tag of scene.tags) {
      const key = tagKey(tag.name);
      if (key === "" || tag.id === "") continue;
      // 词典里记过「源上没有」的，被场景里的真实 id 覆盖掉
      const existing = map.get(key);
      if (existing === undefined || existing === "") map.set(key, tag.id);
    }
  }
}

/** 「必须有」的标签在某个源上的 id（解析不到的记空串，下次不再问） */
async function resolveTagIds(
  box: SourceBox,
  rules: TagRules,
  deadline: number,
): Promise<Record<string, string>> {
  const map = tagIdMap(box.endpoint);
  const keys = Object.keys(rules.inc);
  await Promise.all(
    keys.map(async (key) => {
      if (map.has(key)) return;
      const left = deadline - Date.now();
      if (left <= 0) return;
      try {
        const found = await searchTag(box, rules.inc[key] ?? key, {
          ctx: sourceCtx,
          timeoutMs: Math.min(tabPageTimeout(), left),
          budgetMs: left,
          limit: 10,
        });
        // 只认同名或别名（词典搜索很宽，取第一条会拿到完全无关的标签）
        const hit =
          found.find(
            (tag) => tagKey(tag.name) === key || tag.aliases.some((a) => tagKey(a) === key),
          ) ?? null;
        map.set(key, hit?.id ?? "");
      } catch {
        // 词典查询失败：留空，下次规则变化时再试
      }
    }),
  );
  const out: Record<string, string> = {};
  for (const key of keys) {
    const id = map.get(key);
    if (id !== undefined && id !== "") out[key] = id;
  }
  return out;
}

/** 标签面板「源站上的其他标签」搜哪个源：优先 stashdb.org，否则第一个参与查询的非 TPDB 源 */
export function panelTagSearchSource(current: PanelResult): PanelSourceState | null {
  const candidates = current.sources.filter(
    (state) => state.queried && !state.unsupported && sourceKind(state.endpoint) !== "tpdb",
  );
  return candidates.find((state) => /stashdb\.org/i.test(state.endpoint)) ?? candidates[0] ?? null;
}

/** 源站标签词典搜索（发现 tab 标签面板用；结果同时写回标签 id 缓存） */
export async function searchPanelTag(
  current: PanelResult,
  term: string,
  limit = 12,
): Promise<SourceTag[]> {
  const query = term.trim();
  const target = panelTagSearchSource(current);
  if (query === "" || target === null) return [];
  const boxes = await createMirrorData()
    .sources()
    .catch(() => [] as DiscoverSource[]);
  const box = boxes.find((entry) => sameBoxEndpoint(entry.endpoint, target.endpoint));
  if (box === undefined || isTpdb(box)) return [];
  const found = await searchTag(box, query, {
    ctx: sourceCtx,
    timeoutMs: tabPageTimeout(),
    budgetMs: tabPageTimeout(),
    limit,
  });
  const map = tagIdMap(box.endpoint);
  for (const tag of found) {
    const key = tagKey(tag.name);
    if (key !== "" && tag.id !== "" && !map.has(key)) map.set(key, tag.id);
  }
  return found;
}

async function scanSource(
  box: SourceBox,
  kind: PanelKind,
  ids: readonly string[],
  window: PanelWindow,
  owned: PanelOwnedIndex,
  codeDedupe: boolean,
  deadline: number,
  tags: SceneQueryInput["tags"] | undefined,
  titleRows: readonly LocalSceneTitleRow[],
  sort: PanelSort = "DATE",
  direction: "ASC" | "DESC" = "DESC",
): Promise<ScanOutcome> {
  const budget = createScanBudget(Date.now, { deadline });
  const seen = new Map<string, SceneItem>();
  const host = boxHost(box);
  let error: string | null = null;
  let stopped: PanelStop | null = null;

  // 同一源上可能有多条本地关联（演员极少见，工作室通常是自厂牌 + 子厂牌）
  const sourceName = box.name;
  const filters: SceneQueryInput[] =
    kind === "performer"
      ? ids.map((id) => ({ performers: { value: [id], modifier: "INCLUDES" } }))
      : [{ studios: { value: [...ids], modifier: "INCLUDES" } }];

  outer: for (const filter of filters) {
    for (;;) {
      const page = budget.nextPage();
      if (page === null) {
        stopped = budget.expired() ? "budget" : "pages";
        break outer;
      }
      const input: SceneQueryInput = {
        ...filter,
        ...(tags === undefined ? {} : { tags }),
        // 原版 serverSortField：演员数没有源端枚举，取回 DATE 后本地排
        sort: sort === "PERFORMERS" ? "DATE" : sort,
        direction,
        page,
        per_page: 100,
        ...(window.since === null
          ? {}
          : { date: { value: window.since, modifier: "GREATER_THAN" as const } }),
      };
      try {
        const result = await sceneList(box, input, {
          ctx: sourceCtx,
          timeoutMs: budget.pageTimeout(),
          budgetMs: budget.remaining(),
        });
        if (!isTpdb(box)) rememberTagIds(box.endpoint, result.scenes);
        for (const scene of result.scenes) {
          const item = fromSourceScene(scene, host, sourceName);
          if (!withinPanelWindow(item, window)) continue;
          if (isOwnedScene(owned, box.endpoint, item.id, item.code, codeDedupe)) continue;
          const hit = matchLocalSceneByTitle(item, titleRows);
          if (hit !== null) item.inLib = { id: hit.id, how: "title" };
          if (!seen.has(item.id)) seen.set(item.id, item);
        }
        if (!result.hasMore) break;
      } catch (cause) {
        error = sourceErrorText(cause);
        break outer;
      }
    }
  }

  return {
    items: dedupeMergedScenes([...seen.values()], codeDedupe),
    error,
    stopped,
    pages: budget.pagesStarted(),
  };
}

/** 按名次轮转交错（原版 2969 行同款）：第 1 名、第 1 名、第 2 名、第 2 名……
 *  热度排序时结果没有日期序，直接 concat 会让第一个源的整屏占满前面 */
function interleaveByRank(
  lists: readonly (readonly SceneItem[])[],
  codeDedupe: boolean,
): SceneItem[] {
  const seen = new Set<string>();
  const out: SceneItem[] = [];
  const max = lists.reduce((longest, list) => Math.max(longest, list.length), 0);
  for (let index = 0; index < max; index += 1) {
    for (const list of lists) {
      const item = list[index];
      if (item === undefined) continue;
      const key = mergeSceneKey(item, codeDedupe);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function mergedItems(
  sources: readonly PanelSourceState[],
  sort: PanelSort,
  codeDedupe: boolean,
): SceneItem[] {
  // 热度：各源已按源端位次排好，按名次交错合并（原版同款），不再按 code 去重排序
  if (sort === "POPULARITY") {
    return interleaveByRank(
      sources.map((source) => source.items),
      codeDedupe,
    );
  }
  const items = sources.flatMap((source) => source.items);
  const kept = dedupeMergedScenes(items, codeDedupe);
  // 只有按日期排时才在本地重排：标题/时长由源端给顺序，重排会打乱源端口径
  if (sort === "DATE") {
    kept.sort((a, b) => (b.releaseDate || "").localeCompare(a.releaseDate || ""));
  }
  return kept;
}

function overallStop(sources: readonly PanelSourceState[]): PanelStop | null {
  if (sources.some((source) => source.stopped === "budget")) return "budget";
  if (sources.some((source) => source.stopped === "pages")) return "pages";
  return null;
}

/**
 * 读一个详情页的全部未拥有场景。
 * 实体、源配置、已拥有键并行读；源扫描共用同一个 45 秒截止时间。
 */
export async function loadPanel(
  kind: PanelKind,
  id: string,
  hooks: PanelLoadHooks = {},
  tags: PanelTagOptions | null = null,
  options: PanelLoadOptions = {},
): Promise<PanelResult> {
  const today = todayIso();
  if (options.force === true) panelSnapshot = null;
  const [entity, sources, settings, ownedIndex] = await Promise.all([
    loadEntity(kind, id),
    createMirrorData()
      .sources()
      .catch(() => [] as DiscoverSource[]),
    readSettings().catch(
      () =>
        ({ recentDays: "", previewDays: "", preferredBox: "", codeDedupe: false }) as {
          recentDays: string;
          previewDays: string;
          preferredBox: string;
          codeDedupe: boolean;
        },
    ),
    ownedSceneIndex().catch(() => ({
      ids: new Set<string>(),
      codes: new Set<string>(),
      sceneIds: new Map<string, string>(),
      codeSceneIds: new Map<string, string>(),
    })),
  ]);
  const defaultWindow = panelWindowFromSettings(settings, today);
  const window = options.window ?? defaultWindow;
  const sort = options.sort ?? "DATE";
  const direction = options.direction ?? "DESC";
  const codeDedupe = settings.codeDedupe === true;
  const owned = buildOwnedIndex(ownedIndex);
  const deadline = Date.now() + SCAN_TOTAL_BUDGET_MS;

  const states: PanelSourceState[] = [];
  const linked: { index: number; box: SourceBox; ids: string[]; tags?: SceneQueryInput["tags"] }[] =
    [];

  for (const source of sources) {
    const box: SourceBox = source;
    const ownIds = matchedIds(entity.stashIds, box.endpoint);
    const childIds = entity.children.flatMap((child) => matchedIds(child.stashIds, box.endpoint));
    let ids = unique([...ownIds, ...childIds]);
    if (kind === "studio" && ownIds.length > 0) {
      ids = unique([...ids, ...(await boxParentIds(box, ownIds, deadline))]);
    }
    const state: PanelSourceState = {
      host: boxHost(box),
      name: boxBrandName(box.endpoint, box.name || boxHost(box)),
      endpoint: box.endpoint,
      ids,
      items: [],
      error: null,
      stopped: null,
      unsupported: false,
      missingTags: [],
      pages: 0,
      queried: false,
    };
    // TPDB 的 stash-box 兼容层没有工作室过滤：有这个源时不报错，只是说明不支持
    if (kind === "studio" && isTpdb(box)) {
      state.unsupported = ids.length > 0;
      states.push(state);
      continue;
    }
    // 「必须有」的标签交源站：源上缺标签就跳过它并说清原因（TPDB 仍旧本地筛）
    let criterion: SceneQueryInput["tags"] | undefined;
    if (tags !== null && tags.askTags && isTagActive(tags.rules) && !isTpdb(box)) {
      const resolved = await resolveTagIds(box, tags.rules, deadline);
      const plan = sourceTagPlan(tags.rules, resolved);
      if (plan.skip) {
        state.missingTags = plan.missing;
        states.push(state);
        continue;
      }
      criterion = plan.criterion ?? undefined;
    }
    states.push(state);
    if (ids.length > 0) linked.push({ index: states.length - 1, box, ids, tags: criterion });
  }

  // 首选源规则（原版 v2.10.1）：优先只查 endpoint 命中首选源的源；它没有编号时
  // 回退到其他有编号的源，并在界面上说明是回退结果。
  const preferred = (settings.preferredBox ?? "").trim().toLowerCase();
  let queryLinked = linked;
  let preferredFallback = false;
  let preferredBoxLabel = "";
  if (preferred !== "") {
    const hit = linked.filter((entry) => entry.box.endpoint.toLowerCase().includes(preferred));
    if (hit.length > 0) {
      queryLinked = hit;
    } else if (linked.length > 0) {
      queryLinked = linked;
      preferredFallback = true;
      const matched = states.find((state) => state.endpoint.toLowerCase().includes(preferred));
      preferredBoxLabel = matched?.name || settings.preferredBox.trim() || preferred;
    }
  }
  for (const entry of queryLinked) {
    const state = states[entry.index];
    if (state !== undefined) state.queried = true;
  }

  const signature = panelPlanSignature(
    kind,
    id,
    window,
    defaultWindow,
    sort,
    direction,
    preferred,
    tags,
    codeDedupe,
    queryLinked,
  );
  if (
    options.force !== true &&
    panelSnapshot !== null &&
    panelSnapshot.signature === signature &&
    Date.now() - panelSnapshot.at <= PANEL_SNAPSHOT_TTL_MS
  ) {
    for (const state of states) {
      if (!state.queried) continue;
      const cached = panelSnapshot.result.sources.find((item) =>
        sameBoxEndpoint(item.endpoint, state.endpoint),
      );
      if (cached === undefined) continue;
      state.items = cached.items.filter(
        (item) => !isOwnedScene(owned, state.endpoint, item.id, item.code, codeDedupe),
      );
      state.error = cached.error;
      state.stopped = cached.stopped;
      state.pages = cached.pages;
    }
    const restored = mergedItems(states, sort, codeDedupe);
    if (restored.length > 0) {
      return {
        kind,
        id,
        name: entity.name,
        today,
        window,
        defaultWindow,
        sources: states,
        items: restored,
        links: entity.stashIds,
        stopped: overallStop(states),
        unlinked:
          entity.stashIds.length +
            entity.children.reduce((count, child) => count + child.stashIds.length, 0) ===
          0,
        preferredFallback,
        preferredBoxLabel,
      };
    }
    // 恢复出来全被当前本地库过滤掉了：不再拿旧快照顶着，重新扫一次（原版同口径）
    panelSnapshot = null;
  }

  let done = 0;
  // 标题认领只在当前实体的本地场景集内做，不扫全库
  const titleRows = await localSceneTitleRows(kind, id).catch(() => [] as LocalSceneTitleRow[]);
  hooks.onSources?.(
    queryLinked.map(({ index }) => ({
      index,
      name: states[index]?.name ?? "",
    })),
  );
  hooks.onProgress?.(0, queryLinked.length);
  await Promise.all(
    queryLinked.map(async ({ index, box, ids, tags: criterion }) => {
      const outcome = await scanSource(
        box,
        kind,
        ids,
        window,
        owned,
        codeDedupe,
        deadline,
        criterion,
        titleRows,
        sort,
        direction,
      );
      const state = states[index];
      if (state !== undefined) {
        state.items = outcome.items;
        state.error = outcome.error;
        state.stopped = outcome.stopped;
        state.pages = outcome.pages;
      }
      hooks.onSourceDone?.(index, { count: outcome.items.length, error: outcome.error });
      done += 1;
      hooks.onProgress?.(done, queryLinked.length);
    }),
  );

  const result: PanelResult = {
    kind,
    id,
    name: entity.name,
    today,
    window,
    defaultWindow,
    sources: states,
    items: mergedItems(states, sort, codeDedupe),
    links: entity.stashIds,
    stopped: overallStop(states),
    unlinked:
      entity.stashIds.length +
        entity.children.reduce((count, child) => count + child.stashIds.length, 0) ===
      0,
    preferredFallback,
    preferredBoxLabel,
  };
  // 空结果与查询失败不存（回来后重扫更实在，原版 saveTabSnapshot 同口径）
  if (result.items.length > 0 && !states.some((state) => state.queried && state.error !== null)) {
    panelSnapshot = { at: Date.now(), signature, result };
  }
  return result;
}

/**
 * 未关联的演员：逐个源按名字找。
 * 每个源最多 15 秒；失败只记在这个源名下，不影响别的源。
 */
export async function findPerformerCandidates(
  name: string,
  existing: readonly LocalEntityStashId[],
  hooks: PanelLoadHooks = {},
): Promise<CandidateSearch> {
  let sources: SourceBox[];
  try {
    sources = await createMirrorData().sources();
  } catch (error) {
    throw new AppError(classifyError(error), describeError(error), { cause: error });
  }

  let done = 0;
  hooks.onProgress?.(0, sources.length);
  const rows = await Promise.all(
    sources.map(async (box) => {
      try {
        const performer = await findPerformer(box, name, {
          ctx: sourceCtx,
          timeoutMs: tabPageTimeout(),
          budgetMs: tabPageTimeout(),
        });
        return {
          box,
          found: performer,
          error: null as string | null,
          already:
            performer !== null &&
            existing.some(
              (link) =>
                sameBoxEndpoint(link.endpoint, box.endpoint) && link.stashId === performer.id,
            ),
        };
      } catch (error) {
        return { box, found: null, error: sourceErrorText(error), already: false };
      } finally {
        done += 1;
        hooks.onProgress?.(done, sources.length);
      }
    }),
  );

  const candidates: PerformerCandidate[] = [];
  const errors: { name: string; message: string }[] = [];
  for (const row of rows) {
    if (row.found !== null) {
      candidates.push({ box: row.box, performer: row.found, already: row.already });
    } else if (row.error !== null) {
      errors.push({
        name: boxBrandName(row.box.endpoint, row.box.name || boxHost(row.box)),
        message: row.error,
      });
    }
  }
  return { candidates, errors };
}

/** 写入前合并：同一个源已有别的编号就替换，其它源原样保留 */
export function mergedPerformerLinks(
  existing: readonly LocalEntityStashId[],
  box: SourceBox,
  stashId: string,
): LocalEntityStashId[] {
  const next = existing.slice();
  const index = next.findIndex((link) => sameBoxEndpoint(link.endpoint, box.endpoint));
  const link = { endpoint: box.endpoint, stashId };
  if (index >= 0) next[index] = link;
  else next.push(link);
  return next;
}

export async function linkPerformerToSource(
  performerId: string,
  existing: readonly LocalEntityStashId[],
  candidate: PerformerCandidate,
): Promise<LocalEntityStashId[]> {
  const next = mergedPerformerLinks(existing, candidate.box, candidate.performer.id);
  await updatePerformerStashIds(performerId, next);
  return next;
}

/**
 * 源能力：同一套调用方要在「stash-box 系」与「TPDB」之间选路。
 *
 * TPDB 的 stash-box 兼容层有两个已知缺口（旧实现实测）：
 *   · 场景列表 queryScenes 恒返回空 → 只能走它公开的 REST；
 *   · 没有热度榜，也没有热门演员榜 → 上层要走空态，而不是把报错甩给用户。
 */

export type SourceKind = "stash-box" | "tpdb";

const TPDB_ENDPOINT_RE = /theporndb\.net/i;

export function sourceKind(endpoint: string): SourceKind {
  return TPDB_ENDPOINT_RE.test(String(endpoint ?? "")) ? "tpdb" : "stash-box";
}

export interface SourceCapabilities {
  kind: SourceKind;
  /** 场景列表可用 */
  scenes: boolean;
  /** 热门场景榜（按源站位次） */
  trendingScenes: boolean;
  /** 热门演员榜 */
  trendingPerformers: boolean;
  /** 母厂牌层级（工作室详情里的 parent） */
  studioTree: boolean;
  /** 场景列表的 per_page 有硬上限，需要自学习 */
  perPageLimit: boolean;
}

export function capabilitiesOf(endpoint: string): SourceCapabilities {
  const kind = sourceKind(endpoint);
  if (kind === "tpdb") {
    return {
      kind,
      scenes: true, // 走 REST
      trendingScenes: false,
      trendingPerformers: false,
      studioTree: false,
      perPageLimit: true,
    };
  }
  return {
    kind,
    scenes: true,
    trendingScenes: true,
    trendingPerformers: true,
    studioTree: true,
    perPageLimit: false,
  };
}

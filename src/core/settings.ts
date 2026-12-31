/**
 * 插件设置：只做「归一化 + 默认值」，不负责取数（取数在 api/settings.ts）。
 *
 * 键名与插件 yml 逐字一致。两个兼容点：
 *   · Stash 只记录用户真正动过的设置 —— 新装或从没碰过的开关读出来是 undefined，
 *     必须按 yml 里的默认语义兜住（`enableDiscoverPage` 默认开）；
 *   · 有的 Stash 版本把 BOOLEAN 映射成字符串 "true"/"false"，两种都要认。
 */

export interface Settings {
  recentDays: string;
  previewDays: string;
  downloaderType: string;
  downloaderUrl: string;
  downloaderUsername: string;
  downloaderPassword: string;
  whisparrUrl: string;
  whisparrApiKey: string;
  preferredBox: string;
  codeDedupe: boolean;
  enableDiscoverPage: boolean;
  // 补档（SceneBackfill 并入）：引擎自有设置；与上方的 downloader*/whisparr* 同名项复用同一份
  pipeline: string;
  indexer: string;
  indexerUrl: string;
  indexerApiKey: string;
  netTimeout: string;
  savePath: string;
  stashPath: string;
  pathProbe: boolean;
  saveBackfillMeta: boolean;
  sceneTrailerEnabled: boolean;
  sceneShotsEnabled: boolean;
  trailerProxy: string;
}

const STRING_KEYS = [
  "recentDays",
  "previewDays",
  "downloaderType",
  "downloaderUrl",
  "downloaderUsername",
  "downloaderPassword",
  "whisparrUrl",
  "whisparrApiKey",
  "preferredBox",
  "pipeline",
  "indexer",
  "indexerUrl",
  "indexerApiKey",
  "netTimeout",
  "savePath",
  "stashPath",
  "trailerProxy",
] as const satisfies readonly (keyof Settings)[];

export const DEFAULT_SETTINGS: Settings = {
  recentDays: "",
  previewDays: "",
  downloaderType: "",
  downloaderUrl: "",
  downloaderUsername: "",
  downloaderPassword: "",
  whisparrUrl: "",
  whisparrApiKey: "",
  preferredBox: "",
  // 默认关：欧美站的 code 不可靠，JAV 番号可靠时才值得打开
  codeDedupe: false,
  // yml 默认开：装上去就该有发现页
  enableDiscoverPage: true,
  pipeline: "",
  indexer: "",
  indexerUrl: "",
  indexerApiKey: "",
  netTimeout: "",
  savePath: "",
  stashPath: "",
  pathProbe: false,
  // 默认关：订阅默认只入补档队列，不建库内无文件场景
  saveBackfillMeta: false,
  // 默认关：未在 yml 显式开启前，不显示预告位也不探测预告片
  sceneTrailerEnabled: false,
  // 默认关：剧照查询独立于预告片，同样默认关
  sceneShotsEnabled: false,
  trailerProxy: "",
};

/** 布尔开关：true/"true"/1 为真，false/"false"/0 为假，缺失用默认值 */
export function toBool(value: unknown, fallback: boolean): boolean {
  if (value === true || value === "true" || value === 1 || value === "1") return true;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  return fallback;
}

function toStr(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

/** `configuration.plugins["stashDiscover"]` 的原始 map → 带默认值的设置 */
export function normalizeSettings(raw: unknown): Settings {
  const map = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const out: Settings = { ...DEFAULT_SETTINGS };
  for (const key of STRING_KEYS) {
    out[key] = toStr(map[key], DEFAULT_SETTINGS[key]);
  }
  // 独立 Jackett 字段已合并进 Indexer / Network Timeout：新字段没填时用旧键兜底
  if (out.indexerUrl === "") out.indexerUrl = toStr(map.jackettUrl, "");
  if (out.indexerApiKey === "") out.indexerApiKey = toStr(map.jackettApiKey, "");
  if (out.netTimeout === "") out.netTimeout = toStr(map.jackettTimeout, "");
  if (out.indexer === "" && out.indexerUrl !== "") out.indexer = "jackett";
  out.codeDedupe = toBool(map.codeDedupe, DEFAULT_SETTINGS.codeDedupe);
  out.enableDiscoverPage = toBool(map.enableDiscoverPage, DEFAULT_SETTINGS.enableDiscoverPage);
  out.saveBackfillMeta = toBool(map.saveBackfillMeta, DEFAULT_SETTINGS.saveBackfillMeta);
  out.pathProbe = toBool(map.pathProbe, DEFAULT_SETTINGS.pathProbe);
  out.sceneTrailerEnabled = toBool(map.sceneTrailerEnabled, DEFAULT_SETTINGS.sceneTrailerEnabled);
  out.sceneShotsEnabled = toBool(map.sceneShotsEnabled, DEFAULT_SETTINGS.sceneShotsEnabled);
  out.trailerProxy = out.trailerProxy.trim();
  return out;
}

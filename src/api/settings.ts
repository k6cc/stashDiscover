/**
 * 读插件设置：`configuration.plugins["stashDiscover"]`。
 *
 * 一次首屏里会并发问好几次，所以做「并发去重 + 10s 复用」：寿命只够盖住一轮
 * 首屏，不至于让用户改完设置后长时间读到旧值。显式刷新走 clearSettingsCache()。
 */
import { normalizeSettings, type Settings } from "../core/settings";
import { gql } from "./stash";

const PLUGIN_ID = "stashDiscover";
const TTL_MS = 10_000;

interface ConfigurationQuery {
  configuration?: { plugins?: Record<string, unknown> };
}

let cache: Settings | null = null;
let cachedAt = 0;
let flight: Promise<Settings> | null = null;

export async function readSettings(force = false): Promise<Settings> {
  if (!force && cache && Date.now() - cachedAt < TTL_MS) return cache;
  if (flight) return flight;

  const current = gql<ConfigurationQuery>("query{configuration{plugins}}")
    .then((data) => {
      const plugins = data.configuration?.plugins ?? {};
      const settings = normalizeSettings(plugins[PLUGIN_ID]);
      cache = settings;
      cachedAt = Date.now();
      return settings;
    })
    .finally(() => {
      if (flight === current) flight = null;
    });

  flight = current;
  return current;
}

export function clearSettingsCache(): void {
  cache = null;
  cachedAt = 0;
  flight = null;
}

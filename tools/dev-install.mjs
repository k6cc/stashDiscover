/**
 * 构建 → 覆盖本地测试站插件目录 → reloadPlugins → 轮询版本直到一致。
 *
 * 等价旧仓库 `stash-testkit/deploy_plugin.py --in-place`：只覆盖文件、不删目录
 * （删目录会被 Stash 当成卸载，从插件源装的插件会退化成「本地安装」）。
 *
 * 配置优先级：命令行 > 环境变量 > tools/local.json（gitignore）> 默认值
 *   --url / STASH_URL / {"url": ...}
 *   --api-key / STASH_API_KEY / {"apiKey": ...}
 *   --plugin-dir / STASH_PLUGIN_DIR / {"pluginDir": ...}
 */
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { DIST, ROOT, listDistFiles, runBuild } from "../build.mjs";

const PLUGIN_ID = "stashDiscover";
const DEFAULTS = {
  url: "http://localhost:9999/graphql",
  pluginDir: "E:/stashAPP/plugins/k6cc",
};
const POLL_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 500;

async function loadConfig() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };

  let local = {};
  try {
    local = JSON.parse(await readFile(path.join(ROOT, "tools", "local.json"), "utf8"));
  } catch {
    local = {};
  }

  const config = {
    url: flag("url") ?? process.env.STASH_URL ?? local.url ?? DEFAULTS.url,
    apiKey: flag("api-key") ?? process.env.STASH_API_KEY ?? local.apiKey ?? "",
    pluginDir:
      flag("plugin-dir") ?? process.env.STASH_PLUGIN_DIR ?? local.pluginDir ?? DEFAULTS.pluginDir,
  };
  if (!config.apiKey) {
    throw new Error(
      '缺少 API Key：设置环境变量 STASH_API_KEY，或在 tools/local.json 写 {"apiKey": "..."}',
    );
  }
  return config;
}

async function gql(config, query) {
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ApiKey: config.apiKey,
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({ query }),
  });
  if (!response.ok) {
    throw new Error(`GraphQL HTTP ${response.status}：${(await response.text()).slice(0, 300)}`);
  }
  const body = await response.json();
  if (body.errors?.length > 0) throw new Error(`GraphQL 错误：${body.errors[0].message}`);
  return body.data;
}

/** 同 id 的第二份 yml 会被 Stash 抢先加载：先告警，免得「改了没生效」 */
async function findOtherCopies(config, dest) {
  const roots = [config.pluginDir, path.dirname(config.pluginDir)];
  const others = [];
  for (const dir of roots) {
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(dir, entry.name, `${PLUGIN_ID}.yml`);
      if (candidate === path.join(dest, `${PLUGIN_ID}.yml`)) continue;
      try {
        await readFile(candidate);
        others.push(candidate);
      } catch {
        // 没有这份 yml，正常
      }
    }
  }
  return others;
}

async function main() {
  const config = await loadConfig();
  const version = await runBuild();

  const dest = path.join(config.pluginDir, PLUGIN_ID);
  await mkdir(dest, { recursive: true });
  // 只清插件目录内的 backend/ 子树（避免旧模块残留）；不删插件根目录
  // （整目录清空会被 Stash 当成卸载，从插件源装的插件会退化成「本地安装」）。
  await rm(path.join(dest, "backend"), { recursive: true, force: true });
  for (const rel of await listDistFiles()) {
    const target = path.join(dest, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(DIST, rel), target);
  }
  console.log(`[1/3] 已覆盖 ${dest}（v${version}）`);

  const others = await findOtherCopies(config, dest);
  if (others.length > 0) {
    console.warn(`[!] 发现同 id 的其他副本（Stash 可能加载它）：\n    ${others.join("\n    ")}`);
  }

  await gql(config, "mutation { reloadPlugins }");
  console.log("[2/3] 已请求 reloadPlugins");

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let actual;
  while (Date.now() < deadline) {
    try {
      const data = await gql(config, "query { plugins { id version } }");
      actual = (data.plugins ?? []).find((plugin) => plugin.id === PLUGIN_ID)?.version;
      if (actual) break;
    } catch {
      // 重载期间实例可能短暂不可用，继续轮询
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  if (actual !== version) {
    throw new Error(`版本不符：部署目标 ${version}，实例返回 ${actual ?? "（未取到）"}`);
  }
  console.log(`[3/3] ${PLUGIN_ID} v${actual} 已生效`);
}

main().catch((err) => {
  console.error(`[x] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
});

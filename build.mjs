/**
 * 构建管线（architecture.md §5）：把 src/ 与 backend/ 变成 dist/ 四件套。
 *
 *   1. 读 src/plugin/stashDiscover.yml 的 version —— 本次构建的唯一版本来源
 *   2. esbuild 打包 src/entry/index.ts → dist/stashDiscover.js（banner 写入 PLUGIN_VERSION）
 *   3. 按固定顺序拼 src/css/*.css → dist/stashDiscover.css
 *   4. 拷 backend/stashDiscover.py（注入版本）与 src/plugin/stashDiscover.yml
 *   5. 自检：四件套齐全、两处版本一致、bundle 不含 src/ 路径字面量
 *
 * dist/ 不是手工维护目录：先整个清空再重建，避免残留旧文件。
 */
import { build } from "esbuild";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const DIST = path.join(ROOT, "dist");
export const SRC_MANIFEST = path.join(ROOT, "src", "plugin", "stashDiscover.yml");
export const BACKEND_ENTRY = path.join(ROOT, "backend", "stashDiscover.py");
export const VERSION_TOKEN = "__PLUGIN_VERSION__";

const PLUGIN_ID = "stashDiscover";
const CSS_DIR = path.join(ROOT, "src", "css");
/** 拼接顺序即加载顺序：新增样式文件必须同时登记在这里，否则构建报错 */
const CSS_ORDER = [
  "tokens.css",
  "shell.css",
  "header.css",
  "toolbar.css",
  "list.css",
  "card.css",
  "dialog.css",
  "views.css",
  "follow.css",
  "ignore.css",
  "import.css",
  "find.css",
  "pager.css",
  "badge.css",
  "panel.css",
  "settings.css",
  "mobile.css",
];
const DIST_FILES = [`${PLUGIN_ID}.yml`, `${PLUGIN_ID}.js`, `${PLUGIN_ID}.css`, `${PLUGIN_ID}.py`];

/** 从插件清单里取 version（唯一权威） */
export async function readVersion(ymlPath = SRC_MANIFEST) {
  const text = await readFile(ymlPath, "utf8");
  const matched = text.match(/^version:\s*['"]?([^'"\s#]+)/m);
  if (!matched?.[1]) throw new Error(`读不到 version：${ymlPath}`);
  return matched[1];
}

async function buildCss() {
  const present = (await readdir(CSS_DIR)).filter((name) => name.endsWith(".css"));
  const unlisted = present.filter((name) => !CSS_ORDER.includes(name));
  const absent = CSS_ORDER.filter((name) => !present.includes(name));
  if (unlisted.length > 0) {
    throw new Error(`src/css 里有未登记拼接顺序的文件：${unlisted.join(", ")}`);
  }
  if (absent.length > 0) {
    throw new Error(`CSS_ORDER 里列了不存在的文件：${absent.join(", ")}`);
  }
  const parts = [];
  for (const name of CSS_ORDER) {
    const css = await readFile(path.join(CSS_DIR, name), "utf8");
    parts.push(`/* ${name} */\n${css.trimEnd()}`);
  }
  return `${parts.join("\n\n")}\n`;
}

async function buildBundle(version, minify) {
  const outfile = path.join(DIST, `${PLUGIN_ID}.js`);
  await build({
    entryPoints: [path.join(ROOT, "src", "entry", "index.ts")],
    outfile,
    bundle: true,
    format: "iife",
    target: "chrome120",
    platform: "browser",
    charset: "utf8",
    legalComments: "none",
    minify,
    // 顶层 var 而非 const：bundle 被加载两次时不会因重复声明直接抛 SyntaxError
    banner: { js: `var PLUGIN_VERSION = ${JSON.stringify(version)};` },
  });

  // 非 minify 输出里 esbuild 会插 `// src/entry/index.ts` 这类路径注释；
  // 单 bundle 不该带源码路径，统一剥掉（自检里也会验）。
  const raw = await readFile(outfile, "utf8");
  const stripped = raw.replace(/^[ \t]*\/\/ [^\n]*\.(?:tsx?|mts|cts|mjs|cjs|js)\n/gm, "");
  if (stripped !== raw) await writeFile(outfile, stripped, "utf8");
}

async function buildBackend(version) {
  const source = await readFile(BACKEND_ENTRY, "utf8");
  if (!source.includes(VERSION_TOKEN)) {
    throw new Error(`backend/stashDiscover.py 里没有版本注入点 ${VERSION_TOKEN}`);
  }
  const injected = source.replaceAll(VERSION_TOKEN, version);
  await writeFile(path.join(DIST, `${PLUGIN_ID}.py`), injected, "utf8");
}

/** 自检：产物必须恰好四件套，且两处版本都等于清单里的 version */
async function selfCheck(version) {
  const present = (await readdir(DIST)).sort();
  const expected = [...DIST_FILES].sort();
  if (present.join(",") !== expected.join(",")) {
    throw new Error(`dist/ 内容不是四件套：${present.join(", ")}`);
  }

  const distYml = await readFile(path.join(DIST, `${PLUGIN_ID}.yml`), "utf8");
  const ymlVersion = distYml.match(/^version:\s*['"]?([^'"\s#]+)/m)?.[1];
  if (ymlVersion !== version) {
    throw new Error(`dist/yml 版本 ${ymlVersion} ≠ 清单版本 ${version}`);
  }

  const bundle = await readFile(path.join(DIST, `${PLUGIN_ID}.js`), "utf8");
  const bannerVersion = bundle.match(/var PLUGIN_VERSION = "([^"]+)";/)?.[1];
  if (bannerVersion !== version) {
    throw new Error(`bundle 里的 PLUGIN_VERSION ${bannerVersion} ≠ 清单版本 ${version}`);
  }
  if (bundle.includes("src/") || bundle.includes("src\\")) {
    throw new Error("bundle 里出现了 src/ 路径字面量（应为单文件产物）");
  }

  const py = await readFile(path.join(DIST, `${PLUGIN_ID}.py`), "utf8");
  if (py.includes(VERSION_TOKEN)) {
    throw new Error("dist/py 里的版本注入点没有被替换");
  }

  const css = await readFile(path.join(DIST, `${PLUGIN_ID}.css`), "utf8");
  if (css.trim() === "") throw new Error("dist/css 是空文件");
}

export async function runBuild({ minify = false } = {}) {
  const version = await readVersion();
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  await buildBundle(version, minify);
  await writeFile(path.join(DIST, `${PLUGIN_ID}.css`), await buildCss(), "utf8");
  await buildBackend(version);
  await cp(SRC_MANIFEST, path.join(DIST, `${PLUGIN_ID}.yml`));
  await selfCheck(version);

  console.log(`[ok] build ${PLUGIN_ID} v${version}${minify ? " (minified)" : ""} → dist/`);
  return version;
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  runBuild({ minify: process.argv.includes("--minify") }).catch((err) => {
    console.error(`[x] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

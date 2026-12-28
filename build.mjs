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
export const README_IMAGE_BASE =
  "https://raw.githubusercontent.com/k6cc/stashDiscover/main/docs/screenshots/en/";

/** 包内 README 不携带截图文件：把英文截图相对路径改成 GitHub 绝对地址，仓库内文档保持不变 */
export function packageReadme(markdown) {
  return markdown.replaceAll("docs/screenshots/en/", README_IMAGE_BASE);
}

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
  "backfill.css",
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
const LICENSE_FILES = ["LICENSE", "NOTICE"];
/** dist 顶层除必需件、许可文件外，只允许这两个目录（architecture.md §6.1） */
const ALLOWED_TOP_DIRS = ["backend", "assets"];
const FORBIDDEN_SEGMENT = /^(__pycache__|tests|node_modules|\.git.*)$/;
const BACKEND_SRC_DIR = path.join(ROOT, "backend");
const ASSETS_SRC_DIR = path.join(ROOT, "assets");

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

/** 递归列目录，返回 `/` 分隔的相对路径（按字典序稳定） */
function listFiles(dir, prefix = "") {
  return readdir(dir, { withFileTypes: true })
    .then((entries) => {
      const out = [];
      for (const entry of entries) {
        const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
          out.push(listFiles(path.join(dir, entry.name), rel));
        } else {
          out.push(rel);
        }
      }
      return Promise.all(out);
    })
    .then((parts) => parts.flat().sort());
}

function isForbidden(rel) {
  return rel.split("/").some((seg) => FORBIDDEN_SEGMENT.test(seg)) || rel.endsWith(".pyc");
}

/** dist/ 下的全部文件（相对路径，`/` 分隔），部署与打包脚本共用 */
export function listDistFiles() {
  return listFiles(DIST);
}

export async function buildBackend(version) {
  const source = await readFile(BACKEND_ENTRY, "utf8");
  if (!source.includes(VERSION_TOKEN)) {
    throw new Error(`backend/stashDiscover.py 里没有版本注入点 ${VERSION_TOKEN}`);
  }
  // 版本只注入入口这一处
  const injected = source.replaceAll(VERSION_TOKEN, version);
  await writeFile(path.join(DIST, `${PLUGIN_ID}.py`), injected, "utf8");

  // backend/**（除入口）→ dist/backend/**，排除 __pycache__ / *.pyc / tests
  for (const rel of await listFiles(BACKEND_SRC_DIR)) {
    if (rel === "stashDiscover.py" || isForbidden(rel)) continue;
    const dest = path.join(DIST, "backend", rel);
    await mkdir(path.dirname(dest), { recursive: true });
    await cp(path.join(BACKEND_SRC_DIR, rel), dest);
  }

  // assets/**（存在才拷）
  try {
    for (const rel of await listFiles(ASSETS_SRC_DIR)) {
      if (isForbidden(rel)) continue;
      const dest = path.join(DIST, "assets", rel);
      await mkdir(path.dirname(dest), { recursive: true });
      await cp(path.join(ASSETS_SRC_DIR, rel), dest);
    }
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
}

/** 自检：必需四件 + 顶层白名单 + 禁止项 + 版本一致 + 资产映射（architecture.md §6.1） */
async function selfCheck(version) {
  const files = await listFiles(DIST);

  for (const name of DIST_FILES) {
    if (!files.includes(name)) throw new Error(`dist/ 缺少必需件：${name}`);
  }
  for (const name of LICENSE_FILES) {
    if (!files.includes(name)) throw new Error(`dist/ 缺少许可文件：${name}`);
  }
  const top = new Set(files.map((f) => (f.includes("/") ? f.split("/")[0] : f)));
  for (const name of top) {
    if (
      !DIST_FILES.includes(name) &&
      !LICENSE_FILES.includes(name) &&
      !ALLOWED_TOP_DIRS.includes(name)
    ) {
      throw new Error(`dist/ 顶层出现未允许的条目：${name}`);
    }
  }
  for (const f of files) {
    if (isForbidden(f)) throw new Error(`dist/ 出现禁止项：${f}`);
  }

  // backend/ 下每个目录都必须带 __init__.py（包约定）
  const backendDirs = new Set();
  for (const f of files) {
    if (!f.startsWith("backend/")) continue;
    const parts = f.split("/");
    for (let i = 1; i < parts.length - 1; i++) {
      backendDirs.add(parts.slice(0, i + 1).join("/"));
    }
  }
  for (const dir of backendDirs) {
    if (!files.includes(`${dir}/__init__.py`)) {
      throw new Error(`backend 目录缺 __init__.py：${dir}`);
    }
  }

  const distYml = await readFile(path.join(DIST, `${PLUGIN_ID}.yml`), "utf8");
  const ymlVersion = distYml.match(/^version:\s*['"]?([^'"\s#]+)/m)?.[1];
  if (ymlVersion !== version) {
    throw new Error(`dist/yml 版本 ${ymlVersion} ≠ 清单版本 ${version}`);
  }
  // manifest 的 assets 映射只允许根路径 /（映射到 ./assets，对应 /plugin/<id>/assets/...）
  // 与 3.0 的 /assets/（会多拼一层 /assets/assets/）二选一保留兼容
  const ymlLines = distYml.split(/\r?\n/);
  const assetsAt = ymlLines.findIndex((line) => /^\s*assets:\s*(#.*)?$/.test(line));
  const assetKeys = [];
  if (assetsAt >= 0) {
    const baseIndent = ymlLines[assetsAt].match(/^\s*/)[0].length;
    for (let i = assetsAt + 1; i < ymlLines.length; i++) {
      const line = ymlLines[i];
      if (line.trim() === "") continue;
      const indent = line.match(/^\s*/)[0].length;
      if (indent <= baseIndent) break;
      if (line.trim().startsWith("#")) continue;
      assetKeys.push(line.split(":")[0].trim());
    }
  }
  if (assetKeys.length === 0 || assetKeys.some((key) => key !== "/" && key !== "/assets/")) {
    throw new Error(`manifest 的 assets 映射只允许 /：${assetKeys.join(", ") || "（空）"}`);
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
  // 版本只注入入口；backend/ 内不得再出现占位符
  for (const f of files) {
    if (!f.startsWith("backend/") || !f.endsWith(".py")) continue;
    const text = await readFile(path.join(DIST, f), "utf8");
    if (text.includes(VERSION_TOKEN)) {
      throw new Error(`backend 包内不应注入版本占位符：${f}`);
    }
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
  for (const name of LICENSE_FILES) {
    await cp(path.join(ROOT, name), path.join(DIST, name));
  }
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

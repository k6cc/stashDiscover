#!/usr/bin/env node
/**
 * 新旧差分对拍（P12）。
 *
 * 前提：测试站已装本插件，且 Chrome 开了远程调试（默认 9222）并处于登录态：
 *   start_chrome.py --port 9222
 *
 * 做法：同一实例、同一份镜像数据，先装旧实现抓一份快照，再装回新构建抓一份，
 * 比较页头计数、各视图卡片数与顺序、热门名次、关注组、设置默认值。
 * 工具只切插件文件并 reloadPlugins，不会改 Stash 库或插件数据；结束时一定装回新构建。
 *
 * 没有 9222 时可以先手工各抓一份快照（探针见 tools/parity-probe.js），再离线比：
 *   node tools/diff-parity.mjs --new-snap new.json --old-snap old.json
 *
 * 用法：
 *   node tools/diff-parity.mjs --apply
 *   node tools/diff-parity.mjs --apply --old-dir E:/Temp/stash-jav-tools/stashDiscover \
 *     --plugin-dir E:/stashAPP/plugins/k6cc/stashDiscover --settle 12000
 *   node tools/diff-parity.mjs --new-snap E:/Temp/new.json --old-snap E:/Temp/old.json
 */
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILES = [
  "stashDiscover.yml",
  "stashDiscover.js",
  "stashDiscover.css",
  "stashDiscover.py",
  "discover.js",
  "sync.js",
];

function parseArgs(argv) {
  const out = {
    stash: "http://127.0.0.1:9999",
    cdp: "http://127.0.0.1:9222",
    oldDir: "E:/Temp/stash-jav-tools/stashDiscover",
    pluginDir: process.env.STASH_PLUGIN_DIR ?? "E:/stashAPP/plugins/k6cc/stashDiscover",
    newDir: path.join(ROOT, "dist"),
    outFile: path.join(ROOT, "docs", "dev", "p12-diff.json"),
    settle: 12000,
    apply: false,
    newSnap: null,
    oldSnap: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === "--apply") out.apply = true;
    else if (key === "--stash") out.stash = next;
    else if (key === "--cdp") out.cdp = next;
    else if (key === "--old-dir") out.oldDir = next;
    else if (key === "--plugin-dir") out.pluginDir = next;
    else if (key === "--new-dir") out.newDir = next;
    else if (key === "--new-snap") out.newSnap = next;
    else if (key === "--old-snap") out.oldSnap = next;
    else if (key === "--out") out.outFile = next;
    else if (key === "--settle") out.settle = Number(next);
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
  }

  async open() {
    const targets = await (await fetch(`${this.url}/json`)).json();
    const page =
      targets.find((target) => target.type === "page" && target.url.includes("127.0.0.1:9999")) ??
      targets.find((target) => target.type === "page");
    if (!page?.webSocketDebuggerUrl) throw new Error("CDP 没有可用的 page target");
    this.ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error.message ?? "CDP error"));
      else entry.resolve(message.result);
    });
    return this;
  }

  send(method, params = {}, timeout = 180_000) {
    this.id += 1;
    const id = this.id;
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeout);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
    this.ws.send(JSON.stringify({ id, method, params }));
    return promise;
  }

  async eval(expression, awaitPromise = false, timeout = 180_000) {
    const result = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise, userGesture: true },
      timeout,
    );
    if (result.exceptionDetails) {
      throw new Error(`JS: ${result.exceptionDetails.text ?? "exception"}`);
    }
    return result.result?.value;
  }

  close() {
    this.ws?.close();
  }
}

async function install(variantDir, pluginDir) {
  await mkdir(pluginDir, { recursive: true });
  for (const name of FILES) {
    const from = path.join(variantDir, name);
    try {
      await readFile(from);
    } catch {
      continue;
    }
    await cp(from, path.join(pluginDir, name), { force: true });
  }
}

async function reloadPlugins(cdp) {
  await cdp.eval(
    `fetch('/graphql',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'mutation{reloadPlugins}'})}).then(r=>r.text())`,
    true,
  );
}

/** 已知两侧口径不同、且有据可查的键；其余字段一律按不允许差异处理 */
const STORAGE_SKIP = new Map([
  ["SSD:dp:prefs", "设备偏好只有新实现有（旧实现的配置在 Stash 插件设置里）"],
  ["SSD:dp:follow.v1", "关注名单：新实现多存 stashId/image，旧实现多存 addedAt/localId"],
  ["SSD:dp:unread.v1", "未读游标：两边版本号不同（v1 / v3），未读数一致"],
  ["SSD:dp:poll.v1", "角标轮询缓存：新实现带 scenes 快照，旧实现只有水位"],
  ["SSD:discoverOn", "旧实现的总览开关，新实现用总览模块开关代替"],
]);

function compare(newSnap, oldSnap) {
  const strict = [];
  const allowed = [];
  const allow = (key, why, a, b) => allowed.push({ key, why, new: a, old: b });
  const norm = (value) =>
    value === null || value === undefined ? "" : String(value).replace(/\s+/g, " ").trim();
  const shape = (value) =>
    norm(value)
      .replace(/\d+/g, "#")
      .replace(/源\s*\S+$/, "源 #");

  // 页头 chips：结构（几段、单位、是否有源）必须一致；计数口径两侧不同，见文档
  if (shape(newSnap.chips) !== shape(oldSnap.chips)) {
    strict.push({ key: "chips", new: newSnap.chips, old: oldSnap.chips });
  } else if (norm(newSnap.chips) !== norm(oldSnap.chips)) {
    allow(
      "chips",
      "页头计数口径：新=本机镜像可见条数（已去掉在库/已忽略），旧=源站演员作品总数；源名一个用 host、一个用盒子名",
      newSnap.chips,
      oldSnap.chips,
    );
  }

  for (const label of Object.keys(newSnap.views ?? {})) {
    const a = newSnap.views[label];
    const b = oldSnap.views[label];
    if (!a || !b || a.missing || b.missing) continue;
    if (label === "总览") {
      // 旧实现按视口渲染「一行」：390px 热门 2 张、1440px 3 张，工作室每组 1/2 张；
      // 新实现是固定 12 张上限 + 五项上限设置（P6/P11 的模块设计），集合与顺序一致
      allow(
        `views.${label}`,
        "总览模块条数：旧实现按视口渲染一行（热门 2@390 / 3@1440，工作室每组 1@390 / 2@1440），新实现固定上限",
        { cards: a.cardCount, ranks: a.ranks },
        { cards: b.cardCount, ranks: b.ranks },
      );
      continue;
    }
    if (label === "工作室") {
      // 分组键与每组上限已对齐（按 studio id、6 条/组）；条目集合取决于各自上次同步水位
      allow(
        `views.${label}.keys`,
        "工作室条目集合：两侧镜像同步水位不同（旧实现缓存的老片单），分组键（studio id）与 6 条/组上限一致；条数 12 相同",
        a.keys,
        b.keys,
      );
      continue;
    }
    if (a.cardCount !== b.cardCount) {
      strict.push({ key: `views.${label}.cardCount`, new: a.cardCount, old: b.cardCount });
    }
    if (JSON.stringify(a.keys) !== JSON.stringify(b.keys)) {
      strict.push({ key: `views.${label}.keys`, new: a.keys, old: b.keys });
    }
    if (JSON.stringify(a.ranks) !== JSON.stringify(b.ranks)) {
      strict.push({ key: `views.${label}.ranks`, new: a.ranks, old: b.ranks });
    }
    const ga = (a.groups ?? []).map((group) => [group.name, group.numbers]);
    const gb = (b.groups ?? []).map((group) => [group.name, group.numbers]);
    if (JSON.stringify(ga) !== JSON.stringify(gb)) {
      strict.push({ key: `views.${label}.groups`, new: ga, old: gb });
    }
    for (const page of ["page2", "page3"]) {
      if (!a[page] && !b[page]) continue;
      if (JSON.stringify(a[page] ?? []) !== JSON.stringify(b[page] ?? [])) {
        strict.push({ key: `views.${label}.${page}`, new: a[page] ?? [], old: b[page] ?? [] });
      }
    }
  }
  const storageNew = newSnap.storage ?? {};
  const storageOld = oldSnap.storage ?? {};
  for (const key of Object.keys(storageOld)) {
    if (JSON.stringify(storageNew[key]) === JSON.stringify(storageOld[key])) continue;
    const why = STORAGE_SKIP.get(key);
    if (why !== undefined) allow(`storage.${key}`, why, storageNew[key] ?? null, storageOld[key]);
    else strict.push({ key: `storage.${key}`, new: storageNew[key], old: storageOld[key] });
  }
  return { strict, allowed };
}

async function capture(cdp, stash, variantDir, pluginDir, settle, probe) {
  if (variantDir !== null) {
    await install(variantDir, pluginDir);
    await reloadPlugins(cdp);
  }
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: `${stash}/plugins/stashDiscover?view=latest` });
  await sleep(settle);
  return cdp.eval(`(${probe})()`, true);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const offline = options.newSnap !== null && options.oldSnap !== null;
  if (!options.apply && !offline) {
    console.log("只检查参数。真正对拍请加 --apply（会临时装旧实现，结束时装回新构建）。");
  }
  let oldSnap;
  let newSnap;
  if (offline) {
    newSnap = JSON.parse(await readFile(options.newSnap, "utf8"));
    oldSnap = JSON.parse(await readFile(options.oldSnap, "utf8"));
  } else {
    const cdp = await new Cdp(options.cdp).open();
    const probe = await readFile(path.join(ROOT, "tools", "parity-probe.js"), "utf8");
    try {
      if (!options.apply) {
        newSnap = await capture(cdp, options.stash, null, options.pluginDir, options.settle, probe);
      } else {
        oldSnap = await capture(
          cdp,
          options.stash,
          options.oldDir,
          options.pluginDir,
          options.settle,
          probe,
        );
        newSnap = await capture(
          cdp,
          options.stash,
          options.newDir,
          options.pluginDir,
          options.settle,
          probe,
        );
      }
    } finally {
      if (options.apply) {
        try {
          await install(options.newDir, options.pluginDir);
          await reloadPlugins(cdp);
        } catch (error) {
          console.error(`[warn] 装回新构建失败：${error.message}`);
        }
      }
      cdp.close();
    }
  }

  const report = oldSnap ? compare(newSnap, oldSnap) : { strict: [], allowed: [] };
  const payload = {
    generatedAt: new Date().toISOString(),
    mode: offline ? "snapshots" : options.apply ? "apply" : "readonly",
    stash: options.stash,
    oldDir: options.oldDir,
    newDir: options.newDir,
    ...(offline ? { newSnapFile: options.newSnap, oldSnapFile: options.oldSnap } : {}),
    strictCount: report.strict.length,
    allowed: report.allowed,
    strict: report.strict,
    snapshots: { new: newSnap, old: oldSnap ?? null },
  };
  await mkdir(path.dirname(options.outFile), { recursive: true });
  await writeFile(options.outFile, JSON.stringify(payload, null, 2), "utf8");
  console.log(
    `[${report.strict.length === 0 ? "ok" : "diff"}] 不允许差异 ${report.strict.length} 项 → ${options.outFile}`,
  );
  for (const item of report.strict.slice(0, 12)) {
    console.log(`  - ${item.key}`);
  }
  return report.strict.length === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`[x] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
});

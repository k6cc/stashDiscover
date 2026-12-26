// 补档自动化守护真链路验证（会写真实服务端状态，结束在 finally 还原原 control 并停掉测试期间拉起的守护）：
//   打开设置页 → 自动化开关保存开启自动搜索后自动拉起守护 → 停守护模拟重启后打开页面自动续起
//   → 全关保存清掉 daemon.want、不残留启动意图 → 弹窗没有「启动守护」按钮。
// 跑法：本地 Stash（9999）已部署并配置好补档、配置 api_key 可读；`node tools/verify/verify-auto-daemon.mjs`。
// 可选环境变量：CHROME、SSD_CDP_PORT（默认自动选一个空闲端口，避免撞本机其他服务）。首次读取的 auto 开关若开着会先临时全关再测，结束还原。
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = fs
  .readFileSync("E:/stashAPP/config.yml", "utf8")
  .match(/^api_key:\s*(.+)$/m)[1]
  .trim();
async function op(args) {
  const res = await fetch("http://localhost:9999/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", ApiKey: key },
    body: JSON.stringify({
      query: "mutation($id:ID!,$a:Map!){runPluginOperation(plugin_id:$id,args:$a)}",
      variables: { id: "stashDiscover", a: args },
    }),
  });
  const body = await res.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  return body.data.runPluginOperation;
}
async function ctrl() {
  return op({ mode: "backfill_control", lang: "zh" });
}
async function waitDaemon(wantAlive, ms = 15000) {
  const end = Date.now() + ms;
  let last = null;
  while (Date.now() < end) {
    last = await ctrl();
    const d = last.daemon || {};
    if (d.alive === wantAlive && (wantAlive || !d.stopping)) return last;
    await sleep(300);
  }
  throw new Error("daemon state timeout: " + JSON.stringify(last?.daemon));
}
const results = [];
const assert = (name, cond, extra = "") => {
  results.push([name, !!cond, extra]);
  if (!cond) throw new Error("FAIL " + name + " " + extra);
};

const envPort = Number(process.env.SSD_CDP_PORT || 0);
const port =
  envPort > 0
    ? envPort
    : await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
          const p = srv.address().port;
          srv.close(() => resolve(p));
        });
      });
const profile = path.join(os.tmpdir(), `ssd-chrome-auto-${process.pid}`);
fs.rmSync(profile, { recursive: true, force: true });
const proc = spawn(
  CHROME,
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
let tabs;
for (let i = 0; i < 80; i++) {
  try {
    tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    if (tabs?.length) break;
  } catch {}
  await sleep(200);
}
const ws = new WebSocket(tabs.find((x) => x.type === "page").webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) => {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pending.set(id, r));
};
const ev = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails)
    return { EXC: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};
async function gotoPage() {
  await send("Page.navigate", { url: "http://localhost:9999/plugins/stashDiscover?view=settings" });
  for (let i = 0; i < 200; i++) {
    if (await ev(`!!document.querySelector('.ssd-reset-layout')`)) break;
    await sleep(150);
  }
  await sleep(300);
}
async function openAutomationModal() {
  await ev(
    `(()=>{const rows=[...document.querySelectorAll('.ssd-set-row')]; const row=rows.find(r=>r.querySelector('.ssd-set-name')?.textContent.includes('自动化开关与筛选')); row?.querySelector('button')?.click(); return !!row;})()`,
  );
  for (let i = 0; i < 120; i++) {
    if (
      await ev(
        `!!document.querySelector('.ssd-sb-panel[data-sb-panel="automation"] .ssd-sb-toggle')`,
      )
    )
      break;
    await sleep(150);
  }
  await sleep(300);
}
let original = null;
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  original = await ctrl();
  if (original.control.autoSearch || original.control.autoPush || original.control.autoImport) {
    const o = original.control;
    await op({
      mode: "backfill_control",
      save: "1",
      enabled: o.enabled,
      autoSearch: false,
      autoPush: false,
      autoImport: false,
      maxTotalGB: o.maxTotalGB,
      maxPerDay: o.maxPerDay,
      searchGap: o.searchGap,
      searchPerHour: o.searchPerHour,
      lang: "zh",
    });
    await waitDaemon(false, 30000).catch(() => {});
  }
  const baseline = await ctrl();
  assert(
    "baseline auto switches normalized off",
    !baseline.control.autoSearch && !baseline.control.autoPush && !baseline.control.autoImport,
  );
  await gotoPage();
  await sleep(3600);
  let afterLoad = await ctrl();
  assert(
    "page load with auto off does not start daemon",
    afterLoad.daemon.alive === false,
    JSON.stringify(afterLoad.daemon),
  );
  await openAutomationModal();
  const ui0 = await ev(
    `(()=>{const modal=document.querySelector('.ssd-sb-modal'); const txt=modal?.innerText||''; return {hasToggleBtn:!!document.querySelector('[data-sb-action="toggle-worker"]'), hasStartWord:/启动守护|停止守护/.test(txt), tag:document.querySelector('.ssd-sb-panel--auto .ssd-sb-panel-tag')?.textContent||''};})()`,
  );
  assert("no manual daemon button", !ui0.hasToggleBtn && !ui0.hasStartWord, JSON.stringify(ui0));
  assert("idle status pill shown", /自动补档未运行/.test(ui0.tag), ui0.tag);
  await ev(
    `(()=>{const cb=document.querySelector('label.ssd-sb-toggle[data-sb-key="autoSearch"] input'); cb.click(); return cb.checked;})()`,
  );
  await sleep(100);
  await ev(`document.querySelector('[data-sb-action="save-control"]').click()`);
  const started = await waitDaemon(true);
  assert(
    "save autoSearch on starts daemon",
    started.daemon.alive === true && started.control.autoSearch === true,
    JSON.stringify(started.daemon),
  );
  await sleep(500);
  const ui1 = await ev(
    `(()=>{const modal=document.querySelector('.ssd-sb-modal'); const txt=modal?.innerText||''; return {tag:document.querySelector('.ssd-sb-panel--auto .ssd-sb-panel-tag')?.textContent||'', toast:[...document.querySelectorAll('.ssd-toast')].map(e=>e.textContent).join('|'), hasToggleBtn:!!document.querySelector('[data-sb-action="toggle-worker"]'), hasStartWord:/启动守护|停止守护/.test(txt)};})()`,
  );
  assert("status pill shows daemon running", /自动补档中/.test(ui1.tag), JSON.stringify(ui1));
  assert(
    "still no manual daemon button after save",
    !ui1.hasToggleBtn && !ui1.hasStartWord,
    JSON.stringify(ui1),
  );

  // 模拟 Stash 重启：先把守护停掉并等到它退出，再重新打开页面，entry 3 秒后应自动拉起
  await op({ mode: "backfill_worker", action: "stop", lang: "zh" });
  await waitDaemon(false, 30000);
  assert(
    "want cleared after stop",
    (() => {
      try {
        return (
          fs
            .readFileSync("E:/stashAPP/plugin-data/stashDiscover/backfill/daemon.want", "utf8")
            .trim() !== "1"
        );
      } catch {
        return true;
      }
    })(),
  );
  await gotoPage();
  const revived = await waitDaemon(true, 15000);
  assert(
    "page load after restart revives daemon from auto switch",
    revived.daemon.alive === true,
    JSON.stringify(revived.daemon),
  );

  // 关闭开关保存：不再续期 want，在跑的守护不残留启动意图
  await openAutomationModal();
  await ev(
    `(()=>{const cb=document.querySelector('label.ssd-sb-toggle[data-sb-key="autoSearch"] input'); cb.click(); return cb.checked;})()`,
  );
  await sleep(100);
  await ev(`document.querySelector('[data-sb-action="save-control"]').click()`);
  await sleep(1500);
  const off = await ctrl();
  assert(
    "saving all auto off clears want and keeps switch off",
    off.control.autoSearch === false && off.control.enabled === true,
    JSON.stringify(off.control),
  );
  const wantAfterOff = (() => {
    try {
      return fs
        .readFileSync("E:/stashAPP/plugin-data/stashDiscover/backfill/daemon.want", "utf8")
        .trim();
    } catch {
      return "missing";
    }
  })();
  assert("want cleared when all auto off", wantAfterOff !== "1", wantAfterOff);
  const ui2 = await ev(
    `(()=>{const footer=document.querySelector('.ssd-sb-panel--auto .ssd-sb-actions--foot'); return {btns:[...footer.querySelectorAll('button')].map(b=>b.textContent.trim())};})()`,
  );
  assert(
    "automation footer only has Save button",
    ui2.btns.length === 1 && ui2.btns[0] === "保存",
    JSON.stringify(ui2),
  );
  console.log(results.map(([n, , e]) => `PASS ${n}${e ? " " + e : ""}`).join("\n"));
} finally {
  try {
    // 还原到测试前状态：全关 + 原始限额/总开关，并停掉测试期间启动的守护
    const o = original?.control || {
      enabled: true,
      maxTotalGB: 0,
      maxPerDay: 0,
      searchGap: 15,
      searchPerHour: 60,
    };
    await op({
      mode: "backfill_control",
      save: "1",
      enabled: o.enabled,
      autoSearch: o.autoSearch,
      autoPush: o.autoPush,
      autoImport: o.autoImport,
      maxTotalGB: o.maxTotalGB,
      maxPerDay: o.maxPerDay,
      searchGap: o.searchGap,
      searchPerHour: o.searchPerHour,
      lang: "zh",
    });
    let cur = await ctrl();
    if (cur.daemon?.alive) {
      await op({ mode: "backfill_worker", action: "stop", lang: "zh" });
      await waitDaemon(false, 30000).catch(() => {});
    }
    const fin = await ctrl();
    console.log("FINAL", JSON.stringify({ control: fin.control, daemon: fin.daemon }));
  } catch (e) {
    console.error("cleanup failed", e);
  }
  ws.close();
  proc.kill();
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(results.length && results.every((r) => r[1]) ? 0 : 1);
}

// 补档 UI 截图（页面层 mock，不写服务端）：订阅 / 下载 / 记录三个子 tab 各一张。
// 跑法：`node tools/verify/shot-backfill-ui.mjs [输出目录]`（默认系统 temp 下 ssd-backfill-shots）；先部署当前 build 到 localhost:9999。
// 可选环境变量：CHROME、SSD_CDP_PORT（默认 9407）；临时 profile 建在系统 temp 并在结束时清理。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = Number(process.env.SSD_CDP_PORT || 9407);
const profile = path.join(os.tmpdir(), `ssd-chrome-bf-shot-${process.pid}`);
const outDir = process.argv[2] || path.join(os.tmpdir(), "ssd-backfill-shots");
fs.mkdirSync(outDir, { recursive: true });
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
const ev = async (expression) =>
  (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result
    ?.value;
const wait = async (fn, t = 20000) => {
  const end = Date.now() + t;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(150);
  }
  return false;
};
const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(outDir, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  console.log(file);
};
const mock = `(() => { const shot="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='90'%3E%3Crect width='160' height='90' fill='%23334455'/%3E%3C/svg%3E"; const scenes=[{id:"s1",status:"matched",code:"ABC-001",title:"Scene One",studio:"Studio A",date:"2026-12-01",shot,performers:["Actor A","Actor B"],tags:["Tag A","Tag B"],details:"Details for Scene One.",rating:88,candidates:[{title:"ABC-001.1080p",verdict:"pass",score:90,seeders:12,size:1000000000,resolution:"1080p",indexer:"Indexer A",prefetched:true},{title:"ABC-001.bad",verdict:"fail",score:10,seeders:1,size:100,failed:["size"]}]},{id:"s2",status:"low_confidence",code:"ABC-002",title:"Scene Two",studio:"Studio B",date:"2026-12-02",candidates:[{title:"ABC-002 maybe",verdict:"pending",score:40}]}]; const control={enabled:true,autoSearch:true,autoPush:false,autoImport:true}; const counts={push:2,judge:1,seek:1,downloading:1,awaitLink:1}; const rows=[{sceneId:"s1",code:"ABC-001",name:"ABC-001.1080p",state:"downloading",progress:0.42,size:1000000000,dlspeed:5242880,ready:false,status:"pushed",release:"ABC-001.1080p"},{sceneId:"s2",code:"ABC-002",name:"ABC-002.1080p",state:"pausedDL",progress:0.3,size:900000000,ready:false,status:"pushed",release:"ABC-002.1080p"}]; const hist={ok:true,total:1,items:[{kind:"linked",at:Date.now()-1000,sceneId:"s1",code:"ABC-001",title:"Scene One",studio:"Studio A"}]}; const real=window.fetch.bind(window); window.__bfOps=[]; window.fetch=async(url,init)=>{let p={};try{p=JSON.parse(String(init?.body||""));}catch{} const a=p?.variables?.a; const mode=a?.mode||""; if(mode.startsWith("backfill_")){window.__bfOps.push(a);const reply=o=>new Response(JSON.stringify({data:{runPluginOperation:o}}),{status:200,headers:{"Content-Type":"application/json"}}); if(mode==="backfill_status")return reply({ok:true,counts,control,pipeline:"self"}); if(mode==="backfill_capsule")return reply({ok:true,status:{ok:true,counts,capsule:{sub:2,dl:1,warn:false},control,pipeline:"self"},history:hist,progress:{ok:true,torrents:rows,conn:{ok:false,error:"qBittorrent URL is empty"},control,pipeline:"self",downloader:"qBittorrent"}}); if(mode==="backfill_list")return reply({ok:true,scenes,subs:{},control}); if(mode==="backfill_progress")return reply({ok:true,torrents:rows,conn:{ok:false,error:"qBittorrent URL is empty"},control,pipeline:"self",downloader:"qBittorrent"}); if(mode==="backfill_history")return reply(hist); return reply({ok:true});} return real(url,init);}; })();`;
await send("Page.enable");
await send("Runtime.enable");
await send("Page.addScriptToEvaluateOnNewDocument", { source: mock });
await send("Emulation.setDeviceMetricsOverride", {
  width: 1280,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});
await send("Page.navigate", { url: "http://localhost:9999/plugins/stashDiscover?view=follow" });
await wait(() => ev(`document.querySelectorAll('.ssd-dp-cap-n').length===3`));
await ev(`document.querySelectorAll('.ssd-dp-cap-grp')[0].click()`);
await wait(() => ev(`!!document.querySelector('.sb-auto-flags .sb-auto-flag')`));
await sleep(500);
await shot("backfill-subs");
await ev(
  `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('下载'))?.click()`,
);
await wait(() => ev(`!!document.querySelector('.sb-tile[data-bf-key="bf:dl:s1"]')`));
await sleep(400);
await shot("backfill-downloads");
await ev(
  `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('记录'))?.click()`,
);
await wait(() => ev(`!!document.querySelector('.ssd-bf .sb-tile')`));
await sleep(400);
await shot("backfill-history");
ws.close();
proc.kill();
await sleep(300);
fs.rmSync(profile, { recursive: true, force: true });
process.exit(0);

// 补档 UI 回归（3.0 内嵌 SceneBackfill，页面层 mock，不写服务端）：
//   关注页补档胶囊 → 补档 tab 子 tab → 订阅页自动化药丸/工具行同行 → 导入卡片 → 下载按钮
//   → 多选简化 → 订阅/下载/记录三类 SB 弹窗 → 宽屏工具行独立底框 / 窄屏合并 → 胶囊窄屏隐藏。
// 跑法：先部署当前 build 到 http://localhost:9999，再 `node tools/verify/verify-backfill-ui.mjs`。
// 可选环境变量：CHROME（Chrome 路径）、SSD_CDP_PORT（默认 9406）。临时 profile 建在系统 temp 并在 finally 清理。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const assert = (name, cond, extra = "") => {
  results.push([name, !!cond, extra]);
  if (!cond) throw new Error("FAIL " + name + " " + extra);
};

const port = Number(process.env.SSD_CDP_PORT || 9406);
const profile = path.join(os.tmpdir(), `ssd-chrome-bf-${process.pid}`);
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
const errors = [];
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
  } else if (m.method === "Runtime.exceptionThrown") {
    errors.push(
      m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text,
    );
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
const waitFor = async (fn, timeout = 20000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(120);
  }
  return null;
};
const hover = async (selector) => {
  const rect = await ev(
    `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`,
  );
  if (!rect) throw new Error("hover target missing: " + selector);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y });
  await sleep(320);
};

const mockScript = `(() => {
  const now = Date.now();
  const realFetch = window.fetch.bind(window);
  window.__bfOps = [];
  window.__bfScans = 0;
  window.__bfPrefetch = null;
  window.__bfPrefetchPolls = 0;
  window.__boxSceneQueries = 0;
  const shot = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='90'%3E%3Crect width='160' height='90' fill='%23334455'/%3E%3C/svg%3E";
  const scenes = [
    { id: "s1", status: "matched", code: "ABC-001", title: "Scene One", studio: "Studio A", date: "2026-12-01", performers: ["Actor A", "Actor B"], tags: ["Tag A", "Tag B"], details: "Details for Scene One.", rating: 88, shot, candidates: [{ title: "ABC-001.1080p", verdict: "pass", score: 90, seeders: 12, size: 1000000000, resolution: "1080p", indexer: "Indexer A", prefetched: true, freeleech: true }, { title: "ABC-001.bad", verdict: "fail", score: 10, seeders: 1, size: 100, failed: ["size"] }] },
    { id: "s2", status: "matched", code: "ABC-002", title: "Scene Two", studio: "Studio B", date: "2026-12-02", candidates: [{ title: "ABC-002.1080p", verdict: "pass", score: 88, seeders: 8, size: 900000000 }] },
    { id: "s3", status: "low_confidence", code: "ABC-003", title: "Scene Three", studio: "Studio C", date: "2026-12-03", error: "搜索失败：Indexer URL is empty", candidates: [{ title: "ABC-003 maybe", verdict: "pending", score: 40, seeders: 2 }] },
    { id: "s4", status: "captured", code: "ABC-004", title: "Scene Four", studio: "Studio D", date: "2026-12-04", query: "Scene Four", queryKind: "title", attempts: 0 },
    { id: "s5", status: "captured", code: "ABC-005", title: "Scene Five", studio: "Studio E", date: "2026-12-05", query: "Scene Five", queryKind: "title", attempts: 2 },
  ];
  const control = { enabled: true, autoSearch: true, autoPush: false, autoImport: true, maxTotalGB: 0, maxPerDay: 0, searchGap: 15, searchPerHour: 60 };
  const counts = { push: 2, judge: 1, seek: 2, downloading: 1, awaitLink: 1, subs: 5 };
  const progress = [
    { sceneId: "s1", code: "ABC-001", name: "ABC-001.1080p", state: "downloading", progress: 0.42, dlspeed: 5242880, size: 1000000000, ready: false, status: "pushed", release: "ABC-001.1080p" },
    { sceneId: "s2", code: "ABC-002", name: "ABC-002.1080p", state: "pausedDL", progress: 0.3, size: 900000000, ready: false, status: "pushed", release: "ABC-002.1080p" },
    { sceneId: "s3", code: "ABC-003", name: "ABC-003.1080p", state: "uploading", progress: 1, size: 800000000, ready: true, status: "downloaded", release: "ABC-003.1080p" },
    { sceneId: "s4", code: "ABC-004", name: "ABC-004.1080p", state: "missing", progress: 0.1, size: 700000000, ready: false, status: "pushed", release: "ABC-004.1080p" },
    { sceneId: "s5", code: "ABC-005", name: "ABC-005.bad", ready: true, progress: 1, size: 600000000, status: "pushed", release: "ABC-005.bad", importError: "入库失败：Stash 未返回场景 ID" },
  ];
  const progressRows = () => {
    const mode = window.__bfCapsuleMode || "all";
    if (mode === "empty") return [];
    if (mode === "paused") return progress.filter((r) => r.sceneId === "s2");
    if (mode === "awaitlink") return progress.filter((r) => r.sceneId === "s3");
    if (mode === "stalled") {
      return progress
        .filter((r) => r.sceneId === "s1")
        .map((r) => ({ ...r, state: "stalledDL", dlspeed: 0 }));
    }
    return progress;
  };
  const progressResult = () => ({ ok: true, torrents: progressRows(), conn: window.__bfConnOk ? { ok: true, error: "", qbVersion: "v5" } : { ok: false, error: "qBittorrent URL is empty" }, control, pipeline: "self", downloader: "qBittorrent" });
  const history = { ok: true, total: 3, items: [
    { kind: "linked", at: now - 1000, sceneId: "s3", code: "ABC-003", title: "Scene Three", studio: "Studio C" },
    { kind: "linked", at: now - 5000, sceneId: "", code: "ABC-004", title: "Scene Four", studio: "Studio D" },
    { kind: "deleted", at: now - 3000, sceneId: "old9", code: "OLD-009", title: "Old Nine", studio: "Studio O", deletedFrom: "任务丢失" },
  ] };
  const importRows = [
    { id: "is3", code: "IMP-003", title: "Import Three", date: "2026-12-12", studio: "Studio K", performers: [], shot: "", subscribed: true },
    { id: "is1", code: "IMP-001", title: "Import One", date: "2026-12-10", studio: "Studio I", performers: ["Actor A", "Actor B"], shot, subscribed: false },
    { id: "is2", code: "IMP-002", title: "Import Two", date: "2026-12-11", studio: "Studio J", performers: ["Actor C"], shot, subscribed: false },
  ];
  window.fetch = async (url, init) => {
    let payload = {};
    try { payload = JSON.parse(String(init?.body || "")); } catch {}
    try { if (String(init?.body || "").includes("queryScenes")) window.__boxSceneQueries += 1; } catch {}
    const a = payload?.variables?.a;
    const mode = a && typeof a.mode === "string" ? a.mode : "";
    // 仅关注页“双勾全部已读”断言使用：清空服务端已读快照，让本机临时 profile 出现未读（不写回服务端）
    if (
      location.search.includes("ssdUnread=1") &&
      (mode === "bootstrap_get" || (mode === "meta_get" && a?.name === "read"))
    ) {
      const res = await realFetch(url, init);
      try {
        const j = await res.json();
        const op = j?.data?.runPluginOperation;
        if (mode === "bootstrap_get" && op?.meta?.read?.data) op.meta.read.data = { marks: {} };
        if (mode === "meta_get" && op) op.data = { marks: {} };
        return new Response(JSON.stringify(j), {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        });
      } catch {
        return res;
      }
    }
    if (mode === "search") {
      window.__bfOps.push({ mode, a });
      await new Promise((r) => setTimeout(r, 160));
      return new Response(JSON.stringify({ data: { runPluginOperation: { ok: true, count: 0, results: [], truncated: false } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (mode.startsWith("backfill_")) {
      const reply = (obj) => new Response(JSON.stringify({ data: { runPluginOperation: obj } }), { status: 200, headers: { "Content-Type": "application/json" } });
      const statusObj = { ok: true, counts, capsule: { sub: 2, dl: 1, warn: false }, control, pipeline: "self" };
      if (mode === "backfill_capsule") return reply({ ok: true, status: statusObj, history, progress: progressResult() });
      if (mode === "backfill_status") return reply(statusObj);
      if (mode === "backfill_list") return reply({ ok: true, scenes, subs: {}, control });
      if (mode === "backfill_progress") return reply(progressResult());
      if (mode === "backfill_history") return reply(history);
      if (mode === "backfill_resubscribe") {
        window.__bfOps.push({ mode, a });
        return reply({ ok: true, added: [a?.item?.sceneId || a?.item?.remoteId || ""], skipped: [] });
      }
      if (mode === "backfill_history_delete") {
        window.__bfOps.push({ mode, a });
        const it = a?.item || {};
        const idx = history.items.findIndex((x) => x.kind === it.kind && x.at === it.at && (x.sceneId || "") === (it.sceneId || "") && (x.code || "") === (it.code || ""));
        if (idx >= 0) history.items.splice(idx, 1);
        history.total = history.items.length;
        return reply({ ok: true, removed: idx >= 0 ? 1 : 0 });
      }
      if (mode === "backfill_control") return reply({ control, daemon: { alive: false, ago: -1, lastAction: "" }, gate: { used: 0, limit: 0, open: true }, search: { hour: 0 } });
      if (mode === "backfill_worker") return reply({ ok: true, daemon: { alive: false, ago: -1, lastAction: "" }, note: "" });
      if (mode === "backfill_settings") return reply({ ok: true, settings: { whisper: "", whisparrProfile: "", pushTags: "", pushCategory: "SceneBackfill", pushTagsOn: false }, fields: [] });
      if (mode === "backfill_rules") return reply({ ok: true, rules: {}, errors: [], defaults: {} });
      if (mode === "backfill_qb_tags") return reply({ ok: true, tags: [] });
      if (mode === "backfill_import_scan") {
        window.__bfScans += 1;
        return reply({ ok: true, total: importRows.length, page: 1, scenes: importRows });
      }
      if (mode === "backfill_prefetch_status") {
        const pf = window.__bfPrefetch;
        if (!pf) return reply({ ok: true, jobs: {}, pending: false });
        window.__bfPrefetchPolls += 1;
        if (window.__bfPrefetchPolls === 1) {
          return reply({ ok: true, jobs: { [pf.sid]: { ...pf, done: 1, status: "running" } }, pending: true });
        }
        window.__bfPrefetch = null;
        return reply({ ok: true, jobs: { [pf.sid]: { ...pf, done: pf.total, status: "done" } }, pending: false });
      }
      if (mode === "backfill_search") {
        window.__bfOps.push({ mode, a });
        await new Promise((r) => setTimeout(r, 160));
        window.__bfPrefetch = { sid: a.sceneId, total: 2, done: 0, status: "running" };
        window.__bfPrefetchPolls = 0;
        return reply({
          ok: true,
          sceneId: a.sceneId,
          query: "",
          candidates: [],
          status: a.sceneId === "s1" ? "matched" : "captured",
          bestScore: 0,
          screen: {},
          prefetch: { ...window.__bfPrefetch },
          prefetchError: "",
        });
      }
      if (mode === "backfill_push" || mode === "backfill_confirm" || mode === "backfill_ignore" || mode === "backfill_delete" || mode === "backfill_torrent" || mode === "backfill_import") {
        window.__bfOps.push({ mode, a });
        return reply({ ok: true, count: Array.isArray(a.ids) ? a.ids.length : 1, action: a.action || "", status: "ok", added: a.ids || [] });
      }
      return reply({ ok: true });
    }
    if (String(url).includes("/graphql")) {
      // 回归断言按中文文案写；Stash 界面语言切到 en-US 时在测试页内归一成 zh-CN，保持验证确定性
      const res = await realFetch(url, init);
      const text = await res.text();
      return new Response(text.replace(/"language":"en-US"/g, '"language":"zh-CN"'), {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }
    return realFetch(url, init);
  };
})();`;

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: mockScript });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  // 1) 关注页：胶囊三组纯图标 + 数量 + 悬停文字，点击分别进入对应子 tab
  await send("Page.navigate", { url: "http://localhost:9999/plugins/stashDiscover?view=follow" });
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-dp-tabbar .ssd-dp-tab[data-view="backfill"]')`),
    25000,
  );
  await waitFor(
    () => ev(`document.querySelector('.ssd-dp-capgroup .ssd-dp-cap-n')?.textContent === '2'`),
    15000,
  );
  const cap = await ev(
    `(()=>{const g=document.querySelector('.ssd-dp-capgroup');const grps=[...g.querySelectorAll('.ssd-dp-cap-grp')];const sp=document.createElement('span');document.body.appendChild(sp);sp.style.color='var(--ssd-acc)';const acc=getComputedStyle(sp).color;sp.style.color='var(--ssd-danger)';const danger=getComputedStyle(sp).color;sp.style.color='var(--ssd-success)';const success=getComputedStyle(sp).color;sp.remove();const ico=(b)=>{const i=b.querySelector('.ssd-dp-cap-ico');return {color:getComputedStyle(i).color,dot:getComputedStyle(i,'::after').content,dotBg:getComputedStyle(i,'::after').backgroundColor};};const num=(b)=>{const n=b.querySelector('.ssd-dp-cap-n');return {t:n?.textContent||'',color:getComputedStyle(n).color};};return {hidden:g.hidden,cls:g.className,border:getComputedStyle(g).borderTopColor,acc,danger,success,legacyDot:!!g.querySelector('.ssd-dp-cap-dot'),groups:grps.map(b=>({tag:b.tagName,cls:b.className,txt:b.textContent.trim(),n:num(b),tip:b.dataset.tip||'',svg:b.querySelectorAll('svg').length,html:b.querySelector('svg')?.innerHTML||'',ico:ico(b)}))};})()`,
  );
  assert(
    "capsule shows 3 icon-only groups: dynamic pending icon/number tone, downloads active count + fail red dot/border, history count",
    !cap.hidden &&
      cap.groups.length === 3 &&
      cap.groups.every(
        (x) => x.tag === "BUTTON" && x.txt === x.n.t && x.svg === 1 && x.tip !== "",
      ) &&
      !cap.legacyDot &&
      cap.groups[0].n.t === "2" &&
      cap.groups[0].tip === "待推送" &&
      cap.groups[0].cls.includes("is-gr") &&
      cap.groups[0].ico.color === "rgb(31, 157, 99)" &&
      cap.groups[0].n.color === "rgb(31, 157, 99)" &&
      cap.groups[0].ico.dot === "none" &&
      cap.groups[0].html.includes("M3 8.6l3.2 3.1L13 4.9") &&
      cap.groups[1].n.t === "2" &&
      cap.groups[1].tip === "下载中" &&
      cap.groups[1].cls.includes("is-active") &&
      cap.groups[1].cls.includes("has-fail") &&
      cap.groups[1].ico.color === cap.acc &&
      cap.groups[1].n.color === cap.acc &&
      cap.groups[1].ico.dotBg === "rgb(229, 72, 77)" &&
      !cap.groups[1].cls.includes("has-awaitlink") &&
      cap.cls.includes("has-warn") &&
      cap.groups[2].n.t === "2" &&
      cap.groups[2].tip === "已关联" &&
      cap.groups[2].cls.includes("has-value") &&
      cap.groups[2].ico.color === cap.success &&
      cap.groups[2].n.color === cap.success &&
      new Set(cap.groups.map((x) => x.html)).size === 3,
    JSON.stringify({ ...cap, groups: cap.groups.map((x) => ({ ...x, html: "" })) }),
  );
  await hover(".ssd-dp-cap-grp:nth-of-type(1)");
  const capTip = await ev(
    `(()=>{const b=document.querySelector('.ssd-dp-cap-grp:nth-of-type(1)');const s=getComputedStyle(b,'::after');return {opacity:s.opacity,vis:s.visibility,content:s.content};})()`,
  );
  assert(
    "capsule icon tooltip shows on hover",
    capTip.opacity === "1" && capTip.vis === "visible" && capTip.content.includes("待推送"),
    JSON.stringify(capTip),
  );
  // 关注页排序：只保留日期倒序 / 未读场景两项，默认日期倒序，不写全局偏好，刷新回默认
  const followSortInit = await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(x=>x.title==='排序方式');if(!s)return {exists:false};let prefs={};try{prefs=JSON.parse(localStorage.getItem('SSD:dp:prefs')||'{}')}catch{}return {exists:true,disabled:s.disabled,value:s.value,values:[...s.options].map(o=>o.value),labels:[...s.options].map(o=>o.textContent.trim()),prefsSort:prefs.sort||''};})()`,
  );
  assert(
    "follow page sort is enabled with only date-desc/unread and defaults to date-desc",
    followSortInit.exists &&
      !followSortInit.disabled &&
      followSortInit.value === "date-desc" &&
      JSON.stringify(followSortInit.values) === JSON.stringify(["date-desc", "unread"]) &&
      JSON.stringify(followSortInit.labels) === JSON.stringify(["发布日期 ↓", "未读场景"]) &&
      followSortInit.prefsSort === "",
    JSON.stringify(followSortInit),
  );
  await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(x=>x.title==='排序方式');s.value='unread';s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await sleep(320);
  const followSortPicked = await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(x=>x.title==='排序方式');let prefs={};try{prefs=JSON.parse(localStorage.getItem('SSD:dp:prefs')||'{}')}catch{}return {value:s?.value||'',prefsSort:prefs.sort||''};})()`,
  );
  assert(
    "follow unread sort applies in-session without writing page prefs",
    followSortPicked.value === "unread" && followSortPicked.prefsSort === "",
    JSON.stringify(followSortPicked),
  );
  // 关注页：全部已读改为原版双勾；内容区块级流，分组间距恢复原版 12px
  // 临时带 ssdUnread=1 重载：先清本机已读镜像（标 seeded，避免回写服务端），mock 返回空快照让 unread>0
  await ev(
    `(()=>{localStorage.setItem('SSD:dp:read.v1','{"marks":{}}');localStorage.setItem('SSD:dp:read.seeded.v1','1');})()`,
  );
  await send("Page.navigate", {
    url: "http://localhost:9999/plugins/stashDiscover?view=follow&ssdUnread=1",
  });
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp').length >= 2 && !!document.querySelector('.ssd-dp-allread')`,
      ),
    20000,
  );
  await sleep(200);
  const followCheck = await ev(
    `(()=>{const wrap=document.querySelector('.ssd-view-follow');if(!wrap)return null;const all=wrap.querySelector('.ssd-dp-allread');const grps=[...wrap.querySelectorAll('.ssd-dp-fgrp')];const gap=grps.length>1?Math.round(grps[1].getBoundingClientRect().top-grps[0].getBoundingClientRect().bottom):null;const gcs=grps[0]?getComputedStyle(grps[0]):null;const wcs=wrap?getComputedStyle(wrap):null;const unf=grps[0]?.querySelector('.ssd-dp-fgrp-acts .ssd-dp-btn.danger svg');const dot=document.querySelector('.ssd-dp-tab-dot');const sp=document.createElement('span');document.body.appendChild(sp);sp.style.color='var(--ssd-re)';const re=getComputedStyle(sp).color;sp.remove();const avas=grps.map(g=>{const a=g.querySelector('.ssd-dp-fgrp-ava');const img=a?.querySelector('img');return {src:img?.getAttribute('src')||'',letter:img?'':(a?.textContent||'').trim()};});return {display:wcs.display,allPaths:all?[...all.querySelectorAll('svg path')].map(p=>p.getAttribute('d')||''):[],allTitle:all?.title||'',groupCount:grps.length,gap,groupMargin:gcs?.marginBottom||'',unfollowPaths:unf?[...unf.querySelectorAll('path')].map(p=>p.getAttribute('d')||''):[],avatars:avas,avatarLocal:avas.filter(a=>a.src.includes('/performer/')).length,dotBg:dot?getComputedStyle(dot).backgroundColor:'',dotDisplay:dot?getComputedStyle(dot).display:'',re};})()`,
  );
  assert(
    "follow view uses original double-check all-read icon and block flow with 12px performer group spacing",
    followCheck &&
      followCheck.display === "block" &&
      followCheck.allPaths.length === 2 &&
      followCheck.allPaths.includes("M18 6 7 17l-5-5") &&
      followCheck.allPaths.includes("m22 10-7.5 7.5L13 16") &&
      followCheck.allTitle.includes("全部标记为已读") &&
      followCheck.unfollowPaths.some((d) => d.includes("M78 62L434 450")) &&
      followCheck.groupMargin === "12px" &&
      (followCheck.groupCount < 2 || followCheck.gap === 12) &&
      followCheck.avatars.length === followCheck.groupCount &&
      followCheck.avatars.every((a) => a.src !== "" || a.letter !== "") &&
      followCheck.avatarLocal >= 1 &&
      (followCheck.dotDisplay === "none" || followCheck.dotBg === followCheck.re),
    JSON.stringify(followCheck),
  );
  const followSortReload = await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(x=>x.title==='排序方式');return s?{value:s.value,values:[...s.options].map(o=>o.value),labels:[...s.options].map(o=>o.textContent.trim()),disabled:s.disabled}:null;})()`,
  );
  assert(
    "follow sort resets to date-desc after page reload",
    followSortReload &&
      !followSortReload.disabled &&
      followSortReload.value === "date-desc" &&
      JSON.stringify(followSortReload.values) === JSON.stringify(["date-desc", "unread"]),
    JSON.stringify(followSortReload),
  );
  // 回到正常已读快照（不写服务端），后续断言用正常状态
  await send("Page.navigate", { url: "http://localhost:9999/plugins/stashDiscover?view=follow" });
  await waitFor(
    () =>
      ev(
        `!!document.querySelector('.ssd-dp-selbtn') && document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp').length >= 1`,
      ),
    20000,
  );
  await sleep(200);

  // 关注演员：详情 / 查看全部都走镜像窗口内场景的本地演员钻取，不向源站查 performerScenes
  const openFollowGroup = async (index) => {
    const opened = await ev(
      `document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp')[${index}]?.classList.contains('is-open') === true`,
    );
    if (!opened) {
      await ev(
        `document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp')[${index}]?.querySelector('.ssd-dp-fgrp-head')?.click()`,
      );
      await sleep(220);
    }
    await waitFor(
      () =>
        ev(
          `document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp')[${index}]?.classList.contains('is-open') === true`,
        ),
      5000,
    );
  };
  const followGroupCount = await ev(
    `document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp').length`,
  );
  const followGroupInfos = [];
  for (let i = 0; i < followGroupCount; i++) {
    await openFollowGroup(i);
    const info = await ev(
      `(()=>{const g=document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp')[${i}];if(!g)return null;const m=g.querySelector('.ssd-dp-fgrp-more');const link=m?.querySelector('.ssd-dp-fgrp-more-link');return {index:${i},name:g.querySelector('.ssd-dp-mini-name')?.textContent.trim()||'',cards:g.querySelectorAll('.ssd-scene-card').length,rows:g.querySelectorAll('.ssd-dp-row').length,more:!!m,moreText:m?.textContent.trim()||'',moreTitle:m?.title||'',moreDisplay:m?getComputedStyle(m).display:'',moreCursor:m?getComputedStyle(m).cursor:'',moreLink:link?getComputedStyle(link).color:''};})()`,
    );
    if (info) followGroupInfos.push(info);
  }
  const followDetailIdx = followGroupInfos.findIndex((x) => x.cards + x.rows > 0);
  const followMoreIdx = followGroupInfos.findIndex((x) => x.more);
  const followDetailTarget = followGroupInfos[followDetailIdx] || null;
  await openFollowGroup(followDetailIdx >= 0 ? followDetailIdx : 0);
  await ev(`window.__boxSceneQueries=0`);
  await ev(
    `(()=>{const g=document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp')[${followDetailIdx >= 0 ? followDetailIdx : 0}];const b=[...g.querySelectorAll('.ssd-dp-fgrp-acts button')].find(x=>x.textContent.trim()==='详情');b?.click();})()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-performer-drill')`), 10000);
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-dp-performer-drill .ssd-scene-card').length > 0 || document.querySelectorAll('.ssd-dp-performer-drill .ssd-dp-row').length > 0 || !!document.querySelector('.ssd-dp-performer-drill .ssd-dp-statebox')`,
      ),
    10000,
  );
  await sleep(220);
  const followDetail = await ev(
    `(()=>{const d=document.querySelector('.ssd-dp-performer-drill');return {drill:!!d,name:d?.querySelector('.ssd-dp-pfname')?.textContent.trim()||'',cards:d?.querySelectorAll('.ssd-scene-card').length||0,rows:d?.querySelectorAll('.ssd-dp-row').length||0,boxQueries:window.__boxSceneQueries||0};})()`,
  );
  assert(
    "follow actor Details opens normal local performer drill from cached window scenes without querying source",
    followDetailIdx >= 0 &&
      followDetail.drill &&
      followDetail.name.includes(followDetailTarget?.name || "") &&
      followDetail.boxQueries === 0 &&
      followDetail.cards + followDetail.rows > 0,
    JSON.stringify({ followDetailIdx, followDetailTarget, followDetail }),
  );
  await ev(`document.querySelector('.ssd-dp-performer-drill .ssd-dp-extbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp').length >= 1`),
    8000,
  );
  await sleep(200);

  const followMoreTarget = followGroupInfos[followMoreIdx] || null;
  let followMoreDrill = null;
  if (followMoreIdx >= 0) {
    await openFollowGroup(followMoreIdx);
    await ev(`window.__boxSceneQueries=0`);
    await ev(
      `document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp')[${followMoreIdx}]?.querySelector('.ssd-dp-fgrp-more')?.click()`,
    );
    await waitFor(() => ev(`!!document.querySelector('.ssd-dp-performer-drill')`), 10000);
    await waitFor(
      () =>
        ev(
          `document.querySelectorAll('.ssd-dp-performer-drill .ssd-scene-card').length > 0 || document.querySelectorAll('.ssd-dp-performer-drill .ssd-dp-row').length > 0 || !!document.querySelector('.ssd-dp-performer-drill .ssd-dp-statebox')`,
        ),
      10000,
    );
    await sleep(220);
    followMoreDrill = await ev(
      `(()=>{const d=document.querySelector('.ssd-dp-performer-drill');return {drill:!!d,name:d?.querySelector('.ssd-dp-pfname')?.textContent.trim()||'',boxQueries:window.__boxSceneQueries||0};})()`,
    );
    await ev(`document.querySelector('.ssd-dp-performer-drill .ssd-dp-extbtn')?.click()`);
    await waitFor(
      () => ev(`document.querySelectorAll('.ssd-view-follow .ssd-dp-fgrp').length >= 1`),
      8000,
    );
    await sleep(180);
  }
  assert(
    "follow group over per-page limit shows original tail line and View-all opens cached performer drill",
    followMoreIdx >= 0 &&
      followMoreTarget &&
      followMoreTarget.moreDisplay === "block" &&
      followMoreTarget.moreCursor === "pointer" &&
      followMoreTarget.moreText.includes("仅显示前 24 部") &&
      followMoreTarget.moreText.includes("查看全部 →") &&
      followMoreTarget.moreTitle.startsWith("查看全部 ") &&
      followMoreDrill &&
      followMoreDrill.drill &&
      followMoreDrill.name.includes(followMoreTarget.name) &&
      followMoreDrill.boxQueries === 0,
    JSON.stringify({ followMoreIdx, followMoreTarget, followMoreDrill }),
  );

  // 导航栏卫星图标规格与其它 .nav-menu-icon 一致（不再被内联 1em 锁小）
  const navIcon = await ev(
    `(()=>{const ours=document.querySelector('.ssd-nav-item > svg');if(!ours)return null;const o=ours.getBoundingClientRect();const others=[...document.querySelectorAll('.top-nav .svg-inline--fa.nav-menu-icon')].filter(s=>s!==ours&&s.getBoundingClientRect().width>0).map(s=>{const r=s.getBoundingClientRect();return {w:+r.width.toFixed(2),h:+r.height.toFixed(2)};});return {w:+o.width.toFixed(2),h:+o.height.toFixed(2),style:ours.getAttribute('style')||'',others};})()`,
  );
  assert(
    "navigation satellite icon matches sibling nav-menu-icon size without forced inline 1em width",
    navIcon &&
      navIcon.others.length > 0 &&
      navIcon.w > 0 &&
      Math.abs(navIcon.w - navIcon.others[0].w) <= 0.5 &&
      Math.abs(navIcon.h - navIcon.others[0].h) <= 0.5 &&
      !/width|height/.test(navIcon.style),
    JSON.stringify(navIcon),
  );

  // 工具栏图标：多选 = 笔 + 框；标签筛选 = 两枚价签（FA tags）；更多 = 两横 + 两圈
  const toolIcons = await ev(
    `(()=>({sel:document.querySelector('.ssd-dp-selbtn')?.innerHTML||'',tags:document.querySelector('.ssd-dp-tagbtn')?.innerHTML||'',more:document.querySelector('.ssd-dp-more')?.innerHTML||''}))()`,
  );
  assert(
    "toolbar icons: multi-select is pen+box, tag filter is double-tag FA tags, more is two lines + two circles",
    toolIcons.sel.includes(
      'd="M12.5 3H5.5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6.5"',
    ) &&
      toolIcons.sel.includes("M17.6 3.6l2.8 2.8L11.6 15l-3.7.9.9-3.7z") &&
      (toolIcons.tags.includes('viewBox="0 0 576 512"') ||
        toolIcons.tags.includes('data-fx-vb="0 0 576 512"')) &&
      toolIcons.tags.includes("M401.2 39.1") &&
      toolIcons.tags.includes("M32.1 229.5") &&
      toolIcons.more.includes('cx="15" cy="8" r="2"') &&
      toolIcons.more.includes('cx="9" cy="16" r="2"') &&
      (toolIcons.more.match(/<path /g) || []).length === 1,
    JSON.stringify(toolIcons),
  );

  // 标签筛选面板：点外部 / Esc 自动收起
  const tagOpen = await ev(
    `(()=>{const b=document.querySelector('.ssd-dp-tagbtn');if(!b||b.closest('[hidden]'))return null;b.click();const p=document.querySelector('.ssd-tagf-panel');const sp=document.createElement('span');document.body.appendChild(sp);sp.style.color='var(--ssd-tx3)';const tx3=getComputedStyle(sp).color;sp.remove();const mode=p?.querySelector('.ssd-tagf-mode');const hint=p?.querySelector('.ssd-tagf-hint');const clear=p?.querySelector('.ssd-tagf-clear');return {open:!p?.hidden,aria:b.getAttribute('aria-expanded'),modeBorder:mode?getComputedStyle(mode).borderBottomColor:'',hintColor:hint?getComputedStyle(hint).color:'',tx3,clearDisabled:!!clear?.disabled,activeRows:p?.querySelectorAll('.ssd-tagf-row.on').length||0};})()`,
  );
  assert(
    "tag filter panel: all-mode divider, gray hint, clear disabled until selection",
    tagOpen &&
      tagOpen.modeBorder !== "" &&
      tagOpen.modeBorder !== "rgba(0, 0, 0, 0)" &&
      tagOpen.hintColor === tagOpen.tx3 &&
      (tagOpen.activeRows > 0 || tagOpen.clearDisabled),
    JSON.stringify(tagOpen),
  );
  await ev(
    `document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:4,clientY:4}))`,
  );
  await sleep(100);
  const tagClosed = await ev(
    `(()=>{const b=document.querySelector('.ssd-dp-tagbtn');const p=document.querySelector('.ssd-tagf-panel');return {hidden:p?.hidden,aria:b?.getAttribute('aria-expanded')};})()`,
  );
  await ev(`document.querySelector('.ssd-dp-tagbtn')?.click()`);
  await sleep(80);
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await sleep(80);
  const tagEsc = await ev(`document.querySelector('.ssd-tagf-panel')?.hidden === true`);
  assert(
    "tag filter panel closes on outside pointerdown and Escape",
    tagOpen &&
      tagOpen.open &&
      tagOpen.aria === "true" &&
      tagClosed.hidden &&
      tagClosed.aria === "false" &&
      tagEsc,
    JSON.stringify({ tagOpen, tagClosed, tagEsc }),
  );

  // 暂停-only：下载中数字转黄色，但暂停不算「无进度」，不显示黄点/不告警
  await ev(
    `(()=>{window.__bfCapsuleMode='paused';window.dispatchEvent(new CustomEvent('ssd:backfill-changed'));})()`,
  );
  const capPaused = await waitFor(
    () =>
      ev(
        `(()=>{const g=document.querySelector('.ssd-dp-capgroup');const b=g.querySelectorAll('.ssd-dp-cap-grp')[1];if(!b.classList.contains('is-pause'))return null;const ico=b.querySelector('.ssd-dp-cap-ico');const n=b.querySelector('.ssd-dp-cap-n');return {cls:g.className,border:getComputedStyle(g).borderTopColor,bcls:b.className,n:n?.textContent||'',nColor:getComputedStyle(n).color,icoColor:getComputedStyle(ico).color,dotContent:getComputedStyle(ico,'::after').content,dotBg:getComputedStyle(ico,'::after').backgroundColor};})()`,
      ),
    8000,
  );
  assert(
    "paused-only capsule downloads: yellow count and icon, no no-progress/fail dot (awaiting-link blue allowed), no warning border",
    capPaused &&
      capPaused.n === "1" &&
      !capPaused.bcls.includes("has-noprogress") &&
      !capPaused.bcls.includes("has-fail") &&
      capPaused.nColor === "rgb(224, 165, 22)" &&
      capPaused.icoColor === "rgb(224, 165, 22)" &&
      (capPaused.bcls.includes("has-awaitlink")
        ? capPaused.dotContent !== "none" && capPaused.dotBg !== "rgb(224, 165, 22)"
        : capPaused.dotContent === "none") &&
      !capPaused.cls.includes("has-warn") &&
      capPaused.border !== cap.border,
    JSON.stringify({ capPaused, warnBorder: cap.border }),
  );
  // stalledDL：原版 SB 的「无进度」语义 → 黄点，数字保持主题色，不触发红点/告警边框
  await ev(
    `(()=>{window.__bfCapsuleMode='stalled';window.dispatchEvent(new CustomEvent('ssd:backfill-changed'));})()`,
  );
  const capStalled = await waitFor(
    () =>
      ev(
        `(()=>{const g=document.querySelector('.ssd-dp-capgroup');const b=g.querySelectorAll('.ssd-dp-cap-grp')[1];if(!b.classList.contains('has-noprogress'))return null;const ico=b.querySelector('.ssd-dp-cap-ico');const n=b.querySelector('.ssd-dp-cap-n');return {cls:g.className,border:getComputedStyle(g).borderTopColor,bcls:b.className,n:n?.textContent||'',nColor:getComputedStyle(n).color,icoColor:getComputedStyle(ico).color,dotContent:getComputedStyle(ico,'::after').content,dotBg:getComputedStyle(ico,'::after').backgroundColor};})()`,
      ),
    8000,
  );
  assert(
    "stalledDL capsule downloads: theme count and icon, yellow no-progress dot, no warning border",
    capStalled &&
      capStalled.n === "1" &&
      capStalled.bcls.includes("is-active") &&
      capStalled.bcls.includes("has-noprogress") &&
      !capStalled.bcls.includes("has-fail") &&
      !capStalled.bcls.includes("has-awaitlink") &&
      capStalled.nColor === cap.acc &&
      capStalled.icoColor === cap.acc &&
      capStalled.dotContent !== "none" &&
      capStalled.dotBg === "rgb(224, 165, 22)" &&
      !capStalled.cls.includes("has-warn") &&
      capStalled.border !== cap.border,
    JSON.stringify({ capStalled, acc: cap.acc, warnBorder: cap.border }),
  );
  // 有待关联、无失败/无进度：下载中显示蓝点，无告警红框
  await ev(
    `(()=>{window.__bfCapsuleMode='awaitlink';window.dispatchEvent(new CustomEvent('ssd:backfill-changed'));})()`,
  );
  const capAwait = await waitFor(
    () =>
      ev(
        `(()=>{const g=document.querySelector('.ssd-dp-capgroup');const b=g.querySelectorAll('.ssd-dp-cap-grp')[1];if(!b.classList.contains('has-awaitlink'))return null;const ico=b.querySelector('.ssd-dp-cap-ico');const sp=document.createElement('span');document.body.appendChild(sp);sp.style.color='var(--ssd-bl)';const bl=getComputedStyle(sp).color;sp.remove();return {cls:g.className,bcls:b.className,n:b.querySelector('.ssd-dp-cap-n')?.textContent||'',dotContent:getComputedStyle(ico,'::after').content,dotBg:getComputedStyle(ico,'::after').backgroundColor,bl};})()`,
      ),
    8000,
  );
  assert(
    "awaiting-link capsule downloads: blue dot without fail/no-progress or warning border",
    capAwait &&
      capAwait.n === "0" &&
      capAwait.bcls.includes("has-awaitlink") &&
      !capAwait.bcls.includes("has-fail") &&
      !capAwait.bcls.includes("has-noprogress") &&
      capAwait.dotContent !== "none" &&
      capAwait.dotBg === capAwait.bl &&
      !capAwait.cls.includes("has-warn"),
    JSON.stringify(capAwait),
  );
  // 无下载任务：第 2 组图标和数字都继承胶囊文字色
  await ev(
    `(()=>{window.__bfCapsuleMode='empty';window.dispatchEvent(new CustomEvent('ssd:backfill-changed'));})()`,
  );
  const capEmpty = await waitFor(
    () =>
      ev(
        `(()=>{const g=document.querySelector('.ssd-dp-capgroup');const b=g.querySelectorAll('.ssd-dp-cap-grp')[1];const n=b?.querySelector('.ssd-dp-cap-n');if(!b||b.classList.contains('is-active')||b.classList.contains('is-pause')||n?.textContent!=='0')return null;const ico=b.querySelector('.ssd-dp-cap-ico');return {btnColor:getComputedStyle(b).color,nColor:getComputedStyle(n).color,icoColor:getComputedStyle(ico).color,bcls:b.className};})()`,
      ),
    8000,
  );
  assert(
    "empty capsule downloads inherit capsule text color for icon and number",
    capEmpty &&
      capEmpty.icoColor === capEmpty.btnColor &&
      capEmpty.nColor === capEmpty.btnColor &&
      !capEmpty.bcls.includes("is-active") &&
      !capEmpty.bcls.includes("is-pause") &&
      !capEmpty.bcls.includes("has-fail") &&
      !capEmpty.bcls.includes("has-noprogress"),
    JSON.stringify({ capEmpty, capsuleColor: cap.groups[1].ico.color }),
  );
  await ev(
    `(()=>{window.__bfCapsuleMode='all';window.dispatchEvent(new CustomEvent('ssd:backfill-changed'));})()`,
  );
  await waitFor(
    () =>
      ev(
        `(()=>{const b=document.querySelectorAll('.ssd-dp-cap-grp')[1];return b?.classList.contains('has-fail')&&b.querySelector('.ssd-dp-cap-n')?.textContent==='2';})()`,
      ),
    8000,
  );

  // 从关注页点第二组（下载）直接进补档下载子 tab
  await ev(`document.querySelectorAll('.ssd-dp-cap-grp')[1].click()`);
  await waitFor(
    () =>
      ev(`document.querySelector('.ssd-dp-subtabs .ssd-dp-tab.on')?.textContent?.includes('下载')`),
    12000,
  );
  await waitFor(
    () => ev(`document.querySelector('.sb-listbar .sb-conn')?.textContent?.includes('连接失败')`),
    12000,
  );
  const capClickDl = await ev(
    `({view:location.search,on:document.querySelector('.ssd-dp-subtabs .ssd-dp-tab.on')?.textContent.trim()||''})`,
  );
  assert(
    "capsule downloads group opens backfill downloads subtab",
    capClickDl.on.includes("下载"),
    JSON.stringify(capClickDl),
  );

  // 点第三组（已关联）→ 记录，已关联清零
  await ev(`document.querySelectorAll('.ssd-dp-cap-grp')[2].click()`);
  await waitFor(
    () =>
      ev(`document.querySelector('.ssd-dp-subtabs .ssd-dp-tab.on')?.textContent?.includes('记录')`),
    8000,
  );
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-dp-cap-group .ssd-dp-cap-n')[2]?.textContent === '0' || document.querySelectorAll('.ssd-dp-cap-n')[2]?.textContent === '0'`,
      ),
    8000,
  );
  const capClickRec = await ev(
    `({on:document.querySelector('.ssd-dp-subtabs .ssd-dp-tab.on')?.textContent.trim()||'',rec:document.querySelectorAll('.ssd-dp-cap-n')[2]?.textContent||'',recBadge:!!document.querySelector('.ssd-dp-subtabs .ssd-dp-tab.on .ssd-dp-subtab-n'),recHasValue:document.querySelectorAll('.ssd-dp-cap-grp')[2]?.classList.contains('has-value')||false})`,
  );
  assert(
    "capsule linked group opens history and clears linked increment (capsule + subtab)",
    capClickRec.on.includes("记录") &&
      capClickRec.rec === "0" &&
      !capClickRec.recBadge &&
      !capClickRec.recHasValue,
    JSON.stringify(capClickRec),
  );

  // 点第一组（待推送/待判断/待搜索）→ 订阅
  await ev(`document.querySelectorAll('.ssd-dp-cap-grp')[0].click()`);
  await waitFor(
    () =>
      ev(`document.querySelector('.ssd-dp-subtabs .ssd-dp-tab.on')?.textContent?.includes('订阅')`),
    8000,
  );
  await waitFor(() => ev(`!!document.querySelector('.sb-auto-flags .sb-auto-flag')`), 8000);
  await sleep(300);
  const subBadges = await ev(
    `(()=>{const tabs=[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')];return tabs.map(b=>{const n=b.querySelector('.ssd-dp-subtab-n');const l=b.querySelector('.ssd-dp-subtab-label');const s=n?getComputedStyle(n):null;const svg=n?.querySelector('svg');return {t:b.textContent.trim(),warn:!!n?.classList.contains('is-warn'),num:n?.textContent||'',color:s?.color||'',bg:s?.backgroundColor||'',hasSvg:!!svg,svgHtml:svg?.innerHTML||'',svgColor:svg?getComputedStyle(svg).color:'',dot:!!l?.classList.contains('has-dot'),dotBg:l?getComputedStyle(l,'::after').backgroundColor:''};});})()`,
  );
  assert(
    "subtab badges: subscriptions = all results; downloads excludes awaiting, red alert-icon badge on failure, blue dot when awaiting; history increment cleared",
    subBadges.length === 3 &&
      subBadges[0].num === "5" &&
      subBadges[1].num === "" &&
      subBadges[1].warn &&
      subBadges[1].hasSvg &&
      subBadges[1].svgHtml.includes("M8 2.8 14 13H2z") &&
      subBadges[1].svgHtml.includes("M8 6.6v3.1") &&
      subBadges[1].color === "rgb(232, 112, 95)" &&
      subBadges[1].svgColor === "rgb(232, 112, 95)" &&
      subBadges[1].bg === "rgba(0, 0, 0, 0)" &&
      subBadges[1].dot &&
      subBadges[1].dotBg === "rgb(59, 130, 246)" &&
      subBadges[2].num === "" &&
      !subBadges[2].warn,
    JSON.stringify(subBadges),
  );

  // 2) 订阅页自动化状态：纯图标（药丸 + 圆点）、悬停显示文字、悬停不变色、未开启中性灰
  const auto = await ev(
    `(()=>{const els=[...document.querySelectorAll('.sb-auto-flags .sb-auto-flag')];return els.map(x=>({tag:x.tagName,txt:x.textContent.trim(),tip:x.dataset.tip||'',aria:x.getAttribute('aria-label')||'',svg:!!x.querySelector('svg'),svgHtml:x.querySelector('svg')?.innerHTML||'',dot:!!x.querySelector('.sb-auto-dot'),radius:getComputedStyle(x).borderRadius,on:x.classList.contains('is-on'),color:getComputedStyle(x).color,bg:getComputedStyle(x).backgroundColor,dotBg:x.querySelector('.sb-auto-dot')?getComputedStyle(x.querySelector('.sb-auto-dot')).backgroundColor:''}));})()`,
  );
  assert(
    "auto flags are text-free pill icons with dot and tips",
    auto.length === 3 &&
      auto.every(
        (x) =>
          x.tag === "SPAN" &&
          x.txt === "" &&
          x.svg &&
          x.dot &&
          x.radius === "999px" &&
          x.tip !== "" &&
          x.aria.includes("自动"),
      ) &&
      auto[0].tip === "自动搜索" &&
      auto[1].tip === "自动推送" &&
      auto[2].tip === "自动入库" &&
      auto[0].on &&
      !auto[1].on &&
      auto[2].on &&
      auto[2].svgHtml.includes("M6.6 9.4"),
    JSON.stringify(auto),
  );
  assert(
    "auto flag off is subtle neutral gray and visually distinct from on",
    auto[0].color !== auto[1].color && auto[0].bg !== auto[1].bg && auto[0].dotBg !== auto[1].dotBg,
    JSON.stringify(auto),
  );
  await hover(".sb-auto-flags .sb-auto-flag:nth-of-type(1)");
  const autoHoverOn = await ev(
    `(()=>{const x=document.querySelector('.sb-auto-flags .sb-auto-flag:nth-of-type(1)');const s=getComputedStyle(x,'::after');return {color:getComputedStyle(x).color,bg:getComputedStyle(x).backgroundColor,op:s.opacity,vis:s.visibility,content:s.content};})()`,
  );
  assert(
    "auto flag hover shows tooltip text",
    Number(autoHoverOn.op) > 0.98 &&
      autoHoverOn.vis === "visible" &&
      autoHoverOn.content.includes("自动搜索"),
    JSON.stringify(autoHoverOn),
  );
  assert(
    "auto flag on does not change color on hover",
    autoHoverOn.color === auto[0].color && autoHoverOn.bg === auto[0].bg,
    JSON.stringify({ before: auto[0], after: autoHoverOn }),
  );
  await hover(".sb-auto-flags .sb-auto-flag:nth-of-type(2)");
  const autoHoverOff = await ev(
    `(()=>{const x=document.querySelector('.sb-auto-flags .sb-auto-flag:nth-of-type(2)');const s=getComputedStyle(x,'::after');return {color:getComputedStyle(x).color,bg:getComputedStyle(x).backgroundColor,op:s.opacity,content:s.content};})()`,
  );
  assert(
    "auto flag off hover shows tooltip and stays neutral gray",
    Number(autoHoverOff.op) > 0.98 &&
      autoHoverOff.content.includes("自动推送") &&
      autoHoverOff.color === auto[1].color &&
      autoHoverOff.bg === auto[1].bg,
    JSON.stringify({ before: auto[1], after: autoHoverOff }),
  );

  // 2a) 补档图标整体切换为原版 SF 的 16 网格 / 1.6 线宽；三组头分别为 勾 / 警示 / 放大镜
  // 确定色：采样主题成功绿（.btn-success / .text-success），不再写死草绿
  const green = await ev(
    `(()=>{const root=getComputedStyle(document.documentElement);const tile=document.querySelector('.ssd-bf .sb-tile');const badge=document.querySelector('.sb-tile .sb-score .sb-badge.is-h-gr');return {success:root.getPropertyValue('--ssd-success').trim().toLowerCase(),bfGr:tile?getComputedStyle(tile).getPropertyValue('--bf-gr').trim().toLowerCase():'',badge:badge?getComputedStyle(badge).color:''};})()`,
  );
  assert(
    "backfill positive/confirm color follows sampled Stash success green (not hardcoded grass green)",
    green &&
      /^#[0-9a-f]{6}$/.test(green.success) &&
      green.bfGr === green.success &&
      green.badge !== "" &&
      green.badge !== "rgb(169, 186, 90)" &&
      green.badge !== "rgb(102, 128, 11)",
    JSON.stringify(green),
  );

  // 无变化的定时刷新 / visibility 刷新不应整棵重建补档 DOM（之前每 15s/60s 强制刷一次）
  await ev(
    `(()=>{const t=document.querySelector('.ssd-bf .sb-tile');window.__pollTile=t;window.dispatchEvent(new Event('visibilitychange'));})()`,
  );
  await sleep(500);
  const pollKeep = await ev(
    `(()=>({kept:!!window.__pollTile&&window.__pollTile.isConnected,tiles:document.querySelectorAll('.ssd-bf .sb-tile').length}))()`,
  );
  assert(
    "unchanged backfill polling refresh keeps the existing DOM mounted (no forced page refresh)",
    pollKeep.kept === true && pollKeep.tiles >= 5,
    JSON.stringify(pollKeep),
  );

  const bfIcons = await ev(
    `(()=>{const gh=[...document.querySelectorAll('.ssd-bf .sb-gh')].map(h=>{const c=h.querySelector('.sb-gh-caret');const r=c?c.getBoundingClientRect():null;return {name:h.querySelector('.sb-gh-name')?.textContent||'',html:h.querySelector('.sb-ico svg')?.outerHTML||'',caret:!!c,caretW:r?Math.round(r.width):0,caretH:r?Math.round(r.height):0,caretSvg:!!c?.querySelector('svg')};});const all=[...document.querySelectorAll('.ssd-bf .sb-ico svg')].filter(s=>!s.closest('.sb-gh-caret')).map(s=>({vb:s.getAttribute('viewBox'),sw:s.getAttribute('stroke-width'),cap:s.getAttribute('stroke-linecap'),join:s.getAttribute('stroke-linejoin')}));const tabSvgs=[...document.querySelectorAll('.ssd-dp-tabbar .ssd-dp-tabs:not(.ssd-dp-subtabs) .ssd-dp-tab > svg')];const tabSvg=document.querySelector('.ssd-dp-tabbar .ssd-dp-tab[data-view="backfill"] svg');const tb=tabSvg?.viewBox.baseVal;const bb=tabSvg?.getBBox();const tabCenter=tb&&bb?{dx:Math.abs(bb.x+bb.width/2-(tb.x+tb.width/2)),dy:Math.abs(bb.y+bb.height/2-(tb.y+tb.height/2))}:null;return {tabHtml:tabSvg?.innerHTML||'',tabVb:tabSvg?.getAttribute('viewBox')||'',tabCenter,tabFill:tabSvg?.getAttribute('fill')||'',tabSizes:tabSvgs.map(s=>{const r=s.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),inline:s.getAttribute('style')||''};}),gh,all};})()`,
  );
  const ghByName = Object.fromEntries(bfIcons.gh.map((x) => [x.name, x.html]));
  assert(
    "backfill group/card icons use SF 16-grid 1.6 stroke; seek group is a magnifier; tab uses FA solid magnet; every group head has a visible caret",
    bfIcons.tabVb === "64 32 512 608" &&
      bfIcons.tabCenter &&
      bfIcons.tabCenter.dx <= 0.5 &&
      bfIcons.tabCenter.dy <= 0.5 &&
      bfIcons.tabFill === "currentColor" &&
      bfIcons.tabHtml.includes("M96 240v112") &&
      bfIcons.tabSizes.length >= 6 &&
      bfIcons.tabSizes.every((s) => s.w === 16 && s.h === 16 && s.inline === "") &&
      bfIcons.gh.length >= 3 &&
      bfIcons.gh.every((g) => g.caret && g.caretW > 0 && g.caretH > 0 && g.caretSvg) &&
      bfIcons.all.length > 0 &&
      bfIcons.all.every(
        (x) => x.vb === "0 0 16 16" && x.sw === "1.6" && x.cap === "round" && x.join === "round",
      ) &&
      ghByName["待推送"]?.includes("M3 8.6l3.2 3.1L13 4.9") &&
      ghByName["待判断"]?.includes("M8 2.8 14 13H2z") &&
      ghByName["待搜索"]?.includes('cx="7"') &&
      ghByName["待搜索"]?.includes('r="4.2"'),
    JSON.stringify(bfIcons),
  );

  // 2a-2) 卡片徽章：结果卡用 SF 的带图标计数徽章，封面不显示「免比率」，只保留标签；封面左下角显示搜索词
  const cardBadges = await ev(
    `(()=>{const t=document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"]');if(!t)return null;const score=[...t.querySelectorAll('.sb-score .sb-badge')].map(b=>({t:b.textContent.trim(),ico:!!b.querySelector('.sb-ico svg'),hue:b.className}));const best=[...t.querySelectorAll('.sb-best .sb-badge')].map(b=>({t:b.textContent.trim(),ico:!!b.querySelector('.sb-ico svg'),cls:b.className}));const pills=[...t.querySelectorAll('.sb-shot .sb-pill')].map(p=>p.textContent.trim());const s4=document.querySelector('.sb-tile[data-bf-key="bf:sub:s4"]');const s4body=s4?.querySelector('.sb-tile-body')?.textContent||'';const s4foot=[...(s4?.querySelectorAll('.sb-tile-foot button')||[])].map(b=>({text:b.textContent.trim(),title:b.title,ico:!!b.querySelector('.sb-ico svg')}));return {score,best,pills,noFree:!t.textContent.includes('免比率'),termS1:t.querySelector('.sb-shot-code')?.textContent.trim()||'',termS4:s4?.querySelector('.sb-shot-code')?.textContent.trim()||'',s4HasQueryLine:s4body.includes('搜索词'),s4Foot:s4foot};})()`,
  );
  assert(
    "subscription cards use SF icon count badges; no freeleech badge/pill; cover code/title term badge",
    cardBadges &&
      cardBadges.score.length > 0 &&
      cardBadges.score.every((x) => x.ico && /^\d+$/.test(x.t)) &&
      cardBadges.best.some((x) => x.ico) &&
      cardBadges.best.some((x) => x.cls.includes("sb-badge--res")) &&
      cardBadges.best.every((x) => !x.t.includes("免比率")) &&
      cardBadges.noFree &&
      cardBadges.pills.every(
        (p) =>
          ![
            "待推送",
            "待判断",
            "待搜索",
            "已关联",
            "找不到",
            "无结果",
            "已删除",
            "免比率",
          ].includes(p),
      ) &&
      cardBadges.termS1 === "ABC-001" &&
      cardBadges.termS4 === "标题" &&
      cardBadges.s4HasQueryLine === false,
    JSON.stringify(cardBadges),
  );
  assert(
    "never-searched seek card shows search button instead of retry icon",
    cardBadges?.s4Foot.length === 2 &&
      cardBadges.s4Foot[0].text === "搜索" &&
      cardBadges.s4Foot[0].ico &&
      cardBadges.s4Foot.every((x) => x.title !== "重试"),
    JSON.stringify(cardBadges?.s4Foot),
  );
  const pushJudgeCards = await ev(
    `(()=>{const foot=k=>[...(document.querySelector('.sb-tile[data-bf-key="bf:sub:'+k+'"] .sb-tile-foot')?.querySelectorAll('button')||[])].map(b=>({text:b.textContent.trim(),title:b.title,ico:b.querySelector('svg')?.innerHTML||''}));const badges=k=>[...(document.querySelector('.sb-tile[data-bf-key="bf:sub:'+k+'"] .sb-score')?.querySelectorAll('.sb-badge')||[])].map(b=>b.textContent.trim());const s5=document.querySelector('.sb-tile[data-bf-key="bf:sub:s5"]');return {s2:foot('s2'),s3:foot('s3'),s3err:document.querySelector('.sb-tile[data-bf-key="bf:sub:s3"] .sb-err')?.textContent||'',s3Badges:badges('s3'),s3Best:!!document.querySelector('.sb-tile[data-bf-key="bf:sub:s3"] .sb-best'),s4Badges:badges('s4'),s5Badges:badges('s5'),s5Foot:foot('s5')};})()`,
  );
  assert(
    "push / judge cards have no retry; judge card offers 搜索 instead of 确认",
    pushJudgeCards.s2.length === 2 &&
      pushJudgeCards.s3.length === 2 &&
      pushJudgeCards.s2.every((b) => b.title !== "重试" && !b.text.includes("重试")) &&
      pushJudgeCards.s3.every((b) => b.title !== "重试" && !b.text.includes("重试")) &&
      pushJudgeCards.s3.some((b) => b.title === "删除") &&
      pushJudgeCards.s3.some((b) => b.title === "搜索" || b.text.includes("搜索")) &&
      !pushJudgeCards.s3.some((b) => b.title === "确认" || b.text.includes("确认")) &&
      pushJudgeCards.s2.some(
        (b) =>
          (b.title === "推送" || b.text.includes("推送")) &&
          b.ico.includes("M8 10.4V3.2") &&
          !b.ico.includes("M8 2.6v7.2"),
      ),
    JSON.stringify(pushJudgeCards),
  );
  assert(
    "judge card hides zero pass badge, starts with candidate count, no best block; capture badge dedupe",
    pushJudgeCards.s3Badges.length > 0 &&
      pushJudgeCards.s3Badges[0] === "1" &&
      !pushJudgeCards.s3Badges.some((t) => t.includes("通过筛选")) &&
      !pushJudgeCards.s3Best &&
      pushJudgeCards.s4Badges.includes("待自动搜索") &&
      pushJudgeCards.s5Badges.includes("第2次") &&
      !pushJudgeCards.s5Badges.some((t) => t.includes("待手动搜索") || t.includes("待自动搜索")),
    JSON.stringify(pushJudgeCards),
  );
  assert(
    "scene error translates known English reason to Chinese",
    pushJudgeCards.s3err.includes("搜索失败：索引器地址未填写") &&
      !pushJudgeCards.s3err.includes("Indexer URL is empty"),
    JSON.stringify(pushJudgeCards.s3err),
  );
  const cardSizes = await ev(
    `(()=>{const tile=document.querySelector('.sb-tile[data-bf-key="bf:sub:s3"]')||[...document.querySelectorAll('.ssd-bf .sb-cards .sb-tile')].find(t=>t.querySelector('.sb-shot .sb-pill')&&t.querySelector('.sb-tile-foot .sb-btn .sb-btn-t'));const g=tile?.closest('.sb-cards');if(!g)return null;const orig=g.dataset.csize;const fs=(n)=>n?parseFloat(getComputedStyle(n).fontSize):0;const sizes={};for(const v of ['0','1','2']){g.dataset.csize=v;const title=tile.querySelector('.sb-tile-title');const cover=tile.querySelector('.sb-shot .sb-pill');const badge=tile.querySelector('.sb-score .sb-badge');const btn=tile.querySelector('.sb-tile-foot .sb-btn');const lab=btn?.querySelector('.sb-btn-t');sizes[v]={w:Math.round(tile.getBoundingClientRect().width||0),titleFs:fs(title),coverFs:fs(cover),badgeFs:fs(badge),badgeH:Math.round(badge?.getBoundingClientRect().height||0),bodyPadL:parseFloat(getComputedStyle(tile.querySelector('.sb-tile-body')).paddingLeft||0),footPadL:parseFloat(getComputedStyle(tile.querySelector('.sb-tile-foot')).paddingLeft||0),btnW:Math.round(btn?.getBoundingClientRect().width||0),btnH:Math.round(btn?.getBoundingClientRect().height||0),labelDisplay:lab?getComputedStyle(lab).display:'',labelText:lab?.textContent||'',btnTitle:btn?.title||'',btnAria:btn?.getAttribute('aria-label')||'',btnIco:!!btn?.querySelector('.sb-ico svg')};}g.dataset.csize=orig;return {orig,sizes};})()`,
  );
  assert(
    "desktop card three sizes scale title/cover badge/card badge; small foot button hides label and shows icon only",
    cardSizes &&
      cardSizes.orig === "1" &&
      cardSizes.sizes["0"].titleFs === 12 &&
      cardSizes.sizes["1"].titleFs === 13 &&
      cardSizes.sizes["2"].titleFs === 15 &&
      cardSizes.sizes["0"].coverFs === 9.5 &&
      cardSizes.sizes["1"].coverFs === 10.5 &&
      cardSizes.sizes["2"].coverFs === 12 &&
      cardSizes.sizes["0"].badgeFs === 9.5 &&
      cardSizes.sizes["1"].badgeFs === 10.5 &&
      cardSizes.sizes["2"].badgeFs === 12 &&
      cardSizes.sizes["0"].badgeH < cardSizes.sizes["1"].badgeH &&
      cardSizes.sizes["1"].badgeH < cardSizes.sizes["2"].badgeH &&
      cardSizes.sizes["0"].btnW === 26 &&
      cardSizes.sizes["0"].btnH === 26 &&
      cardSizes.sizes["0"].bodyPadL === 6 &&
      cardSizes.sizes["0"].footPadL === 6 &&
      cardSizes.sizes["1"].bodyPadL === 11 &&
      cardSizes.sizes["2"].bodyPadL === 11 &&
      cardSizes.sizes["0"].labelDisplay === "none" &&
      cardSizes.sizes["0"].labelText === "搜索" &&
      cardSizes.sizes["0"].btnTitle === "搜索" &&
      cardSizes.sizes["0"].btnAria === "搜索" &&
      cardSizes.sizes["0"].btnIco &&
      cardSizes.sizes["1"].labelDisplay !== "none" &&
      cardSizes.sizes["2"].labelDisplay !== "none",
    JSON.stringify(cardSizes),
  );
  const cardTrunc = await ev(
    `(()=>{const t=document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"]');if(!t)return null;const cs=e=>getComputedStyle(e);const title=t.querySelector('.sb-tile-title');const meta=t.querySelector('.sb-tile-body .sb-meta');const score=t.querySelector('.sb-tile .sb-score');const best=t.querySelector('.sb-best');const bestTitle=t.querySelector('.sb-best .sb-cand-title');const bestBadges=t.querySelector('.sb-best .sb-row-badges');if(!title||!meta||!score||!best||!bestTitle||!bestBadges)return null;
const tcs=cs(title),mcs=cs(meta),scs=cs(score),btcs=cs(bestTitle),bbcs=cs(bestBadges);
const titleOrig=title.textContent;title.textContent='超长标题'.repeat(40);const titleH=title.getBoundingClientRect().height;const lineH=parseFloat(tcs.lineHeight);title.textContent=titleOrig;
const metaOrig=meta.textContent;meta.textContent='超长演员名字'.repeat(30);const metaClip=meta.scrollWidth>meta.clientWidth;const metaH=meta.getBoundingClientRect().height;meta.textContent=metaOrig;
const badgeH=score.querySelector('.sb-badge')?.getBoundingClientRect().height||0;
for(let i=0;i<12;i++){const c=score.firstElementChild?.cloneNode(true);if(c)score.appendChild(c);}const scoreScroll=score.scrollHeight;const scoreH=score.clientHeight;for(let i=0;i<12;i++)score.lastElementChild?.remove();
const bestOrig=bestTitle.textContent;bestTitle.textContent='超长最佳结果文件名'.repeat(30);const bestClip=bestTitle.scrollWidth>bestTitle.clientWidth;const bestTitleH=bestTitle.getBoundingClientRect().height;bestTitle.textContent=bestOrig;
const bbBefore=bestBadges.clientHeight;for(let i=0;i<10;i++){const c=bestBadges.firstElementChild?.cloneNode(true);if(c){c.style.marginTop='0';bestBadges.appendChild(c);}}const bbAfter=bestBadges.clientHeight;const bbScroll=bestBadges.scrollWidth;const bbW=bestBadges.clientWidth;for(let i=0;i<10;i++)bestBadges.lastElementChild?.remove();
return {titleClamp:tcs.webkitLineClamp,titleOverflow:tcs.overflow,titleTextOverflow:tcs.textOverflow,titleOverflowWrap:tcs.overflowWrap,titleH,lineH,titleClipped:titleH<=lineH*2+1.5,metaWhiteSpace:mcs.whiteSpace,metaOverflow:mcs.overflow,metaTextOverflow:mcs.textOverflow,metaClip,metaH,metaLineH:parseFloat(mcs.lineHeight),scoreMaxH:parseFloat(scs.maxHeight),scoreOverflow:scs.overflow,scoreWrap:scs.flexWrap,scoreAlign:scs.alignContent,scoreH,scoreScroll,badgeH,bestTitleWhiteSpace:btcs.whiteSpace,bestTitleTextOverflow:btcs.textOverflow,bestTitleOverflow:btcs.overflow,bestClip,bestTitleH,bestTitleLineH:parseFloat(btcs.lineHeight),bestBadgesWrap:bbcs.flexWrap,bestBadgesOverflow:bbcs.overflow,bestBadgesWhiteSpace:bbcs.whiteSpace,bbBefore,bbAfter,bbScroll,bbW};})()`,
  );
  assert(
    "card content clamps lines: title 2, actor 1, badges 2, best title/badges 1 row",
    cardTrunc &&
      cardTrunc.titleClamp === "2" &&
      cardTrunc.titleOverflow === "hidden" &&
      cardTrunc.titleTextOverflow === "ellipsis" &&
      cardTrunc.titleClipped &&
      cardTrunc.metaWhiteSpace === "nowrap" &&
      cardTrunc.metaOverflow === "hidden" &&
      cardTrunc.metaTextOverflow === "ellipsis" &&
      cardTrunc.metaClip &&
      cardTrunc.metaH <= cardTrunc.metaLineH + 1 &&
      cardTrunc.scoreOverflow === "hidden" &&
      cardTrunc.scoreWrap === "wrap" &&
      cardTrunc.scoreAlign.includes("start") &&
      Math.abs(cardTrunc.scoreMaxH - (cardTrunc.badgeH * 2 + 6)) < 0.5 &&
      cardTrunc.scoreH <= cardTrunc.scoreMaxH + 0.5 &&
      cardTrunc.scoreScroll > cardTrunc.scoreH &&
      cardTrunc.bestTitleWhiteSpace === "nowrap" &&
      cardTrunc.bestTitleOverflow === "hidden" &&
      cardTrunc.bestTitleTextOverflow === "ellipsis" &&
      cardTrunc.bestClip &&
      cardTrunc.bestTitleH <= cardTrunc.bestTitleLineH + 1 &&
      cardTrunc.bestBadgesWrap === "nowrap" &&
      cardTrunc.bestBadgesOverflow === "hidden" &&
      cardTrunc.bestBadgesWhiteSpace === "nowrap" &&
      cardTrunc.bbAfter === cardTrunc.bbBefore &&
      cardTrunc.bbScroll > cardTrunc.bbW,
    JSON.stringify(cardTrunc),
  );

  // 2b) tab / 子 tab 数字更紧凑
  const numSizes = await ev(
    `(()=>{const a=getComputedStyle(document.querySelector('.ssd-dp-tab .ssd-dp-tab-n'));const b=getComputedStyle(document.querySelector('.ssd-dp-subtabs .ssd-dp-subtab-n'));return {tab:{ml:a.marginLeft,h:a.height,fs:a.fontSize,pad:a.padding},sub:{ml:b.marginLeft,h:b.height,fs:b.fontSize,pad:b.padding}};})()`,
  );
  assert(
    "tab and subtab count badges are compact",
    numSizes.tab.ml === "3px" &&
      numSizes.tab.h === "15px" &&
      numSizes.sub.ml === "3px" &&
      numSizes.sub.h === "15px" &&
      numSizes.tab.pad === "0px 4px" &&
      numSizes.sub.pad === "0px 4px",
    JSON.stringify(numSizes),
  );

  // 2c) 补档工具行：宽屏与子 tab 同行，左工具贴子 tab 右侧、右按钮靠右，与内容间距 14px
  const barWide = await ev(
    `(()=>{const bar=document.querySelector('.ssd-bf .sb-listbar--wide');const head=bar.parentElement;const tabs=head.querySelector('.ssd-dp-tabs');const meta=bar.querySelector('.sb-listbar-meta');const btns=bar.querySelector('.sb-listbar-btns');const cs=e=>{const s=getComputedStyle(e);return {bg:s.backgroundColor,bw:s.borderTopWidth,pad:s.padding,mb:s.marginBottom}};const br=bar.getBoundingClientRect(),tr=tabs.getBoundingClientRect(),hr=head.getBoundingClientRect(),mr=meta.getBoundingClientRect(),bt=btns.getBoundingClientRect(),next=head.nextElementSibling;const gear=btns.querySelector('.sb-icb')?.getBoundingClientRect(),imp=btns.querySelector('.sb-btn-md')?.getBoundingClientRect();return {headClass:head.className,sameRow:Math.abs((br.top+br.height/2)-(tr.top+tr.height/2))<=2,leftGap:Math.round(br.left-tr.right),rightFlush:Math.abs(br.right-hr.right)<=1,metaLeftFlush:Math.abs(mr.left-br.left)<=1,btnsRightFlush:Math.abs(bt.right-br.right)<=1,btnsAfterMeta:bt.left>mr.right,gearTop:Math.round(gear?.top||0),impTop:Math.round(imp?.top||0),gearH:Math.round(gear?.height||0),impH:Math.round(imp?.height||0),bar:cs(bar),meta:cs(meta),btns:cs(btns),headMb:getComputedStyle(head).marginBottom,panelGap:Math.round(next.getBoundingClientRect().top-hr.bottom),metaBorder:meta.borderTopWidth,btnsBorder:btns.borderTopWidth};})()`,
  );
  assert(
    "wide toolbar sits inline right of subtabs with left tools adjacent, right buttons flush right, 14px to content",
    barWide.headClass.includes("ssd-bf-headrow") &&
      barWide.sameRow &&
      barWide.leftGap >= 10 &&
      barWide.leftGap <= 14 &&
      barWide.rightFlush &&
      barWide.metaLeftFlush &&
      barWide.btnsRightFlush &&
      barWide.btnsAfterMeta &&
      barWide.bar.mb === "0px" &&
      barWide.bar.bg === "rgba(0, 0, 0, 0)" &&
      barWide.bar.bw === "0px" &&
      barWide.meta.bw === "1px" &&
      barWide.btns.bw === "1px" &&
      Math.abs(barWide.gearTop - barWide.impTop) <= 1 &&
      Math.abs(barWide.gearH - barWide.impH) <= 1 &&
      barWide.headMb === "14px" &&
      barWide.panelGap === 14,
    JSON.stringify(barWide),
  );

  // 2d) 只有封面 / 标题可打开弹窗；点内容区不打开；标题悬停变色（网格/列表都复刻）
  const titleBefore = await ev(
    `(()=>{const t=document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"] .sb-tile-title');return {color:getComputedStyle(t).color,trigger:t.classList.contains('is-open-trigger'),role:t.getAttribute('role')||'',bodyTrigger:document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"] .sb-tile-body')?.classList.contains('is-open-trigger')||false};})()`,
  );
  await ev(
    `window.__bfOps=[]; document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"] .sb-tile-body')?.click()`,
  );
  await sleep(250);
  const bodyClickOpened = await ev(`!!document.querySelector('.ssd-bf-detail-dialog')`);
  await hover('.sb-tile[data-bf-key="bf:sub:s1"] .sb-tile-title');
  const titleHover = await ev(
    `getComputedStyle(document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"] .sb-tile-title')).color`,
  );
  assert(
    "only title/cover open details; body click does nothing; title hover changes color",
    !bodyClickOpened &&
      titleBefore.trigger &&
      titleBefore.role === "button" &&
      !titleBefore.bodyTrigger &&
      titleHover !== titleBefore.color,
    JSON.stringify({ bodyClickOpened, titleBefore, titleHover }),
  );
  await ev(
    `document.querySelector('.sb-tile[data-bf-key="bf:sub:s3"]')?.scrollIntoView({block:'center'})`,
  );
  await sleep(220);
  await hover('.sb-tile[data-bf-key="bf:sub:s3"] .sb-tile-body');
  const coverHover = await ev(
    `(()=>{const t=document.querySelector('.sb-tile[data-bf-key="bf:sub:s3"]');const pill=t?.querySelector('.sb-shot .sb-pill');const code=t?.querySelector('.sb-shot-code');const op=(e)=>e?getComputedStyle(e).opacity:'';return {pill:op(pill),code:op(code),hover:matchMedia('(hover: hover)').matches};})()`,
  );
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await sleep(260);
  await ev(`window.scrollTo(0,0)`);
  const coverIdle = await ev(
    `(()=>{const t=document.querySelector('.sb-tile[data-bf-key="bf:sub:s3"]');return {pill:getComputedStyle(t.querySelector('.sb-shot .sb-pill')).opacity,code:getComputedStyle(t.querySelector('.sb-shot-code')).opacity};})()`,
  );
  assert(
    "hovering a card fades cover badges/code while leaving them visible at rest",
    coverHover.hover &&
      coverHover.pill === "0" &&
      coverHover.code === "0" &&
      coverIdle.pill === "1" &&
      coverIdle.code === "1",
    JSON.stringify({ coverHover, coverIdle }),
  );
  await ev(`document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"] .sb-tile-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-detail-dialog .sb-modal--detail .sb-pick')`),
    6000,
  );
  const titleClickOpened = await ev(`!!document.querySelector('.ssd-bf-detail-dialog')`);
  assert(
    "clicking subscription title opens details",
    titleClickOpened === true,
    String(titleClickOpened),
  );
  await ev(`document.querySelector('.ssd-bf-detail-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-detail-dialog')`), 5000);
  await sleep(200);
  await ev(
    `window.__bfOps=[]; document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"] .sb-shot')?.click()`,
  );
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-detail-dialog .sb-modal--detail .sb-pick')`),
    6000,
  );
  await waitFor(
    () =>
      ev(
        `(()=>{const i=document.querySelector('.ssd-bf-detail-dialog .sb-modal-shot img');return !!(i&&i.complete&&i.naturalWidth>0)})()`,
      ),
    5000,
  );
  await sleep(200);
  const detail = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-detail-dialog');const box=d.querySelector('.sb-modal');const close=d.querySelector('.ssd-modal-close');const pick=d.querySelector('.sb-pick');const cand=d.querySelector('.sb-cand');const head=d.querySelector('.sb-modal-head');const cs=box?getComputedStyle(box):null;const ss=close?getComputedStyle(close):null;const ps=pick?getComputedStyle(pick):null;const cds=cand?getComputedStyle(cand):null;const hs=head?getComputedStyle(head):null;const im=d.querySelector('.sb-modal-shot img');const wrap=d.querySelector('.sb-modal-shot');const wr=wrap.getBoundingClientRect();return {code:d.querySelector('.sb-modal-code')?.textContent||'',title:d.querySelector('.sb-modal-title')?.textContent||'',cast:[...d.querySelectorAll('.sb-modal-info .sb-tags')].map(x=>x.textContent).join('|'),detail:d.querySelector('.sb-modal-details')?.textContent||'',rating:d.querySelector('.sb-score .sb-meta')?.textContent||'',pick:d.querySelector('.sb-pick .sb-pick-name')?.textContent||'',visible:d.querySelectorAll('.sb-cand').length,groups:[...d.querySelectorAll('.sb-gh')].map(x=>x.textContent.trim()),boxDisplay:cs?.display||'',boxFont:cs?.fontSize||'',closeW:Math.round(close?.getBoundingClientRect().width||0),closeBg:ss?.backgroundColor||'',closeBorder:ss?.borderTopColor||'',closeStroke:close?.querySelector('svg')?getComputedStyle(close.querySelector('svg')).strokeWidth:'',headPad:hs?.padding||'',pickRadius:ps?.borderRadius||'',pickBg:ps?.backgroundColor||'',candBorder:cds?.borderTopWidth||'',icons:d.querySelectorAll('.sb-ico svg').length,badges:d.querySelectorAll('.sb-pill .sb-ico svg').length,shotFit:im?getComputedStyle(im).objectFit:'',shotAR:wrap?getComputedStyle(wrap).aspectRatio:'',shotW:Math.round(wr.width),shotH:Math.round(wr.height),noFree:!d.textContent.includes('免比率'),actions:[...d.querySelectorAll('.sb-modal-actions .sb-btn')].map(b=>b.textContent.trim())};})()`,
  );
  assert(
    "clicking subscription card opens SB detail modal with metadata and best pick",
    detail.code.includes("ABC-001") &&
      detail.title.includes("Scene One") &&
      detail.cast.includes("Actor A") &&
      detail.cast.includes("Tag A") &&
      detail.detail.includes("Details for Scene One") &&
      detail.rating.includes("4.4") &&
      detail.pick.includes("ABC-001.1080p") &&
      detail.visible === 1 &&
      detail.groups.some((g) => g.includes("通过") && g.includes("1")) &&
      detail.groups.some((g) => g.includes("已淘汰") && g.includes("1")) &&
      detail.noFree &&
      detail.actions.includes("删除") &&
      !detail.actions.includes("搁置"),
    JSON.stringify(detail),
  );
  assert(
    "detail modal matches SF layout and tokens (box flex, close 26px sink, pick radius 11, row candidates, contained cover capped at 4:3)",
    detail.boxDisplay === "flex" &&
      detail.boxFont === "12px" &&
      detail.closeW === 26 &&
      detail.closeBg === "rgba(0, 0, 0, 0.26)" &&
      /[\/,]\s?0\.(?:3[8-9]|[4-9]\d*)\)/.test(detail.closeBorder) &&
      detail.closeStroke === "2.1px" &&
      detail.headPad === "14px" &&
      detail.pickRadius === "11px" &&
      detail.pickBg.includes("0.09") &&
      detail.candBorder === "0px" &&
      detail.icons > 0 &&
      detail.badges > 0 &&
      detail.shotFit === "contain" &&
      detail.shotAR === "160 / 90" &&
      detail.shotW === 264 &&
      Math.abs(detail.shotH - 148) <= 1,
    JSON.stringify(detail),
  );
  // 桌面端弹窗滚动收口：外层不滚，只有内容区 .sb-modal-body 内部滚动，头/封面固定
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 560,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(220);
  const detailScroll = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-detail-dialog');const outer=d.querySelector(':scope > .ssd-modal-body');const inner=d.querySelector('.sb-modal-body');const head=d.querySelector('.sb-modal-head');const os=getComputedStyle(outer);const is=getComputedStyle(inner);const hb=head.getBoundingClientRect().top;inner.scrollTop=220;const ha=head.getBoundingClientRect().top;return {outerOverflow:os.overflowY,gutter:os.scrollbarGutter,outerScrolls:outer.scrollHeight>outer.clientHeight+1,innerOverflow:is.overflowY,innerThin:is.scrollbarWidth,innerScrolls:inner.scrollHeight>inner.clientHeight+1,scrolled:inner.scrollTop>0,headFixed:Math.abs(ha-hb)<=1,headOutside:!inner.contains(head),scrollW:inner.offsetWidth-inner.clientWidth};})()`,
  );
  assert(
    "desktop detail dialog scrolls only inside .sb-modal-body with fixed head and no outer scrollbar",
    detailScroll.outerOverflow === "hidden" &&
      detailScroll.gutter === "auto" &&
      !detailScroll.outerScrolls &&
      detailScroll.innerOverflow === "auto" &&
      detailScroll.innerThin === "thin" &&
      detailScroll.innerScrolls &&
      detailScroll.scrolled &&
      detailScroll.headFixed &&
      detailScroll.headOutside,
    JSON.stringify(detailScroll),
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(220);
  await ev(`document.querySelector('.ssd-bf-detail-dialog .sb-modal-body').scrollTop=0`);
  // 抛掉分组默认折叠，点击展开
  await ev(
    `[...document.querySelectorAll('.ssd-bf-detail-dialog .sb-gh')].find(b=>b.textContent.includes('已淘汰'))?.click()`,
  );
  await sleep(300);
  const detailExpanded = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-detail-dialog');const c=[...d.querySelectorAll('.sb-gh .sb-gh-caret')].map(x=>{const r=x.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),svg:!!x.querySelector('svg')};});return {visible:d.querySelectorAll('.sb-cand').length,badges:d.querySelectorAll('.sb-cand .sb-rc').length,carets:c};})()`,
  );
  assert(
    "rejected group expands on click; modal group heads have visible carets",
    detailExpanded.visible === 2 &&
      detailExpanded.carets.length >= 1 &&
      detailExpanded.carets.every((c) => c.w > 0 && c.h > 0 && c.svg),
    JSON.stringify(detailExpanded),
  );
  // 重新搜索：点击后立即隐藏最佳选择（即使 matched），显示搜索中进度条；返回 prefetch job 后显示取清单进度
  const searchingUi = await ev(
    `(()=>{window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-detail-dialog .sb-modal-actions .sb-btn')].find(b=>b.textContent.includes('重新搜索'))?.click();const d=document.querySelector('.ssd-bf-detail-dialog');const pf=d.querySelector('.sb-pick--pf');const btn=[...d.querySelectorAll('.sb-modal-actions .sb-btn')].find(b=>b.textContent.includes('搜索中'));return {pf:!!pf,tag:pf?.querySelector('.sb-pick-tag')?.textContent||'',searching:pf?.classList.contains('is-searching')||false,bar:!!pf?.querySelector('.sb-pf-bar'),best:!!d.querySelector('.sb-pick:not(.sb-pick--pf)'),bestCand:!!d.querySelector('.sb-cand.is-best'),searchingBtn:!!btn};})()`,
  );
  assert(
    "re-search immediately hides best pick and shows searching progress bar",
    searchingUi.pf &&
      searchingUi.searching &&
      searchingUi.bar &&
      searchingUi.tag.includes("搜索中") &&
      !searchingUi.best &&
      !searchingUi.bestCand &&
      searchingUi.searchingBtn,
    JSON.stringify(searchingUi),
  );
  await waitFor(
    () =>
      ev(
        `document.querySelector('.ssd-bf-detail-dialog .sb-pick--pf .sb-pick-n')?.textContent === '1/2 份'`,
      ),
    8000,
  );
  const pfUi = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-detail-dialog');const pf=d.querySelector('.sb-pick--pf');const bar=pf?.querySelector('.sb-pf-bar i');return {tag:pf?.querySelector('.sb-pick-tag')?.textContent||'',n:pf?.querySelector('.sb-pick-n')?.textContent||'',barW:bar?Math.round(bar.getBoundingClientRect().width):0,trackW:pf?.querySelector('.sb-pf-bar')?Math.round(pf.querySelector('.sb-pf-bar').getBoundingClientRect().width):0,best:!!d.querySelector('.sb-pick-name')};})()`,
  );
  assert(
    "search returns prefetch job and shows fetching-list progress (hidden best)",
    pfUi.tag.includes("取清单中") &&
      pfUi.n === "1/2 份" &&
      pfUi.barW > 0 &&
      pfUi.trackW > 0 &&
      !pfUi.best,
    JSON.stringify(pfUi),
  );
  const restored = await waitFor(
    () =>
      ev(
        `(()=>{const d=document.querySelector('.ssd-bf-detail-dialog');const pick=d.querySelector('.sb-pick-name');return !!(pick&&!d.querySelector('.sb-pick--pf'))&&pick.textContent;})()`,
      ),
    12000,
  );
  assert(
    "best pick returns after prefetch completes",
    typeof restored === "string" && restored.includes("ABC-001.1080p"),
    JSON.stringify(restored),
  );
  const pushIco = await ev(
    `(()=>{const b=[...document.querySelectorAll('.ssd-bf-detail-dialog .sb-pick .sb-btn')].find(b=>b.textContent.includes('推送这条'));return b?.querySelector('svg')?.innerHTML||'';})()`,
  );
  assert(
    "detail modal push button uses upload icon",
    pushIco.includes("M8 10.4V3.2") && !pushIco.includes("M8 2.6v7.2"),
    JSON.stringify(pushIco),
  );
  // 推送最佳候选
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-detail-dialog .sb-pick .sb-btn')].find(b=>b.textContent.includes('推送这条'))?.click()`,
  );
  await waitFor(() => ev(`window.__bfOps.filter(x=>x.mode==='backfill_push').length === 1`), 8000);
  const pushOp = await ev(`window.__bfOps.find(x=>x.mode==='backfill_push')?.a||null`);
  assert(
    "detail modal push best sends backfill_push index 0",
    pushOp && pushOp.sceneId === "s1" && pushOp.index === 0 && !pushOp.force,
    JSON.stringify(pushOp),
  );
  await sleep(400);
  // 删除改成按钮二次确认态：第一次点击只进入确认态，不删；第二次才走 backfill_delete 并关闭弹窗
  const armedUi = await ev(
    `(()=>{window.__bfOps=[];const d=document.querySelector('.ssd-bf-detail-dialog');const btn=[...d.querySelectorAll('.sb-modal-actions .sb-btn')].find(b=>b.textContent.trim()==='删除');btn?.click();const after=[...d.querySelectorAll('.sb-modal-actions .sb-btn')].find(b=>b.textContent.includes('确认删除'));return {armed:!!after,cls:after?.className||'',delOps:window.__bfOps.filter(x=>x.mode==='backfill_delete').length,modal:!!document.querySelector('.ssd-bf-detail-dialog')};})()`,
  );
  assert(
    "detail delete first click arms confirm state without deleting",
    armedUi.armed &&
      armedUi.cls.includes("is-armed") &&
      armedUi.cls.includes("is-warn") &&
      armedUi.delOps === 0 &&
      armedUi.modal,
    JSON.stringify(armedUi),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-bf-detail-dialog .sb-modal-actions .sb-btn')].find(b=>b.textContent.includes('确认删除'))?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_delete').length === 1`),
    8000,
  );
  const detailDelOp = await ev(`window.__bfOps.find(x=>x.mode==='backfill_delete')?.a || null`);
  assert(
    "detail delete second click sends backfill_delete and closes modal",
    detailDelOp && Array.isArray(detailDelOp.ids) && detailDelOp.ids.includes("s1"),
    JSON.stringify(detailDelOp),
  );
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-detail-dialog')`), 5000);
  await sleep(300);

  // 多选模式下点卡片不打开弹窗
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 5`),
    6000,
  );
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:sub:s1"] .sb-tile-title')?.click()`,
  );
  await sleep(350);
  const guarded = await ev(`!!document.querySelector('.ssd-bf-detail-dialog')`);
  assert(
    "selecting mode prevents card click from opening detail modal",
    guarded === false,
    String(guarded),
  );
  const bfCheckPos = await ev(
    `(()=>{const t=document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:sub:s1"]');const c=t?.querySelector('.sb-selcheck');if(!t||!c)return null;const tr=t.getBoundingClientRect();const cr=c.getBoundingClientRect();return {left:Math.round(cr.left-tr.left),top:Math.round(cr.top-tr.top),right:Math.round(tr.right-cr.right),w:Math.round(cr.width)};})()`,
  );
  assert(
    "backfill tile selection checkbox sits at top-left corner",
    bfCheckPos &&
      bfCheckPos.left <= 12 &&
      bfCheckPos.top <= 12 &&
      bfCheckPos.right > bfCheckPos.left + bfCheckPos.w,
    JSON.stringify(bfCheckPos),
  );
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(250);

  // 2e) 待判断（low_confidence）详情弹窗不显示「最佳选择」，也不高亮 best 候选
  await ev(`document.querySelector('.sb-tile[data-bf-key="bf:sub:s3"] .sb-tile-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-detail-dialog .sb-modal--detail')`),
    6000,
  );
  await sleep(200);
  const judgeModal = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-detail-dialog');const first=d.querySelector('.sb-modal-body > .sb-group');return {pick:!!d.querySelector('.sb-pick-name'),pf:!!d.querySelector('.sb-pick--pf'),bestCand:!!d.querySelector('.sb-cand.is-best'),cands:d.querySelectorAll('.sb-cand').length,title:d.querySelector('.sb-modal-title')?.textContent||'',firstG:first?.querySelector('.sb-gh-name')?.textContent||'',firstPad:first?parseFloat(getComputedStyle(first).paddingTop):0,modalCarets:[...d.querySelectorAll('.sb-gh-caret')].map(c=>{const r=c.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),svg:!!c.querySelector('svg')};})};})()`,
  );
  assert(
    "low_confidence judge modal hides best pick and best highlight; first group clears the modal header divider",
    !judgeModal.pick &&
      !judgeModal.pf &&
      !judgeModal.bestCand &&
      judgeModal.cands >= 1 &&
      judgeModal.title.includes("Scene Three") &&
      judgeModal.firstG.includes("缺清单") &&
      judgeModal.firstPad >= 10 &&
      judgeModal.modalCarets.every((c) => c.w > 0 && c.h > 0 && c.svg),
    JSON.stringify(judgeModal),
  );
  // 弹窗遮罩点击：必须在 click 阶段关闭，不能 pointerdown 提前移除遮罩导致 click 穿透下层
  await ev(
    `(()=>{const b=document.createElement('button');b.id='ssd-overlay-probe';b.textContent='probe';b.style.cssText='position:fixed;left:0;top:0;width:60px;height:60px;z-index:99998;opacity:0';window.__overlayProbeClicks=0;window.__overlayClickTarget='';b.addEventListener('click',()=>{window.__overlayProbeClicks++;});document.body.appendChild(b);document.addEventListener('click',e=>{const t=e.target;window.__overlayClickTarget=(t&&t.className&&String(t.className))||'';},true);})()`,
  );
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 20, y: 20 });
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: 20,
    y: 20,
    button: "left",
    clickCount: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: 20,
    y: 20,
    button: "left",
    clickCount: 1,
  });
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-detail-dialog')`), 5000);
  await sleep(160);
  const overlayDismiss = await ev(
    `(()=>{const out={target:String(window.__overlayClickTarget||''),probeClicks:window.__overlayProbeClicks||0,modal:!!document.querySelector('.ssd-bf-detail-dialog')};document.getElementById('ssd-overlay-probe')?.remove();return out;})()`,
  );
  assert(
    "clicking modal backdrop closes it on click without click-through to content underneath",
    overlayDismiss.modal === false &&
      overlayDismiss.probeClicks === 0 &&
      overlayDismiss.target.includes("ssd-modal-overlay"),
    JSON.stringify(overlayDismiss),
  );

  // 2f) 待搜索弹窗：点重新搜索 → 搜索中进度条 → 取清单进度条，完成后消失
  await ev(`document.querySelector('.sb-tile[data-bf-key="bf:sub:s4"] .sb-tile-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-detail-dialog .sb-modal--detail')`),
    6000,
  );
  await sleep(200);
  const seekSearching = await ev(
    `(()=>{window.__bfOps=[];const d=document.querySelector('.ssd-bf-detail-dialog');[...d.querySelectorAll('.sb-modal-actions .sb-btn')].find(b=>b.textContent.includes('重新搜索'))?.click();const pf=d.querySelector('.sb-pick--pf');return {pf:!!pf,tag:pf?.querySelector('.sb-pick-tag')?.textContent||'',searching:pf?.classList.contains('is-searching')||false,bar:!!pf?.querySelector('.sb-pf-bar')};})()`,
  );
  assert(
    "seek detail search shows indeterminate searching progress bar immediately",
    seekSearching.pf &&
      seekSearching.searching &&
      seekSearching.bar &&
      seekSearching.tag.includes("搜索中"),
    JSON.stringify(seekSearching),
  );
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-detail-dialog .sb-pick--pf .sb-pick-n')`),
    8000,
  );
  const seekPf = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-detail-dialog');const pf=d.querySelector('.sb-pick--pf');return {tag:pf?.querySelector('.sb-pick-tag')?.textContent||'',n:pf?.querySelector('.sb-pick-n')?.textContent||''};})()`,
  );
  assert(
    "seek detail search switches to prefetch list progress",
    seekPf.tag.includes("取清单中") && seekPf.n.includes("/2 份"),
    JSON.stringify(seekPf),
  );
  const seekDone = await waitFor(
    () =>
      ev(
        `!!document.querySelector('.ssd-bf-detail-dialog') && !document.querySelector('.ssd-bf-detail-dialog .sb-pick--pf')`,
      ),
    12000,
  );
  assert("seek detail progress bar disappears after prefetch completes", seekDone === true, "");
  await ev(`document.querySelector('.ssd-bf-detail-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-detail-dialog')`), 5000);

  // 2g) 订阅页工具栏：索引器 / 分辨率下拉筛选只作用于待推送组
  const bfFiltersInit = await ev(
    `(()=>{const sels=[...document.querySelectorAll('.ssd-dp-toolbar .ssd-dp-bffilter')];return {count:sels.length,hidden:sels.map(s=>s.hidden),opts:sels.map(s=>[...s.options].map(o=>o.textContent)),vals:sels.map(s=>s.value),titles:sels.map(s=>s.title)};})()`,
  );
  assert(
    "subscription toolbar shows indexer and resolution filters with options from matched best candidates",
    bfFiltersInit.count === 2 &&
      bfFiltersInit.hidden.every((h) => !h) &&
      bfFiltersInit.opts[0].join(",") === "全部索引器,Indexer A" &&
      bfFiltersInit.opts[1].join(",") === "全部分辨率,1080p" &&
      bfFiltersInit.vals.every((v) => v === ""),
    JSON.stringify(bfFiltersInit),
  );
  await ev(
    `(()=>{const s=document.querySelector('.ssd-dp-bffilter--idx');s.value='Indexer A';s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 4`), 6000);
  const bfIdxFiltered = await ev(
    `(()=>{const groups=[...document.querySelectorAll('.ssd-bf .sb-group')].map(g=>({name:g.querySelector('.sb-gh-name')?.textContent||'',n:g.querySelectorAll('.sb-tile').length}));return {groups,vals:[...document.querySelectorAll('.ssd-dp-bffilter')].map(s=>s.value),s1:!!document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"]'),s2:!!document.querySelector('.sb-tile[data-bf-key="bf:sub:s2"]')};})()`,
  );
  assert(
    "indexer filter narrows only the push group and keeps other groups intact",
    bfIdxFiltered.s1 &&
      !bfIdxFiltered.s2 &&
      bfIdxFiltered.groups.find((g) => g.name.includes("待推送"))?.n === 1 &&
      bfIdxFiltered.groups.find((g) => g.name.includes("待判断"))?.n === 1 &&
      bfIdxFiltered.groups.find((g) => g.name.includes("待搜索"))?.n === 2 &&
      bfIdxFiltered.vals[0] === "Indexer A",
    JSON.stringify(bfIdxFiltered),
  );
  await ev(
    `(()=>{const s=document.querySelector('.ssd-dp-bffilter--res');s.value='1080p';s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await sleep(220);
  const bfBothFilters = await ev(
    `({tiles:document.querySelectorAll('.ssd-bf .sb-tile').length,s1:!!document.querySelector('.sb-tile[data-bf-key="bf:sub:s1"]'),s2:!!document.querySelector('.sb-tile[data-bf-key="bf:sub:s2"]'),vals:[...document.querySelectorAll('.ssd-dp-bffilter')].map(s=>s.value)})`,
  );
  assert(
    "resolution filter combines with indexer on push candidates",
    bfBothFilters.tiles === 4 &&
      bfBothFilters.s1 &&
      !bfBothFilters.s2 &&
      bfBothFilters.vals.join("|") === "Indexer A|1080p",
    JSON.stringify(bfBothFilters),
  );
  await ev(
    `(()=>{const a=document.querySelector('.ssd-dp-bffilter--idx');a.value='';a.dispatchEvent(new Event('change',{bubbles:true}));const b=document.querySelector('.ssd-dp-bffilter--res');b.value='';b.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 5`), 6000);

  // 2h) iPad mini 宽度（768）多选工具栏：非宽屏布局保留原右对齐（右侧留 90px 视图切换，左侧搜索+多选条在剩余区域居中）
  await send("Emulation.setDeviceMetricsOverride", {
    width: 768,
    height: 1024,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(380);
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 5`),
    6000,
  );
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:sub:s1"] .sb-selcheck')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact').length === 2`),
    6000,
  );
  await sleep(180);
  const ipadSel = await ev(
    `(()=>{const tb=document.querySelector('.ssd-dp-toolbar');const sw=document.querySelector('.ssd-dp-searchwrap');const sb=document.querySelector('.ssd-dp-selbar');const tools=tb.querySelector('.ssd-dp-tools');const vt=tb.querySelector('.ssd-dp-viewtoggle');const r=e=>e.getBoundingClientRect();const tr=r(tb),sr=r(sw),br=r(sb),vr=r(vt);const kids=[sw,tb.querySelector('.ssd-tagf'),sb].filter(e=>e&&!e.hidden);const gl=Math.min(...kids.map(k=>r(k).left)),gr=Math.max(...kids.map(k=>r(k).right));const cs=getComputedStyle(tb);const availL=tr.left+parseFloat(cs.paddingLeft),availR=tr.right-parseFloat(cs.paddingRight);return {viewDisp:getComputedStyle(vt).display,viewW:Math.round(vr.width),padRight:cs.paddingRight,toolsPos:getComputedStyle(tools).position,rightInset:Math.round(tr.right-vr.right),leftCenterDelta:Math.round(Math.abs((gl+gr)/2-(availL+availR)/2)),overlap:br.right>vr.left,overflow:document.documentElement.scrollWidth-innerWidth};})()`,
  );
  assert(
    "iPad mini selection toolbar keeps view toggle right-aligned with original 90px reserve",
    ipadSel.viewDisp !== "none" &&
      ipadSel.viewW > 0 &&
      !ipadSel.overlap &&
      ipadSel.padRight === "90px" &&
      ipadSel.toolsPos === "absolute" &&
      ipadSel.rightInset >= 9 &&
      ipadSel.rightInset <= 12 &&
      ipadSel.leftCenterDelta <= 4 &&
      ipadSel.overflow <= 0,
    JSON.stringify(ipadSel),
  );
  // 2h-1) 开启宽屏布局：视图切换改为紧跟动作按钮右侧（inline），整组一起居中
  await ev(
    `document.querySelector('.ssd-dp-page')?.classList.add('is-wide'); window.dispatchEvent(new Event('resize'));`,
  );
  await sleep(360);
  const ipadWideSel = await ev(
    `(()=>{const tb=document.querySelector('.ssd-dp-toolbar');const sw=document.querySelector('.ssd-dp-searchwrap');const sb=document.querySelector('.ssd-dp-selbar');const tools=tb.querySelector('.ssd-dp-tools');const vt=tb.querySelector('.ssd-dp-viewtoggle');const acts=[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')];const del=acts.find(b=>b.textContent.trim()==='删除');const r=e=>e.getBoundingClientRect();const tr=r(tb),sr=r(sw),br=r(sb),vr=r(vt),dr=r(del);const kids=[...tb.children].filter(e=>!e.hidden&&getComputedStyle(e).display!=='none'&&r(e).width>0);const gl=Math.min(...kids.map(k=>r(k).left)),gr=Math.max(...kids.map(k=>r(k).right));return {viewDisp:getComputedStyle(vt).display,viewW:Math.round(vr.width),gap:Math.round(vr.left-dr.right),overlap:dr.right>vr.left-2,afterSel:vr.left>=br.right-1,groupCenterDelta:Math.round(Math.abs((gl+gr)/2-(tr.left+tr.right)/2)),tbWidth:Math.round(tr.width),overflow:document.documentElement.scrollWidth-innerWidth,padRight:getComputedStyle(tb).paddingRight,toolsPos:getComputedStyle(tools).position};})()`,
  );
  assert(
    "iPad mini wide-layout selection toolbar keeps view toggle inline right of actions and centers the whole group",
    ipadWideSel.viewDisp !== "none" &&
      ipadWideSel.viewW > 0 &&
      !ipadWideSel.overlap &&
      ipadWideSel.afterSel &&
      ipadWideSel.gap >= 6 &&
      ipadWideSel.gap <= 16 &&
      ipadWideSel.groupCenterDelta <= 4 &&
      ipadWideSel.overflow <= 0 &&
      ipadWideSel.padRight === "10px" &&
      ipadWideSel.toolsPos === "static",
    JSON.stringify(ipadWideSel),
  );
  await ev(
    `document.querySelector('.ssd-dp-page')?.classList.remove('is-wide'); window.dispatchEvent(new Event('resize'));`,
  );
  await sleep(320);
  // 2h-2) 略窄时先隐藏右侧视图切换，搜索与多选条保持单行不内部换行
  await send("Emulation.setDeviceMetricsOverride", {
    width: 680,
    height: 1024,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(420);
  const tightSel = await ev(
    `(()=>{const tb=document.querySelector('.ssd-dp-toolbar');const sw=document.querySelector('.ssd-dp-searchwrap');const sb=document.querySelector('.ssd-dp-selbar');const vt=document.querySelector('.ssd-dp-viewtoggle');const acts=[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')];const r=e=>e.getBoundingClientRect();const tr=r(tb),sr=r(sw),br=r(sb);const tops=acts.map(b=>Math.round(r(b).top));return {cls:tb.className,display:getComputedStyle(tb).display,padRight:getComputedStyle(tb).paddingRight,viewDisp:getComputedStyle(vt).display,viewW:Math.round(r(vt).width),tbH:Math.round(tr.height),selH:Math.round(br.height),searchW:Math.round(sr.width),sameRow:Math.abs(sr.top+sr.height/2-(br.top+br.height/2))<=8,actOneRow:new Set(tops).size===1,overflow:document.documentElement.scrollWidth-innerWidth};})()`,
  );
  assert(
    "narrow selection toolbar hides view toggle first, keeps search and selection bar on one row",
    tightSel.cls.includes("is-select-tight") &&
      !tightSel.cls.includes("is-select-wrap") &&
      tightSel.viewW === 0 &&
      tightSel.padRight === "10px" &&
      tightSel.tbH <= 58 &&
      tightSel.selH <= 44 &&
      tightSel.searchW >= 118 &&
      tightSel.sameRow &&
      tightSel.actOneRow &&
      tightSel.overflow <= 0,
    JSON.stringify(tightSel),
  );
  // 2h-3) 若连隐藏视图后仍放不下，多选条换到下一行（用克隆动作撑宽模拟更多动作按钮）
  const wrapSel = await ev(
    `(()=>{const acts=document.querySelector('.ssd-dp-selacts');const first=acts?.querySelector('.ssd-dp-selact');if(acts&&first){for(let i=0;i<3;i++){acts.appendChild(first.cloneNode(true));}}window.dispatchEvent(new Event('resize'));return true;})()`,
  );
  await sleep(450);
  const wrapped = await ev(
    `(()=>{const tb=document.querySelector('.ssd-dp-toolbar');const sw=document.querySelector('.ssd-dp-searchwrap');const sb=document.querySelector('.ssd-dp-selbar');const vt=document.querySelector('.ssd-dp-viewtoggle');const r=e=>e.getBoundingClientRect();const tr=r(tb),sr=r(sw),br=r(sb);return {cls:tb.className,viewDisp:getComputedStyle(vt).display,viewW:Math.round(r(vt).width),onNextRow:br.top>=sr.bottom-1,tbH:Math.round(tr.height),selW:Math.round(br.width),overflow:document.documentElement.scrollWidth-innerWidth};})()`,
  );
  assert(
    "selection toolbar wraps the selection bar to a second row only when still too narrow",
    wrapSel &&
      wrapped.cls.includes("is-select-tight") &&
      wrapped.cls.includes("is-select-wrap") &&
      wrapped.viewW === 0 &&
      wrapped.onNextRow &&
      wrapped.overflow <= 0,
    JSON.stringify(wrapped),
  );
  await ev(
    `(()=>{document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact').forEach((b,i)=>{if(i>0)b.remove();});window.dispatchEvent(new Event('resize'));})()`,
  );
  await sleep(420);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 768,
    height: 1024,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(300);
  await ev(`document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title*="退出多选"]')?.click()`);
  await waitFor(() => ev(`document.querySelector('.ssd-dp-selbar')?.hidden === true`), 6000);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(350);

  // 3) 订阅页多选：按钮简写 推送 / 搜索 / 删除
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 5`),
    6000,
  );
  const selEmpty = await ev(
    `(()=>{const acts=[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')];const all=document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title="全选本组"]');return {acts:acts.map(b=>({t:b.textContent.trim(),d:b.disabled})),allTitle:all?.title||'',allDisabled:!!all?.disabled,selCount:document.querySelector('.ssd-dp-selcount')?.textContent||''};})()`,
  );
  assert(
    "subscription selection keeps Delete visible but disabled with no selection; select-all targets first group",
    selEmpty.acts.length === 1 &&
      selEmpty.acts[0].t === "删除" &&
      selEmpty.acts[0].d === true &&
      selEmpty.allTitle === "全选本组" &&
      !selEmpty.allDisabled &&
      selEmpty.selCount.includes("已选") &&
      selEmpty.selCount.includes("0"),
    JSON.stringify(selEmpty),
  );
  await ev(`document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title="全选本组"]')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 2`),
    6000,
  );
  const selFirstGroup = await ev(
    `(()=>({keys:[...document.querySelectorAll('.ssd-bf .sb-tile.is-selected')].map(t=>t.dataset.bfKey),title:document.querySelector('.ssd-dp-selbar .ssd-dp-selicon')?.title||'',allTitle:[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].map(b=>b.title),acts:[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].map(b=>({t:b.textContent.trim(),d:b.disabled}))}))()`,
  );
  assert(
    "select-all selects only the first non-empty group (push), then offers deselect",
    selFirstGroup.keys.length === 2 &&
      selFirstGroup.keys.includes("bf:sub:s1") &&
      selFirstGroup.keys.includes("bf:sub:s2") &&
      selFirstGroup.allTitle.includes("取消全选") &&
      selFirstGroup.acts.some((b) => b.t === "推送" && !b.d) &&
      selFirstGroup.acts.some((b) => b.t === "删除" && !b.d),
    JSON.stringify(selFirstGroup),
  );
  await ev(`document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title="取消全选"]')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 0`),
    6000,
  );
  const selCleared = await ev(
    `(()=>{const all=document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title="全选本组"]');return {allTitle:all?.title||'',del:[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].map(b=>({t:b.textContent.trim(),d:b.disabled}))};})()`,
  );
  assert(
    "second select-all click clears selection and restores disabled Delete",
    selCleared.allTitle === "全选本组" &&
      selCleared.del.length === 1 &&
      selCleared.del[0].t === "删除" &&
      selCleared.del[0].d === true,
    JSON.stringify(selCleared),
  );
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:sub:s1"] .sb-selcheck').click()`,
  );
  await sleep(120);
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:sub:s2"] .sb-selcheck').click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact').length === 2`),
    6000,
  );
  const subActs = await ev(
    `[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].map(b=>b.textContent.trim())`,
  );
  assert(
    "subs matched selection actions are 推送 / 删除",
    subActs.includes("推送") &&
      subActs.includes("删除") &&
      !subActs.includes("推送最佳") &&
      !subActs.includes("搁置"),
    JSON.stringify(subActs),
  );
  // 取消选择 s1/s2，改选 s3 检查 搜索 / 删除
  await ev(
    `[...document.querySelectorAll('.ssd-bf .sb-tile.is-selected .sb-selcheck')].forEach(x=>x.click())`,
  );
  await sleep(150);
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:sub:s3"] .sb-selcheck').click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact').length === 2`),
    6000,
  );
  const subActs2 = await ev(
    `[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].map(b=>b.textContent.trim())`,
  );
  assert(
    "subs non-matched selection actions are 搜索 / 删除",
    subActs2.includes("搜索") && subActs2.includes("删除") && !subActs2.includes("立即搜索"),
    JSON.stringify(subActs2),
  );
  // 执行 删除（无搁置功能）走 backfill_delete
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].find(b=>b.textContent.includes('删除'))?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_delete').length === 1`),
    8000,
  );
  const deleteOp = await ev(`window.__bfOps.find(x=>x.mode==='backfill_delete')?.a || null`);
  assert(
    "删除 action sends backfill_delete ids",
    deleteOp && Array.isArray(deleteOp.ids) && deleteOp.ids.includes("s3"),
    JSON.stringify(deleteOp),
  );
  await sleep(400);

  // 跨 tab 多选收敛：选中后切主 tab，多选立即关闭并清空；回到补档页不保留旧选择
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 5`),
    6000,
  );
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:sub:s3"] .sb-selcheck')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 1`),
    6000,
  );
  await ev(
    `document.querySelector('.ssd-dp-tabbar .ssd-dp-tabs:not(.ssd-dp-subtabs) .ssd-dp-tab[data-view="follow"]')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelector('.ssd-dp-tab[data-view="follow"]')?.classList.contains('on')`),
    8000,
  );
  await sleep(250);
  const crossViewFollow = await ev(
    `({selbarHidden:document.querySelector('.ssd-dp-selbar')?.hidden===true,checks:document.querySelectorAll('.sb-selcheck').length})`,
  );
  await ev(
    `document.querySelector('.ssd-dp-tabbar .ssd-dp-tabs:not(.ssd-dp-subtabs) .ssd-dp-tab[data-view="backfill"]')?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 5`), 8000);
  await sleep(250);
  const crossViewBack = await ev(
    `({selbarHidden:document.querySelector('.ssd-dp-selbar')?.hidden===true,checks:document.querySelectorAll('.ssd-bf .sb-selcheck').length,selected:document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length})`,
  );
  assert(
    "switching main tabs closes multi-select and clears selection",
    crossViewFollow.selbarHidden &&
      crossViewFollow.checks === 0 &&
      crossViewBack.selbarHidden &&
      crossViewBack.checks === 0 &&
      crossViewBack.selected === 0,
    JSON.stringify({ crossViewFollow, crossViewBack }),
  );

  // 4) 导入弹窗：带封面卡片 + 全选/勾选/导入；窄屏两列
  await ev(
    `[...document.querySelectorAll('.sb-listbar .sb-btn')].find(b=>b.textContent.includes('导入'))?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf-import-dialog .ssd-bf-imp-card').length === 3`),
    8000,
  );
  const imp = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-import-dialog');const body=d.querySelector('.ssd-modal-body');const grid=d.querySelector('.ssd-bf-import-list');const cards=[...d.querySelectorAll('.ssd-bf-imp-card')];const head=d.querySelector('.ssd-bf-import-head');const wrap=d.querySelector('.ssd-bf-import-listwrap');const bar=d.querySelector('.ssd-bf-import-bar');const all=d.querySelector('.ssd-bf-imp-all');const refresh=[...d.querySelectorAll('.ssd-bf-import-bar .sb-btn')].find(b=>b.textContent.includes('刷新'));const submit=[...d.querySelectorAll('.ssd-bf-import-bar .sb-btn')].find(b=>b.textContent.includes('导入选中'));const check=d.querySelector('.ssd-bf-imp-check');const chip=d.querySelector('.ssd-bf-imp-chip');const codeEl=d.querySelector('.ssd-bf-imp-code');const status=d.querySelector('.ssd-bf-import-head .ssd-bf-import-status');const dr=d.getBoundingClientRect();const br=bar?.getBoundingClientRect();const ar=all?.getBoundingClientRect();const rr=refresh?.getBoundingClientRect();const ur=submit?.getBoundingClientRect();return {hasAll:!!d.querySelector('.ssd-bf-import-bar .ssd-bf-imp-all input'),gridDisplay:getComputedStyle(grid).display,cards:cards.length,imgs:d.querySelectorAll('.ssd-bf-imp-cover img').length,disabled:cards.filter(c=>c.classList.contains('is-disabled')).length,chips:d.querySelectorAll('.ssd-bf-imp-chip').length,disBoxes:[...d.querySelectorAll('.ssd-bf-imp-check input')].filter(i=>i.disabled).length,coverH:Math.round(d.querySelector('.ssd-bf-imp-cover').getBoundingClientRect().height),code:cards[0]?.querySelector('.ssd-bf-imp-cover .ssd-bf-imp-code')?.textContent||'',codes:cards.map(c=>c.querySelector('.ssd-bf-imp-code')?.textContent||''),disabledLast:cards[cards.length-1]?.classList.contains('is-disabled')===true,codeInCover:!!cards[0]?.querySelector('.ssd-bf-imp-cover .ssd-bf-imp-code'),infoCode:!!cards[0]?.querySelector('.ssd-bf-imp-info .ssd-bf-imp-code'),phSvg:d.querySelectorAll('.ssd-bf-imp-ph svg').length,title:cards[0]?.querySelector('.ssd-bf-imp-title')?.textContent||'',meta:cards[0]?.querySelector('.ssd-bf-imp-meta')?.textContent||'',cast:cards[0]?.querySelector('.ssd-bf-imp-cast')?.textContent||'',statusText:status?.textContent||'',statusInHead:!!status,subtitleGone:!d.querySelector('.ssd-bf-import-head .ssd-bf-dialog-hint'),noPanel:!d.querySelector('.ssd-bf-import-panel'),noScanbar:!d.querySelector('.ssd-bf-import-scanbar'),headBorder:head?getComputedStyle(head).borderBottomWidth:'',refreshInFooter:!!refresh,refreshAfterAll:!!(all&&refresh&&all.nextElementSibling===refresh),refreshGap:all&&refresh?Math.round(refresh.getBoundingClientRect().left-all.getBoundingClientRect().right):-1,refreshH:rr?Math.round(rr.height):0,wrapBorder:wrap?getComputedStyle(wrap).borderTopWidth:'',wrapPadLeft:wrap?parseFloat(getComputedStyle(wrap).paddingLeft):0,wrapPadTop:wrap?parseFloat(getComputedStyle(wrap).paddingTop):0,wrapScroll:wrap?getComputedStyle(wrap).overflowY:'',barBorder:bar?getComputedStyle(bar).borderTopWidth:'',bodyGutter:body?getComputedStyle(body).scrollbarGutter:'',barRightGap:br?Math.round(dr.right-br.right):-1,dialogW:Math.round(dr.width),headH:head?Math.round(head.getBoundingClientRect().height):0,wrapMaxH:wrap?parseFloat(getComputedStyle(wrap).maxHeight):0,checkW:check?Math.round(parseFloat(getComputedStyle(check).width)):0,checkLeft:check?parseFloat(getComputedStyle(check).left):-1,checkTop:check?parseFloat(getComputedStyle(check).top):-1,chipFont:chip?parseFloat(getComputedStyle(chip).fontSize):99,chipRight:chip?parseFloat(getComputedStyle(chip).right):99,chipTop:chip?parseFloat(getComputedStyle(chip).top):99,codeFont:codeEl?parseFloat(getComputedStyle(codeEl).fontSize):99,codeLeft:codeEl?parseFloat(getComputedStyle(codeEl).left):99,codeBottom:codeEl?parseFloat(getComputedStyle(codeEl).bottom):99,allH:ar?Math.round(ar.height):0,submitH:ur?Math.round(ur.height):0,barAlign:!!(ar&&rr&&ur&&Math.abs(ar.top-rr.top)<=1&&Math.abs(ar.top-ur.top)<=1&&Math.abs(ar.height-rr.height)<=1&&Math.abs(ar.height-ur.height)<=1)};})()`,
  );
  assert(
    "import dialog uses card grid with covers and subscribed disabled state",
    imp.hasAll &&
      imp.gridDisplay === "grid" &&
      imp.cards === 3 &&
      imp.imgs === 2 &&
      imp.disabled === 1 &&
      imp.chips === 1 &&
      imp.disBoxes === 1 &&
      imp.coverH > 40 &&
      imp.code === "IMP-001" &&
      imp.codes.join(",") === "IMP-001,IMP-002,IMP-003" &&
      imp.disabledLast &&
      imp.codeInCover &&
      !imp.infoCode &&
      imp.phSvg === 3 &&
      imp.title === "Import One" &&
      imp.meta.includes("2026-12-10") &&
      imp.meta.includes("Studio I") &&
      imp.cast.includes("Actor A"),
    JSON.stringify(imp),
  );
  assert(
    "import dialog removes scanbar; count status replaces subtitle and refresh sits beside select-all",
    imp.subtitleGone &&
      imp.statusInHead &&
      imp.statusText === "共 3 条，可选 2 条" &&
      imp.noPanel &&
      imp.noScanbar &&
      imp.headBorder !== "" &&
      imp.headBorder !== "0px" &&
      imp.refreshInFooter &&
      imp.refreshAfterAll &&
      imp.refreshGap > 0 &&
      imp.refreshGap <= 16 &&
      imp.refreshH === 32 &&
      imp.wrapBorder === "0px" &&
      imp.wrapPadLeft > 0 &&
      imp.wrapPadTop > 0 &&
      imp.wrapScroll === "auto" &&
      imp.barBorder !== "" &&
      imp.barBorder !== "0px",
    JSON.stringify(imp),
  );
  assert(
    "import dialog body has no scrollbar gutter and footer controls align",
    imp.bodyGutter === "auto" &&
      imp.barRightGap <= 1 &&
      imp.barAlign &&
      imp.allH === 32 &&
      imp.refreshH === 32 &&
      imp.submitH === 32 &&
      imp.dialogW === 920 &&
      imp.headH <= 64 &&
      imp.wrapMaxH >= 520,
    JSON.stringify(imp),
  );
  assert(
    "import cover overlays are compact and tucked to cover edges",
    imp.checkW <= 18 &&
      imp.checkLeft <= 5 &&
      imp.checkTop <= 5 &&
      imp.chipFont <= 9.5 &&
      imp.chipRight <= 5 &&
      imp.chipTop <= 5 &&
      imp.codeFont <= 9.5 &&
      imp.codeLeft <= 3 &&
      imp.codeBottom <= 3,
    JSON.stringify(imp),
  );
  await ev(`document.querySelector('.ssd-bf-imp-card .ssd-bf-imp-check input').click()`);
  await sleep(120);
  const impOne = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-import-dialog');return {picked:d.querySelectorAll('.ssd-bf-imp-card.is-picked').length,submit:[...d.querySelectorAll('.ssd-bf-import-bar .sb-btn')].find(b=>b.textContent.includes('导入选中'))?.textContent||''};})()`,
  );
  assert(
    "import card click selects and updates submit count",
    impOne.picked === 1 && impOne.submit.includes("(1)"),
    JSON.stringify(impOne),
  );
  await ev(`document.querySelector('.ssd-bf-imp-all input').click()`);
  await sleep(150);
  const impAll = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-import-dialog');return {picked:d.querySelectorAll('.ssd-bf-imp-card.is-picked').length,submit:[...d.querySelectorAll('.ssd-bf-import-bar .sb-btn')].find(b=>b.textContent.includes('导入选中'))?.textContent||''};})()`,
  );
  assert(
    "select all picks only selectable cards (2)",
    impAll.picked === 2 && impAll.submit.includes("(2)"),
    JSON.stringify(impAll),
  );
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-import-dialog .ssd-bf-import-bar .sb-btn')].find(b=>b.textContent.includes('导入选中'))?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_import').length === 1`),
    8000,
  );
  const impOp = await ev(`window.__bfOps.find(x=>x.mode==='backfill_import')?.a || null`);
  assert(
    "import submit sends selected ids",
    impOp &&
      Array.isArray(impOp.ids) &&
      impOp.ids.length === 2 &&
      impOp.ids.includes("is1") &&
      impOp.ids.includes("is2"),
    JSON.stringify(impOp),
  );
  const impClosed = await waitFor(
    () => ev(`!document.querySelector('.ssd-bf-import-dialog')`),
    5000,
  );
  assert(
    "import dialog closes after submit",
    impClosed,
    JSON.stringify(
      await ev(
        `(()=>{const d=document.querySelector('.ssd-bf-import-dialog');return {has:!!d,ov:document.querySelectorAll('.ssd-modal-overlay').length};})()`,
      ),
    ),
  );

  // 重开导入弹窗：单次网页内复用扫描缓存不重扫；导入成功的两条在缓存中已置灰
  await ev(
    `[...document.querySelectorAll('.sb-listbar .sb-btn')].find(b=>b.textContent.includes('导入'))?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf-import-dialog .ssd-bf-imp-card').length === 3`),
    8000,
  );
  const impCached = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-import-dialog');const cards=[...(d?.querySelectorAll('.ssd-bf-imp-card')||[])];return {scans:window.__bfScans,cards:cards.length,disabled:cards.filter(c=>c.classList.contains('is-disabled')).length,disBoxes:[...(d?.querySelectorAll('.ssd-bf-imp-check input')||[])].filter(i=>i.disabled).length,allDisabled:!!d?.querySelector('.ssd-bf-imp-all input')?.disabled,status:d?.querySelector('.ssd-bf-import-status')?.textContent||''};})()`,
  );
  assert(
    "reopening import dialog reuses cached scan and marks imported rows subscribed",
    impCached.scans === 1 &&
      impCached.cards === 3 &&
      impCached.disabled === 3 &&
      impCached.disBoxes === 3 &&
      impCached.allDisabled &&
      impCached.status.includes("可选 0 条"),
    JSON.stringify(impCached),
  );

  // 刷新按钮：显式强制重扫并更新缓存
  await ev(
    `[...document.querySelectorAll('.ssd-bf-import-bar .sb-btn')].find(b=>b.textContent.includes('刷新'))?.click()`,
  );
  await waitFor(() => ev(`window.__bfScans === 2`), 8000);
  await waitFor(
    () => ev(`document.querySelector('.ssd-bf-import-status')?.textContent?.includes('可选 2 条')`),
    8000,
  );
  const impRefreshed = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-import-dialog');const cards=[...d.querySelectorAll('.ssd-bf-imp-card')];return {scans:window.__bfScans,cards:cards.length,disabled:cards.filter(c=>c.classList.contains('is-disabled')).length,status:d.querySelector('.ssd-bf-import-status')?.textContent||''};})()`,
  );
  assert(
    "import dialog refresh forces a new scan",
    impRefreshed.scans === 2 &&
      impRefreshed.cards === 3 &&
      impRefreshed.disabled === 1 &&
      impRefreshed.status.includes("可选 2 条"),
    JSON.stringify(impRefreshed),
  );
  await ev(`document.querySelector('.ssd-bf-import-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-import-dialog')`), 5000);

  // 窄屏打开导入弹窗：两列卡片
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(300);
  await ev(
    `[...document.querySelectorAll('.sb-listbar .sb-btn')].find(b=>b.textContent.includes('导入'))?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf-import-dialog .ssd-bf-imp-card').length === 3`),
    8000,
  );
  const impNarrow = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-import-dialog');const grid=d.querySelector('.ssd-bf-import-list');const r=d.getBoundingClientRect();return {cols:getComputedStyle(grid).gridTemplateColumns.split(' ').length,width:Math.round(r.width),vw:innerWidth,left:Math.round(r.left),right:Math.round(innerWidth-r.right),top:Math.round(r.top),bottom:Math.round(innerHeight-r.bottom),centered:Math.abs(r.top-(innerHeight-r.bottom))<=1,radius:getComputedStyle(d).borderRadius};})()`,
  );
  assert(
    "import card grid is 2 columns on narrow screen",
    impNarrow.cols === 2 && impNarrow.width <= impNarrow.vw,
    JSON.stringify(impNarrow),
  );
  assert(
    "narrow import dialog keeps 8px inset and auto height centered",
    impNarrow.left === 8 &&
      impNarrow.right === 8 &&
      impNarrow.top >= 8 &&
      impNarrow.bottom >= 8 &&
      impNarrow.centered &&
      impNarrow.radius === "14px",
    JSON.stringify(impNarrow),
  );
  await ev(`document.querySelector('.ssd-bf-import-dialog .ssd-modal-close')?.click()`);
  await sleep(200);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(300);

  // 5) 下载页：右侧简写 启动 / 暂停 / 移除，功能不变
  await ev(
    `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('下载'))?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelector('.sb-listbar .sb-conn')?.textContent?.includes('连接失败')`),
    8000,
  );
  await sleep(400);
  const dlInline = await ev(
    `(()=>{const head=document.querySelector('.ssd-bf-headrow');const tabs=head.querySelector('.ssd-dp-tabs');const bar=head.querySelector('.sb-listbar');const br=bar.getBoundingClientRect(),tr=tabs.getBoundingClientRect(),hr=head.getBoundingClientRect();const meta=bar.querySelector('.sb-listbar-meta');const btns=bar.querySelector('.sb-listbar-btns');const next=head.nextElementSibling;return {sameRow:Math.abs((br.top+br.height/2)-(tr.top+tr.height/2))<=2,leftGap:Math.round(br.left-tr.right),rightFlush:Math.abs(br.right-hr.right)<=1,btnsRightFlush:Math.abs(btns.getBoundingClientRect().right-br.right)<=1,panelGap:Math.round(next.getBoundingClientRect().top-hr.bottom)};})()`,
  );
  assert(
    "downloads toolbar also inline with subtabs on wide screen",
    dlInline.sameRow &&
      dlInline.leftGap >= 10 &&
      dlInline.leftGap <= 14 &&
      dlInline.rightFlush &&
      dlInline.btnsRightFlush &&
      dlInline.panelGap === 14,
    JSON.stringify(dlInline),
  );
  const dl = await ev(
    `(()=>{const btns=[...document.querySelectorAll('.sb-listbar .sb-btn')].map(b=>({text:b.textContent.trim(),disabled:b.disabled,hasIcon:!!b.querySelector('svg')}));return {conn:document.querySelector('.sb-conn')?.textContent.trim()||'',btns};})()`,
  );
  assert(
    "downloads right buttons are 启动 / 暂停 / 移除 with icons",
    dl.btns.length === 3 &&
      dl.btns.every((b) => b.hasIcon && !b.disabled) &&
      dl.btns[0].text === "启动" &&
      dl.btns[1].text === "暂停" &&
      dl.btns[2].text === "移除",
    JSON.stringify(dl.btns),
  );
  assert(
    "qBittorrent connection error reason is translated to Chinese",
    dl.conn.includes("qBittorrent 连接失败：地址未填写") && !dl.conn.includes("URL is empty"),
    JSON.stringify(dl.conn),
  );

  // 5a) 待关联：组图标/状态胶囊用 link 图标；卡片和弹窗都有手动「关联」按钮
  const dlAwait = await ev(
    `(()=>{const g=[...document.querySelectorAll('.ssd-bf .sb-group')].find(x=>x.querySelector('.sb-gh-name')?.textContent.includes('待关联'));const card=[...(g?.querySelectorAll('.sb-tile')||[])].find(t=>t.textContent.includes('ABC-003'));const pill=card?.querySelector('.sb-pill svg')?.innerHTML||'';const btns=[...(card?.querySelectorAll('.sb-tile-foot button')||[])].map(b=>({text:b.textContent.trim(),title:b.title,ico:!!b.querySelector('.sb-ico svg')}));return {ghHtml:g?.querySelector('.sb-gh .sb-ico svg')?.innerHTML||'',pill,btns};})()`,
  );
  assert(
    "awaiting group/status use link icon and card has manual link button",
    dlAwait.ghHtml.includes("M6.6 9.4") &&
      dlAwait.pill.includes("M6.6 9.4") &&
      dlAwait.btns.some((b) => b.text === "关联" && b.ico),
    JSON.stringify(dlAwait),
  );
  const dlBadLink = await ev(
    `(()=>{const g=[...document.querySelectorAll('.ssd-bf .sb-group')].find(x=>x.querySelector('.sb-gh-name')?.textContent.includes('待关联'));const card=[...(g?.querySelectorAll('.sb-tile')||[])].find(t=>t.textContent.includes('ABC-005'));const pill=card?.querySelector('.sb-pill');return {pill:pill?.textContent.trim()||'',cls:pill?.className||'',svg:pill?.querySelector('svg')?.innerHTML||'',btns:[...(card?.querySelectorAll('.sb-tile-foot button')||[])].map(b=>b.textContent.trim())};})()`,
  );
  assert(
    "link-failed pill uses red link icon (not triangle) and card offers retry link",
    dlBadLink.pill === "关联失败" &&
      dlBadLink.cls.includes("is-h-re") &&
      dlBadLink.svg.includes("M6.6 9.4") &&
      !dlBadLink.svg.includes("M8 2.8 14 13H2z") &&
      dlBadLink.btns.includes("重试关联"),
    JSON.stringify(dlBadLink),
  );
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf .sb-tile')].find(t=>t.textContent.includes('ABC-003'))?.querySelector('.sb-tile-title')?.click()`,
  );
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--dl .sb-dl-state')`),
    6000,
  );
  await sleep(150);
  const dlAwaitModal = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-download-dialog');const btns=[...d.querySelectorAll('.sb-dl-foot .sb-btn')].map(b=>b.textContent.trim());return {code:d.querySelector('.sb-modal-code')?.textContent||'',btns};})()`,
  );
  assert(
    "awaiting download modal offers manual link and delete buttons",
    dlAwaitModal.code.includes("ABC-003") &&
      dlAwaitModal.btns.includes("关联") &&
      dlAwaitModal.btns.includes("删除") &&
      dlAwaitModal.btns.includes("打开场景"),
    JSON.stringify(dlAwaitModal),
  );
  // 等待关联下载弹窗：点「删除」弹出确认框，取消不删除，弹窗保留
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-download-dialog .sb-dl-foot .sb-btn')].find(b=>b.textContent.trim()==='删除')?.click()`,
  );
  const dlAwaitDelConfirm = await waitFor(
    () =>
      ev(
        `(()=>{const c=document.querySelector('.ssd-bf-confirm');return c&&c.textContent.includes('只删除插件任务')?c.textContent:'';})()`,
      ),
    3000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-bf-confirm .sb-btn')].find(b=>b.textContent.trim()==='取消')?.click()`,
  );
  await sleep(160);
  const dlAwaitAfterCancel = await ev(
    `({ops:window.__bfOps.filter(x=>x.mode==='backfill_delete').length,modal:!!document.querySelector('.ssd-bf-download-dialog .sb-modal--dl')})`,
  );
  assert(
    "awaiting download modal delete asks confirmation and cancel keeps modal",
    typeof dlAwaitDelConfirm === "string" &&
      dlAwaitDelConfirm.includes("删除这个任务") &&
      dlAwaitDelConfirm.includes("不会删除磁盘文件") &&
      dlAwaitAfterCancel.ops === 0 &&
      dlAwaitAfterCancel.modal,
    JSON.stringify({ dlAwaitDelConfirm, dlAwaitAfterCancel }),
  );
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-download-dialog .sb-dl-foot .sb-btn')].find(b=>b.textContent.trim()==='关联')?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_import').length === 1`),
    8000,
  );
  const dlAwaitOp = await ev(`window.__bfOps.find(x=>x.mode==='backfill_import')?.a||null`);
  assert(
    "manual link sends backfill_import with sceneId only",
    dlAwaitOp && dlAwaitOp.sceneId === "s3" && !Array.isArray(dlAwaitOp.ids),
    JSON.stringify(dlAwaitOp),
  );
  await sleep(350);
  await ev(`document.querySelector('.ssd-bf-download-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-download-dialog')`), 5000);

  // 5b) 下载卡片点击 → 下载详情弹窗
  await ev(
    `window.__bfOps=[]; document.querySelector('.sb-tile[data-bf-key="bf:dl:s1"] .sb-tile-title')?.click()`,
  );
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--dl .sb-dl-pct')`),
    6000,
  );
  await sleep(200);
  const dlModal = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-download-dialog');return {code:d.querySelector('.sb-modal-code')?.textContent||'',pct:d.querySelector('.sb-dl-pct')?.textContent||'',bar:!!d.querySelector('.sb-bar--lg i'),name:d.querySelector('.sb-dl-name')?.textContent||'',btns:[...d.querySelectorAll('.sb-dl-foot .sb-btn')].map(b=>b.textContent.trim())};})()`,
  );
  assert(
    "clicking download card opens SB download modal with pct/bar/actions",
    dlModal.code.includes("ABC-001") &&
      dlModal.pct.trim() === "42%" &&
      dlModal.bar &&
      dlModal.name.includes("ABC-001.1080p") &&
      dlModal.btns.includes("暂停") &&
      dlModal.btns.includes("删除") &&
      !dlModal.btns.includes("移除任务") &&
      dlModal.btns.includes("打开场景"),
    JSON.stringify(dlModal),
  );
  // 下载中详情「删除」：提示会连同磁盘文件一起删，取消后不删除且弹窗保留
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-download-dialog .sb-dl-foot .sb-btn')].find(b=>b.textContent.trim()==='删除')?.click()`,
  );
  const dlLiveDelConfirm = await waitFor(
    () =>
      ev(
        `(()=>{const c=document.querySelector('.ssd-bf-confirm');return c&&c.textContent.includes('删除任务并删除文件')?c.textContent:'';})()`,
      ),
    3000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-bf-confirm .sb-btn')].find(b=>b.textContent.trim()==='取消')?.click()`,
  );
  await sleep(160);
  const dlLiveAfterCancel = await ev(
    `({ops:window.__bfOps.filter(x=>x.mode==='backfill_delete').length,modal:!!document.querySelector('.ssd-bf-download-dialog .sb-modal--dl')})`,
  );
  assert(
    "downloading download modal delete warns files are deleted and cancel keeps modal",
    typeof dlLiveDelConfirm === "string" &&
      dlLiveDelConfirm.includes("同时删除磁盘文件") &&
      dlLiveAfterCancel.ops === 0 &&
      dlLiveAfterCancel.modal,
    JSON.stringify({ dlLiveDelConfirm, dlLiveAfterCancel }),
  );
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-download-dialog .sb-dl-foot .sb-btn')].find(b=>b.textContent.trim()==='暂停')?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_torrent').length === 1`),
    8000,
  );
  const dlPauseOp = await ev(`window.__bfOps.find(x=>x.mode==='backfill_torrent')?.a||null`);
  assert(
    "download modal pause sends backfill_torrent pause for that scene",
    dlPauseOp &&
      dlPauseOp.action === "pause" &&
      Array.isArray(dlPauseOp.ids) &&
      dlPauseOp.ids.length === 1 &&
      dlPauseOp.ids[0] === "s1",
    JSON.stringify(dlPauseOp),
  );
  await sleep(500);
  await ev(`document.querySelector('.ssd-bf-download-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-download-dialog')`), 5000);

  // 5b-2) 下载弹窗任务丢失：两枚徽章同行对齐且都有图标
  await ev(
    `[...document.querySelectorAll('.ssd-bf .sb-tile')].find(t=>t.textContent.includes('ABC-004'))?.querySelector('.sb-tile-title')?.click()`,
  );
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--dl .sb-dl-state')`),
    6000,
  );
  await sleep(150);
  const dlMissingRow = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-download-dialog');const row=d.querySelector('.sb-dl-state');const pills=[...row.querySelectorAll('.sb-pill')].map(p=>{const r=p.getBoundingClientRect();return {t:p.textContent.trim(),ico:!!p.querySelector('.sb-ico svg'),top:Math.round(r.top),h:Math.round(r.height)};});return {align:getComputedStyle(row).alignItems,pills};})()`,
  );
  assert(
    "download modal lost-task badges align on one row with matching height and icons",
    dlMissingRow.align === "center" &&
      dlMissingRow.pills.length === 2 &&
      dlMissingRow.pills.some((p) => p.t.includes("任务丢失")) &&
      dlMissingRow.pills.some((p) => p.t.includes("下载器里没有这个任务")) &&
      dlMissingRow.pills.every((p) => p.ico) &&
      Math.abs(dlMissingRow.pills[0].top - dlMissingRow.pills[1].top) <= 1 &&
      Math.abs(dlMissingRow.pills[0].h - dlMissingRow.pills[1].h) <= 1,
    JSON.stringify(dlMissingRow),
  );
  await ev(`document.querySelector('.ssd-bf-download-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-download-dialog')`), 5000);

  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.sb-listbar .sb-btn')].find(b=>b.textContent.trim()==='暂停')?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_torrent').length === 1`),
    8000,
  );
  const pauseOp = await ev(`window.__bfOps.find(x=>x.mode==='backfill_torrent')?.a || null`);
  assert(
    "暂停 bulk still sends pause action with live ids",
    pauseOp && pauseOp.action === "pause" && Array.isArray(pauseOp.ids) && pauseOp.ids.length === 2,
    JSON.stringify(pauseOp),
  );
  await sleep(400);

  // 下载多选：始终显示删除（空选置灰）；全选首位组；同组给组动作，跨组只留删除
  const dlSelState = `(()=>({acts:[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].map(b=>({t:b.textContent.trim(),d:b.disabled})),allTitle:[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].map(b=>b.title),sel:[...document.querySelectorAll('.ssd-bf .sb-tile.is-selected')].map(t=>t.dataset.bfKey)}))()`;
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-selcheck').length === 5`), 6000);
  const dlSelEmpty = await ev(dlSelState);
  assert(
    "downloads selection keeps Delete visible but disabled with no selection and all-select targets first group",
    dlSelEmpty.acts.length === 1 &&
      dlSelEmpty.acts[0].t === "删除" &&
      dlSelEmpty.acts[0].d === true &&
      dlSelEmpty.allTitle.includes("全选本组"),
    JSON.stringify(dlSelEmpty),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].find(b=>b.title==='全选本组')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 1`),
    6000,
  );
  const dlSelFirst = await ev(dlSelState);
  assert(
    "downloads all-select picks only the first non-collapsed group (downloading) and offers Pause + Delete",
    dlSelFirst.sel.length === 1 &&
      dlSelFirst.sel[0] === "bf:dl:s1" &&
      dlSelFirst.allTitle.some((x) => x.includes("取消全选")) &&
      dlSelFirst.acts.some((b) => b.t === "暂停" && !b.d) &&
      dlSelFirst.acts.some((b) => b.t === "删除" && !b.d),
    JSON.stringify(dlSelFirst),
  );
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:dl:s2"] .sb-selcheck')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact').length === 1`),
    6000,
  );
  const dlSelMixed = await ev(dlSelState);
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].find(b=>b.textContent.trim()==='删除')?.click()`,
  );
  const dlSelMixedConfirm = await waitFor(
    () =>
      ev(
        `(()=>{const c=document.querySelector('.ssd-bf-confirm');return c&&c.textContent.includes('同时删除磁盘文件')?c.textContent:'';})()`,
      ),
    3000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-bf-confirm .sb-btn')].find(b=>b.textContent.trim()==='取消')?.click()`,
  );
  await sleep(150);
  const dlSelMixedCancel = await ev(
    `({ops:window.__bfOps.filter(x=>x.mode==='backfill_delete').length,sel:document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length})`,
  );
  assert(
    "mixed downloads groups only expose Delete; confirm warns files and cancel keeps selection",
    dlSelMixed.acts.length === 1 &&
      dlSelMixed.acts[0].t === "删除" &&
      !dlSelMixed.acts[0].d &&
      typeof dlSelMixedConfirm === "string" &&
      dlSelMixedCancel.ops === 0 &&
      dlSelMixedCancel.sel === 2,
    JSON.stringify({ dlSelMixed, dlSelMixedConfirm, dlSelMixedCancel }),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-bf .sb-tile.is-selected .sb-selcheck')].forEach(x=>x.click())`,
  );
  await sleep(180);
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:dl:s3"] .sb-selcheck')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 1`),
    6000,
  );
  const dlSelAwait = await ev(dlSelState);
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:dl:s3"] .sb-selcheck')?.click()`,
  );
  await sleep(120);
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:dl:s5"] .sb-selcheck')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 1`),
    6000,
  );
  const dlSelLinkFail = await ev(dlSelState);
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:dl:s5"] .sb-selcheck')?.click()`,
  );
  await sleep(120);
  await ev(
    `document.querySelector('.ssd-bf .sb-tile[data-bf-key="bf:dl:s4"] .sb-selcheck')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 1`),
    6000,
  );
  const dlSelFailed = await ev(dlSelState);
  assert(
    "same-group downloads selection exposes that group's action plus Delete",
    dlSelAwait.acts.map((b) => b.t).join("/") === "关联/删除" &&
      dlSelLinkFail.acts.map((b) => b.t).join("/") === "重试关联/删除" &&
      dlSelFailed.acts.map((b) => b.t).join("/") === "重试/删除",
    JSON.stringify({ dlSelAwait, dlSelLinkFail, dlSelFailed }),
  );
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(250);

  // 5c) 记录卡片点击 → 记录详情弹窗
  await ev(
    `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('记录'))?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length >= 2`), 8000);
  await sleep(300);
  const histGridGreen = await ev(
    `(()=>{const t=document.querySelector('.ssd-bf .sb-tile');const p=t?.querySelector('.sb-shot .sb-pill.is-h-gr');const gr=t?getComputedStyle(t).getPropertyValue('--bf-gr').trim():'';const probe=document.createElement('span');probe.style.color=gr;document.body.appendChild(probe);const tokenRgb=getComputedStyle(probe).color;probe.remove();return {cover: p?getComputedStyle(p).color:'',tokenRgb,cls:p?.className||''};})()`,
  );
  assert(
    "history grid linked pill uses same green token as list (not grass green)",
    histGridGreen.cover !== "" &&
      histGridGreen.cover === histGridGreen.tokenRgb &&
      histGridGreen.cover !== "rgb(169, 186, 90)" &&
      histGridGreen.cls.includes("is-h-gr"),
    JSON.stringify(histGridGreen),
  );
  const histInline = await ev(
    `(()=>{const head=document.querySelector('.ssd-bf-headrow');const tabs=head.querySelector('.ssd-dp-tabs');const bar=head.querySelector('.sb-listbar');const br=bar.getBoundingClientRect(),tr=tabs.getBoundingClientRect(),hr=head.getBoundingClientRect();const meta=bar.querySelector('.sb-listbar-meta');const seg=meta?.querySelector('.sb-seg');const ms=meta?getComputedStyle(meta):null;const ss=seg?getComputedStyle(seg):null;const next=head.nextElementSibling;return {sameRow:Math.abs((br.top+br.height/2)-(tr.top+tr.height/2))<=2,leftGap:Math.round(br.left-tr.right),rightFlush:Math.abs(br.right-hr.right)<=1,metaBw:ms?ms.borderTopWidth:'',metaPad:ms?ms.padding:'',segBw:ss?ss.borderTopWidth:'',segLeftGap:Math.round(seg.getBoundingClientRect().left-br.left),panelGap:Math.round(next.getBoundingClientRect().top-hr.bottom)};})()`,
  );
  assert(
    "history filter sits inline with subtabs and does not double-wrap the segment",
    histInline.sameRow &&
      histInline.leftGap >= 10 &&
      histInline.leftGap <= 14 &&
      histInline.rightFlush &&
      histInline.metaBw === "0px" &&
      histInline.metaPad === "0px" &&
      histInline.segBw === "1px" &&
      histInline.segLeftGap === 0 &&
      histInline.panelGap === 14,
    JSON.stringify(histInline),
  );
  await ev(`document.querySelector('.ssd-bf .sb-tile .sb-tile-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--history')`),
    6000,
  );
  await sleep(200);
  const histModal = await ev(
    `(()=>{const d=document.querySelector('.ssd-bf-download-dialog .sb-modal--history');const link=d.querySelector('.sb-dl-foot a');return {code:d.querySelector('.sb-modal-code')?.textContent||'',title:d.querySelector('.sb-modal-title')?.textContent||'',href:link?link.getAttribute('href'):'',badge:d.querySelector('.sb-dl-nums')?.textContent||'',btns:[...d.querySelectorAll('.sb-dl-foot .sb-btn')].map(b=>b.textContent.trim())};})()`,
  );
  assert(
    "clicking history card opens SB history modal with scene link and delete-record button",
    histModal.code.includes("ABC-003") &&
      histModal.title.includes("Scene Three") &&
      histModal.href === "/scenes/s3" &&
      histModal.badge !== "" &&
      histModal.btns.includes("删除记录"),
    JSON.stringify(histModal),
  );
  await ev(`document.querySelector('.ssd-bf-download-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-download-dialog')`), 5000);

  // 记录子 tab 多选：全部=所有结果仅删除（只选已删除时多出重新订阅）；已关联仅删除；已删除=删除/重新订阅
  const histSelState = `(()=>({acts:[...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].map(b=>({t:b.textContent.trim(),d:b.disabled})),allTitle:[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].map(b=>b.title),sel:document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length,checks:document.querySelectorAll('.ssd-bf .sb-selcheck').length}))()`;
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 3`),
    6000,
  );
  const histSelEmpty = await ev(histSelState);
  assert(
    "history selection keeps Delete visible but disabled with no selection and all-select is page scope",
    histSelEmpty.acts.length === 1 &&
      histSelEmpty.acts[0].t === "删除" &&
      histSelEmpty.acts[0].d === true &&
      histSelEmpty.allTitle.includes("全选本页"),
    JSON.stringify(histSelEmpty),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].find(b=>b.title==='全选本页')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 3`),
    6000,
  );
  const histSelAllMixed = await ev(histSelState);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].find(b=>b.title==='取消全选')?.click()`,
  );
  await sleep(160);
  await ev(`document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title*="退出多选"]')?.click()`);
  await waitFor(() => ev(`document.querySelector('.ssd-dp-selbar')?.hidden === true`), 5000);

  await ev(`document.querySelector('.ssd-bf .sb-seg [data-kind="linked"]')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 2`), 6000);
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 2`),
    6000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].find(b=>b.title==='全选本页')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 2`),
    6000,
  );
  const histSelLinked = await ev(histSelState);
  await ev(`document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title*="退出多选"]')?.click()`);
  await waitFor(() => ev(`document.querySelector('.ssd-dp-selbar')?.hidden === true`), 5000);

  await ev(`document.querySelector('.ssd-bf .sb-seg [data-kind="deleted"]')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 1`), 6000);
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 1`),
    6000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].find(b=>b.title==='全选本页')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 1`),
    6000,
  );
  const histSelDeleted = await ev(histSelState);
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].find(b=>b.textContent.trim()==='重新订阅')?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_resubscribe').length === 1`),
    8000,
  );
  await waitFor(() => ev(`document.querySelector('.ssd-dp-selbar')?.hidden === true`), 6000);
  const histResubOp = await ev(
    `window.__bfOps.find(x=>x.mode==='backfill_resubscribe')?.a?.item?.code || ''`,
  );

  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile .sb-selcheck').length === 1`),
    6000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar .ssd-dp-selicon')].find(b=>b.title==='全选本页')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-bf .sb-tile.is-selected').length === 1`),
    6000,
  );
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-dp-selacts .ssd-dp-selact')].find(b=>b.textContent.trim()==='删除')?.click()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-bf-confirm')`), 3000);
  const histSelDelConfirm = await ev(
    `document.querySelector('.ssd-bf-confirm')?.textContent || ''`,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-bf-confirm .sb-btn')].find(b=>b.textContent.trim()==='删除')?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_history_delete').length === 1`),
    8000,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 0`), 8000);
  const histSelDelOp = await ev(
    `window.__bfOps.find(x=>x.mode==='backfill_history_delete')?.a?.item?.code || ''`,
  );
  await ev(`document.querySelector('.ssd-bf .sb-seg [data-kind="all"]')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 2`), 6000);
  assert(
    "history multi-select actions follow subtab/selected kinds: all mixed -> Delete only, linked -> Delete only, deleted -> Resubscribe + Delete",
    histSelAllMixed.acts.length === 1 &&
      histSelAllMixed.acts[0].t === "删除" &&
      !histSelAllMixed.acts[0].d &&
      histSelAllMixed.allTitle.some((x) => x.includes("取消全选")) &&
      histSelLinked.acts.length === 1 &&
      histSelLinked.acts[0].t === "删除" &&
      !histSelLinked.acts[0].d &&
      histSelDeleted.acts.map((b) => b.t).join("/") === "重新订阅/删除" &&
      histSelDeleted.acts.every((b) => !b.d) &&
      typeof histSelDelConfirm === "string" &&
      histSelDelConfirm.includes("删除这条记录") &&
      histResubOp === "OLD-009" &&
      histSelDelOp === "OLD-009",
    JSON.stringify({
      histSelAllMixed,
      histSelLinked,
      histSelDeleted,
      histResubOp,
      histSelDelOp,
      histSelDelConfirm,
    }),
  );

  // 记录列表：每行都有删除记录动作（有/无其他动作），共用同一动作列宽，状态与徽章列不因动作数不同产生偏移
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-row--hist').length >= 2`), 6000);
  await sleep(250);
  const histList = await ev(
    `(()=>{const rows=[...document.querySelectorAll('.ssd-bf .sb-row--hist')];return rows.map(r=>{const o=r.querySelector('.sb-row-others')?.getBoundingClientRect();const s=r.querySelector('.sb-row-state')?.getBoundingClientRect();const a=r.querySelector('.sb-row-act');const first=a?.firstElementChild;const actEls=[...(a?.children||[])];const t=r.querySelector('.sb-row-title');return {title:t?.textContent||'',acts:a?.children.length||0,othersLeft:o?Math.round(o.left):0,stateLeft:s?Math.round(s.left):0,stateColor:r.querySelector('.sb-row-state .sb-pill.is-h-gr')?getComputedStyle(r.querySelector('.sb-row-state .sb-pill.is-h-gr')).color:'',actTag:first?.tagName||'',actTitle:first?.getAttribute('title')||'',actIcon:first?.classList.contains('sb-icb')&&!!first.querySelector('.sb-ico svg')||false,del:actEls.some(b=>b.getAttribute('title')==='删除记录'&&b.classList.contains('sb-icb')&&!!b.querySelector('.sb-ico svg')),titleTrigger:t?.classList.contains('is-open-trigger')||false,mainTrigger:r.querySelector('.sb-row-main')?.classList.contains('is-open-trigger')||false};});})()`,
  );
  assert(
    "history list rows expose delete-record action and keep badge/state columns aligned; actions are icon-only; green matches grid",
    histList.length >= 2 &&
      histList.every((r) => r.del) &&
      histList.some((r) => r.acts === 1) &&
      histList.some((r) => r.acts >= 2) &&
      Math.max(...histList.map((r) => r.othersLeft)) -
        Math.min(...histList.map((r) => r.othersLeft)) <=
        1 &&
      Math.max(...histList.map((r) => r.stateLeft)) -
        Math.min(...histList.map((r) => r.stateLeft)) <=
        1 &&
      histList.some(
        (r) => r.acts >= 2 && r.actTag === "A" && r.actTitle === "打开场景" && r.actIcon,
      ) &&
      histList.every((r) => r.actIcon && r.actTitle !== "") &&
      histList.every((r) => r.stateColor === "" || r.stateColor === histGridGreen.cover) &&
      histList.every((r) => r.titleTrigger && !r.mainTrigger),
    JSON.stringify(histList),
  );
  await ev(`document.querySelector('.ssd-bf .sb-row--hist .sb-row-main')?.click()`);
  await sleep(250);
  const histRowBodyOpened = await ev(`!!document.querySelector('.ssd-bf-download-dialog')`);
  await ev(`document.querySelector('.ssd-bf .sb-row--hist .sb-row-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--history')`),
    6000,
  );
  const histRowTitleOpened = await ev(
    `!!document.querySelector('.ssd-bf-download-dialog .sb-modal--history')`,
  );
  assert(
    "history list row opens only from title, not from body area",
    !histRowBodyOpened && histRowTitleOpened,
    JSON.stringify({ histRowBodyOpened, histRowTitleOpened }),
  );
  await ev(`document.querySelector('.ssd-bf-download-dialog .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-download-dialog')`), 5000);
  await sleep(200);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-row--hist').length === 0`), 6000);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('订阅'))?.click()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-bf .sb-listbar--wide')`), 6000);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(350);
  const barNarrow = await ev(
    `(()=>{const bar=document.querySelector('.ssd-bf .sb-listbar--wide');const head=bar.closest('.ssd-bf-headrow');const tabs=head.querySelector('.ssd-dp-tabs');const meta=bar.querySelector('.sb-listbar-meta');const btns=bar.querySelector('.sb-listbar-btns');const cs=e=>{const s=getComputedStyle(e);return {bg:s.backgroundColor,bw:s.borderTopWidth,pad:s.padding}};const br=bar.getBoundingClientRect(),tr=tabs.getBoundingClientRect(),hr=head.getBoundingClientRect();const next=head.nextElementSibling;return {bar:cs(bar),meta:cs(meta),btns:cs(btns),below:br.top>=tr.bottom,fullRow:Math.abs(br.width-hr.width)<=1,panelGap:Math.round(next.getBoundingClientRect().top-hr.bottom),headWrap:getComputedStyle(head).flexWrap,overflow:document.documentElement.scrollWidth-innerWidth};})()`,
  );
  assert(
    "narrow toolbar drops to its own full-width row with one merged border",
    barNarrow.bar.bw === "1px" &&
      barNarrow.bar.bg !== "rgba(0, 0, 0, 0)" &&
      barNarrow.meta.bw === "0px" &&
      barNarrow.btns.bw === "0px" &&
      barNarrow.meta.bg === "rgba(0, 0, 0, 0)" &&
      barNarrow.btns.bg === "rgba(0, 0, 0, 0)" &&
      barNarrow.below &&
      barNarrow.fullRow &&
      barNarrow.panelGap === 14 &&
      barNarrow.headWrap === "wrap" &&
      barNarrow.overflow <= 0,
    JSON.stringify(barNarrow),
  );
  const gridMobile = await ev(
    `(()=>{const g=[...document.querySelectorAll('.ssd-bf .sb-cards')].find(x=>x.querySelector('.sb-tile'));if(!g)return null;const orig=g.dataset.csize;const fs=(n)=>n?parseFloat(getComputedStyle(n).fontSize):0;const sizes={};for(const v of ['0','1','2']){g.dataset.csize=v;const tile=g.querySelector('.sb-tile');const t=tile?.getBoundingClientRect();const title=tile?.querySelector('.sb-tile-title');const badge=tile?.querySelector('.sb-score .sb-badge');const btn=tile?.querySelector('.sb-tile-foot .sb-btn');const lab=btn?.querySelector('.sb-btn-t');sizes[v]={cols:getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length,w:Math.round(t?.width||0),titleFs:fs(title),badgeFs:fs(badge),badgeH:Math.round(badge?.getBoundingClientRect().height||0),bodyPadL:parseFloat(getComputedStyle(tile.querySelector('.sb-tile-body')).paddingLeft||0),footPadL:parseFloat(getComputedStyle(tile.querySelector('.sb-tile-foot')).paddingLeft||0),btnW:Math.round(btn?.getBoundingClientRect().width||0),btnH:Math.round(btn?.getBoundingClientRect().height||0),labelDisplay:lab?getComputedStyle(lab).display:'',labelText:lab?.textContent||'',btnTitle:btn?.title||'',btnAria:btn?.getAttribute('aria-label')||'',btnIco:!!btn?.querySelector('.sb-ico svg')};}g.dataset.csize=orig;return {orig,sizes};})()`,
  );
  assert(
    "narrow backfill grid adapts to all three card sizes with 3/2/1 columns and scaled typography; small hides foot button labels",
    gridMobile &&
      gridMobile.orig === "1" &&
      gridMobile.sizes["0"].cols === 3 &&
      gridMobile.sizes["1"].cols === 2 &&
      gridMobile.sizes["2"].cols === 1 &&
      gridMobile.sizes["0"].w < gridMobile.sizes["1"].w &&
      gridMobile.sizes["1"].w < gridMobile.sizes["2"].w &&
      gridMobile.sizes["0"].titleFs === 12 &&
      gridMobile.sizes["1"].titleFs === 13 &&
      gridMobile.sizes["2"].titleFs === 15 &&
      gridMobile.sizes["0"].badgeFs === 9 &&
      gridMobile.sizes["1"].badgeFs === 9.5 &&
      gridMobile.sizes["2"].badgeFs === 10.5 &&
      gridMobile.sizes["0"].badgeH < gridMobile.sizes["1"].badgeH &&
      gridMobile.sizes["1"].badgeH < gridMobile.sizes["2"].badgeH &&
      gridMobile.sizes["0"].btnW === 26 &&
      gridMobile.sizes["0"].btnH === 26 &&
      gridMobile.sizes["0"].bodyPadL === 6 &&
      gridMobile.sizes["0"].footPadL === 6 &&
      gridMobile.sizes["0"].bodyPadL < gridMobile.sizes["1"].bodyPadL &&
      gridMobile.sizes["0"].labelDisplay === "none" &&
      gridMobile.sizes["0"].labelText !== "" &&
      gridMobile.sizes["0"].btnTitle === gridMobile.sizes["0"].labelText &&
      gridMobile.sizes["0"].btnAria === gridMobile.sizes["0"].labelText &&
      gridMobile.sizes["0"].btnIco &&
      gridMobile.sizes["1"].labelDisplay !== "none" &&
      gridMobile.sizes["2"].labelDisplay !== "none",
    JSON.stringify(gridMobile),
  );
  const narrowCover = await ev(
    `(()=>{const t=[...document.querySelectorAll('.ssd-bf .sb-cards .sb-tile')].find(x=>x.querySelector('.sb-shot .sb-pill')&&x.querySelector('.sb-shot-code')&&x.querySelector('.sb-shot-date'));if(!t)return null;const c=e=>e?getComputedStyle(e):null;const p=c(t.querySelector('.sb-shot .sb-pill')),code=c(t.querySelector('.sb-shot-code')),d=c(t.querySelector('.sb-shot-date'));return {pillLeft:p.left,pillTop:p.top,codeLeft:code.left,codeBottom:code.bottom,dateRight:d.right,dateBottom:d.bottom};})()`,
  );
  assert(
    "narrow compact cover badges sit closer to cover edges (2px inset, 1px bottom)",
    narrowCover &&
      narrowCover.pillLeft === "2px" &&
      narrowCover.pillTop === "2px" &&
      narrowCover.codeLeft === "2px" &&
      narrowCover.codeBottom === "1px" &&
      narrowCover.dateRight === "2px" &&
      narrowCover.dateBottom === "1px",
    JSON.stringify(narrowCover),
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(300);
  const gridDesktop = await ev(
    `(()=>{const g=[...document.querySelectorAll('.ssd-bf .sb-cards')].find(x=>x.querySelector('.sb-tile'));if(!g)return null;const orig=g.dataset.csize;const fs=(n)=>n?parseFloat(getComputedStyle(n).fontSize):0;const sizes={};for(const v of ['0','1','2']){g.dataset.csize=v;const tile=g.querySelector('.sb-tile');const t=tile?.getBoundingClientRect();const title=tile?.querySelector('.sb-tile-title');const badge=tile?.querySelector('.sb-score .sb-badge');const btn=tile?.querySelector('.sb-tile-foot .sb-btn');const lab=btn?.querySelector('.sb-btn-t');sizes[v]={cols:getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length,w:Math.round(t?.width||0),titleFs:fs(title),badgeFs:fs(badge),badgeH:Math.round(badge?.getBoundingClientRect().height||0),btnW:Math.round(btn?.getBoundingClientRect().width||0),labelDisplay:lab?getComputedStyle(lab).display:'',btnTitle:btn?.title||'',btnAria:btn?.getAttribute('aria-label')||'',btnIco:!!btn?.querySelector('.sb-ico svg')};}g.dataset.csize=orig;return {orig,sizes};})()`,
  );
  assert(
    "desktop backfill grid adapts to all three card sizes with scaled typography; small foot button is icon-only",
    gridDesktop &&
      gridDesktop.sizes["0"].w < gridDesktop.sizes["1"].w &&
      gridDesktop.sizes["1"].w < gridDesktop.sizes["2"].w &&
      gridDesktop.sizes["0"].titleFs === 12 &&
      gridDesktop.sizes["1"].titleFs === 13 &&
      gridDesktop.sizes["2"].titleFs === 15 &&
      gridDesktop.sizes["0"].badgeFs === 9.5 &&
      gridDesktop.sizes["1"].badgeFs === 10.5 &&
      gridDesktop.sizes["2"].badgeFs === 12 &&
      gridDesktop.sizes["0"].badgeH < gridDesktop.sizes["1"].badgeH &&
      gridDesktop.sizes["1"].badgeH < gridDesktop.sizes["2"].badgeH &&
      gridDesktop.sizes["0"].btnW === 26 &&
      gridDesktop.sizes["0"].labelDisplay === "none" &&
      gridDesktop.sizes["0"].btnTitle !== "" &&
      gridDesktop.sizes["0"].btnAria === gridDesktop.sizes["0"].btnTitle &&
      gridDesktop.sizes["0"].btnIco &&
      gridDesktop.sizes["1"].labelDisplay !== "none" &&
      gridDesktop.sizes["2"].labelDisplay !== "none",
    JSON.stringify(gridDesktop),
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(300);
  const narrow = await ev(
    `(()=>{const c=document.querySelector('.ssd-dp-capgroup');const t=document.querySelector('.ssd-dp-tab[data-view="backfill"]');return {capDisplay:getComputedStyle(c).display,tabDisplay:getComputedStyle(t).display};})()`,
  );
  assert(
    "narrow hides capsule and keeps backfill tab",
    narrow.capDisplay === "none" && narrow.tabDisplay !== "none",
    JSON.stringify(narrow),
  );

  // 窄屏补档详情 / 下载 / 记录弹窗：统一 8px 近边留白 + 高度随内容/居中；详情关闭钮贴窗口右上角
  await send("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 667,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(320);
  await ev(`document.querySelector('.ssd-bf .sb-tile .sb-tile-title')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-bf-detail-dialog .sb-modal')`), 6000);
  await sleep(250);
  const detailNarrow = await ev(`(()=>{
    const d=document.querySelector('.ssd-bf-detail-dialog');
    const body=d.querySelector(':scope > .ssd-modal-body');
    const inner=d.querySelector('.sb-modal');
    const close=d.querySelector(':scope > .ssd-modal-close');
    const cover=d.querySelector('.sb-modal-shot');
    const head=d.querySelector('.sb-modal-head');
    const r=d.getBoundingClientRect(), br=body.getBoundingClientRect(), ir=inner.getBoundingClientRect(), cr=close.getBoundingClientRect(), cvr=cover.getBoundingClientRect();
    const overflowing=body.scrollHeight>body.clientHeight+1;
    const scrollers=[...d.querySelectorAll('*')].filter(e=>{const s=getComputedStyle(e);return /(auto|scroll)/.test(s.overflowY)&&e.scrollHeight>e.clientHeight+1;}).length;
    return {
      left:Math.round(r.left), right:Math.round(innerWidth-r.right), top:Math.round(r.top), bottom:Math.round(innerHeight-r.bottom),
      centered:Math.abs(r.top-(innerHeight-r.bottom))<=1, radius:getComputedStyle(d).borderRadius,
      closeW:Math.round(cr.width), closeH:Math.round(cr.height), closeBg:getComputedStyle(close).backgroundColor,
      closeBorderW:getComputedStyle(close).borderTopWidth,
      closeBorderColor:getComputedStyle(close).borderTopColor,
      overCover:cr.left>=cvr.left-1&&cr.right<=cvr.right+1&&cr.top>=cvr.top-1&&cr.bottom<=cvr.bottom+1,
      overlapCover:!(cr.right<=cvr.left||cr.left>=cvr.right||cr.bottom<=cvr.top||cr.top>=cvr.bottom),
      overlapW:Math.max(0,Math.min(cr.right,cvr.right)-Math.max(cr.left,cvr.left)),
      overlapH:Math.max(0,Math.min(cr.bottom,cvr.bottom)-Math.max(cr.top,cvr.top)),
      coverBelowClose:cvr.top>=cr.bottom,
      headPadTop:getComputedStyle(head).paddingTop,
      nearWindowCorner:Math.abs(cr.top-(r.top+6))<=1&&Math.abs(cr.right-(r.right-6))<=1,
      closeRect:{l:Math.round(cr.left),t:Math.round(cr.top),r:Math.round(cr.right),b:Math.round(cr.bottom)},
      coverRect:{l:Math.round(cvr.left),t:Math.round(cvr.top),r:Math.round(cvr.right),b:Math.round(cvr.bottom)},
      bodyW:Math.round(br.width), bodyClientW:body.clientWidth, bodyScrollH:body.scrollHeight, bodyClientH:body.clientHeight,
      innerH:Math.round(ir.height), innerW:Math.round(ir.width), gutter:getComputedStyle(body).scrollbarGutter,
      bodyOverflowY:getComputedStyle(body).overflowY, bodyScrollbar:getComputedStyle(body).scrollbarWidth, innerOverflow:getComputedStyle(inner).overflow,
      scrollers,
      headPadRight:getComputedStyle(head).paddingRight,
      innerFills:overflowing||Math.abs(ir.bottom-br.bottom)<=1, overflowing
    };
  })()`);
  assert(
    "narrow detail modal uses full height with 8px edges, single outer scrollbar, and semi-transparent bordered 26px close at window top-right",
    detailNarrow.left === 8 &&
      detailNarrow.right === 8 &&
      detailNarrow.top === 8 &&
      detailNarrow.bottom === 8 &&
      detailNarrow.centered &&
      detailNarrow.radius === "14px" &&
      detailNarrow.closeW === 26 &&
      detailNarrow.closeH === 26 &&
      detailNarrow.closeBg === "rgba(0, 0, 0, 0.26)" &&
      detailNarrow.closeBorderW === "1px" &&
      detailNarrow.closeBorderColor !== "rgba(0, 0, 0, 0)" &&
      detailNarrow.nearWindowCorner &&
      detailNarrow.overlapCover &&
      detailNarrow.overlapW >= 14 &&
      detailNarrow.overlapW <= 22 &&
      detailNarrow.overlapH >= 14 &&
      detailNarrow.overlapH <= 22 &&
      !detailNarrow.coverBelowClose &&
      detailNarrow.headPadTop === "14px" &&
      detailNarrow.headPadRight === "14px" &&
      detailNarrow.bodyOverflowY === "auto" &&
      detailNarrow.bodyScrollbar === "none" &&
      detailNarrow.innerOverflow === "hidden" &&
      detailNarrow.scrollers === 1 &&
      detailNarrow.bodyScrollH > detailNarrow.bodyClientH + 1 &&
      detailNarrow.innerFills,
    JSON.stringify(detailNarrow),
  );
  await ev(`document.querySelector('.ssd-bf-detail-dialog > .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-detail-dialog')`), 5000);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(280);

  const modalEdgeProbe = (sel) => `(()=>{
    const d=document.querySelector(${JSON.stringify(sel)});
    if(!d) return null;
    const body=d.querySelector(':scope > .ssd-modal-body');
    const inner=d.querySelector('.sb-modal');
    const r=d.getBoundingClientRect(), br=body.getBoundingClientRect(), ir=inner.getBoundingClientRect();
    const overflowing=body.scrollHeight>body.clientHeight+1;
    return {
      left:Math.round(r.left), right:Math.round(innerWidth-r.right), top:Math.round(r.top), bottom:Math.round(innerHeight-r.bottom),
      centered:Math.abs(r.top-(innerHeight-r.bottom))<=1, radius:getComputedStyle(d).borderRadius,
      innerFills:overflowing||Math.abs(ir.bottom-br.bottom)<=1, overflowing
    };
  })()`;
  const edgeOk = (m) =>
    m &&
    m.left === 8 &&
    m.right === 8 &&
    m.top >= 8 &&
    m.bottom >= 8 &&
    m.centered &&
    m.radius === "14px" &&
    m.innerFills;

  await ev(
    `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('下载'))?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length >= 2`), 8000);
  await sleep(250);
  await ev(`document.querySelector('.ssd-bf .sb-tile .sb-tile-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--dl')`),
    6000,
  );
  await sleep(200);
  const dlNarrow = await ev(modalEdgeProbe(".ssd-bf-download-dialog"));
  assert(
    "narrow download modal sits 8px from edges with auto height and no bottom sheet",
    edgeOk(dlNarrow),
    JSON.stringify(dlNarrow),
  );
  await ev(`document.querySelector('.ssd-bf-download-dialog > .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-download-dialog')`), 5000);

  await ev(
    `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('记录'))?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length >= 2`), 8000);
  await sleep(250);
  await ev(`document.querySelector('.ssd-bf .sb-tile .sb-tile-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--history')`),
    6000,
  );
  await sleep(200);
  const histNarrow = await ev(modalEdgeProbe(".ssd-bf-download-dialog"));
  assert(
    "narrow history modal sits 8px from edges with auto height and no bottom sheet",
    edgeOk(histNarrow),
    JSON.stringify(histNarrow),
  );
  await ev(`document.querySelector('.ssd-bf-download-dialog > .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-bf-download-dialog')`), 5000);

  // 窄屏记录列表：动作列仅 27px 图标，内容区用满右侧，不再空出约 1/3
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-row--hist').length >= 2`), 6000);
  await sleep(250);
  const histListNarrow = await ev(
    `(()=>{const rows=[...document.querySelectorAll('.ssd-bf .sb-row--hist')];const vw=innerWidth;return {vw,overflow:document.documentElement.scrollWidth-innerWidth,rows:rows.map(r=>{const cs=getComputedStyle(r);const rr=r.getBoundingClientRect();const main=r.querySelector('.sb-row-main')?.getBoundingClientRect();const acts=r.querySelector('.sb-row-act')?.getBoundingClientRect();const actEls=[...(r.querySelector('.sb-row-act')?.children||[])];const contentRight=rr.right-parseFloat(cs.paddingRight);return {title:r.querySelector('.sb-row-title')?.textContent||'',rowW:Math.round(rr.width),contentRight:Math.round(contentRight),mainRight:Math.round(main?.right||0),mainW:Math.round(main?.width||0),actsW:Math.round(acts?.width||0),actsRight:Math.round(acts?.right||0),actsLeft:Math.round(acts?.left||0),actsCount:actEls.length,allIcons:actEls.every(x=>x.classList.contains('sb-icb')&&!!x.querySelector('svg')&&x.textContent.trim()===''),inRow:actEls.every(x=>x.getBoundingClientRect().right<=rr.right+1)};})};})()`,
  );
  assert(
    "narrow history list uses icon actions and fills width without the empty right third",
    histListNarrow.overflow <= 0 &&
      histListNarrow.rows.length >= 2 &&
      histListNarrow.rows.some((r) => r.actsCount > 0) &&
      histListNarrow.rows.every(
        (r) =>
          r.actsW > 0 &&
          r.actsW <= (r.actsCount === 1 ? 28 : 62) &&
          Math.abs(r.actsRight - r.contentRight) <= 1 &&
          r.mainRight < r.actsLeft &&
          r.actsLeft - r.mainRight >= 8 &&
          r.actsLeft - r.mainRight <= 14 &&
          r.mainW >= 150 &&
          r.allIcons &&
          r.inRow,
      ),
    JSON.stringify(histListNarrow),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-row--hist').length === 0`), 6000);

  // 窄屏下载页连接文案只留「已连接」（圆形状态点保留）
  await ev(`window.__bfConnOk=true; window.dispatchEvent(new Event("visibilitychange"))`);
  await sleep(300);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('下载'))?.click()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.sb-listbar .sb-conn.is-ok')`), 6000);
  await sleep(250);
  const connNarrow = await ev(
    `(()=>{const c=document.querySelector('.sb-listbar .sb-conn');const full=c?.querySelector('.sb-conn-full');const short=c?.querySelector('.sb-conn-short');const dot=c?.querySelector('.sb-dot');const r=e=>{const b=e?.getBoundingClientRect();return b?{w:Math.round(b.width),h:Math.round(b.height),d:getComputedStyle(e).display}:null;};return {cls:c?.className||'',inner:c?.innerText.trim()||'',full:r(full),short:r(short),dot:r(dot),dotBg:dot?getComputedStyle(dot).backgroundColor:''};})()`,
  );
  assert(
    "narrow downloads connection text simplifies to 已连接 and keeps status dot",
    connNarrow.cls.includes("is-ok") &&
      connNarrow.inner === "已连接" &&
      connNarrow.full?.d === "none" &&
      connNarrow.short?.d !== "none" &&
      connNarrow.dot !== null &&
      connNarrow.dot.w > 0 &&
      connNarrow.dot.h > 0 &&
      connNarrow.dotBg !== "rgba(0, 0, 0, 0)",
    JSON.stringify(connNarrow),
  );

  // 记录删除：卡片有删除记录按钮；弹窗删除走确认 → backfill_history_delete → 列表刷新减少 1 条
  await ev(
    `[...document.querySelectorAll('.ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('记录'))?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length >= 2`), 8000);
  await sleep(250);
  const histCardDel = await ev(
    `(()=>{const t=document.querySelector('.ssd-bf .sb-tile');const b=[...t.querySelectorAll('.sb-tile-foot button')].find(x=>x.title==='删除记录');return {has:!!b,ico:!!b?.querySelector('.sb-ico svg'),cls:b?.className||''};})()`,
  );
  assert(
    "history grid card exposes icon delete-record button",
    histCardDel.has && histCardDel.ico && histCardDel.cls.includes("hv-warn"),
    JSON.stringify(histCardDel),
  );
  await ev(`document.querySelector('.ssd-bf .sb-tile .sb-tile-title')?.click()`);
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-bf-download-dialog .sb-modal--history')`),
    6000,
  );
  await ev(
    `window.__bfOps=[]; [...document.querySelectorAll('.ssd-bf-download-dialog .sb-dl-foot .sb-btn')].find(b=>b.textContent.trim()==='删除记录')?.click()`,
  );
  const histConfirm = await waitFor(
    () =>
      ev(
        `(()=>{const c=document.querySelector('.ssd-bf-confirm');return c&&c.textContent.includes('只从「记录」里移除')?c.textContent:'';})()`,
      ),
    3000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-bf-confirm .sb-btn')].find(b=>b.textContent.trim()==='删除')?.click()`,
  );
  await waitFor(
    () => ev(`window.__bfOps.filter(x=>x.mode==='backfill_history_delete').length === 1`),
    8000,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-bf .sb-tile').length === 1`), 8000);
  const histDeleted = await ev(
    `({op:window.__bfOps.find(x=>x.mode==='backfill_history_delete')?.a?.item||null,modal:!!document.querySelector('.ssd-bf-download-dialog'),tiles:document.querySelectorAll('.ssd-bf .sb-tile').length})`,
  );
  assert(
    "history modal delete confirms and removes only that record",
    typeof histConfirm === "string" &&
      histConfirm.includes("删除这条记录") &&
      histDeleted.op?.code === "ABC-003" &&
      !histDeleted.modal &&
      histDeleted.tiles === 1,
    JSON.stringify({ histConfirm, histDeleted }),
  );

  // ── 115：发现页工具条 / 浮窗 / 详情翻页 / 性别徽章 / 移动端吸顶与标签面板避让 ──
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.navigate", {
    url: "http://localhost:9999/plugins/stashDiscover?view=latest",
  });
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length >= 2`), 25000);
  await sleep(350);

  const hoverCardBadge = async (which) => {
    const synthHover = async () => {
      for (let i = 0; i < 3; i++) {
        await ev(
          `(()=>{const cards=[...document.querySelectorAll('.ssd-scene-card')].filter(c=>c.querySelector('.tag-count button')&&c.querySelector('.performer-count button'));const c=cards.find(c=>{const r=c.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;})||cards[0];const b=c?.querySelector('.${which}-count button');if(!b)return;for(const el of [b,b.parentElement]){if(!el)continue;for(const t of ['pointerover','pointerenter','mouseover','mouseenter'])el.dispatchEvent(new MouseEvent(t,{bubbles:true,clientX:50,clientY:50}));}})()`,
        );
        await sleep(350);
        if (await ev(`!!document.querySelector('.popover.hover-popover-content')`)) return;
      }
    };
    const rect = await ev(
      `(()=>{const cards=[...document.querySelectorAll('.ssd-scene-card')].filter(c=>c.querySelector('.tag-count button')&&c.querySelector('.performer-count button'));const c=cards.find(c=>{const r=c.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;})||cards[0];const b=c?.querySelector('.${which}-count button');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()`,
    );
    if (!rect) throw new Error("card badge missing: " + which);
    if (rect.w <= 0 || rect.h <= 0) {
      // 某些主题会隐藏原生计数按钮；直接派发 hover 事件仍可验证浮窗内容。
      await synthHover();
      return;
    }
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y });
    await sleep(350);
    if (!(await ev(`!!document.querySelector('.popover.hover-popover-content')`))) {
      await synthHover();
    }
  };
  await hoverCardBadge("tag");
  const tagPop = await ev(
    `(()=>{const p=document.querySelector('.popover.hover-popover-content');return p?{cls:p.className,tags:p.querySelectorAll('.tag-item').length,arrow:!!p.querySelector('.ssd-hover-arrow'),inBody:p.parentElement===document.body}:null;})()`,
  );
  await ev(`document.querySelector('.popover.hover-popover-content')?.click()`);
  await sleep(150);
  const tagPopNoOpen = await ev(`!document.querySelector('.ssd-scene-dialog')`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
  await waitFor(() => ev(`!document.querySelector('.popover.hover-popover-content')`), 2500);
  await sleep(250);
  await hoverCardBadge("performer");
  const perfPop = await ev(
    `(()=>{const p=document.querySelector('.popover.hover-popover-content');if(!p)return null;const row=p.querySelector('.performer-tag-container');const pic=row?.querySelector('.performer-tag');const name=row?.querySelector('.tag-item');const pr=pic?.getBoundingClientRect();const nr=name?.getBoundingClientRect();const rem=[...p.querySelectorAll(':scope > .tag-item')];const rr=rem[0]?.getBoundingClientRect();const rr2=rem[1]?.getBoundingClientRect();const pb=p.getBoundingClientRect();const cs=getComputedStyle(p);const contentBottom=Math.max(nr?.bottom??pb.top,...[...p.querySelectorAll('.tag-item')].map(x=>x.getBoundingClientRect().bottom));return {cls:p.className,tags:p.querySelectorAll('.tag-item').length,rows:p.querySelectorAll('.performer-tag-container').length,imgs:[...p.querySelectorAll('.performer-tag img')].map(i=>i.getAttribute('src')||''),arrow:!!p.querySelector('.ssd-hover-arrow'),display:cs.display,rowDisplay:row?getComputedStyle(row).display:'',localW:nr?Math.round(nr.width):0,remoteW:rr?Math.round(rr.width):0,remoteGap:rr&&rr2?Math.round(rr2.left-rr.right):-1,gapBelow:nr?Math.round(pb.bottom-contentBottom):999,imgH:pr?Math.round(pr.height):0,vertical:!!pr&&!!nr&&nr.top>=pr.bottom-1,avatarAbove:!!pr&&!!nr&&Math.abs((pr.left+pr.width/2)-(nr.left+nr.width/2))<8};})()`,
  );
  await ev(`document.querySelector('.popover.hover-popover-content')?.click()`);
  await sleep(150);
  const perfPopNoOpen = await ev(`!document.querySelector('.ssd-scene-dialog')`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
  await sleep(260);
  assert(
    "scene card tag/performer badges open original hover popovers (tag items, local avatar rows, arrow) without opening dialog",
    tagPop &&
      tagPop.cls.includes("hover-popover-content") &&
      tagPop.tags > 0 &&
      tagPop.arrow &&
      tagPop.inBody &&
      tagPopNoOpen &&
      perfPop &&
      perfPop.cls.includes("hover-popover-content") &&
      perfPop.tags > 0 &&
      perfPop.rows > 0 &&
      perfPop.imgs.some((x) => x.includes("/performer/")) &&
      perfPop.arrow &&
      perfPopNoOpen &&
      perfPop.vertical &&
      perfPop.avatarAbove &&
      perfPop.display === "block" &&
      perfPop.rowDisplay === "inline-block" &&
      perfPop.imgH >= 90 &&
      perfPop.imgH <= 110 &&
      perfPop.localW > 0 &&
      perfPop.gapBelow <= 12 &&
      (perfPop.remoteGap === -1 || (perfPop.remoteGap >= 8 && perfPop.remoteGap <= 12)),
    JSON.stringify({ tagPop, tagPopNoOpen, perfPop, perfPopNoOpen }),
  );

  // 卡片演员浮窗点击本地头像 → 演员钻取；返回恢复原视图 / 页码 / 滚动位置
  await ev(`window.scrollTo(0, 320)`);
  await sleep(220);
  const beforeDrillScroll = await ev(`window.scrollY`);
  await hoverCardBadge("performer");
  await ev(
    `(()=>{const p=document.querySelector('.popover.hover-popover-content');const img=p?.querySelector('.performer-tag-container img');img?.click();})()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-performer-drill')`), 8000);
  await sleep(220);
  const drillState = await ev(
    `({drill:!!document.querySelector('.ssd-dp-performer-drill'),name:document.querySelector('.ssd-dp-pfname')?.textContent||'',back:!!document.querySelector('.ssd-dp-pfhead .ssd-dp-extbtn')})`,
  );
  await ev(`document.querySelector('.ssd-dp-pfhead .ssd-dp-extbtn')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 8000);
  await sleep(320);
  const afterDrillScroll = await ev(`window.scrollY`);
  const afterDrillView = await ev(`document.querySelector('.ssd-dp-tab.on')?.dataset.view||''`);
  assert(
    "card popover local avatar opens performer drill and back restores view/page/scroll",
    drillState.drill &&
      drillState.name !== "" &&
      drillState.back &&
      afterDrillView === "latest" &&
      Math.abs(afterDrillScroll - beforeDrillScroll) <= 4,
    JSON.stringify({ drillState, beforeDrillScroll, afterDrillScroll, afterDrillView }),
  );

  // 再次打开同一本地演员钻取页：命中本地缓存时必须立刻带出别名/国旗等本地详情（不能第二次丢失）
  await hoverCardBadge("performer");
  await ev(
    `(()=>{const p=document.querySelector('.popover.hover-popover-content');const img=p?.querySelector('.performer-tag-container img');img?.click();})()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-performer-drill')`), 8000);
  await sleep(260);
  const drillSecond = await ev(
    `(()=>{const d=document.querySelector('.ssd-dp-performer-drill');if(!d)return null;const alias=d.querySelector('.ssd-dp-pfalias');const flag=d.querySelector('.ssd-dp-pfflag');return {drill:!!d,alias:alias?.textContent.trim()||'',flagShown:flag?getComputedStyle(flag).display!=='none'&&flag.style.display!=='none':false};})()`,
  );
  const genderLineAlign = await ev(
    `(()=>{const line=document.querySelector('.ssd-dp-performer-drill .ssd-dp-pfgender');if(!line)return null;const parts=[...line.querySelectorAll('.ssd-dp-pfpart, .ssd-dp-pfsep')];const ys=parts.map(p=>{const r=p.getBoundingClientRect();return r.top+r.height/2;});return {display:getComputedStyle(line).display,n:parts.length,spread:ys.length?Math.max(...ys)-Math.min(...ys):999,texts:parts.map(p=>p.textContent.trim())};})()`,
  );
  assert(
    "reopening performer drill reads local library details directly and gender meta line is vertically centered",
    drillSecond &&
      drillSecond.drill &&
      drillSecond.alias !== "" &&
      drillSecond.flagShown &&
      genderLineAlign &&
      genderLineAlign.display === "flex" &&
      genderLineAlign.n >= 2 &&
      genderLineAlign.spread <= 1.5,
    JSON.stringify({ drillSecond, genderLineAlign }),
  );
  await ev(`document.querySelector('.ssd-dp-pfhead .ssd-dp-extbtn')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 8000);
  await sleep(280);

  await ev(
    `(()=>{const c=[...document.querySelectorAll('.ssd-scene-card')].find(c=>c.querySelector('.performer-count button'));c?.querySelector('.card-section-title')?.click();})()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-scene-dialog')`), 6000);
  await sleep(260);
  const sceneDlg = await ev(
    `(()=>{const d=document.querySelector('.ssd-scene-dialog');const close=d.querySelector('.ssd-modal-close');const cs=getComputedStyle(close);const modal=d.getBoundingClientRect();const navs=[...d.parentElement.querySelectorAll('.ssd-modal-nav')].map(b=>({cls:b.className,disp:getComputedStyle(b).display,dis:b.disabled,rect:b.getBoundingClientRect().toJSON()}));const hint=d.querySelector('.ssd-modal-navhint');const sections=[...d.querySelectorAll('.ssd-modal-section')];const acts=d.querySelector('.ssd-modal-acts');const title=d.querySelector('.ssd-modal-title');const ar=acts?.getBoundingClientRect();const tr=title?.getBoundingClientRect();const panel=d.querySelector('.ssd-dg-panel');const metaItem=d.querySelector('.ssd-meta-item');const pillMap={ 'pf-f':'rgb(255, 105, 180)','pf-m':'rgb(65, 105, 225)','pf-tf':'rgb(221, 160, 221)','pf-tm':'rgb(221, 160, 221)','pf-nb':'rgb(32, 201, 151)','pf-u':'rgb(108, 117, 125)'};const pills=[...d.querySelectorAll('.ssd-pill-performer')].map(p=>{const cls=Object.keys(pillMap).find(k=>p.classList.contains(k))||'';return {cls,bg:getComputedStyle(p).backgroundColor,color:getComputedStyle(p).color,txt:p.textContent.trim(),hasDot:!!p.querySelector('.ssd-pill-dot')};});const probe=d.querySelector('.ssd-pill-row')?d.querySelector('.ssd-pill-row').appendChild(Object.assign(document.createElement('span'),{className:'ssd-pill ssd-pill-performer is-local'})):null;const probeLink=probe?probe.appendChild(Object.assign(document.createElement('span'),{className:'ssd-pill-link'})):null;const pr=probe?.getBoundingClientRect(),lr=probeLink?.getBoundingClientRect(),ls=probeLink?getComputedStyle(probeLink):null;const linkIcon=pr&&lr&&ls?{top:ls.top,left:ls.left,relT:Math.round((lr.top-pr.top)*10)/10,relL:Math.round((lr.left-pr.left)*10)/10,pointer:ls.pointerEvents,color:ls.color,w:ls.width,h:ls.height}:null;probe?.remove();const actualLocal=d.querySelector('.ssd-pill-performer .ssd-pill-link');const linkPath=actualLocal?.querySelector('svg path')?.getAttribute('d')||'';const linkViewBox=actualLocal?.querySelector('svg')?.getAttribute('viewBox')||'';const bodyEl=d.querySelector('.ssd-modal-body');return {title:d.querySelector('.ssd-modal-title')?.textContent.trim()||'',titlePadR:title?getComputedStyle(title).paddingRight:'',bodyGutter:bodyEl?getComputedStyle(bodyEl).scrollbarGutter:'',sectionPad:[...sections].map(x=>getComputedStyle(x).paddingLeft+'/'+getComputedStyle(x).paddingRight),panelPad:panel?getComputedStyle(panel).paddingLeft+'/'+getComputedStyle(panel).paddingRight:'',closeBg:cs.backgroundColor,closeBorder:cs.borderTopColor,closeStroke:getComputedStyle(close.querySelector('svg')).strokeWidth,navs,modal:{left:modal.left,right:modal.right},hint:hint?.textContent||'',pills,pillMap,linkIcon,linkPath,linkViewBox,actsTitleGap:ar&&tr?Math.round((tr.top-ar.bottom)*10)/10:null,sectionBorder:sections[0]?getComputedStyle(sections[0]).borderBottomWidth:'',panelBorder:panel?getComputedStyle(panel).borderTopWidth:'',metaBorder:metaItem?getComputedStyle(metaItem).borderTopWidth:''};})()`,
  );
  const firstDlgTitle = sceneDlg.title;
  assert(
    "scene dialog close button keeps translucent bg with clearer border/x; performer pills are fully gender-colored",
    sceneDlg.title !== "" &&
      sceneDlg.closeBg !== "rgba(0, 0, 0, 0)" &&
      /[\/,]\s?0\.(?:3[0-9]|[4-8][0-9]?|9)\)/.test(sceneDlg.closeBg) &&
      /[\/,]\s?0\.(?:3[8-9]|[4-9]\d*)\)/.test(sceneDlg.closeBorder) &&
      sceneDlg.closeStroke === "2.1px" &&
      sceneDlg.pills.length > 0 &&
      sceneDlg.pills.every(
        (p) =>
          !p.hasDot &&
          p.cls !== "" &&
          p.bg === sceneDlg.pillMap[p.cls] &&
          p.color === "rgb(255, 255, 255)",
      ),
    JSON.stringify(sceneDlg),
  );
  assert(
    "scene dialog restores original section divider, action-title spacing, and bordered info panels",
    sceneDlg.actsTitleGap !== null &&
      sceneDlg.actsTitleGap >= 31 &&
      sceneDlg.actsTitleGap <= 36 &&
      sceneDlg.sectionBorder === "1px" &&
      sceneDlg.panelBorder === "1px" &&
      sceneDlg.metaBorder === "1px",
    JSON.stringify({
      actsTitleGap: sceneDlg.actsTitleGap,
      sectionBorder: sceneDlg.sectionBorder,
      panelBorder: sceneDlg.panelBorder,
      metaBorder: sceneDlg.metaBorder,
    }),
  );
  // 详情弹窗字重对齐原版：元信息 500 / 普通标签 500 / 演员名 600 / 简介常规 400
  const sceneDlgWeights = await ev(
    `(()=>{const d=document.querySelector('.ssd-scene-dialog');if(!d)return null;const row=d.querySelector('.ssd-pill-row');const mk=(cls,parent)=>{const s=document.createElement('span');s.className=cls;parent.appendChild(s);return s;};const meta=mk('ssd-meta-value',d);const tag=mk('ssd-pill',row||d);const perf=mk('ssd-pill ssd-pill-performer',row||d);const syn=mk('ssd-synopsis-text',d);const w={meta:getComputedStyle(meta).fontWeight,tag:getComputedStyle(tag).fontWeight,perf:getComputedStyle(perf).fontWeight,syn:getComputedStyle(syn).fontWeight};meta.remove();tag.remove();perf.remove();syn.remove();return w;})()`,
  );
  assert(
    "scene dialog font weights match original: meta 500, tag pill 500, performer pill 600, synopsis 400",
    sceneDlgWeights &&
      sceneDlgWeights.meta === "500" &&
      sceneDlgWeights.tag === "500" &&
      sceneDlgWeights.perf === "600" &&
      sceneDlgWeights.syn === "400",
    JSON.stringify(sceneDlgWeights),
  );
  assert(
    "scene dialog local performer link icon is a paperclip at top:-4px/left:-5px with 16px glyph",
    sceneDlg.linkIcon &&
      sceneDlg.linkIcon.top === "-4px" &&
      sceneDlg.linkIcon.left === "-5px" &&
      sceneDlg.linkIcon.relT >= -4.5 &&
      sceneDlg.linkIcon.relT <= -2.5 &&
      sceneDlg.linkIcon.relL >= -5.5 &&
      sceneDlg.linkIcon.relL <= -3.5 &&
      sceneDlg.linkIcon.pointer === "none" &&
      /^rgb\(/.test(sceneDlg.linkIcon.color) &&
      sceneDlg.linkIcon.w === "16px" &&
      sceneDlg.linkIcon.h === "16px" &&
      sceneDlg.linkPath.includes("m21.44 11.05") &&
      sceneDlg.linkViewBox === "0 0 24 24",
    JSON.stringify({
      linkIcon: sceneDlg.linkIcon,
      linkPath: sceneDlg.linkPath,
      linkViewBox: sceneDlg.linkViewBox,
    }),
  );
  assert(
    "scene dialog uses full content width on the right: no title right padding, no reserved scrollbar gutter, symmetric section/panel paddings",
    sceneDlg.titlePadR === "0px" &&
      sceneDlg.bodyGutter === "auto" &&
      sceneDlg.sectionPad.length > 0 &&
      sceneDlg.sectionPad.every((p) => p === "20px/20px") &&
      sceneDlg.panelPad === "12px/12px",
    JSON.stringify({
      titlePadR: sceneDlg.titlePadR,
      bodyGutter: sceneDlg.bodyGutter,
      sectionPad: sceneDlg.sectionPad,
      panelPad: sceneDlg.panelPad,
    }),
  );
  // 演员名字可点击：原版浮动头像卡（头像框 + 角标），点击外部收起
  await ev(
    `(()=>{const pills=[...document.querySelectorAll('.ssd-scene-dialog .ssd-pill-performer')];const local=pills.find(p=>p.querySelector('.ssd-pill-link'));(local||pills[0])?.click();})()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-performer-card')`), 3000);
  await waitFor(() => ev(`!!document.querySelector('.ssd-performer-card .ssd-perf-avatar')`), 5000);
  const floatingPerf = await ev(
    `(()=>{const c=document.querySelector('.ssd-performer-card');if(!c)return null;const w=c.querySelector('.ssd-perf-avatar-wrap');const img=w?.querySelector('img');const r=w?.getBoundingClientRect();return {exists:true,w:r?.width||0,h:r?.height||0,hasImg:!!img,src:img?.getAttribute('src')||'',age:!!c.querySelector('.ssd-perf-age'),flag:!!c.querySelector('.ssd-perf-flag')};})()`,
  );
  await ev(`document.querySelector('.ssd-modal-title')?.click()`);
  await sleep(160);
  const floatingPerfClosed = await ev(`!document.querySelector('.ssd-performer-card')`);
  assert(
    "scene dialog performer names open original floating avatar card and dismiss on outside click",
    floatingPerf &&
      floatingPerf.exists &&
      Math.round(floatingPerf.w) === 96 &&
      Math.round(floatingPerf.h) === 144 &&
      floatingPerf.hasImg &&
      floatingPerf.age &&
      floatingPerf.flag &&
      floatingPerfClosed,
    JSON.stringify({ floatingPerf, floatingPerfClosed }),
  );
  assert(
    "scene dialog exposes desktop prev/next arrows outside the modal plus keyboard/slide hint",
    sceneDlg.navs.length === 2 &&
      sceneDlg.navs[0].disp !== "none" &&
      sceneDlg.navs[1].disp !== "none" &&
      sceneDlg.navs[0].dis === true &&
      sceneDlg.navs[1].dis === false &&
      sceneDlg.navs[0].rect.right <= sceneDlg.modal.left + 1 &&
      sceneDlg.navs[1].rect.left >= sceneDlg.modal.right - 1 &&
      /1 \/ \d+/.test(sceneDlg.hint),
    JSON.stringify({ navs: sceneDlg.navs, modal: sceneDlg.modal, hint: sceneDlg.hint }),
  );
  await ev(`document.querySelector('.ssd-modal-nav-next')?.click()`);
  await waitFor(
    () =>
      ev(
        `(()=>{const t=document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim()||'';return t!==''&&t!==${JSON.stringify(firstDlgTitle)};})()`,
      ),
    5000,
  );
  const navNextState = await ev(
    `(()=>({title:document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim()||'',hint:document.querySelector('.ssd-scene-dialog .ssd-modal-navhint')?.textContent||'',dialogs:document.querySelectorAll('.ssd-scene-dialog').length}))()`,
  );
  assert(
    "scene dialog next arrow switches to the adjacent scene without stacking dialogs",
    navNextState.title !== "" &&
      navNextState.title !== firstDlgTitle &&
      /2 \/ \d+/.test(navNextState.hint) &&
      navNextState.dialogs === 1,
    JSON.stringify(navNextState),
  );
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft" });
  await waitFor(
    () =>
      ev(
        `document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim() === ${JSON.stringify(firstDlgTitle)}`,
      ),
    5000,
  );
  const navKeyState = await ev(
    `(()=>({title:document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim()||'',hint:document.querySelector('.ssd-scene-dialog .ssd-modal-navhint')?.textContent||''}))()`,
  );
  assert(
    "scene dialog ArrowLeft keyboard shortcut navigates back",
    navKeyState.title === firstDlgTitle && /1 \/ \d+/.test(navKeyState.hint),
    JSON.stringify(navKeyState),
  );
  // 找资源：挂载搜索区自动聚焦不抢滚动（preventScroll），滚动容器平滑滚到搜索状态
  const findScroll = await ev(
    `(async()=>{const d=document.querySelector('.ssd-scene-dialog');const body=d.querySelector('.ssd-modal-body');const btn=[...d.querySelectorAll('.ssd-modal-acts button')].find(b=>b.textContent.includes('找资源'));if(!btn||!body)return null;body.scrollTop=0;const samples=[];btn.click();const immediate=Math.round(body.scrollTop);const sbtn=d.querySelector('.ssd-search-bar .ssd-dp-btn');const input=d.querySelector('.ssd-search-input');if(!sbtn||!input)return null;const autoSearching=sbtn.textContent.trim();for(let i=0;i<45;i++){await new Promise(r=>requestAnimationFrame(r));samples.push(Math.round(body.scrollTop));}for(let i=0;i<100&&sbtn.disabled;i++)await new Promise(r=>setTimeout(r,30));const autoAfter=sbtn.textContent.trim();input.value='XYZ-123';sbtn.click();const manualSearching=sbtn.textContent.trim();for(let i=0;i<100&&sbtn.disabled;i++)await new Promise(r=>setTimeout(r,30));const manualAfter=sbtn.textContent.trim();return {immediate,samples,focused:document.activeElement?.classList.contains('ssd-search-input')||false,mounted:!!d.querySelector('.ssd-search-bar'),max:body.scrollHeight-body.clientHeight,autoSearching,autoAfter,manualSearching,manualAfter};})()`,
  );
  const findMid = findScroll
    ? findScroll.samples.filter((v) => v > 0 && v < Math.max(...findScroll.samples)).length
    : 0;
  assert(
    "scene dialog Find sources focuses input without stealing scroll and smooth-scrolls to search status",
    findScroll &&
      findScroll.mounted &&
      findScroll.focused &&
      findScroll.immediate <= 1 &&
      Math.max(...findScroll.samples) > 20 &&
      findMid >= 3,
    JSON.stringify({ ...findScroll, findMid }),
  );
  assert(
    "find sources search button says 搜索中 while searching (auto and manual) and restores 搜索 after",
    findScroll &&
      findScroll.autoSearching === "搜索中" &&
      findScroll.autoAfter === "搜索" &&
      findScroll.manualSearching === "搜索中" &&
      findScroll.manualAfter === "搜索",
    JSON.stringify({
      autoSearching: findScroll?.autoSearching,
      autoAfter: findScroll?.autoAfter,
      manualSearching: findScroll?.manualSearching,
      manualAfter: findScroll?.manualAfter,
    }),
  );
  // 多选全选按钮：未全选空框，全选后框 + 勾，再点取消恢复空框
  await ev(`document.querySelector('.ssd-scene-dialog > .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-scene-dialog')`), 5000);
  await sleep(200);
  // 悬停卡片：默认角标与原生工作室/时长角标一起淡出；移出恢复
  const badgeHoverSetup = await ev(
    `(()=>{const card=document.querySelector('.ssd-scene-card');const sec=card?.querySelector('.video-section');if(!card||!sec)return null;let b=sec.querySelector('.ssd-badges');const injected=!b;if(!b){b=document.createElement('div');b.className='ssd-badges';const s=document.createElement('span');s.className='ssd-overlay-owned';s.textContent='在库中';b.appendChild(s);sec.appendChild(b);}b.dataset.ssdProbe=injected?'1':'0';window.__ssdHoverCard=card;return {injected,before:getComputedStyle(b).opacity};})()`,
  );
  await ev(`window.__ssdHoverCard?.scrollIntoView({block:"center"})`);
  await sleep(120);
  await hover(".ssd-scene-card .video-section");
  const badgeHoverOn = await ev(
    `(()=>{const b=window.__ssdHoverCard?.querySelector('.ssd-badges');return {opacity:b?getComputedStyle(b).opacity:'',transition:b?getComputedStyle(b).transitionDuration:''};})()`,
  );
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
  await sleep(320);
  const badgeHoverOff = await ev(
    `(()=>{const c=window.__ssdHoverCard;const b=c?.querySelector('.ssd-badges');const opacity=b?getComputedStyle(b).opacity:'';if(b?.dataset.ssdProbe==='1')b.remove();delete window.__ssdHoverCard;return {opacity};})()`,
  );
  assert(
    "card badges (default badges) fade out on cover hover and restore on leave",
    badgeHoverSetup &&
      badgeHoverSetup.before === "1" &&
      badgeHoverOn.opacity === "0" &&
      badgeHoverOn.transition === "0.12s" &&
      badgeHoverOff.opacity === "1",
    JSON.stringify({ badgeHoverSetup, badgeHoverOn, badgeHoverOff }),
  );
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(200);
  const selBox = await ev(
    `(()=>{const all=[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selicon')].find(b=>b.title.includes('全选'));return {title:all?.title||'',html:all?.querySelector('svg')?.innerHTML||''};})()`,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selicon')].find(b=>b.title.includes('全选'))?.click()`,
  );
  await sleep(200);
  const selBoxOn = await ev(
    `(()=>{const all=[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selicon')].find(b=>b.title.includes('全选'));const cnt=document.querySelector('.ssd-dp-selcount b')?.textContent||'';return {title:all?.title||'',html:all?.querySelector('svg')?.innerHTML||'',count:Number(cnt)};})()`,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selicon')].find(b=>b.title.includes('全选'))?.click()`,
  );
  await sleep(160);
  const selBoxOff = await ev(
    `(()=>{const all=[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selicon')].find(b=>b.title.includes('全选'));return {title:all?.title||'',html:all?.querySelector('svg')?.innerHTML||''};})()`,
  );
  assert(
    "select-all uses empty box then checked box, and toggles back off",
    selBox.html.includes('<rect x="3" y="3" width="18" height="18" rx="3.5"') &&
      !selBox.html.includes("M7.5 12.3") &&
      selBoxOn.title.includes("取消全选") &&
      selBoxOn.html.includes("M7.5 12.3l3.2 3.2 5.8-6.4") &&
      selBoxOn.count > 0 &&
      selBoxOff.title.includes("全选") &&
      !selBoxOff.html.includes("M7.5 12.3"),
    JSON.stringify({ selBox, selBoxOn, selBoxOff }),
  );
  await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
  await sleep(160);

  // 发现页各 tab 多选动作分工（照原版 selProfile）
  const profileFor = async (view) => {
    await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="${view}"]')?.click()`);
    await waitFor(
      () =>
        ev(
          view === "performers"
            ? `document.querySelectorAll('.ssd-dp-mini').length > 0`
            : `document.querySelectorAll('.ssd-scene-card').length > 0`,
        ),
      12000,
    );
    await sleep(220);
    await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
    await sleep(160);
    const out = await ev(
      `(()=>{const acts=[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selact')].map(b=>({t:b.textContent.trim(),hidden:b.hidden,disp:getComputedStyle(b).display}));const vis={};for(const a of acts) vis[a.t]=a.disp!=="none"&&!a.hidden;return vis;})()`,
    );
    await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
    await sleep(140);
    return out;
  };
  const profOverview = await profileFor("overview");
  const profLatest = await profileFor("latest");
  const profTrending = await profileFor("trending");
  const profPerformers = await profileFor("performers");
  assert(
    "discover selection actions follow original selProfile per tab",
    profOverview["关注"] === false &&
      profOverview["已读"] === false &&
      profOverview["订阅"] === true &&
      profOverview["忽略"] === true &&
      profLatest["关注"] === false &&
      profLatest["已读"] === true &&
      profLatest["订阅"] === true &&
      profTrending["关注"] === false &&
      profTrending["已读"] === false &&
      profTrending["订阅"] === true &&
      profPerformers["已读"] === false &&
      (profPerformers["关注"] === true
        ? profPerformers["入库"] !== true
        : profPerformers["入库"] === true),
    JSON.stringify({ profOverview, profLatest, profTrending, profPerformers }),
  );

  // ── 117：总览多选动作按选中类型 / 演员小卡多选 / 列表勾选态 / 卡片复选框左上角 / 模块标题间距 ──
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="overview"]')?.click()`);
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-scene-card').length > 0 && document.querySelectorAll('.ssd-overview-module[data-mod="actors"] .ssd-dp-mini').length > 0 && document.querySelectorAll('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini').length > 0`,
      ),
    20000,
  );
  await sleep(300);
  const ovModeIdle = await ev(
    `(()=>{const vt=document.querySelector('.ssd-dp-viewtoggle');const tb=document.querySelector('.ssd-dp-toolbar');const bs=[...(vt?.querySelectorAll('button')||[])];const g=bs[0],l=bs[1];const pref=JSON.parse(localStorage.getItem('SSD:dp:prefs')||'{}');const pp=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(s=>s.options.length>0&&[...s.options].every(o=>o.textContent.includes('/ 页')));const pcs=pp?getComputedStyle(pp):null;const ppInfo=pp?{disabled:pp.disabled,title:pp.title,count:pp.options.length,value:pp.value,text:pp.options[0]?.textContent||'',opacity:Number(pcs.opacity),cursor:pcs.cursor}:null;return {disp:vt?getComputedStyle(vt).display:'',rectW:vt?Math.round(vt.getBoundingClientRect().width):0,gridOn:!!g?.classList.contains('on'),gridPressed:g?.getAttribute('aria-pressed')||'',listOn:!!l?.classList.contains('on'),listAria:l?.getAttribute('aria-disabled')||'',listTitle:l?.title||'',listCursor:l?getComputedStyle(l).cursor:'',listOpacity:l?Number(getComputedStyle(l).opacity):1,prefMode:pref.mode||'',prefPerPage:pref.perPage||24,ppInfo,cards:document.querySelectorAll('.ssd-overview .ssd-scene-card').length||document.querySelectorAll('.ssd-scene-card').length,listRows:document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row').length,tbCls:tb?.className||''};})()`,
  );
  await ev(
    `[...(document.querySelector('.ssd-dp-viewtoggle')?.querySelectorAll('button')||[])][1]?.click()`,
  );
  await sleep(150);
  const ovModeAfterListClick = await ev(
    `(()=>{const vt=document.querySelector('.ssd-dp-viewtoggle');const bs=[...(vt?.querySelectorAll('button')||[])];const g=bs[0],l=bs[1];const pref=JSON.parse(localStorage.getItem('SSD:dp:prefs')||'{}');return {prefMode:pref.mode||'',gridOn:!!g?.classList.contains('on'),listOn:!!l?.classList.contains('on'),cards:document.querySelectorAll('.ssd-scene-card').length,listRows:document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row').length};})()`,
  );
  const ovActsExpr = `(()=>{const acts=[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selact')].filter(b=>!b.hidden&&getComputedStyle(b).display!=='none');const out={};for(const b of acts) out[b.textContent.trim()]={disabled:b.disabled};return out;})()`;
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(200);
  const ovModeSel = await ev(
    `(()=>{const vt=document.querySelector('.ssd-dp-viewtoggle');const tb=document.querySelector('.ssd-dp-toolbar');return {rectW:vt?Math.round(vt.getBoundingClientRect().width):0,offsetParent:!!vt?.offsetParent,disp:vt?getComputedStyle(vt).display:'',tbCls:tb?.className||'',padRight:tb?getComputedStyle(tb).paddingRight:''};})()`,
  );
  const ovDefault = await ev(ovActsExpr);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selicon')].find(b=>b.title.includes('全选'))?.click()`,
  );
  await sleep(320);
  const ovAll = await ev(
    `(()=>{const acts=[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selact')].filter(b=>!b.hidden&&getComputedStyle(b).display!=='none').map(b=>b.textContent.trim());const all=[...document.querySelectorAll('.ssd-dp-selbar > .ssd-dp-selicon')].find(b=>b.title.includes('全选'));const allOn=!!all?.classList.contains('on');const allTitle=all?.title||'';const mod=document.querySelector('.ssd-overview-module');const grid=mod?.querySelector('.ssd-overview-body > .ssd-card-grid, .ssd-overview-body > .ssd-perf-grid');const head=mod?.querySelector('.ssd-sec-head');const title=mod?.querySelector('.ssd-sec-title');const sc=document.querySelector('.ssd-scene-card.is-selected');const scc=sc?.querySelector('.ssd-scene-card-check');const sr=sc?.getBoundingClientRect();const cr=scc?.getBoundingClientRect();const mini=document.querySelector('.ssd-dp-mini.is-selected');const mc=mini?.querySelector('.ssd-mini-check');const mr=mini?.getBoundingClientRect();const cmr=mc?.getBoundingClientRect();return {acts,allOn,allTitle,count:Number(document.querySelector('.ssd-dp-selcount b')?.textContent||'0'),sceneSel:document.querySelectorAll('.ssd-scene-card.is-selected').length,miniSel:document.querySelectorAll('.ssd-dp-mini.is-selected').length,actorSel:document.querySelectorAll('.ssd-overview-module[data-mod="actors"] .ssd-dp-mini.is-selected').length,extSel:document.querySelectorAll('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini.is-selected').length,gridMt:grid?getComputedStyle(grid).marginTop:'',headAlign:head?getComputedStyle(head).alignItems:'',titleDisplay:title?getComputedStyle(title).display:'',sceneCheck:cr&&sr?{left:Math.round(cr.left-sr.left),top:Math.round(cr.top-sr.top),w:Math.round(cr.width)}:null,miniCheck:cmr&&mr?{left:Math.round(cmr.left-mr.left),top:Math.round(cmr.top-mr.top),w:Math.round(cmr.width)}:null};})()`,
  );
  await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
  await sleep(180);
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(180);
  await ev(`document.querySelector('.ssd-scene-card .ssd-scene-card-check')?.click()`);
  await sleep(200);
  const ovSceneActs = await ev(ovActsExpr);
  await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
  await sleep(180);
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(180);
  await ev(
    `document.querySelector('.ssd-overview-module[data-mod="actors"] .ssd-dp-mini')?.click()`,
  );
  await sleep(220);
  const ovLocalActs = await ev(ovActsExpr);
  await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
  await sleep(180);
  const hasExtCard = await ev(
    `!!document.querySelector('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini')`,
  );
  let ovExtActs = null;
  if (hasExtCard) {
    await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
    await sleep(180);
    await ev(
      `document.querySelector('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini')?.click()`,
    );
    await sleep(220);
    ovExtActs = await ev(ovActsExpr);
    await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
    await sleep(180);
  }
  assert(
    "overview keeps mode toggle: grid lit, list disabled with tooltip, no pref write; per-page locked to user preference; selecting hides toggle",
    ovModeIdle &&
      (ovModeIdle.disp === "flex" || ovModeIdle.disp === "inline-flex") &&
      ovModeIdle.rectW > 0 &&
      ovModeIdle.gridOn === true &&
      ovModeIdle.gridPressed === "true" &&
      ovModeIdle.listOn === false &&
      ovModeIdle.listAria === "true" &&
      ovModeIdle.listTitle === "总览页不支持" &&
      ovModeIdle.listCursor === "not-allowed" &&
      ovModeIdle.listOpacity < 0.5 &&
      ovModeIdle.ppInfo &&
      ovModeIdle.ppInfo.disabled === true &&
      ovModeIdle.ppInfo.title === "总览页不支持" &&
      ovModeIdle.ppInfo.count === 1 &&
      ovModeIdle.ppInfo.value === String(ovModeIdle.prefPerPage) &&
      ovModeIdle.ppInfo.text.includes(String(ovModeIdle.prefPerPage)) &&
      ovModeIdle.ppInfo.opacity < 0.5 &&
      ovModeIdle.ppInfo.cursor === "not-allowed" &&
      ovModeIdle.cards > 0 &&
      ovModeIdle.listRows === 0 &&
      ovModeAfterListClick &&
      ovModeAfterListClick.prefMode === ovModeIdle.prefMode &&
      ovModeAfterListClick.gridOn === true &&
      ovModeAfterListClick.listOn === false &&
      ovModeAfterListClick.cards > 0 &&
      ovModeAfterListClick.listRows === 0 &&
      ovModeSel &&
      ovModeSel.rectW === 0 &&
      ovModeSel.offsetParent === false &&
      ovModeSel.tbCls.includes("is-no-mode") &&
      ovModeSel.padRight === "10px",
    JSON.stringify({ ovModeIdle, ovModeAfterListClick, ovModeSel }),
  );
  assert(
    "overview selection actions follow original type rules and select-all selects actors+scenes with only Ignore",
    Object.keys(ovDefault).length === 2 &&
      ovDefault["订阅"]?.disabled === true &&
      ovDefault["忽略"]?.disabled === true &&
      ovAll.acts.length === 1 &&
      ovAll.acts[0] === "忽略" &&
      ovAll.allOn === true &&
      ovAll.allTitle.includes("取消全选") &&
      ovAll.sceneSel > 0 &&
      ovAll.actorSel > 0 &&
      ovAll.miniSel > 0 &&
      ovAll.gridMt === "4px" &&
      ovAll.headAlign === "baseline" &&
      (ovAll.titleDisplay === "flex" || ovAll.titleDisplay === "inline-flex") &&
      ovAll.sceneCheck &&
      ovAll.sceneCheck.left <= 12 &&
      ovAll.sceneCheck.top <= 12 &&
      ovAll.miniCheck &&
      ovAll.miniCheck.left <= 8 &&
      ovAll.miniCheck.top <= 8 &&
      ovSceneActs["订阅"] !== undefined &&
      ovSceneActs["忽略"] !== undefined &&
      ovSceneActs["关注"] === undefined &&
      ovSceneActs["已读"] === undefined &&
      ovLocalActs["关注"] !== undefined &&
      ovLocalActs["忽略"] !== undefined &&
      ovLocalActs["订阅"] === undefined &&
      ovLocalActs["入库"] === undefined &&
      (!hasExtCard ||
        (ovExtActs["入库"] !== undefined &&
          ovExtActs["忽略"] !== undefined &&
          ovExtActs["关注"] === undefined &&
          ovExtActs["订阅"] === undefined)),
    JSON.stringify({ ovDefault, ovAll, ovSceneActs, ovLocalActs, hasExtCard, ovExtActs }),
  );

  // 总览「发现演员」共同出演角标：与发现演员页同一套双圆相交图标 + 同场数，跟随小/中/大卡布局
  const ovCoBadge = await ev(
    `(()=>{const b=document.querySelector('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini-badge.co');if(!b)return null;const card=b.closest('.ssd-dp-mini');const grid=b.closest('.ssd-perf-grid');const svg=b.querySelector('.ssd-dp-mini-badge-svg');return {text:b.textContent.trim(),ico:!!b.querySelector('.ssd-dp-mini-badge-ico'),svg:!!svg,circles:b.querySelectorAll('svg circle').length,csize:grid?.dataset.csize||'',poster:!!card?.classList.contains('is-poster')};})()`,
  );
  assert(
    "overview co-star badge uses intersecting-circles icon + count and follows card size layout",
    ovCoBadge &&
      /^\d+$/.test(ovCoBadge.text) &&
      ovCoBadge.ico &&
      ovCoBadge.svg &&
      ovCoBadge.circles === 2 &&
      ovCoBadge.csize !== "" &&
      (ovCoBadge.csize === "0" || ovCoBadge.poster),
    JSON.stringify(ovCoBadge),
  );
  // 总览「发现演员」热门演员弹窗：无关注按钮、头像区有背景/描边、热门榜统计
  await ev(
    `document.querySelector('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini-badge.co')?.click()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-modal')`), 10000);
  await sleep(260);
  const ovActorModal = await ev(
    `(()=>{const m=document.querySelector('.ssd-dp-modal');if(!m)return null;const head=m.querySelector('.ssd-dp-modal-head');const cs=head?getComputedStyle(head):null;const stat=m.querySelector('.ssd-dp-pfstat')?.textContent||'';const btns=[...m.querySelectorAll('button')].map(b=>b.textContent.trim());return {bg:cs?.backgroundColor||'',bw:cs?.borderTopWidth||'',stat,hasFollow:btns.some(t=>t==='关注'||t==='取消关注'||t==='已关注')};})()`,
  );
  await ev(`document.querySelector('.ssd-dp-modal-close')?.click()`);
  await sleep(220);
  assert(
    "overview co-star performer modal drops Follow, keeps painted head card and co-star stat",
    ovActorModal &&
      ovActorModal.bg !== "" &&
      ovActorModal.bg !== "rgba(0, 0, 0, 0)" &&
      ovActorModal.bw !== "0px" &&
      ovActorModal.hasFollow === false &&
      ovActorModal.stat.includes("共演"),
    JSON.stringify(ovActorModal),
  );

  // 总览「有新发布的演员」本地演员头像：挂载前直接写入库内 /performer/<id>/image
  const ovActorAvatars = await ev(
    `(()=>{const cards=[...document.querySelectorAll('.ssd-overview-module[data-mod="actors"] .ssd-dp-mini')];const imgs=cards.map(c=>c.querySelector('.ssd-dp-mini-pic img, .ssd-dp-mini-ava img')).filter(Boolean);const local=imgs.filter(i=>(i.getAttribute('src')||'').includes('/performer/'));return {cards:cards.length,imgs:imgs.length,local:local.length,letters:cards.filter(c=>!c.querySelector('.ssd-dp-mini-pic img, .ssd-dp-mini-ava img')).length,srcs:local.slice(0,3).map(i=>i.getAttribute('src'))};})()`,
  );
  assert(
    "overview local updated performer cards render library avatar images before mount",
    ovActorAvatars.local > 0 &&
      ovActorAvatars.local >= ovActorAvatars.cards - ovActorAvatars.letters,
    JSON.stringify(ovActorAvatars),
  );

  // 发现演员「本地有更新」：同样直接读库内头像，且不出现源站头像 URL
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="performers"]')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-performers .ssd-dp-mini').length > 0`),
    12000,
  );
  await sleep(200);
  await ev(
    `[...document.querySelectorAll('.ssd-view-performers .ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('本地有更新'))?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-performers .ssd-dp-mini img').length > 0`),
    10000,
  );
  const localTabAvatars = await ev(
    `(()=>{const imgs=[...document.querySelectorAll('.ssd-view-performers .ssd-dp-mini .ssd-dp-mini-ava > img, .ssd-view-performers .ssd-dp-mini .ssd-dp-mini-pic > img')];const srcs=imgs.map(i=>i.getAttribute('src')||'');return {count:imgs.length,local:srcs.filter(s=>s.includes('/performer/')).length,nonLocal:srcs.filter(s=>s!==''&&!s.includes('/performer/')).slice(0,3)};})()`,
  );
  assert(
    "performers local-updates tab uses library performer avatars only",
    localTabAvatars.count > 0 &&
      localTabAvatars.local > 0 &&
      localTabAvatars.local === localTabAvatars.count &&
      localTabAvatars.nonLocal.length === 0,
    JSON.stringify(localTabAvatars),
  );

  // 演员卡三档：2 大档（原生最小档 225，桌面临界 225）/ 1 中档（大档再缩小一档，桌面 180、窄屏两列）/ 0 小档（现有小卡）
  const perfTierExpr = `(()=>{const grid=document.querySelector('.ssd-view-performers .ssd-perf-grid');const card=grid?.querySelector('.ssd-dp-mini');if(!grid||!card)return null;const r=card.getBoundingClientRect();const img=card.querySelector('img');const chk=card.querySelector('.ssd-mini-check');const pic=card.querySelector('.ssd-dp-mini-pic');const pr=pic?.getBoundingClientRect();const gs=getComputedStyle(grid);const nameEl=card.querySelector('.ssd-dp-mini-name');const nameText=card.querySelector('.ssd-dp-mini-name-text');const ageEl=card.querySelector('.ssd-mini-meta-age');const flagEl=card.querySelector('.ssd-mini-meta-flag .performer-card__country-flag');const genderEl=card.querySelector('.gender-icon');const ar=ageEl?.getBoundingClientRect();const fr=flagEl?.getBoundingClientRect();const pirc=pic?.getBoundingClientRect();return {csize:grid.dataset.csize,cls:card.className,w:+r.width.toFixed(1),h:+r.height.toFixed(1),cards:grid.children.length,colCount:gs.gridTemplateColumns.split(' ').filter(Boolean).length,gridW:Math.round(grid.getBoundingClientRect().width),img:img?.getAttribute('src')||'',imgCls:img?.className||'',check:chk?getComputedStyle(chk).width:'',poster:!!pic,picRatio:pr&&pr.height>0?+(pr.width/pr.height).toFixed(3):0,badge:card.querySelector('.ssd-dp-mini-badge')?.textContent||'',name:card.querySelector('.ssd-dp-mini-name')?.textContent||'',nameCls:nameEl?.className||'',nameTextCls:nameText?.className||'',sub:card.querySelector('.ssd-dp-mini-sub')?.textContent||'',nameFs:nameEl?getComputedStyle(nameEl).fontSize:'',nameColor:nameEl?getComputedStyle(nameEl).color:'',nameTextColor:nameText?getComputedStyle(nameText).color:'',ageColor:ageEl?getComputedStyle(ageEl).color:'',picCls:pic?.className||'',metaAge:ageEl?.textContent||'',metaAgeCls:ageEl?.className||'',metaFlagCls:flagEl?.className||'',metaFlagImg:!!card.querySelector('.ssd-mini-meta-flag img'),flagPos:flagEl?getComputedStyle(flagEl).position:'',ageRect:ar?{l:ar.left,r:ar.right,t:ar.top,b:ar.bottom}:null,flagRect:fr?{l:fr.left,r:fr.right,t:fr.top,b:fr.bottom}:null,picRect:pirc?{l:pirc.left,r:pirc.right,t:pirc.top,b:pirc.bottom}:null,genderCls:genderEl?.getAttribute('class')||'',genderAttr:genderEl?.getAttribute('data-gender')||'',qfollow:!!card.querySelector('.ssd-mini-qfollow'),qfollowDisp:card.querySelector('.ssd-mini-qfollow')?getComputedStyle(card.querySelector('.ssd-mini-qfollow')).display:''};})()`;
  const setPerfCsize = async (size) => {
    await ev(
      `(()=>{const i=document.querySelector('.ssd-dp-range');if(!i)return false;i.value='${size}';i.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`,
    );
    await waitFor(
      () =>
        ev(
          `document.querySelector('.ssd-view-performers .ssd-perf-grid')?.dataset.csize==='${size}'`,
        ),
      6000,
    );
    await waitFor(
      () =>
        ev(
          `document.querySelectorAll('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini img').length>0`,
        ),
      6000,
    );
    await sleep(220);
  };
  await setPerfCsize(1);
  const perfMedium = await ev(perfTierExpr);
  await setPerfCsize(2);
  const perfLarge = await ev(perfTierExpr);
  await ev(
    `document.querySelector('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini.is-poster')?.scrollIntoView({block:'center'})`,
  );
  await sleep(180);
  await hover(".ssd-view-performers .ssd-perf-grid .ssd-dp-mini.is-poster");
  await sleep(180);
  const perfHover = await ev(
    `(()=>{const c=document.querySelector('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini.is-poster');if(!c)return null;const b=c.querySelector('.ssd-dp-mini-badge');const m=c.querySelector('.ssd-mini-meta');const q=c.querySelector('.ssd-mini-qfollow');return {badgeVis:b?getComputedStyle(b).visibility:'',metaVis:m?getComputedStyle(m).visibility:'',qDisp:q?getComputedStyle(q).display:'',qColor:q?getComputedStyle(q).color:''};})()`,
  );
  await setPerfCsize(0);
  const perfSmall = await ev(perfTierExpr);
  await setPerfCsize(1);
  const isLocalImg = (tier) => typeof tier?.img === "string" && tier.img.includes("/performer/");
  assert(
    "performer cards follow 3 toolbar sizes: large=225 native-min poster card, medium=smaller poster card, small=compact mini card; checkbox sizes match tiers",
    perfMedium &&
      perfLarge &&
      perfSmall &&
      perfMedium.csize === "1" &&
      perfMedium.cls.includes("is-poster") &&
      perfMedium.cls.includes("is-sm") &&
      perfMedium.poster &&
      perfMedium.picRatio >= 0.65 &&
      perfMedium.picRatio <= 0.69 &&
      perfMedium.w >= 180 &&
      perfMedium.w <= 215 &&
      perfMedium.nameFs === "13.5px" &&
      perfMedium.check === "18px" &&
      isLocalImg(perfMedium) &&
      perfMedium.badge !== "" &&
      perfMedium.cls.includes("performer-card") &&
      perfMedium.picCls.includes("thumbnail-section") &&
      perfMedium.imgCls.includes("performer-card-image") &&
      perfMedium.nameCls.includes("card-section-title") &&
      perfMedium.nameTextCls.includes("performer-name") &&
      perfMedium.genderCls.includes("gender-icon") &&
      perfMedium.genderAttr !== "" &&
      perfMedium.metaAge.includes("岁") &&
      perfMedium.metaAgeCls.includes("performer-card__age") &&
      perfMedium.metaFlagCls.includes("performer-card__country-flag") &&
      perfMedium.metaFlagCls.includes("fi-") &&
      !perfMedium.metaFlagImg &&
      perfMedium.flagPos === "static" &&
      perfMedium.ageRect &&
      perfMedium.flagRect &&
      perfMedium.picRect &&
      Math.abs(
        (perfMedium.ageRect.t + perfMedium.ageRect.b) / 2 -
          (perfMedium.flagRect.t + perfMedium.flagRect.b) / 2,
      ) <= 1.2 &&
      perfMedium.flagRect.l >
        perfMedium.picRect.l + (perfMedium.picRect.r - perfMedium.picRect.l) * 0.6 &&
      perfMedium.picRect.r - perfMedium.flagRect.r >= 3 &&
      perfMedium.picRect.r - perfMedium.flagRect.r <= 8 &&
      perfMedium.qfollow &&
      perfMedium.qfollowDisp === "none" &&
      perfMedium.name !== "" &&
      perfMedium.sub.startsWith("最新") &&
      perfLarge.csize === "2" &&
      perfLarge.cls.includes("is-poster") &&
      !perfLarge.cls.includes("is-sm") &&
      perfLarge.poster &&
      perfLarge.picRatio >= 0.65 &&
      perfLarge.picRatio <= 0.69 &&
      perfLarge.w >= 225 &&
      perfLarge.w <= 245 &&
      perfLarge.nameFs === "15px" &&
      perfLarge.check === "18px" &&
      isLocalImg(perfLarge) &&
      perfLarge.badge !== "" &&
      perfLarge.cls.includes("performer-card") &&
      perfLarge.picCls.includes("thumbnail-section") &&
      perfLarge.imgCls.includes("performer-card-image") &&
      perfLarge.nameCls.includes("card-section-title") &&
      perfLarge.nameTextCls.includes("performer-name") &&
      perfLarge.genderCls.includes("gender-icon") &&
      perfLarge.genderAttr !== "" &&
      perfLarge.metaAge.includes("岁") &&
      perfLarge.metaAgeCls.includes("performer-card__age") &&
      perfLarge.metaFlagCls.includes("performer-card__country-flag") &&
      perfLarge.metaFlagCls.includes("fi-") &&
      !perfLarge.metaFlagImg &&
      perfLarge.flagPos === "static" &&
      perfLarge.ageRect &&
      perfLarge.flagRect &&
      perfLarge.picRect &&
      Math.abs(
        (perfLarge.ageRect.t + perfLarge.ageRect.b) / 2 -
          (perfLarge.flagRect.t + perfLarge.flagRect.b) / 2,
      ) <= 1.2 &&
      perfLarge.flagRect.l >
        perfLarge.picRect.l + (perfLarge.picRect.r - perfLarge.picRect.l) * 0.6 &&
      perfLarge.picRect.r - perfLarge.flagRect.r >= 3 &&
      perfLarge.picRect.r - perfLarge.flagRect.r <= 8 &&
      perfHover &&
      perfHover.badgeVis === "hidden" &&
      perfHover.metaVis === "hidden" &&
      perfHover.qDisp !== "none" &&
      perfHover.qDisp !== "" &&
      perfHover.qColor !== "" &&
      perfLarge.name !== "" &&
      perfLarge.sub.startsWith("最新") &&
      perfLarge.w > perfMedium.w &&
      perfLarge.h > perfMedium.h &&
      perfMedium.h > perfSmall.h &&
      perfSmall.csize === "0" &&
      !perfSmall.cls.includes("is-poster") &&
      !perfSmall.cls.includes("is-sm") &&
      perfSmall.check === "18px" &&
      isLocalImg(perfSmall),
    JSON.stringify({ perfMedium, perfLarge, perfSmall, perfHover }),
  );

  // 演员列表模式：复刻原生 performer-table，本地详情复用本地库（图片/名称/别名/性别/出生/年龄/国家/身高/新作/作品/最新）
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-performers .ssd-perf-row').length > 0`),
    8000,
  );
  await sleep(240);
  const perfList = await ev(
    `(()=>{const wrap=document.querySelector('.ssd-view-performers .ssd-perf-table');const rows=[...document.querySelectorAll('.ssd-view-performers .ssd-perf-row')];const first=rows[0];const det=wrap?.querySelector('.ssd-list-cols');const ths=[...(wrap?.querySelectorAll('thead th')||[])].filter(x=>!x.classList.contains('select-col')).map(x=>x.textContent.trim());const inputs=[...(det?.querySelectorAll('input[data-column]')||[])];const nameInput=det?.querySelector('input[data-column="name"]');const nameRow=nameInput?.closest('.ssd-list-cols-item');const img=first?.querySelector('.ssd-perf-row-pic img');const pic=first?.querySelector('.ssd-perf-row-pic');const chk=first?.querySelector('.ssd-scene-card-check');const aliasEl=first?.querySelector('.aliases-data .ellips-data');if(!wrap||!first||!det)return {wrap:!!wrap,first:!!first,det:!!det};const follows=rows.map(r=>{const f=r.querySelector('.follow-data .ssd-perf-row-follow');return {tag:f?.tagName||'',cls:f?.className||'',color:f?getComputedStyle(f).color:'',svg:!!f?.querySelector('svg'),title:f?.title||''};});return {rows:rows.length,ths,fieldCols:inputs.map(i=>i.dataset.column),follows,nameHeart:!!first.querySelector('.ssd-perf-row-namelink .ssd-perf-row-heart'),nameDisabled:!!nameInput?.disabled,nameChecked:!!nameInput?.checked,nameOpacity:Number(getComputedStyle(nameRow).opacity||1),aliasText:aliasEl?.textContent.trim()??'',aliasTitle:aliasEl?.title??'',aliasW:first.querySelector('.aliases-data')?.getBoundingClientRect().width||0,birth:first.querySelector('.birth-data .ellips-data')?.textContent.trim()??'',age:first.querySelector('.age-data')?.textContent.trim()??'',country:first.querySelector('.country-data .ellips-data')?.textContent.trim()??'',height:first.querySelector('.height-data')?.textContent.trim()??'',works:first.querySelector('.works-data')?.textContent.trim()??'',img:img?.getAttribute('src')||'',imgFit:img?getComputedStyle(img).objectFit:'',imgPos:img?getComputedStyle(img).objectPosition:'',imgBox:img&&pic?{w:Math.round(img.getBoundingClientRect().width),h:Math.round(img.getBoundingClientRect().height),pw:Math.round(pic.getBoundingClientRect().width),ph:Math.round(pic.getBoundingClientRect().height)}:null,picBg:pic?getComputedStyle(pic).backgroundColor:'',countryAlign:first.querySelector('.country-data')?getComputedStyle(first.querySelector('.country-data')).textAlign:'',checkW:chk?getComputedStyle(chk).width:'',perfId:first.dataset.perfId||'',name:first.querySelector('.ssd-perf-row-namelink')?.textContent.trim()||'',nameColor:first.querySelector('.ssd-perf-row-namelink')?getComputedStyle(first.querySelector('.ssd-perf-row-namelink')).color:'',count:first.querySelector('.count-data')?.textContent.trim()||'',countWeight:first.querySelector('.count-data')?getComputedStyle(first.querySelector('.count-data')).fontWeight:'',countColor:first.querySelector('.count-data')?getComputedStyle(first.querySelector('.count-data')).color:'',cls:document.querySelector('.ssd-view-performers .ssd-dp-rows')?.className||''};})()`,
  );
  const perfListCols = await ev(
    `(()=>{const det=document.querySelector('.ssd-view-performers .ssd-perf-table .ssd-list-cols');if(!det)return {det:false};det.open=true;const wrap=document.querySelector('.ssd-view-performers .ssd-perf-table');const latest=det.querySelector('input[data-column="latest"]');latest?.click();const hidden=wrap?.querySelector('thead th.latest-head')?.classList.contains('ssd-col-hidden')??false;const storedAfter=localStorage.getItem('ssd3:perfListColumns:local')||'';latest?.click();const restored=!(wrap?.querySelector('thead th.latest-head')?.classList.contains('ssd-col-hidden')??true);const aliases=det.querySelector('input[data-column="aliases"]');aliases?.click();const aliasHidden=wrap?.querySelector('thead th.aliases-head')?.classList.contains('ssd-col-hidden')??false;const aliasStored=localStorage.getItem('ssd3:perfListColumns:local')||'';aliases?.click();const aliasRestored=!(wrap?.querySelector('thead th.aliases-head')?.classList.contains('ssd-col-hidden')??true);const storedRestored=localStorage.getItem('ssd3:perfListColumns:local')||'';const name=det.querySelector('input[data-column="name"]');name?.click();return {det:true,hidden,storedAfter,restored,aliasHidden,aliasStored,aliasRestored,storedRestored,nameStillVisible:!(wrap?.querySelector('thead th.name-head')?.classList.contains('ssd-col-hidden')??true),nameDisabled:!!name?.disabled};})()`,
  );
  assert(
    "performers list mode mirrors native table with aliases and local detail fields; avatar contain-fit; columns toggle persists and name column stays locked",
    perfList.rows > 0 &&
      perfList.cls.includes("ssd-dp-rows") &&
      perfList.cls.includes("perf") &&
      perfList.cls.includes("is-local-rich") &&
      perfList.ths.join("|") === "图片|名称|关注|别名|性别|出生|年龄|国家|身高|新作|作品|最新" &&
      perfList.fieldCols.join("|") ===
        "image|name|follow|aliases|gender|birth|age|country|height|count|works|latest" &&
      perfList.follows.length === perfList.rows &&
      perfList.follows.every(
        (f) =>
          f.tag === "BUTTON" &&
          f.title !== "" &&
          f.svg &&
          ((f.cls.includes("is-on") &&
            f.cls.split(/\s+/).includes("favorite") &&
            !f.cls.split(/\s+/).includes("not-favorite")) ||
            (f.cls.includes("is-off") &&
              f.cls.split(/\s+/).includes("not-favorite") &&
              !f.cls.split(/\s+/).includes("favorite"))),
      ) &&
      !perfList.nameHeart &&
      perfList.countWeight === "700" &&
      perfList.countColor === perfList.nameColor &&
      perfList.aliasText !== "" &&
      perfList.aliasTitle === perfList.aliasText.replace(/^—$/, "") &&
      perfList.aliasW > 100 &&
      perfList.birth !== "" &&
      perfList.age !== "" &&
      perfList.country !== "" &&
      perfList.height !== "" &&
      perfList.works !== "" &&
      /^\d+$/.test(perfList.works) &&
      perfList.imgFit === "contain" &&
      perfList.imgPos === "50% 50%" &&
      perfList.imgBox &&
      perfList.imgBox.w === perfList.imgBox.pw &&
      perfList.imgBox.h === perfList.imgBox.ph &&
      perfList.picBg === "rgba(0, 0, 0, 0)" &&
      perfList.countryAlign === "left" &&
      perfList.nameDisabled &&
      perfList.nameChecked &&
      perfList.nameOpacity < 0.8 &&
      isLocalImg(perfList) &&
      perfList.checkW === "20px" &&
      perfList.perfId !== "" &&
      perfList.name !== "" &&
      perfList.count !== "" &&
      perfListCols.det &&
      perfListCols.hidden &&
      !perfListCols.storedAfter.includes('"latest"') &&
      perfListCols.restored &&
      perfListCols.aliasHidden &&
      !perfListCols.aliasStored.includes('"aliases"') &&
      perfListCols.aliasRestored &&
      perfListCols.storedRestored.includes('"latest"') &&
      perfListCols.storedRestored.includes('"aliases"') &&
      perfListCols.nameStillVisible &&
      perfListCols.nameDisabled,
    JSON.stringify({ perfList, perfListCols }),
  );
  const followToggleRead = () =>
    ev(
      `(()=>{const f=document.querySelector('.ssd-view-performers .ssd-perf-row .follow-data .ssd-perf-row-follow');return f?{tag:f.tagName,on:f.classList.contains('is-on'),cls:f.className,drill:!!document.querySelector('.ssd-dp-performer-drill'),modal:!!document.querySelector('.ssd-dp-modal')}:null;})()`,
    );
  const followInitial = await followToggleRead();
  await ev(
    `document.querySelector('.ssd-view-performers .ssd-perf-row .follow-data .ssd-perf-row-follow')?.click()`,
  );
  await waitFor(async () => {
    const now = await followToggleRead();
    return now !== null && now.on !== followInitial?.on;
  }, 7000);
  const followToggled = await followToggleRead();
  await ev(
    `document.querySelector('.ssd-view-performers .ssd-perf-row .follow-data .ssd-perf-row-follow')?.click()`,
  );
  await waitFor(async () => {
    const now = await followToggleRead();
    return now !== null && now.on === followInitial?.on;
  }, 7000);
  const followRestored = await followToggleRead();
  assert(
    "performers list follow heart is a clickable button that toggles follow without opening drill/modal",
    followInitial &&
      followInitial.tag === "BUTTON" &&
      followToggled &&
      followToggled.on !== followInitial.on &&
      !followToggled.drill &&
      !followToggled.modal &&
      followRestored &&
      followRestored.on === followInitial.on,
    JSON.stringify({ followInitial, followToggled, followRestored }),
  );
  const perfListAlign = await ev(
    `(()=>{const wrap=document.querySelector('.ssd-view-performers .ssd-perf-table');const ths=[...wrap.querySelectorAll('thead th')].filter(x=>!x.classList.contains('ssd-col-hidden')&&!x.classList.contains('select-col'));const tds=[...(wrap.querySelector('tbody tr')?.children||[])].filter(x=>!x.classList.contains('select-col'));const bad=[];ths.forEach(x=>{const ok=x.classList.contains('image-head')?getComputedStyle(x).textAlign==='center':getComputedStyle(x).textAlign==='left';if(!ok)bad.push(x.className+':'+getComputedStyle(x).textAlign);});tds.forEach(x=>{const ok=x.classList.contains('image-data')?getComputedStyle(x).textAlign==='center':getComputedStyle(x).textAlign==='left';if(!ok)bad.push(x.className+':'+getComputedStyle(x).textAlign);});return {thCount:ths.length,tdCount:tds.length,bad,imageTh:wrap.querySelector('thead th.image-head')?getComputedStyle(wrap.querySelector('thead th.image-head')).textAlign:'',imageTd:wrap.querySelector('tbody td.image-data')?getComputedStyle(wrap.querySelector('tbody td.image-data')).textAlign:''};})()`,
  );
  assert(
    "performers list headers and values are left aligned except avatar column (centered)",
    perfListAlign.thCount > 0 &&
      perfListAlign.tdCount > 0 &&
      perfListAlign.bad.length === 0 &&
      perfListAlign.imageTh === "center" &&
      perfListAlign.imageTd === "center",
    JSON.stringify(perfListAlign),
  );

  // 演员列表多选：勾选第一行写入选中态
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelector('.ssd-view-performers .ssd-perf-row.is-selecting') !== null`),
    5000,
  );
  await ev(
    `document.querySelector('.ssd-view-performers .ssd-perf-row .ssd-scene-card-check')?.click()`,
  );
  await sleep(260);
  const perfListSel = await ev(
    `(()=>{const tr=document.querySelector('.ssd-view-performers .ssd-perf-row.is-selected');const c=tr?.querySelector('.ssd-scene-card-check');return {selected:document.querySelectorAll('.ssd-view-performers .ssd-perf-row.is-selected').length,row:!!tr,bg:c?getComputedStyle(c).backgroundColor:'',after:c?getComputedStyle(c,'::after').opacity:'',cursor:tr?getComputedStyle(tr).cursor:''};})()`,
  );
  assert(
    "performers list rows support multi-select checkbox and selecting state",
    perfListSel.selected === 1 &&
      perfListSel.row &&
      perfListSel.bg !== "rgba(0, 0, 0, 0)" &&
      perfListSel.after === "1" &&
      perfListSel.cursor === "pointer",
    JSON.stringify(perfListSel),
  );
  await ev(
    `document.querySelector('.ssd-view-performers .ssd-perf-row.is-selected .ssd-scene-card-check')?.click()`,
  );
  await sleep(220);
  await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
  await sleep(180);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini').length > 0`,
      ),
    8000,
  );
  await sleep(220);

  // 列表模式：多选复选框显示选中态（底色 + 对勾）
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="latest"]')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 12000);
  await sleep(250);
  await ev(`window.scrollTo(0, 0)`);
  await sleep(80);
  const pagerDockExpr = `(()=>{const view=document.querySelector('.ssd-view-list');const p=document.querySelector('.ssd-view-list > .ssd-pager.is-dock');const top=document.querySelector('.ssd-dp-headrow .ssd-pager');if(!view||!p||!top)return null;const r=e=>e.getBoundingClientRect();const pr=r(p),vr=r(view),tr=r(top);const bars=[...document.querySelectorAll('nav,.navbar')].filter(x=>getComputedStyle(x).position==='fixed'&&r(x).height>=20&&r(x).bottom>=innerHeight-2);const barH=Math.round(Math.max(0,...bars.map(x=>r(x).height)));const group=p.querySelector('.ssd-pager-group');const btns=group?[...group.querySelectorAll('.ssd-pagebtn')]:[];const btn=btns[0];const div=group?.querySelector('.ssd-pg-div');const sep=group?.querySelector('.ssd-pg-sep');const gcs=group?getComputedStyle(group):null;return {pos:getComputedStyle(p).position,deltaBottom:getComputedStyle(p).bottom,offset:getComputedStyle(document.documentElement).getPropertyValue('--ssd-pager-offset').trim(),barH,bottomGap:Math.round(innerHeight-pr.bottom),centerDelta:Math.round(Math.abs((pr.left+pr.right)/2-innerWidth/2)),pe:getComputedStyle(p).pointerEvents,btnPe:btn?getComputedStyle(btn).pointerEvents:'',topPos:getComputedStyle(top).position,topDock:top.classList.contains('is-dock'),topRightGap:Math.round(vr.right-tr.right),topHasGroup:!!top.querySelector('.ssd-pager-group'),group:!!group,groupBg:gcs?.backgroundColor||'',groupRadius:gcs?.borderTopLeftRadius||'',btnCount:btns.length,btnNoBorder:btns.length>0&&btns.every(b=>{const s=getComputedStyle(b);return s.borderTopWidth==='0px'&&s.borderRightWidth==='0px'&&s.borderBottomWidth==='0px'&&s.borderLeftWidth==='0px'&&s.borderTopLeftRadius==='0px';}),divCount:group?group.querySelectorAll('.ssd-pg-div').length:0,sepCount:group?group.querySelectorAll('.ssd-pg-sep').length:0,divW:div?getComputedStyle(div).width:'',sepW:sep?getComputedStyle(sep).width:'',scrollY};})()`;
  const latestDockGrid = await ev(pagerDockExpr);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row').length > 0`),
    12000,
  );
  await sleep(250);
  await ev(`window.scrollTo(0, 0)`);
  await sleep(80);
  const latestDockList = await ev(pagerDockExpr);
  const listCursorIdle = await ev(
    `(()=>{const tr=document.querySelector('.ssd-dp-rows.is-list tr.ssd-dp-row');if(!tr)return null;const cs=(e)=>e?getComputedStyle(e).cursor:'';const cover=tr.querySelector('td.cover_image-data a');const title=tr.querySelector('td.title-data a');return {row:cs(tr),selectCell:cs(tr.querySelector('td.select-col')),textCell:cs(tr.querySelector('td.date-data')),coverLink:cs(cover),titleLink:title?cs(title):'none'};})()`,
  );
  assert(
    "bottom pager docks centered as one solid segmented group; buttons borderless; dividers + thick last-page separator; top pager stays plain",
    latestDockGrid &&
      latestDockList &&
      [latestDockGrid, latestDockList].every(
        (d) =>
          d.pos === "sticky" &&
          d.pe === "none" &&
          d.btnPe === "auto" &&
          d.centerDelta <= 1 &&
          Math.abs(d.bottomGap - d.barH) <= 2 &&
          d.offset === `${d.barH}px` &&
          d.topPos === "static" &&
          !d.topDock &&
          !d.topHasGroup &&
          d.topRightGap <= 1 &&
          d.group &&
          d.groupBg !== "rgba(0, 0, 0, 0)" &&
          d.groupBg !== "transparent" &&
          d.groupRadius !== "0px" &&
          d.btnCount > 1 &&
          d.btnNoBorder &&
          d.divCount === d.btnCount - (d.sepCount > 0 ? 2 : 1) &&
          (d.sepCount === 0 ||
            (d.sepCount === 1 && d.sepW === "2px" && (d.divCount === 0 || d.divW === "1px"))),
      ),
    JSON.stringify({ latestDockGrid, latestDockList }),
  );
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(220);
  await ev(`window.scrollTo(0, 260)`);
  const listSelYBefore = await ev(`window.scrollY`);
  await ev(
    `(()=>{const w=document.querySelector('.ssd-dp-rows.is-list .ssd-scene-table');if(w)w.scrollTop=420;})()`,
  );
  await sleep(160);
  const listSelWrapBefore = await ev(
    `document.querySelector('.ssd-dp-rows.is-list .ssd-scene-table')?.scrollTop ?? 0`,
  );
  await ev(
    `document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row .ssd-scene-card-check')[5]?.click()`,
  );
  await sleep(240);
  const listSel = await ev(
    `(()=>{const wrap=document.querySelector('.ssd-dp-rows.is-list .ssd-scene-table');const tr=document.querySelector('.ssd-dp-rows.is-list tr.is-selected');const td=tr?.querySelector(':scope > td.select-col');const c=td?.querySelector('.ssd-scene-card-check');const field=document.querySelector('.ssd-dp-rows.is-list thead th.select-col');const cover=document.querySelector('.ssd-dp-rows.is-list thead th.cover_image-head');const thead=document.querySelector('.ssd-dp-rows.is-list thead');const btn=field?.querySelector('.ssd-list-cols-btn');const svg=btn?.querySelector('svg');if(!tr||!c||!field||!cover||!thead||!wrap)return {row:!!tr,check:!!c,field:!!field,cover:!!cover};const trr=tr.getBoundingClientRect();const cr=c.getBoundingClientRect();const tdr=td.getBoundingClientRect();const fr=field.getBoundingClientRect();const cor=cover.getBoundingClientRect();const wr=wrap.getBoundingClientRect();const thr=thead.getBoundingClientRect();const covTd=wrap.querySelector('tbody td.cover_image-data');const img=covTd?.querySelector('img');const cdr=covTd?.getBoundingClientRect();const ir=img?.getBoundingClientRect();const ims=img?getComputedStyle(img):null;const cds=covTd?getComputedStyle(covTd):null;return {row:!!tr,selectedRows:document.querySelectorAll('.ssd-dp-rows.is-list tr.is-selected').length,rowCursor:getComputedStyle(tr).cursor,bg:getComputedStyle(c).backgroundColor,afterOpacity:getComputedStyle(c,'::after').opacity,inCell:!!td,checkCenter:Math.round(Math.abs((cr.top+cr.height/2)-(trr.top+trr.height/2))),checkLeft:Math.round(cr.left-tdr.left),checkRightGap:Math.round(tdr.right-cr.right),coverGap:Math.round((ir?.left??0)-cr.right),coverW:cdr?Math.round(cdr.width):0,coverImgW:ir?Math.round(ir.width):0,coverImgL:ir?Math.round(ir.left):0,coverImgR:ir?Math.round(ir.right):0,coverTdL:cdr?Math.round(cdr.left):0,coverTdR:cdr?Math.round(cdr.right):0,coverFit:ims?.objectFit||'',coverPos:ims?.objectPosition||'',coverAlign:cds?.textAlign||'',selectW:Math.round(tdr.width),fieldLeftOfCover:fr.right<=cor.left+1,fieldInHead:field.parentElement?.parentElement===thead,svgClass:svg?.getAttribute('class')||'',svgViewBox:svg?.getAttribute('viewBox')||'',barGone:!document.querySelector('.ssd-list-cols-bar'),sticky:getComputedStyle(thead).position,stickyTop:Math.round(thr.top-wr.top),wrapTop:Math.round(wrap.scrollTop),scrollY:window.scrollY};})()`,
  );
  const listColToggle = await ev(
    `(()=>{const det=document.querySelector('.ssd-dp-rows.is-list .ssd-list-cols');if(!det)return {det:false};det.open=true;const wrap=document.querySelector('.ssd-dp-rows.is-list .ssd-scene-table');const colR=()=>{const td=wrap?.querySelector('tbody td.cover_image-data');const img=td?.querySelector('img');if(!td||!img)return null;const tr=td.getBoundingClientRect();const ir=img.getBoundingClientRect();return {l:Math.round(tr.left),w:Math.round(tr.width),imgL:Math.round(ir.left),imgW:Math.round(ir.width)};};const title=det.querySelector('input[data-column="title"]');const titleRow=title?.closest('.ssd-list-cols-item');const tags=det.querySelector('input[data-column="tags"]');const before=colR();title?.click();const afterTitle=colR();tags?.click();const afterTags=colR();const tagsHidden=wrap?.querySelector('thead th.tags-head')?.classList.contains('ssd-col-hidden')??false;tags?.click();const afterRestore=colR();return {det:true,titleDisabled:!!title?.disabled,titleChecked:!!title?.checked,titleOpacity:Number(getComputedStyle(titleRow).opacity||1),titleHidden:wrap?.querySelector('thead th.title-head')?.classList.contains('ssd-col-hidden')??true,tagsHidden,before,afterTitle,afterTags,afterRestore};})()`,
  );
  await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
  await sleep(180);
  // 列表模式默认角标：热门榜列表行在标题下方横向排一行（原版 .ssd-row-badges）
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="trending"]')?.click()`);
  await waitFor(
    () =>
      ev(
        `document.querySelector('.ssd-dp-tab[data-view="trending"]')?.classList.contains('on') && document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row td.title-data .ssd-list-badges').length > 0`,
      ),
    12000,
  );
  await sleep(220);
  const trendListBadges = await ev(
    `(()=>{const cell=document.querySelector('.ssd-dp-rows.is-list tr.ssd-dp-row td.title-data .ssd-list-badges')?.closest('td.title-data');if(!cell)return {found:false};const title=cell.firstElementChild;const b=cell.querySelector('.ssd-list-badges');const bc=getComputedStyle(b);const child=b.querySelector(':scope > *');const cc=child?getComputedStyle(child):null;const tr=title?.getBoundingClientRect();const br=b.getBoundingClientRect();return {found:true,count:document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row td.title-data .ssd-list-badges').length,pos:bc.position,flexDir:bc.flexDirection,flexWrap:bc.flexWrap,gap:bc.gap,marginTop:bc.marginTop,belowTitle:Math.round(br.top-(tr?.bottom||0)),badgeText:child?.textContent||'',lineHeight:cc?.lineHeight,pad:cc?.padding,radius:cc?.borderTopLeftRadius,pointer:bc.pointerEvents};})()`,
  );
  assert(
    "list-mode default badges render under the scene title as a horizontal row (original row-badges)",
    trendListBadges.found &&
      trendListBadges.count > 0 &&
      trendListBadges.pos === "static" &&
      trendListBadges.flexDir === "row" &&
      trendListBadges.flexWrap === "wrap" &&
      trendListBadges.gap === "4px" &&
      trendListBadges.marginTop === "4px" &&
      trendListBadges.belowTitle >= 2 &&
      trendListBadges.belowTitle <= 8 &&
      trendListBadges.badgeText !== "" &&
      trendListBadges.lineHeight === "15px" &&
      trendListBadges.pad === "0px 5px" &&
      trendListBadges.radius === "4px",
    JSON.stringify(trendListBadges),
  );
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="latest"]')?.click()`);
  await waitFor(
    () =>
      ev(
        `document.querySelector('.ssd-dp-tab[data-view="latest"]')?.classList.contains('on') && document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row').length > 0`,
      ),
    12000,
  );
  await sleep(180);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 10000);
  await sleep(220);
  assert(
    "list-mode blank area keeps default cursor (only cover/title links pointer; selecting row pointer)",
    listCursorIdle &&
      listCursorIdle.row !== "pointer" &&
      listCursorIdle.selectCell !== "pointer" &&
      listCursorIdle.textCell !== "pointer" &&
      listCursorIdle.coverLink === "pointer" &&
      (listCursorIdle.titleLink === "none" || listCursorIdle.titleLink === "pointer") &&
      listSel.rowCursor === "pointer",
    JSON.stringify({ listCursorIdle, rowCursor: listSel.rowCursor }),
  );
  assert(
    "list-mode scene selection checkbox renders checked state in left select-col; header sticky; cover fills centered without cropping",
    listSel.row &&
      listSel.selectedRows === 1 &&
      listSel.bg !== "rgba(0, 0, 0, 0)" &&
      listSel.afterOpacity === "1" &&
      listSel.inCell &&
      listSel.checkCenter <= 2 &&
      listSel.checkLeft === 8 &&
      listSel.checkRightGap === 2 &&
      listSel.coverGap === 2 &&
      listSel.coverW === 160 &&
      listSel.coverImgW === listSel.coverW &&
      listSel.coverImgL === listSel.coverTdL &&
      listSel.coverImgR === listSel.coverTdR &&
      listSel.coverFit === "contain" &&
      listSel.coverAlign === "center" &&
      listSel.selectW >= 29 &&
      listSel.selectW <= 31 &&
      listSel.fieldLeftOfCover &&
      listSel.fieldInHead &&
      listSel.svgClass.includes("fa-table-columns") &&
      listSel.svgViewBox === "0 0 448 512" &&
      listSel.barGone &&
      listSel.sticky === "sticky" &&
      Math.abs(listSel.stickyTop) <= 1 &&
      Math.abs(listSel.wrapTop - listSelWrapBefore) <= 2 &&
      listSelWrapBefore >= 400 &&
      Math.abs(listSel.scrollY - listSelYBefore) <= 2,
    JSON.stringify({ ...listSel, listSelWrapBefore }),
  );
  const sameCover = (a, b) =>
    a && b && a.l === b.l && a.w === b.w && a.imgL === b.imgL && a.imgW === b.imgW;
  assert(
    "list-mode select-col is compact; cover thumbnail fills centered column; toggling fields keeps cover geometry fixed; title field is locked and grayed",
    listColToggle.det &&
      listColToggle.titleDisabled &&
      listColToggle.titleChecked &&
      listColToggle.titleOpacity < 0.8 &&
      !listColToggle.titleHidden &&
      listColToggle.tagsHidden &&
      sameCover(listColToggle.before, listColToggle.afterTitle) &&
      sameCover(listColToggle.before, listColToggle.afterTags) &&
      sameCover(listColToggle.before, listColToggle.afterRestore) &&
      listColToggle.before.w <= 162,
    JSON.stringify(listColToggle),
  );

  // 移动端：多选工具条吸顶、标签筛选面板底部避让、详情翻页提示/横滑 + 防误触
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="latest"]')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 12000);
  await sleep(220);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await sleep(260);
  await ev(`window.scrollTo(0, 0)`);
  await sleep(80);
  const mobileDockGrid = await ev(pagerDockExpr);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-dp-rows.is-list tr.ssd-dp-row').length > 0`),
    12000,
  );
  await sleep(240);
  await ev(`window.scrollTo(0, 0)`);
  await sleep(80);
  const mobileDockList = await ev(pagerDockExpr);
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 12000);
  await sleep(220);
  await ev(`window.scrollTo(0, 0)`);
  assert(
    "mobile bottom pager docks centered above fixed bottom nav in grid and list modes; segmented solid group",
    mobileDockGrid &&
      mobileDockList &&
      [mobileDockGrid, mobileDockList].every(
        (d) =>
          d.pos === "sticky" &&
          d.centerDelta <= 1 &&
          Math.abs(d.bottomGap - d.barH) <= 2 &&
          d.offset === `${d.barH}px` &&
          d.group &&
          d.btnNoBorder,
      ),
    JSON.stringify({ mobileDockGrid, mobileDockList }),
  );
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(260);
  await ev(`window.scrollTo(0, 520)`);
  await sleep(240);
  const stickyMobile = await ev(
    `(()=>{const tb=document.querySelector('.ssd-dp-toolbar');const s=getComputedStyle(tb);return {top:s.top,pos:s.position,rectTop:Math.round(tb.getBoundingClientRect().top),stick:getComputedStyle(document.documentElement).getPropertyValue('--ssd-stick-top').trim(),scrollY};})()`,
  );
  await ev(`document.querySelector('.ssd-dp-selbar > .ssd-dp-selicon')?.click()`);
  await sleep(160);
  await ev(`window.scrollTo(0, 0)`);
  await sleep(160);
  assert(
    "mobile selection toolbar sticks flush to viewport top while scrolling",
    stickyMobile.pos === "sticky" &&
      stickyMobile.stick === "0px" &&
      stickyMobile.scrollY > 0 &&
      Math.abs(stickyMobile.rectTop) <= 1,
    JSON.stringify(stickyMobile),
  );

  await ev(`document.querySelector('.ssd-dp-tagbtn')?.click()`);
  await sleep(360);
  const tagPanelMobile = await ev(
    `(()=>{const p=document.querySelector('.ssd-tagf-panel');if(!p)return null;const r=p.getBoundingClientRect();const bars=[...document.querySelectorAll('nav,.navbar')].filter(x=>getComputedStyle(x).position==='fixed'&&x.getBoundingClientRect().height>=20&&x.getBoundingClientRect().bottom>=innerHeight-2);const barH=Math.round(Math.max(0,...bars.map(x=>x.getBoundingClientRect().height)));return {hidden:p.hidden,bottomGap:Math.round(innerHeight-r.bottom),barH,left:Math.round(r.left),right:Math.round(r.right),vw:innerWidth,rows:p.querySelectorAll('.ssd-tagf-row').length};})()`,
  );
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await sleep(160);
  assert(
    "mobile tag filter panel respects bottom fixed nav and safe-area clearance",
    tagPanelMobile &&
      !tagPanelMobile.hidden &&
      tagPanelMobile.rows > 0 &&
      tagPanelMobile.bottomGap >= Math.max(20, tagPanelMobile.barH + 4) &&
      tagPanelMobile.left >= 0 &&
      tagPanelMobile.right <= tagPanelMobile.vw,
    JSON.stringify(tagPanelMobile),
  );

  await ev(`document.querySelectorAll('.ssd-scene-card .card-section-title')[0]?.click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-scene-dialog')`), 6000);
  await sleep(240);
  const mobileDlg = await ev(
    `(()=>{const d=document.querySelector('.ssd-scene-dialog');const hint=d?.querySelector('.ssd-modal-navhint');return {title:d?.querySelector('.ssd-modal-title')?.textContent.trim()||'',navs:[...document.querySelectorAll('.ssd-modal-nav')].map(b=>getComputedStyle(b).display),hintMobile:hint?getComputedStyle(hint.querySelector('.ssd-navhint-mobile')).display:'',hintDesktop:hint?getComputedStyle(hint.querySelector('.ssd-navhint-desktop')).display:'',hintTxt:hint?.textContent||''};})()`,
  );
  const mobileFirstTitle = mobileDlg.title;
  const swipeScene = async (selector, dx, dy) => {
    await ev(
      `(()=>{const t=document.querySelector(${JSON.stringify(selector)});if(!t)return false;const x=200,y=420;const mk=(type,cx,cy)=>new TouchEvent(type,{bubbles:true,cancelable:true,touches:type==='touchend'?[]:[new Touch({identifier:1,target:t,clientX:cx,clientY:cy,pageX:cx,pageY:cy,screenX:cx,screenY:cy})],targetTouches:type==='touchend'?[]:[new Touch({identifier:1,target:t,clientX:cx,clientY:cy,pageX:cx,pageY:cy,screenX:cx,screenY:cy})],changedTouches:[new Touch({identifier:1,target:t,clientX:cx,clientY:cy,pageX:cx,pageY:cy,screenX:cx,screenY:cy})]});t.dispatchEvent(mk('touchstart',x,y));t.dispatchEvent(mk('touchend',x+${dx},y+${dy}));return true;})()`,
    );
  };
  await swipeScene(".ssd-scene-dialog .ssd-modal-title", -70, 4);
  await waitFor(
    () =>
      ev(
        `(()=>{const t=document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim()||'';return t!==''&&t!==${JSON.stringify(mobileFirstTitle)};})()`,
      ),
    5000,
  );
  const swipeNext = await ev(
    `(()=>({title:document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim()||'',hint:document.querySelector('.ssd-scene-dialog .ssd-modal-navhint')?.textContent||''}))()`,
  );
  await swipeScene(".ssd-scene-dialog .ssd-modal-cover", -80, 2);
  await sleep(220);
  const swipeCover = await ev(
    `document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim() || ''`,
  );
  await swipeScene(".ssd-scene-dialog .ssd-modal-title", -24, 1);
  await sleep(220);
  const swipeSmall = await ev(
    `document.querySelector('.ssd-scene-dialog .ssd-modal-title')?.textContent.trim() || ''`,
  );
  assert(
    "mobile scene dialog hides side arrows, shows swipe hint, swipes to adjacent scene, and ignores cover/small swipes",
    mobileDlg.navs.every((d) => d === "none") &&
      mobileDlg.hintMobile !== "none" &&
      mobileDlg.hintDesktop === "none" &&
      swipeNext.title !== "" &&
      swipeNext.title !== mobileFirstTitle &&
      /2 \/ \d+/.test(swipeNext.hint) &&
      swipeCover === swipeNext.title &&
      swipeSmall === swipeNext.title,
    JSON.stringify({
      mobileDlg,
      mobileFirstTitle,
      swipeNext,
      swipeCover,
      swipeSmall,
    }),
  );
  await ev(`document.querySelector('.ssd-scene-dialog > .ssd-modal-close')?.click()`);
  await waitFor(() => ev(`!document.querySelector('.ssd-scene-dialog')`), 5000);

  // 移动端演员卡大档：原生布局一张演员一行（2:3 封面 + 26px 复选框）
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="performers"]')?.click()`);
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini').length > 0`,
      ),
    12000,
  );
  await ev(
    `[...document.querySelectorAll('.ssd-view-performers .ssd-dp-subtabs .ssd-dp-tab')].find(b=>b.textContent.includes('本地有更新'))?.click()`,
  );
  await sleep(260);
  await ev(
    `(()=>{const i=document.querySelector('.ssd-dp-range');if(!i)return false;i.value='2';i.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`,
  );
  await waitFor(
    () => ev(`document.querySelector('.ssd-view-performers .ssd-perf-grid')?.dataset.csize==='2'`),
    6000,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-performers .ssd-dp-mini-pic img').length>0`),
    6000,
  );
  await sleep(220);
  const perfMobileLarge = await ev(
    `(()=>{const grid=document.querySelector('.ssd-view-performers .ssd-perf-grid');const cards=[...grid.children];const card=cards[0];const r=card.getBoundingClientRect();const pic=card.querySelector('.ssd-dp-mini-pic')?.getBoundingClientRect();const chk=card.querySelector('.ssd-mini-check');const gs=getComputedStyle(grid);return {csize:grid.dataset.csize,cols:gs.gridTemplateColumns.split(' ').filter(Boolean).length,cards:cards.length,rows:new Set(cards.map(c=>Math.round(c.getBoundingClientRect().top))).size,cardW:Math.round(r.width),gridW:Math.round(grid.getBoundingClientRect().width),picRatio:pic&&pic.height>0?+(pic.width/pic.height).toFixed(3):0,check:chk?getComputedStyle(chk).width:'',cls:card.className};})()`,
  );
  assert(
    "mobile large performer tier uses native poster card one performer per row",
    perfMobileLarge.csize === "2" &&
      perfMobileLarge.cls.includes("is-poster") &&
      perfMobileLarge.cols === 1 &&
      perfMobileLarge.rows === perfMobileLarge.cards &&
      perfMobileLarge.cardW >= perfMobileLarge.gridW - 2 &&
      perfMobileLarge.picRatio >= 0.65 &&
      perfMobileLarge.picRatio <= 0.69 &&
      perfMobileLarge.check === "16px",
    JSON.stringify(perfMobileLarge),
  );

  // 移动端中档：原生布局缩小版，窄屏两列
  await ev(
    `(()=>{const i=document.querySelector('.ssd-dp-range');if(!i)return false;i.value='1';i.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`,
  );
  await waitFor(
    () => ev(`document.querySelector('.ssd-view-performers .ssd-perf-grid')?.dataset.csize==='1'`),
    6000,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-performers .ssd-dp-mini-pic img').length>0`),
    6000,
  );
  await sleep(220);
  const perfMobileMedium = await ev(
    `(()=>{const grid=document.querySelector('.ssd-view-performers .ssd-perf-grid');const cards=[...grid.children];const card=cards[0];const r=card.getBoundingClientRect();const pic=card.querySelector('.ssd-dp-mini-pic')?.getBoundingClientRect();const chk=card.querySelector('.ssd-mini-check');const gs=getComputedStyle(grid);return {csize:grid.dataset.csize,cols:gs.gridTemplateColumns.split(' ').filter(Boolean).length,cards:cards.length,rows:new Set(cards.map(c=>Math.round(c.getBoundingClientRect().top))).size,cardW:Math.round(r.width),gridW:Math.round(grid.getBoundingClientRect().width),picRatio:pic&&pic.height>0?+(pic.width/pic.height).toFixed(3):0,check:chk?getComputedStyle(chk).width:'',cls:card.className};})()`,
  );
  assert(
    "mobile medium performer tier uses smaller native poster card two per row",
    perfMobileMedium.csize === "1" &&
      perfMobileMedium.cls.includes("is-poster") &&
      perfMobileMedium.cls.includes("is-sm") &&
      perfMobileMedium.cols === 2 &&
      perfMobileMedium.rows < perfMobileMedium.cards &&
      perfMobileMedium.cardW < perfMobileMedium.gridW * 0.55 &&
      perfMobileMedium.picRatio >= 0.65 &&
      perfMobileMedium.picRatio <= 0.69 &&
      perfMobileMedium.check === "16px",
    JSON.stringify(perfMobileMedium),
  );

  // iPad mini 竖屏 768：大档 3 列，中档比大档多 1~2 列（4~5 列）
  await send("Emulation.setDeviceMetricsOverride", {
    width: 768,
    height: 1024,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(320);
  await setPerfCsize(2);
  const perfIpadLarge = await ev(perfTierExpr);
  await setPerfCsize(1);
  const perfIpadMedium = await ev(perfTierExpr);
  assert(
    "iPad mini 768 performer grid: large tier 3 cols, medium tier adds 1-2 cols",
    perfIpadLarge &&
      perfIpadMedium &&
      perfIpadLarge.csize === "2" &&
      perfIpadLarge.colCount === 3 &&
      perfIpadMedium.csize === "1" &&
      perfIpadMedium.colCount >= perfIpadLarge.colCount + 1 &&
      perfIpadMedium.colCount <= perfIpadLarge.colCount + 2,
    JSON.stringify({ perfIpadLarge, perfIpadMedium }),
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(320);

  // 移动端宽屏布局：<561px 工具栏忽略宽屏差异，沿用未开启宽屏时的满宽/可见底边/默认对齐
  const mobileWideToolbarExpr = `(()=>{const page=document.querySelector('.ssd-dp-page');const tb=document.querySelector('.ssd-dp-toolbar');const sw=tb.querySelector('.ssd-dp-searchwrap');const tag=tb.querySelector('.ssd-tagf');const more=tb.querySelector('.ssd-dp-more');const sb=tb.querySelector('.ssd-dp-selbar');const r=e=>e.getBoundingClientRect();const rr=r(tb),mr=r(more),sr=r(sw),tr=r(tag);const sc=tb?getComputedStyle(tb):null;const ps=page?getComputedStyle(page):null;const pageInner=page?Math.round(page.clientWidth-parseFloat(ps.paddingLeft)-parseFloat(ps.paddingRight)):0;const tagVisible=!!tag&&!tag.hidden&&getComputedStyle(tag).display!=='none'&&tr.width>0;return {vw:innerWidth,tbH:Math.round(rr.height),tbW:Math.round(rr.width),tbL:Math.round(rr.left),tbAlign:sc?.alignSelf||'',tbBorder:sc?.borderBottomColor||'',pageInner,tbFull:Math.abs(Math.round(rr.width)-pageInner)<=1,searchW:Math.round(sr.width),moreW:Math.round(mr.width),moreDisp:getComputedStyle(more).display,moreSameRowSearch:Math.abs(mr.top+mr.height/2-(sr.top+sr.height/2))<=8,moreSameRowTag:!tagVisible||Math.abs(mr.top+mr.height/2-(tr.top+tr.height/2))<=8,tagVisible,moreRightInTb:Math.round(rr.right-10-mr.right),selTop:sb&&!sb.hidden?Math.round(r(sb).top):0,searchBottom:Math.round(sr.bottom),selW:sb&&!sb.hidden?Math.round(r(sb).width):0,overflow:document.documentElement.scrollWidth-innerWidth};})()`;
  const mobileBaseNormal = await ev(mobileWideToolbarExpr);
  await ev(
    `document.querySelector('.ssd-dp-page')?.classList.add('is-wide'); window.dispatchEvent(new Event('resize'));`,
  );
  await sleep(420);
  const mobileWideNormal = await ev(mobileWideToolbarExpr);
  assert(
    "mobile <561px toolbar ignores wide layout: full-width with visible border and default alignment, More stays on first row",
    mobileBaseNormal.tbFull &&
      mobileWideNormal.tbFull &&
      mobileWideNormal.tbAlign === mobileBaseNormal.tbAlign &&
      mobileWideNormal.tbBorder === mobileBaseNormal.tbBorder &&
      mobileWideNormal.moreW > 0 &&
      mobileWideNormal.moreSameRowSearch &&
      mobileWideNormal.moreSameRowTag &&
      mobileWideNormal.moreRightInTb >= -1 &&
      mobileWideNormal.moreRightInTb <= 1 &&
      mobileWideNormal.tbH <= 58 &&
      mobileWideNormal.searchW >= 180 &&
      mobileWideNormal.overflow <= 0,
    JSON.stringify({ mobileBaseNormal, mobileWideNormal }),
  );
  await ev(`document.querySelector('.ssd-dp-selbtn')?.click()`);
  await sleep(600);
  // 进入多选触发重渲染时会按偏好重建 is-wide，这里重新打上类确保测的是宽屏布局多选态
  await ev(
    `document.querySelector('.ssd-dp-page')?.classList.add('is-wide'); window.dispatchEvent(new Event('resize'));`,
  );
  await sleep(160);
  const mobileWideSelect = await ev(mobileWideToolbarExpr);
  assert(
    "mobile selection toolbar in wide layout keeps More on first row and selection bar below",
    mobileWideSelect.tbFull &&
      mobileWideSelect.moreW > 0 &&
      mobileWideSelect.moreSameRowSearch &&
      mobileWideSelect.moreSameRowTag &&
      mobileWideSelect.moreRightInTb >= -1 &&
      mobileWideSelect.moreRightInTb <= 1 &&
      mobileWideSelect.selTop >= mobileWideSelect.searchBottom - 1 &&
      mobileWideSelect.selW >= 300 &&
      mobileWideSelect.tbH <= 100 &&
      mobileWideSelect.overflow <= 0,
    JSON.stringify(mobileWideSelect),
  );
  await ev(`document.querySelector('.ssd-dp-selbar .ssd-dp-selicon[title*="退出多选"]')?.click()`);
  await sleep(300);
  await ev(
    `document.querySelector('.ssd-dp-page')?.classList.remove('is-wide'); window.dispatchEvent(new Event('resize'));`,
  );
  await sleep(300);

  // 移动端热门页：近期热门 / 累计热度 子 tab 均横向铺满整行；累计热度的时间范围换到下一行
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="trending"]')?.click()`);
  await waitFor(
    () =>
      ev(`document.querySelectorAll('.ssd-view-trending .ssd-dp-subtabs .ssd-dp-tab').length >= 2`),
    12000,
  );
  await sleep(300);
  const mobileTrendExpr = `(()=>{const head=document.querySelector('.ssd-view-trending .ssd-dp-subhead');const tabs=head?.querySelector('.ssd-dp-subtabs');const btns=[...(tabs?.querySelectorAll('.ssd-dp-tab')||[])];const range=head?.querySelector('.ssd-range');const r=e=>e.getBoundingClientRect();if(!head||!tabs)return null;const hr=r(head),tr=r(tabs),bs=btns.map(r);const headCS=getComputedStyle(head);return {headW:Math.round(hr.width),tabsW:Math.round(tr.width),headL:Math.round(hr.left),tabsL:Math.round(tr.left),tabsR:Math.round(tr.right),headFlex:headCS.flex,tabsDisp:getComputedStyle(tabs).display,btns:btns.map((b,i)=>({on:b.classList.contains('on'),l:Math.round(bs[i].left),r:Math.round(bs[i].right),w:Math.round(bs[i].width)})),range:range?{l:Math.round(r(range).left),t:Math.round(r(range).top)}:null,tabsBottom:Math.round(tr.bottom),overflow:document.documentElement.scrollWidth-innerWidth};})()`;
  const mobileTrendRecent = await ev(mobileTrendExpr);
  await ev(
    `document.querySelectorAll('.ssd-view-trending .ssd-dp-subtabs .ssd-dp-tab')[1]?.click()`,
  );
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-view-trending .ssd-dp-subhead .ssd-range')`),
    6000,
  );
  await sleep(260);
  const mobileTrendPopular = await ev(mobileTrendExpr);
  const trendFills = (t) =>
    t &&
    t.headW === t.tabsW &&
    t.headL === t.tabsL &&
    t.headFlex.includes("100%") &&
    t.tabsDisp === "flex" &&
    t.btns.length === 2 &&
    t.btns.every((b) => Math.abs(b.w - (t.tabsW - 10) / 2) <= 3) &&
    t.overflow <= 0;
  assert(
    "mobile trending subtabs fill full row in recent and popular modes; range control wraps below",
    trendFills(mobileTrendRecent) &&
      trendFills(mobileTrendPopular) &&
      mobileTrendPopular.btns[1].on &&
      mobileTrendPopular.range &&
      mobileTrendPopular.range.t >= mobileTrendPopular.tabsBottom - 1,
    JSON.stringify({ mobileTrendRecent, mobileTrendPopular }),
  );

  // ── 未读样式 / 工作室列表与排序 / 钻取页排序与未读 / 排序未读选项禁用 ──
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await ev(
    `(()=>{localStorage.setItem('SSD:dp:read.v1','{"marks":{}}');localStorage.setItem('SSD:dp:read.seeded.v1','1');})()`,
  );
  await send("Page.navigate", {
    url: "http://localhost:9999/plugins/stashDiscover?view=studios&ssdUnread=1",
  });
  await waitFor(
    () =>
      ev(
        `document.querySelector('.ssd-dp-tab[data-view="studios"]')?.classList.contains('on') && document.querySelectorAll('.ssd-view-studios .ssd-scene-card.ssd-card-new').length > 0`,
      ),
    25000,
  );
  await sleep(300);
  const unreadCardStyle = await ev(
    `(()=>{const c=document.querySelector('.ssd-view-studios .ssd-scene-card.ssd-card-new');if(!c)return null;const a=getComputedStyle(c,'::after'),b=getComputedStyle(c,'::before');const p=document.createElement('span');p.style.color='var(--ssd-re)';document.body.appendChild(p);const re=getComputedStyle(p).color;p.remove();const pa=document.createElement('div');pa.style.background='color-mix(in srgb, var(--ssd-re) 9%, transparent)';document.body.appendChild(pa);const expectedBg=getComputedStyle(pa).backgroundColor;pa.remove();return {cardShadow:getComputedStyle(c).boxShadow,isolation:getComputedStyle(c).isolation,re,afterPos:a.position,afterTop:a.top,afterLeft:a.left,afterRight:a.right,afterBottom:a.bottom,afterZ:a.zIndex,afterPointer:a.pointerEvents,afterBorder:a.borderTopWidth+' '+a.borderTopStyle+' '+a.borderTopColor,beforePos:b.position,beforeZ:b.zIndex,beforePointer:b.pointerEvents,beforeBg:b.backgroundColor,expectedBg};})()`,
  );
  assert(
    "unread card uses original pink --ssd-re inner 2px border (::after) and 9% background filter (::before), no outer shadow",
    unreadCardStyle &&
      unreadCardStyle.isolation === "isolate" &&
      !unreadCardStyle.cardShadow.includes("225, 29, 72") &&
      unreadCardStyle.afterPos === "absolute" &&
      unreadCardStyle.afterTop === "0px" &&
      unreadCardStyle.afterLeft === "0px" &&
      unreadCardStyle.afterRight === "0px" &&
      unreadCardStyle.afterBottom === "0px" &&
      unreadCardStyle.afterZ === "12" &&
      unreadCardStyle.afterPointer === "none" &&
      unreadCardStyle.afterBorder === "2px solid " + unreadCardStyle.re &&
      unreadCardStyle.beforePos === "absolute" &&
      unreadCardStyle.beforeZ === "-1" &&
      unreadCardStyle.beforePointer === "none" &&
      unreadCardStyle.beforeBg === unreadCardStyle.expectedBg,
    JSON.stringify(unreadCardStyle),
  );

  // 工作室 tab 列表模式：原来点击无效（renderStudiosView 忽略 mode）；现在应生成表格行
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-view-studios .ssd-dp-rows.is-list tr.ssd-dp-row').length > 0`,
      ),
    8000,
  );
  await sleep(220);
  const studioList = await ev(
    `(()=>{const rows=[...document.querySelectorAll('.ssd-view-studios .ssd-dp-rows.is-list tr.ssd-dp-row')];const tr=rows.find(r=>r.classList.contains('ssd-row-new'));const td=tr?.children[1];const cover=tr?.querySelector('td.cover_image-data');const p=document.createElement('span');p.style.color='var(--ssd-re)';document.body.appendChild(p);const re=getComputedStyle(p).color;p.remove();const pb=document.createElement('div');pb.style.background='color-mix(in srgb, var(--ssd-re) 14%, transparent)';document.body.appendChild(pb);const expectedBg=getComputedStyle(pb).backgroundColor;pb.remove();return {rows:rows.length,cards:document.querySelectorAll('.ssd-view-studios .ssd-scene-card').length,newRows:rows.filter(r=>r.classList.contains('ssd-row-new')).length,rowShadow:tr?getComputedStyle(tr).boxShadow:'',bg:td?getComputedStyle(td).backgroundColor:'',expectedBg,coverColor:cover?getComputedStyle(cover).outlineColor:'',coverWidth:cover?getComputedStyle(cover).outlineWidth:'',coverStyle:cover?getComputedStyle(cover).outlineStyle:'',coverOffset:cover?getComputedStyle(cover).outlineOffset:'',re};})()`,
  );
  assert(
    "studios tab supports list mode; unread list row uses original 14% --ssd-re background and 2px inner cover outline without left bar",
    studioList.rows > 0 &&
      studioList.cards === 0 &&
      studioList.newRows > 0 &&
      studioList.rowShadow === "none" &&
      studioList.bg === studioList.expectedBg &&
      studioList.coverColor === studioList.re &&
      studioList.coverWidth === "2px" &&
      studioList.coverStyle === "solid" &&
      studioList.coverOffset === "-2px",
    JSON.stringify(studioList),
  );
  const studioListAlign = await ev(
    `(()=>{const wrap=document.querySelector('.ssd-view-studios .ssd-scene-table');const ths=[...wrap.querySelectorAll('thead th')].filter(x=>!x.classList.contains('ssd-col-hidden')&&!x.classList.contains('select-col')&&!x.classList.contains('border-row'));const tds=[...(wrap.querySelector('tbody tr')?.children||[])].filter(x=>!x.classList.contains('select-col'));const bad=[];ths.forEach(x=>{const ok=x.classList.contains('cover_image-head')?getComputedStyle(x).textAlign==='center':getComputedStyle(x).textAlign==='left';if(!ok)bad.push(x.className+':'+getComputedStyle(x).textAlign);});tds.forEach(x=>{const ok=x.classList.contains('cover_image-data')?getComputedStyle(x).textAlign==='center':getComputedStyle(x).textAlign==='left';if(!ok)bad.push(x.className+':'+getComputedStyle(x).textAlign);});return {thCount:ths.length,tdCount:tds.length,bad,coverTh:wrap.querySelector('thead th.cover_image-head')?getComputedStyle(wrap.querySelector('thead th.cover_image-head')).textAlign:'',coverTd:wrap.querySelector('tbody td.cover_image-data')?getComputedStyle(wrap.querySelector('tbody td.cover_image-data')).textAlign:''};})()`,
  );
  assert(
    "scene list headers and values are left aligned except cover column (centered)",
    studioListAlign.thCount > 0 &&
      studioListAlign.tdCount > 0 &&
      studioListAlign.bad.length === 0 &&
      studioListAlign.coverTh === "center" &&
      studioListAlign.coverTd === "center",
    JSON.stringify(studioListAlign),
  );

  // 工作室 tab 排序（列表）：按标题升序后列表行顺序与 localeCompare 结果一致
  await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(s=>[...s.options].some(o=>o.value==='title'));if(!s)return false;s.value='title';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`,
  );
  await waitFor(
    () =>
      ev(
        `[...document.querySelectorAll('.ssd-dp-toolbar select')].some(s=>[...s.options].some(o=>o.value==='title') && s.value==='title')`,
      ),
    6000,
  );
  await sleep(260);
  const studioSortList = await ev(
    `(()=>{const rows=[...document.querySelectorAll('.ssd-view-studios .ssd-dp-rows.is-list tr.ssd-dp-row')];const titles=rows.map(r=>(r.__ssdItem?.title||r.__ssdItem?.code||''));const expected=[...titles].sort((a,b)=>a.localeCompare(b));return {count:titles.length,ordered:titles.every((t,i)=>t===expected[i]),first:titles[0]||'',last:titles[titles.length-1]||''};})()`,
  );
  assert(
    "studios tab toolbar sort works in list mode (title ascending matches localeCompare)",
    studioSortList.count > 0 && studioSortList.ordered,
    JSON.stringify(studioSortList),
  );

  // 切回网格；工作室 tab 排序同样作用于网格
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-studios .ssd-scene-card').length > 0`),
    8000,
  );
  await sleep(220);
  const studioSortGrid = await ev(
    `(()=>{const cards=[...document.querySelectorAll('.ssd-view-studios .ssd-scene-card')];const titles=cards.map(c=>(c.__ssdItem?.title||c.__ssdItem?.code||''));const expected=[...titles].sort((a,b)=>a.localeCompare(b));return {count:titles.length,ordered:titles.every((t,i)=>t===expected[i])};})()`,
  );
  assert(
    "studios tab toolbar sort also reorders the grid",
    studioSortGrid.count > 0 && studioSortGrid.ordered,
    JSON.stringify(studioSortGrid),
  );

  // 工作室钻取页：工具栏排序可用；日期升序可翻出已发布未读卡，未读框默认显示
  await ev(`document.querySelector('.ssd-view-studios .ssd-dp-grpchip')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-studio-drill')`), 8000);
  await sleep(300);
  const studioDrillInit = await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(s=>[...s.options].some(o=>o.value==='title'));const cards=[...document.querySelectorAll('.ssd-dp-studio-drill .ssd-scene-card')];const pic=document.querySelector('.ssd-dp-studio-drill .ssd-dp-studiopic');const pimg=pic?.querySelector('img');const pb=pic?getComputedStyle(pic,'::before'):null;const ps=pimg?getComputedStyle(pimg):null;const back=document.querySelector('.ssd-dp-studio-drill .ssd-dp-extbtn');const bs=back?getComputedStyle(back):null;const home=document.querySelector('.ssd-dp-studio-drill .ssd-dp-pfactions a[href*="/studios/"]');const boxBtn=[...document.querySelectorAll('.ssd-dp-studio-drill .ssd-dp-pfactions a.ssd-dp-btn')].find(a=>(a.title||'').includes('stash-box'));const boxText=boxBtn?.querySelector('.ssd-dp-btxt')?.textContent||'';const boxExt=!!boxBtn?.querySelector('.ssd-dp-bico svg');const titles=cards.map(c=>(c.__ssdItem?.title||c.__ssdItem?.code||''));const expected=[...titles].sort((a,b)=>a.localeCompare(b));return {select:!!s,sortDisabled:s?.disabled===true,unreadExists:!!s?.querySelector('option[value=unread]'),hotExists:!!s?.querySelector('option[value=hot]'),cards:cards.length,titleOrdered:titles.every((d,i)=>d===expected[i]),picImg:pimg?.getAttribute('src')||'',picText:pic?.textContent.trim()||'',picBg:pic?.style.getPropertyValue('--ssd-studio-bg')||'',picIsolation:pic?getComputedStyle(pic).isolation:'',beforePos:pb?.position||'',beforeBg:pb?.backgroundImage||'',beforeSize:pb?.backgroundSize||'',beforeFilter:pb?.filter||'',beforeZ:pb?.zIndex||'',imgFit:ps?.objectFit||'',imgPos:ps?.objectPosition||'',imgW:ps?.width||'',imgH:ps?.height||'',imgRadius:ps?.borderRadius||'',backRect:back?{x:back.getBoundingClientRect().left+back.getBoundingClientRect().width/2,y:back.getBoundingClientRect().top+back.getBoundingClientRect().height/2}:null,backBorderW:bs?.borderTopWidth||'',backBorderColor:bs?.borderTopColor||'',backColor:bs?.color||'',backTransition:bs?.transition||'',homeHref:home?.getAttribute('href')||'',boxHref:boxBtn?.getAttribute('href')||'',boxText,boxTarget:boxBtn?.getAttribute('target')||'',boxRel:boxBtn?.getAttribute('rel')||'',boxExt,boxTitle:boxBtn?.title||''};})()`,
  );
  if (studioDrillInit.backRect) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: studioDrillInit.backRect.x,
      y: studioDrillInit.backRect.y,
    });
    await sleep(260);
  }
  const studioBackHover = await ev(
    `(()=>{const b=document.querySelector('.ssd-dp-studio-drill .ssd-dp-extbtn');const p=document.createElement('span');p.style.cssText='position:absolute;visibility:hidden;color:var(--ssd-accent-text);border-color:var(--ssd-accent-text)';document.body.appendChild(p);const accent=getComputedStyle(p).color;const accentBorder=getComputedStyle(p).borderTopColor;p.remove();const cs=b?getComputedStyle(b):null;return {color:cs?.color||'',borderColor:cs?.borderTopColor||'',accent,accentBorder,transition:cs?.transition||'',cursor:cs?.cursor||''};})()`,
  );
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
  await sleep(160);
  await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(s=>[...s.options].some(o=>o.value==='title'));if(!s)return false;s.value='date-asc';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`,
  );
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-dp-studio-drill .ssd-scene-card.ssd-card-new').length > 0 && [...document.querySelectorAll('.ssd-dp-toolbar select')].some(s=>[...s.options].some(o=>o.value==='title') && s.value==='date-asc')`,
      ),
    8000,
  );
  await sleep(240);
  const studioDrill = await ev(
    `(()=>{const cards=[...document.querySelectorAll('.ssd-dp-studio-drill .ssd-scene-card')];const dates=cards.map(c=>c.__ssdItem?.releaseDate||'');const expected=[...dates].sort((a,b)=>a.localeCompare(b));return {cards:cards.length,newCards:cards.filter(c=>c.classList.contains('ssd-card-new')).length,ordered:dates.every((d,i)=>d===expected[i])};})()`,
  );
  assert(
    "studio drill toolbar sort is enabled and reorders scenes; unread cards are marked even without unread sort (after date-asc shows published unread)",
    studioDrillInit.select &&
      !studioDrillInit.sortDisabled &&
      studioDrillInit.unreadExists &&
      !studioDrillInit.hotExists &&
      studioDrillInit.cards > 0 &&
      studioDrillInit.titleOrdered &&
      studioDrillInit.boxHref.startsWith("http") &&
      studioDrillInit.boxHref.includes("/studios/") &&
      studioDrillInit.boxText !== "" &&
      studioDrillInit.boxTarget === "_blank" &&
      studioDrillInit.boxRel.includes("noopener") &&
      studioDrillInit.boxExt === true &&
      studioDrillInit.boxTitle.includes("stash-box") &&
      studioDrillInit.boxHref !== studioDrillInit.homeHref &&
      (studioDrillInit.picImg.includes("/studio/") || studioDrillInit.picText !== "") &&
      studioDrill.cards > 0 &&
      studioDrill.newCards > 0 &&
      studioDrill.ordered,
    JSON.stringify({ studioDrillInit, studioDrill }),
  );
  assert(
    "studio drill cover fits contain over darkened blurred same-image backdrop",
    studioDrillInit.picBg.includes("url(") &&
      studioDrillInit.picBg.includes("/studio/") &&
      studioDrillInit.picIsolation === "isolate" &&
      studioDrillInit.beforePos === "absolute" &&
      studioDrillInit.beforeBg.includes("/studio/") &&
      studioDrillInit.beforeSize === "cover" &&
      studioDrillInit.beforeFilter.includes("blur(18px)") &&
      studioDrillInit.beforeFilter.includes("brightness(0.46)") &&
      studioDrillInit.beforeZ === "-1" &&
      studioDrillInit.imgFit === "contain" &&
      studioDrillInit.imgPos === "50% 50%" &&
      studioDrillInit.imgW === "136px" &&
      studioDrillInit.imgH === "136px" &&
      studioDrillInit.imgRadius === "0px",
    JSON.stringify({
      picBg: studioDrillInit.picBg,
      picIsolation: studioDrillInit.picIsolation,
      beforePos: studioDrillInit.beforePos,
      beforeBg: studioDrillInit.beforeBg,
      beforeSize: studioDrillInit.beforeSize,
      beforeFilter: studioDrillInit.beforeFilter,
      beforeZ: studioDrillInit.beforeZ,
      imgFit: studioDrillInit.imgFit,
      imgPos: studioDrillInit.imgPos,
      imgW: studioDrillInit.imgW,
      imgH: studioDrillInit.imgH,
      imgRadius: studioDrillInit.imgRadius,
    }),
  );
  assert(
    "drill back button mirrors original hover: bordered button transitioning color & border to theme accent",
    studioDrillInit.backBorderW === "1px" &&
      studioDrillInit.backBorderColor !== studioBackHover.accentBorder &&
      studioDrillInit.backTransition.includes("color 0.15s") &&
      studioDrillInit.backTransition.includes("border-color 0.15s") &&
      studioBackHover.color === studioBackHover.accent &&
      studioBackHover.borderColor === studioBackHover.accentBorder &&
      studioBackHover.transition.includes("color 0.15s") &&
      studioBackHover.transition.includes("border-color 0.15s") &&
      studioBackHover.cursor === "pointer",
    JSON.stringify({
      base: {
        borderW: studioDrillInit.backBorderW,
        borderColor: studioDrillInit.backBorderColor,
        color: studioDrillInit.backColor,
        transition: studioDrillInit.backTransition,
      },
      hover: studioBackHover,
    }),
  );
  await ev(`document.querySelector('.ssd-dp-studio-drill .ssd-dp-extbtn')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-studios .ssd-scene-card').length > 0`),
    8000,
  );
  await sleep(220);

  // 演员钻取页：从最新网格卡的本地演员头像进入；排序可用、未读默认标出
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="latest"]')?.click()`);
  await waitFor(
    () =>
      ev(
        `document.querySelector('.ssd-dp-tab[data-view="latest"]')?.classList.contains('on') && document.querySelectorAll('.ssd-scene-card').length > 0`,
      ),
    15000,
  );
  await sleep(320);
  await hoverCardBadge("performer");
  await ev(
    `(()=>{const p=document.querySelector('.popover.hover-popover-content');const img=p?.querySelector('.performer-tag-container img');img?.click();})()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-performer-drill')`), 12000);
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-dp-performer-drill .ssd-scene-card').length > 0 || !!document.querySelector('.ssd-dp-performer-drill .ssd-dp-statebox')`,
      ),
    15000,
  );
  await sleep(300);
  const perfDrillSelect = await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(s=>[...s.options].some(o=>o.value==='title'));return s?{exists:true,disabled:s.disabled,unreadExists:!!s.querySelector('option[value=unread]'),hotExists:!!s.querySelector('option[value=hot]')}:{exists:false};})()`,
  );
  await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(s=>[...s.options].some(o=>o.value==='title'));if(!s)return false;s.value='date-asc';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`,
  );
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-dp-performer-drill .ssd-scene-card').length > 0 && [...document.querySelectorAll('.ssd-dp-toolbar select')].some(s=>[...s.options].some(o=>o.value==='title') && s.value==='date-asc')`,
      ),
    10000,
  );
  await sleep(260);
  const perfDrill = await ev(
    `(()=>{const cards=[...document.querySelectorAll('.ssd-dp-performer-drill .ssd-scene-card')];const dates=cards.map(c=>c.__ssdItem?.releaseDate||'');const expected=[...dates].sort((a,b)=>a.localeCompare(b));return {cards:cards.length,newCards:cards.filter(c=>c.classList.contains('ssd-card-new')).length,ordered:dates.every((d,i)=>d===expected[i]),firstDate:dates[0]||''};})()`,
  );
  assert(
    "performer drill toolbar sort is enabled, sorts scenes, and marks unread cards by default",
    perfDrillSelect.exists &&
      !perfDrillSelect.disabled &&
      perfDrillSelect.unreadExists &&
      !perfDrillSelect.hotExists &&
      perfDrill.cards > 0 &&
      perfDrill.ordered &&
      perfDrill.newCards > 0,
    JSON.stringify({ perfDrillSelect, perfDrill }),
  );
  await ev(`document.querySelector('.ssd-dp-performer-drill .ssd-dp-extbtn')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 10000);
  await sleep(280);

  // 热门 / 发现演员：热门保留「原榜顺序」，未读场景选项直接隐藏（不再置灰）
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="trending"]')?.click()`);
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-trending .ssd-scene-card').length > 0`),
    15000,
  );
  await sleep(260);
  const trendingSort = await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(s=>[...s.options].some(o=>o.value==='title'));return s?{exists:true,value:s.value,disabled:s.disabled,values:[...s.options].map(o=>o.value),hotExists:!!s.querySelector('option[value=hot]'),unreadExists:!!s.querySelector('option[value=unread]')}:{exists:false};})()`,
  );
  assert(
    "trending sort select keeps hot order and hides unread option entirely",
    trendingSort.exists &&
      !trendingSort.disabled &&
      trendingSort.hotExists &&
      !trendingSort.unreadExists &&
      trendingSort.value === "hot",
    JSON.stringify(trendingSort),
  );
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="performers"]')?.click()`);
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini').length > 0`,
      ),
    12000,
  );
  await sleep(260);
  const perfSubtabs = await ev(
    `[...document.querySelectorAll('.ssd-view-performers .ssd-dp-subtabs .ssd-dp-tab')].map(b=>b.textContent.trim())`,
  );
  const perfSortRead = `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(x=>x.title==='排序方式');const pp=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(x=>x.options.length>0&&[...x.options].every(o=>o.textContent.includes('/ 页')));return {exists:!!s,value:s?.value||'',disabled:s?.disabled===true,values:s?[...s.options].map(o=>o.value):[],labels:s?[...s.options].map(o=>o.textContent||''):[],pp:pp?{count:pp.options.length,value:pp.value,disabled:pp.disabled,title:pp.title}:null};})()`;
  const clickPerfSubtab = async (index) => {
    await ev(
      `document.querySelectorAll('.ssd-view-performers .ssd-dp-subtabs .ssd-dp-tab')[${index}]?.click()`,
    );
    await waitFor(
      () =>
        ev(
          `document.querySelectorAll('.ssd-view-performers .ssd-dp-subtabs .ssd-dp-tab')[${index}]?.classList.contains('on') === true`,
        ),
      5000,
    );
    await sleep(320);
  };
  const sceneSortKeys = [
    "date-desc",
    "date-asc",
    "title",
    "perf-asc",
    "perf-desc",
    "hot",
    "unread",
  ];
  const hasOnlyPerformerOpts = (info, expected) =>
    info.exists &&
    !info.disabled &&
    JSON.stringify(info.values) === JSON.stringify(expected) &&
    info.values.every((value) => !sceneSortKeys.includes(value));

  await clickPerfSubtab(0);
  const perfLocalSort = await ev(perfSortRead);
  await ev(
    `(()=>{const s=[...document.querySelectorAll('.ssd-dp-toolbar select')].find(x=>x.title==='排序方式');if(!s)return false;s.value='name';s.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`,
  );
  await sleep(260);
  const perfLocalNameOrdered = await ev(
    `(()=>{const names=[...document.querySelectorAll('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini')].map(c=>(c.querySelector('.ssd-dp-mini-name-text')||c.querySelector('.ssd-dp-mini-name'))?.textContent.trim()||'');return {names:names.slice(0,8),ordered:names.every((n,i)=>i===0||names[i-1].localeCompare(n)<=0),count:names.length};})()`,
  );
  assert(
    "performers local subtab uses dedicated sort options (default/name/age/newest/works), hides all scene sorts, sorts by name, and per-page unlocks outside overview",
    perfSubtabs.length === 3 &&
      perfSubtabs[0].includes("本地有更新") &&
      hasOnlyPerformerOpts(perfLocalSort, [
        "default",
        "name",
        "age-asc",
        "new-desc",
        "latest-desc",
        "works-desc",
      ]) &&
      JSON.stringify(perfLocalSort.labels) ===
        JSON.stringify(["默认", "名字 A→Z", "年龄 ↑", "新作数 ↓", "最新作品 ↓", "作品数 ↓"]) &&
      perfLocalSort.value === "default" &&
      perfLocalSort.pp &&
      perfLocalSort.pp.count > 1 &&
      !perfLocalSort.pp.disabled &&
      perfLocalSort.pp.title === "每页数量" &&
      perfLocalNameOrdered.count > 1 &&
      perfLocalNameOrdered.ordered,
    JSON.stringify({ perfSubtabs, perfLocalSort, perfLocalNameOrdered }),
  );

  await setPerfCsize(2);
  await clickPerfSubtab(1);
  const perfCoSort = await ev(perfSortRead);
  const perfCoBadge = await ev(
    `(()=>{const b=document.querySelector('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini.is-poster .ssd-dp-mini-badge.co');if(!b)return null;const svg=b.querySelector('.ssd-dp-mini-badge-svg');const sr=svg?.getBoundingClientRect();const cs=getComputedStyle(b);return {text:b.textContent.trim(),hasIco:b.classList.contains('has-ico'),svg:!!svg,circles:b.querySelectorAll('svg circle').length,title:b.title||'',svgW:sr?Math.round(sr.width*10)/10:0,svgH:sr?Math.round(sr.height*10)/10:0,stroke:svg?getComputedStyle(svg).strokeWidth:'',gap:cs.gap};})()`,
  );
  assert(
    "performers co-star subtab uses dedicated sort options (default/name/co-scenes/newest/co-stars) without scene sorts",
    perfSubtabs[1].includes("共同出演") &&
      hasOnlyPerformerOpts(perfCoSort, [
        "default",
        "name",
        "count-desc",
        "latest-desc",
        "co-desc",
      ]) &&
      JSON.stringify(perfCoSort.labels) ===
        JSON.stringify(["默认", "名字 A→Z", "同场次数 ↓", "最新作品 ↓", "共演人数 ↓"]) &&
      perfCoSort.value === "default",
    JSON.stringify(perfCoSort),
  );
  const coBadgeOldText = await ev(
    `[...document.querySelectorAll('.ssd-dp-mini-badge.co, .ssd-dp-mini-badge.co-plus')].filter(b=>/共同出演|补充共演/.test(b.textContent||'')).length`,
  );
  const coPlusInfo = await ev(
    `(()=>{const b=document.querySelector('.ssd-dp-mini-badge.co-plus');if(!b)return null;const card=b.closest('.ssd-dp-mini');const svg=b.querySelector('.ssd-dp-mini-badge-svg');const cs=getComputedStyle(b);return {text:b.textContent.trim(),hasIco:b.classList.contains('has-ico'),svg:!!svg,circles:b.querySelectorAll('svg circle').length,title:b.title||'',bg:cs.backgroundColor,color:cs.color,poster:!!card?.classList.contains('is-poster'),svgStroke:svg?svg.getAttribute('stroke-width')||'':''};})()`,
  );
  const neutralColor = (value) => {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value || "");
    if (!m) return false;
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return Math.max(r, g, b) - Math.min(r, g, b) <= 14;
  };
  assert(
    "co-plus fallback badge uses neutral intersecting-circles icon + count",
    coPlusInfo === null ||
      (/^\d+$/.test(coPlusInfo.text) &&
        coPlusInfo.hasIco &&
        coPlusInfo.svg &&
        coPlusInfo.circles === 2 &&
        coPlusInfo.title.includes("补充共演") &&
        coPlusInfo.svgStroke === "2.2" &&
        neutralColor(coPlusInfo.bg) &&
        (!coPlusInfo.poster || coPlusInfo.color === "rgb(255, 255, 255)")),
    JSON.stringify(coPlusInfo),
  );
  assert(
    "co-star poster badge uses intersecting-circles icon + count and old text badge has no call site",
    perfCoBadge &&
      coBadgeOldText === 0 &&
      /^\d+$/.test(perfCoBadge.text) &&
      perfCoBadge.hasIco &&
      perfCoBadge.svg &&
      perfCoBadge.circles === 2 &&
      perfCoBadge.title.includes("同场") &&
      perfCoBadge.svgW >= 17 &&
      perfCoBadge.svgH >= 10 &&
      perfCoBadge.stroke === "2.2px" &&
      perfCoBadge.gap === "2px",
    JSON.stringify(perfCoBadge),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-performers .ssd-perf-row').length > 0`),
    8000,
  );
  await sleep(220);
  const perfCoList = await ev(
    `(()=>{const wrap=document.querySelector('.ssd-view-performers .ssd-perf-table');const row=wrap?.querySelector('.ssd-perf-row');if(!wrap||!row)return null;const c=row.querySelector('.count-data');const nm=row.querySelector('.ssd-perf-row-namelink');return {ths:[...wrap.querySelectorAll('thead th')].filter(x=>!x.classList.contains('select-col')).map(x=>x.textContent.trim()),count:c?.textContent.trim()||'',weight:c?getComputedStyle(c).fontWeight:'',color:c?getComputedStyle(c).color:'',nameColor:nm?getComputedStyle(nm).color:'',hasFollow:!!row.querySelector('.follow-data')};})()`,
  );
  assert(
    "co-star list mode has no Follow column and bolds the co-scene count in name color",
    perfCoList &&
      perfCoList.ths.includes("同场") &&
      !perfCoList.ths.includes("关注") &&
      !perfCoList.hasFollow &&
      perfCoList.count !== "" &&
      perfCoList.weight === "700" &&
      perfCoList.color === perfCoList.nameColor,
    JSON.stringify(perfCoList),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini').length > 0`,
      ),
    8000,
  );
  await sleep(200);

  await clickPerfSubtab(2);
  const perfHotSort = await ev(perfSortRead);
  assert(
    "performers hot subtab uses dedicated sort options (default/name/scenes) without scene sorts",
    perfSubtabs[2].includes("热门演员榜") &&
      hasOnlyPerformerOpts(perfHotSort, ["default", "name", "works-desc"]) &&
      JSON.stringify(perfHotSort.labels) === JSON.stringify(["原榜顺序", "名字 A→Z", "作品数 ↓"]) &&
      perfHotSort.value === "default",
    JSON.stringify(perfHotSort),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='列表')?.click()`,
  );
  await waitFor(
    () => ev(`document.querySelectorAll('.ssd-view-performers .ssd-perf-row').length > 0`),
    8000,
  );
  await sleep(220);
  const perfHotList = await ev(
    `(()=>{const wrap=document.querySelector('.ssd-view-performers .ssd-perf-table');const row=wrap?.querySelector('.ssd-perf-row');if(!wrap||!row)return null;const r=row.querySelector('.rank-data');const nm=row.querySelector('.ssd-perf-row-namelink');return {ths:[...wrap.querySelectorAll('thead th')].filter(x=>!x.classList.contains('select-col')).map(x=>x.textContent.trim()),rank:r?.textContent.trim()||'',weight:r?getComputedStyle(r).fontWeight:'',color:r?getComputedStyle(r).color:'',nameColor:nm?getComputedStyle(nm).color:''};})()`,
  );
  assert(
    "hot performer list bolds the rank value in name color",
    perfHotList &&
      perfHotList.ths.includes("热门榜") &&
      perfHotList.rank.startsWith("#") &&
      perfHotList.weight === "700" &&
      perfHotList.color === perfHotList.nameColor,
    JSON.stringify(perfHotList),
  );
  await ev(
    `[...document.querySelectorAll('.ssd-dp-viewtoggle button')].find(b=>b.title==='网格')?.click()`,
  );
  await waitFor(
    () =>
      ev(
        `document.querySelectorAll('.ssd-view-performers .ssd-perf-grid .ssd-dp-mini').length > 0`,
      ),
    8000,
  );
  await sleep(200);

  await clickPerfSubtab(0);
  const perfLocalSortKept = await ev(perfSortRead);
  assert(
    "performers local subtab remembers its own sort choice across subtab switches",
    perfLocalSortKept.value === "name",
    JSON.stringify(perfLocalSortKept),
  );

  // 标签筛选：未选时清除禁用但保持默认指针；切总览/发现演员后保留已选标签且计数 0、其他标签消失
  await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="latest"]')?.click()`);
  await waitFor(() => ev(`document.querySelectorAll('.ssd-scene-card').length > 0`), 12000);
  await sleep(260);
  await ev(`document.querySelector('.ssd-dp-tagbtn')?.click()`);
  await sleep(160);
  const tagPick = await ev(
    `(()=>{const p=document.querySelector('.ssd-tagf-panel');if(!p)return null;const rows=[...p.querySelectorAll('.ssd-tagf-row')];const clear=p.querySelector('.ssd-tagf-clear');const target=rows.find(r=>!r.classList.contains('on'));const before={rows:rows.length,clearDisabled:!!clear?.disabled,clearCursor:clear?getComputedStyle(clear).cursor:''};if(!target)return {ok:false,before};const name=target.querySelector('.ssd-tagf-name')?.textContent||'';target.click();return {ok:true,before,name,rows:rows.length};})()`,
  );
  await sleep(220);
  const tagAfterPick = await ev(
    `(()=>{const p=document.querySelector('.ssd-tagf-panel');if(!p)return null;const rows=[...p.querySelectorAll('.ssd-tagf-row')];const selected=r=>r.classList.contains('is-inc')||r.classList.contains('is-exc');const row=rows.find(selected);const clear=p.querySelector('.ssd-tagf-clear');return {selected:rows.filter(selected).length,rowName:row?.querySelector('.ssd-tagf-name')?.textContent||'',rowCnt:row?.querySelector('.ssd-tagf-cnt')?.textContent||'',clearDisabled:!!clear?.disabled,clearCursor:clear?getComputedStyle(clear).cursor:''};})()`,
  );
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await sleep(100);
  const readTagPanelExpr = `(()=>{const b=document.querySelector('.ssd-dp-tagbtn');if(!b||b.closest('[hidden]'))return null;b.click();const p=document.querySelector('.ssd-tagf-panel');if(!p)return null;const rows=[...p.querySelectorAll('.ssd-tagf-row')];const clear=p.querySelector('.ssd-tagf-clear');const row=rows[0];const selected=r=>r.classList.contains('is-inc')||r.classList.contains('is-exc');return {open:!p.hidden,rows:rows.length,on:rows.filter(selected).length,name:row?.querySelector('.ssd-tagf-name')?.textContent||'',cnt:row?.querySelector('.ssd-tagf-cnt')?.textContent||'',clearDisabled:!!clear?.disabled,clearCursor:clear?getComputedStyle(clear).cursor:''};})()`;
  const tagOnTab = async (view) => {
    await ev(`document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="${view}"]')?.click()`);
    await waitFor(
      () =>
        ev(
          `document.querySelector('.ssd-dp-tabs .ssd-dp-tab[data-view="${view}"]')?.classList.contains('on') === true`,
        ),
      10000,
    );
    await sleep(280);
    const info = await ev(readTagPanelExpr);
    await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await sleep(100);
    return info;
  };
  const tagOverview = await tagOnTab("overview");
  const tagPerformers = await tagOnTab("performers");
  const tagBackLatest = await tagOnTab("latest");
  assert(
    "tag filter keeps selected tags with zero count only on overview/performers tabs, restores counts on scene tabs, and disabled clear keeps default cursor",
    tagPick &&
      tagPick.ok &&
      tagPick.before.clearDisabled &&
      tagPick.before.clearCursor === "default" &&
      tagAfterPick &&
      tagAfterPick.selected === 1 &&
      tagAfterPick.rowName === tagPick.name &&
      !tagAfterPick.clearDisabled &&
      tagAfterPick.clearCursor !== "not-allowed" &&
      [tagOverview, tagPerformers].every(
        (t) =>
          t &&
          t.open &&
          t.rows === 1 &&
          t.on === 1 &&
          t.name === tagPick.name &&
          t.cnt === "0" &&
          !t.clearDisabled &&
          t.clearCursor !== "not-allowed",
      ) &&
      tagBackLatest &&
      tagBackLatest.rows > 1 &&
      tagBackLatest.on === 1 &&
      tagBackLatest.name === tagPick.name &&
      tagBackLatest.cnt !== "0",
    JSON.stringify({ tagPick, tagAfterPick, tagOverview, tagPerformers, tagBackLatest }),
  );
  const tagClear = await ev(
    `(()=>{document.querySelector('.ssd-dp-tagbtn')?.click();const p=document.querySelector('.ssd-tagf-panel');const clear=p?.querySelector('.ssd-tagf-clear');if(!clear)return null;clear.click();const rows=[...p.querySelectorAll('.ssd-tagf-row')];const on=rows.filter(r=>r.classList.contains('is-inc')||r.classList.contains('is-exc')).length;return {disabled:!!clear.disabled,cursor:getComputedStyle(clear).cursor,on};})()`,
  );
  await ev(
    `document.documentElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,
  );
  assert(
    "tag clear resets selection and becomes disabled with default cursor",
    tagClear && tagClear.disabled && tagClear.cursor === "default" && tagClear.on === 0,
    JSON.stringify(tagClear),
  );

  assert("no uncaught runtime errors", errors.length === 0, errors.join(" | ").slice(0, 400));
  console.log(results.map(([n, , e]) => `PASS ${n}${e ? " :: " + e : ""}`).join("\n"));
} catch (e) {
  console.error("ERROR", e?.stack || e);
  console.error(
    results.map(([n, ok, e]) => `${ok ? "PASS" : "FAIL"} ${n}${e ? " :: " + e : ""}`).join("\n"),
  );
} finally {
  ws.close();
  proc.kill();
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true });
  process.exit(results.length > 0 && results.every((r) => r[1]) ? 0 : 1);
}

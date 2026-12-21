// 胶囊轮询节流回归（页面层 mock backfill_capsule，不写服务端）：
//   发现页空闲 / 仅暂停时只首读一次，不再每 15s 发周期请求；
//   有活跃下载时保持 15s 刷新（33s 内共 3 次：首读 + 15s + 30s）；
//   补档视图自身 15s 轮询回传 capsule，外壳不重复请求（17s 内 backfill_capsule 共 2 次）。
// 跑法：先部署当前 build 到 http://localhost:9999，再 `node tools/verify/verify-capsule-poll.mjs`。
// 可选环境变量：CHROME（Chrome 路径）、SSD_CDP_PORT（默认 9408）。临时 profile 在系统 temp 并在 finally 清理。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = Number(process.env.SSD_CDP_PORT || 9408);
const profile = path.join(os.tmpdir(), `ssd-chrome-poll-${process.pid}`);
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

let ws;
try {
  let tabs;
  for (let i = 0; i < 80; i++) {
    try {
      tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (tabs?.length) break;
    } catch {}
    await sleep(200);
  }
  ws = new WebSocket(tabs.find((x) => x.type === "page").webSocketDebuggerUrl);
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
    const r = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  };
  const check = (name, cond, extra) => {
    console.log((cond ? "PASS " : "FAIL ") + name + " :: " + JSON.stringify(extra));
    if (!cond) process.exitCode = 1;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  const mock = `(() => {
    const real = window.fetch.bind(window);
    window.__capCalls = 0;
    window.__listCalls = 0;
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      const body = String((init && init.body) || "");
      if (!url.includes("/graphql")) return real(input, init);
      if (body.includes('"mode":"backfill_capsule"')) {
        window.__capCalls += 1;
        const kind = new URL(location.href).searchParams.get("ssdpoll") || "idle";
        const torrents =
          kind === "active"
            ? [{ sceneId: "x", state: "downloading", progress: 0.5 }]
            : kind === "paused"
              ? [{ sceneId: "x", state: "pausedDL", progress: 0.3 }]
              : [];
        const result = {
          status: {
            control: { enabled: true },
            pipeline: "self",
            counts: { push: 0, judge: 0, seek: 0, awaitLink: 0 },
          },
          history: { items: [] },
          progress: { torrents, conn: { ok: true }, pipeline: "self", downloader: "qBittorrent" },
        };
        return Promise.resolve(
          new Response(JSON.stringify({ data: { runPluginOperation: result } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (body.includes('"mode":"backfill_list"')) window.__listCalls += 1;
      return real(input, init);
    };
  })()`;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: mock });

  const probe = async (kind, ms, pathName = "latest") => {
    await send("Page.navigate", {
      url: `http://localhost:9999/plugins/stashDiscover?view=${pathName}&ssdpoll=${kind}`,
    });
    await sleep(ms);
    return await ev("({cap: window.__capCalls, list: window.__listCalls})");
  };

  const idle = await probe("idle", 17500);
  check("idle discover: only initial capsule read, no 15s poll", idle.cap === 1, idle);

  const paused = await probe("paused", 17500);
  check("paused-only discover: no 15s poll", paused.cap === 1, paused);

  const active = await probe("active", 33000);
  check("active download discover: polls every 15s", active.cap === 3, active);

  const bf = await probe("idle", 17500, "backfill");
  check(
    "backfill view: own 15s poll feeds capsule without duplicate shell fetch",
    bf.cap === 2 && bf.list === 2,
    bf,
  );
  check("no uncaught runtime errors", errors.length === 0, errors);
} finally {
  try {
    ws?.close();
  } catch {}
  proc.kill();
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true });
}

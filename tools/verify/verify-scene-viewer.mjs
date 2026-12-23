// 场景详情图片查看器回归（页面只读验证，不写真实服务端数据）：
//   场景详情封面 / 剧照点击 → 全屏查看器 → 左右按钮 / 鼠标拖动 / 键盘 / 触屏横滑翻页
//   → 点击图片不关闭 / 点击空白关闭 / 右上角关闭 / Esc 仅关查看器不关下层场景弹窗。
// 跑法：先部署当前 build 到 http://localhost:9999，再 `node tools/verify/verify-scene-viewer.mjs`。
// 可选环境变量：CHROME（Chrome 路径）、SSD_CDP_PORT（默认 9416）；临时 profile 建在系统 temp 并在 finally 清理。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const assert = (name, cond, extra = "") => {
  results.push([name, !!cond]);
  if (!cond) throw new Error(`FAIL ${name} ${extra}`);
};

const port = Number(process.env.SSD_CDP_PORT || 9416);
const profile = path.join(os.tmpdir(), `ssd-chrome-viewer-${process.pid}`);
fs.rmSync(profile, { recursive: true, force: true });
let proc = null;
let ws = null;
let seq = 0;
const pending = new Map();
const errors = [];

const send = (method, params = {}) => {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => pending.set(id, resolve));
};
const ev = async (expression) => {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result?.value;
};
const waitFor = async (fn, timeout = 20000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(150);
  }
  return null;
};
const key = async (keyName, code, vk) => {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: keyName,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: keyName,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
};

try {
  proc = spawn(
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
  let tabs = null;
  for (let i = 0; i < 80; i += 1) {
    try {
      tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (tabs?.length) break;
    } catch {}
    await sleep(200);
  }
  if (!tabs?.length) throw new Error("Chrome CDP 未就绪");
  ws = new WebSocket(tabs.find((item) => item.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve));
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message.result);
      pending.delete(message.id);
    } else if (message.method === "Runtime.exceptionThrown") {
      errors.push(
        message.params.exceptionDetails?.exception?.description ||
          message.params.exceptionDetails?.text,
      );
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  // 固定 3 张 mock 剧照 + 无预告：不依赖外网 r18 / DMM，用于验证多图翻页与计数
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const realFetch = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (String(url).includes("r18.dev/videos/vod/movies/detail/-/combined=")) {
          const gallery = [1, 2, 3].map((n) => ({
            image_full: "https://example.invalid/ssd-shot-" + n + ".jpg",
          }));
          return new Response(JSON.stringify({ gallery }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (String(url).includes("/graphql") && typeof init?.body === "string" && init.body.includes("media_probe")) {
          const shots = [1, 2, 3].map((n) => "https://example.invalid/ssd-shot-" + n + ".jpg");
          return new Response(JSON.stringify({ data: { runPluginOperation: {
            key: "mock|scene", trailerUrl: "", trailerStatus: "none", shots, shotsStatus: "ok",
            checkedAt: Date.now(), cached: false, sourceRule: "mock"
          } } }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return realFetch(url, init);
      };
    })();`,
  });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.navigate", { url: "http://localhost:9999/plugins/stashDiscover?view=latest" });
  const hasCard = await waitFor(() => ev(`!!document.querySelector('.ssd-scene-card')`), 25000);
  assert("发现页存在场景卡", hasCard);
  await sleep(1200);

  const openedScene = await ev(`(() => {
    const card = document.querySelector('.ssd-scene-card');
    const target = card?.querySelector('.card-section-title, a') || card;
    if (!target) return false;
    target.click();
    return true;
  })()`);
  assert("点击场景卡打开场景详情", openedScene);
  const hasHero = await waitFor(
    () => ev(`!!document.querySelector('.ssd-scene-dialog .ssd-carousel-hero')`),
    8000,
  );
  assert("场景详情存在封面轮播", hasHero);
  const galleryReady = await waitFor(
    () => ev(`document.querySelector('.ssd-carousel-counter')?.textContent?.includes('/ 4')`),
    5000,
  );
  assert("封面 + 3 张 mock 剧照全部进入轮播", galleryReady);

  // 第 1 张是预告位（无预告），右翻到第 2 张才是首张剧照，再点击打开图片查看器
  await ev(`document.querySelector('.ssd-carousel-next').click()`);
  await sleep(200);
  await ev(`document.querySelector('.ssd-carousel-hero').click()`);
  const viewerOpen = await waitFor(() => ev(`!!document.querySelector('.ssd-viewer')`), 3000);
  assert("点击剧照打开图片查看器", viewerOpen);
  await sleep(200);

  const initial = await ev(`(() => {
    const viewer = document.querySelector('.ssd-viewer');
    const track = document.querySelector('.ssd-viewer-track');
    const close = document.querySelector('.ssd-viewer-close');
    const vr = viewer.getBoundingClientRect();
    const cr = close.getBoundingClientRect();
    const z = getComputedStyle(viewer).zIndex;
    const overlay = document.querySelector('.ssd-modal-overlay');
    const oz = overlay ? getComputedStyle(overlay).zIndex : '0';
    return {
      pos: getComputedStyle(viewer).position,
      z: Number(z),
      oz: Number(oz),
      full:
        Math.abs(vr.top) <= 1 &&
        Math.abs(vr.left) <= 1 &&
        Math.abs(vr.height - document.documentElement.clientHeight) <= 1 &&
        vr.width >= document.documentElement.clientWidth - 16,
      slides: document.querySelectorAll('.ssd-viewer-slide').length,
      counter: document.querySelector('.ssd-viewer-counter')?.textContent || '',
      prevHidden: document.querySelector('.ssd-viewer-prev')?.hidden === true,
      nextHidden: document.querySelector('.ssd-viewer-next')?.hidden === true,
      closeTopRight: cr.top <= 48 && innerWidth - cr.right <= 48 && cr.width >= 40 && cr.height >= 40,
      focusClose: document.activeElement === close,
      bodyLocked: document.body.classList.contains('ssd-viewer-open'),
      trackWidth: track.clientWidth,
      scrollLeft: track.scrollLeft,
    };
  })()`);
  assert(
    "查看器全屏 fixed 覆盖视口",
    initial.pos === "fixed" && initial.full,
    JSON.stringify(initial),
  );
  assert("查看器层级高于场景弹窗", initial.z > initial.oz, JSON.stringify(initial));
  assert("查看器包含全部 3 张剧照", initial.slides === 3);
  assert("初始显示底部页码 1 / 3", initial.counter.trim() === "1 / 3", initial.counter);
  assert("第一张隐藏上一张按钮、显示下一张", initial.prevHidden && !initial.nextHidden);
  assert("右上角关闭按钮可见", initial.closeTopRight);
  assert("关闭按钮获得焦点且锁定 body 滚动", initial.focusClose && initial.bodyLocked);

  await ev(`document.querySelector('.ssd-viewer-next').click()`);
  await waitFor(
    () =>
      ev(`(() => {
        const track = document.querySelector('.ssd-viewer-track');
        return (
          document.querySelector('.ssd-viewer-counter')?.textContent?.trim() === '2 / 3' &&
          Math.abs(track.scrollLeft - track.clientWidth) <= 2
        );
      })()`),
    2500,
  );
  const afterNext = await ev(`(() => {
    const track = document.querySelector('.ssd-viewer-track');
    return {
      counter: document.querySelector('.ssd-viewer-counter')?.textContent || '',
      scroll: Math.round(track.scrollLeft),
      width: Math.round(track.clientWidth),
      prevHidden: document.querySelector('.ssd-viewer-prev')?.hidden === true,
      nextHidden: document.querySelector('.ssd-viewer-next')?.hidden === true,
    };
  })()`);
  assert("下一张按钮翻到 2 / 3", afterNext.counter.trim() === "2 / 3", afterNext.counter);
  assert(
    "下一张按钮平滑滚到第二屏",
    Math.abs(afterNext.scroll - afterNext.width) <= 2,
    JSON.stringify(afterNext),
  );
  assert("第二张时左右按钮均可见", !afterNext.prevHidden && !afterNext.nextHidden);

  await ev(`document.querySelector('.ssd-viewer-prev').click()`);
  await waitFor(
    () =>
      ev(`(() => {
        const track = document.querySelector('.ssd-viewer-track');
        return (
          document.querySelector('.ssd-viewer-counter')?.textContent?.trim() === '1 / 3' &&
          track.scrollLeft <= 2
        );
      })()`),
    2500,
  );
  const afterPrev = await ev(`(() => ({
    counter: document.querySelector('.ssd-viewer-counter')?.textContent || '',
    scroll: Math.round(document.querySelector('.ssd-viewer-track').scrollLeft),
  }))()`);
  assert(
    "上一张按钮翻回 1 / 3",
    afterPrev.counter.trim() === "1 / 3" && afterPrev.scroll <= 4,
    JSON.stringify(afterPrev),
  );

  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: 900,
    y: 450,
    button: "left",
    clickCount: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: 600,
    y: 450,
    button: "left",
    buttons: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: 500,
    y: 450,
    button: "left",
    buttons: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: 500,
    y: 450,
    button: "left",
    clickCount: 1,
  });
  await sleep(900);
  const afterDrag = await ev(`(() => ({
    counter: document.querySelector('.ssd-viewer-counter')?.textContent || '',
    dragging: document.querySelector('.ssd-viewer-track')?.classList.contains('is-dragging') === true,
    viewer: !!document.querySelector('.ssd-viewer'),
  }))()`);
  assert("鼠标向左拖动翻到 2 / 3", afterDrag.counter.trim() === "2 / 3", afterDrag.counter);
  assert("拖动结束恢复 snap 且不误关闭", !afterDrag.dragging && afterDrag.viewer);

  await key("ArrowRight", "ArrowRight", 39);
  await sleep(700);
  const afterKey = await ev(`(() => ({
    counter: document.querySelector('.ssd-viewer-counter')?.textContent || '',
    scene: !!document.querySelector('.ssd-scene-dialog'),
  }))()`);
  assert("键盘右方向键翻到 3 / 3", afterKey.counter.trim() === "3 / 3", afterKey.counter);
  assert("查看器内方向键不切换下层场景", afterKey.scene);

  await ev(`document.querySelector('.ssd-viewer-image')?.click()`);
  assert("点击图片本身不关闭查看器", await ev(`!!document.querySelector('.ssd-viewer')`));
  await ev(`document.querySelector('.ssd-viewer-slide')?.click()`);
  const afterBlank = await ev(`(() => ({
    viewer: !!document.querySelector('.ssd-viewer'),
    scene: !!document.querySelector('.ssd-scene-dialog'),
  }))()`);
  assert("点击图片外空白关闭查看器", !afterBlank.viewer);
  assert("关闭查看器后场景详情保持打开", afterBlank.scene);

  await ev(`document.querySelector('.ssd-carousel-hero').click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-viewer')`), 3000);
  await key("Escape", "Escape", 27);
  await sleep(200);
  const afterEsc = await ev(`(() => ({
    viewer: !!document.querySelector('.ssd-viewer'),
    scene: !!document.querySelector('.ssd-scene-dialog'),
  }))()`);
  assert("Esc 仅关闭查看器", !afterEsc.viewer);
  assert("Esc 不关闭下层场景详情", afterEsc.scene);

  // 触屏横向划动：开启触摸模拟后派发原生 touch 序列
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await ev(`document.querySelector('.ssd-carousel-hero').click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-viewer')`), 3000);
  const beforeTouch = await ev(`document.querySelector('.ssd-viewer-counter')?.textContent || ''`);
  // 触屏横向划动：派发原生单指 touch 序列，验证指针拖动触屏翻页
  await send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 950, y: 450, id: 1 }],
  });
  for (const x of [800, 650, 500, 350]) {
    await send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: 450, id: 1 }],
    });
    await sleep(30);
  }
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await waitFor(
    () => ev(`document.querySelector('.ssd-viewer-counter')?.textContent?.trim() === '2 / 3'`),
    2500,
  );
  const afterTouch = await ev(`(() => ({
    counter: document.querySelector('.ssd-viewer-counter')?.textContent || '',
    scroll: Math.round(document.querySelector('.ssd-viewer-track')?.scrollLeft || 0),
    width: Math.round(document.querySelector('.ssd-viewer-track')?.clientWidth || 0),
  }))()`);
  assert(
    "触屏向左划动翻页",
    beforeTouch.trim() === "1 / 3" && afterTouch.counter.trim() === "2 / 3",
    `${beforeTouch} -> ${JSON.stringify(afterTouch)}`,
  );

  await ev(`document.querySelector('.ssd-viewer-close').click()`);
  await sleep(150);
  const afterClose = await ev(`(() => ({
    viewer: !!document.querySelector('.ssd-viewer'),
    scene: !!document.querySelector('.ssd-scene-dialog'),
  }))()`);
  assert("右上角关闭按钮关闭查看器", !afterClose.viewer);
  assert("关闭按钮不关闭场景详情", afterClose.scene);

  assert("无运行时异常", errors.length === 0, errors.join(" | "));
  console.log(results.map(([name]) => `PASS ${name}`).join("\n"));
  console.log(`\n${results.length} PASS`);
} finally {
  try {
    ws?.close();
  } catch {}
  if (proc) {
    proc.kill();
    await sleep(300);
  }
  fs.rmSync(profile, { recursive: true, force: true });
}

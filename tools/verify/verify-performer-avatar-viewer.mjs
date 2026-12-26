// 外部演员弹窗头像查看器 + 入库预览头像序号回归（页面只读验证，不写真实服务端数据）。
// 跑法：先部署当前 build 到 http://localhost:9999，再 `node tools/verify/verify-performer-avatar-viewer.mjs`。
// 可选环境变量：CHROME（Chrome 路径）、SSD_CDP_PORT（默认 9417）；临时 profile 建在系统 temp 并在 finally 清理。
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

const port = Number(process.env.SSD_CDP_PORT || 9417);
const profile = path.join(os.tmpdir(), `ssd-chrome-perf-avatar-${process.pid}`);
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
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      window.__ssdMockAvatarUrls = Array.from(
        { length: 12 },
        (_, i) => "http://localhost:9999/favicon.ico?ssdAvatar=" + (i + 1)
      );
      const realFetch = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        if (body.includes("findPerformer(id:$id)")) {
          let reqId = "mock-performer";
          try {
            const parsed = JSON.parse(body);
            if (typeof parsed?.variables?.id === "string") reqId = parsed.variables.id;
          } catch {}
          const images = window.__ssdMockAvatarUrls.map((imageUrl) => ({ url: imageUrl }));
          return new Response(
            JSON.stringify({
              data: {
                findPerformer: {
                  id: reqId,
                  name: "Mock Avatar Performer",
                  aliases: ["Mock Alias"],
                  gender: "FEMALE",
                  country: "JP",
                  birth_date: "1995-01-01",
                  death_date: null,
                  urls: [{ url: "https://example.com/mock" }],
                  images,
                  height: 160,
                  cup_size: "D",
                  band_size: "80",
                  waist_size: "58",
                  hip_size: "86",
                  career_start_year: 2015,
                  career_end_year: null,
                  ethnicity: null,
                  hair_color: "BLACK",
                  eye_color: "BROWN",
                  tattoos: [],
                  piercings: [],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (body.includes("performerCreate(input:$input)")) {
          try {
            window.__ssdCreatedPerformerInput = JSON.parse(body)?.variables?.input ?? null;
          } catch {
            window.__ssdCreatedPerformerInput = null;
          }
          return new Response(
            JSON.stringify({ data: { performerCreate: { id: "mock-created-performer" } } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        // 仅拦截演员入库预览的本地全量演员查询：模拟库内无此演员，确保进入新建预览。
        // 必须等脚本点「加入库」前显式开启标记才生效；否则总览加载时会把本地库当成
        // 空库，触发关注列表清理（pruneFollows）误删真实服务端 follow 数据。
        if (
          window.__ssdAllowEmptyLib === true &&
          body.includes("findPerformers(filter:{per_page:-1})") &&
          body.includes("stash_ids{endpoint stash_id}")
        ) {
          return new Response(
            JSON.stringify({ data: { findPerformers: { performers: [] } } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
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
  await send("Page.navigate", {
    url: "http://localhost:9999/plugins/stashDiscover?view=overview",
  });
  const coBadge = await waitFor(
    () =>
      ev(
        `!!document.querySelector('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini-badge.co')`,
      ),
    30000,
  );
  assert("总览存在发现演员共演角标", coBadge);
  await ev(
    `document.querySelector('.ssd-overview-module[data-mod="performers"] .ssd-dp-mini-badge.co')?.click()`,
  );
  const modalOpen = await waitFor(() => ev(`!!document.querySelector('.ssd-dp-modal')`), 10000);
  assert("点击共演角标打开外部演员弹窗", modalOpen);
  const pagerReady = await waitFor(
    () => ev(`document.querySelector('.ssd-dp-modal .ssd-dp-avcount')?.textContent === '1/12'`),
    8000,
  );
  assert(
    "弹窗头像补全为 12 张且初始显示 1/12",
    pagerReady,
    await ev(`document.querySelector('.ssd-dp-modal .ssd-dp-avcount')?.textContent || '(none)'`),
  );
  const cursor = await ev(
    `getComputedStyle(document.querySelector('.ssd-dp-modal .ssd-dp-pfavatar')).cursor`,
  );
  assert("弹窗头像显示可放大光标", cursor === "zoom-in", cursor);

  await ev(`document.querySelector('.ssd-dp-modal .ssd-dp-pfpic')?.click()`);
  const viewerOpen = await waitFor(() => ev(`!!document.querySelector('.ssd-viewer')`), 3000);
  assert("点击外部演员头像打开图片查看器", viewerOpen);
  const initialLoaded = await waitFor(
    () =>
      ev(`(() => {
        const slides = [...document.querySelectorAll('.ssd-viewer-slide')];
        const imgs = slides.map((slide) => slide.querySelector('.ssd-viewer-image'));
        return (
          slides[0]?.classList.contains('is-loaded') === true &&
          (imgs[1]?.getAttribute('src') || '') === window.__ssdMockAvatarUrls[1] &&
          slides[1]?.classList.contains('is-loaded') === true
        );
      })()`),
    4000,
  );
  assert("初始当前页加载完成后预取下一张", initialLoaded);
  const initialViewer = await ev(`(() => {
    const viewer = document.querySelector('.ssd-viewer');
    const style = getComputedStyle(viewer);
    const slides = [...document.querySelectorAll('.ssd-viewer-slide')];
    const imgs = slides.map((slide) => slide.querySelector('.ssd-viewer-image'));
    const spinner = slides[2]?.querySelector('.ssd-viewer-spinner');
    const spinnerStyle = spinner ? getComputedStyle(spinner) : null;
    const loadedImg = slides[0]?.querySelector('.ssd-viewer-image');
    const rect = loadedImg?.getBoundingClientRect();
    return {
      slides: slides.length,
      counter: document.querySelector('.ssd-viewer-counter')?.textContent || '',
      prevHidden: document.querySelector('.ssd-viewer-prev')?.hidden === true,
      nextHidden: document.querySelector('.ssd-viewer-next')?.hidden === true,
      background: style.backgroundColor,
      backdropFilter: style.backdropFilter || style.webkitBackdropFilter || '',
      srcIndexes: imgs
        .map((img, idx) => (img?.getAttribute('src') ? idx : -1))
        .filter((idx) => idx >= 0),
      slide0SpinnerHidden:
        getComputedStyle(slides[0].querySelector('.ssd-viewer-spinner')).display === 'none',
      slide2Spinner: spinnerStyle
        ? {
            display: spinnerStyle.display,
            width: spinnerStyle.width,
            borderTopWidth: spinnerStyle.borderTopWidth,
            animationName: spinnerStyle.animationName,
          }
        : null,
      loadedImage: loadedImg && rect
        ? {
            naturalWidth: loadedImg.naturalWidth,
            naturalHeight: loadedImg.naturalHeight,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            viewportWidth: innerWidth,
            viewportHeight: innerHeight,
          }
        : null,
    };
  })()`);
  assert("查看器加载 12 张头像并从 1 / 12 开始", initialViewer.slides === 12);
  assert(
    "查看器头像初始页码与边界按钮正确",
    initialViewer.counter.trim() === "1 / 12" &&
      initialViewer.prevHidden &&
      !initialViewer.nextHidden,
    JSON.stringify(initialViewer),
  );
  assert(
    "查看器空白背景为 65% 半透明 + blur 6px",
    /rgba\(0, 0, 0, 0\.65\)/.test(initialViewer.background) &&
      initialViewer.backdropFilter.includes("blur(6px)"),
    JSON.stringify({
      background: initialViewer.background,
      backdropFilter: initialViewer.backdropFilter,
    }),
  );
  assert(
    "仅当前页与下一张有 src，第 3 张不预取",
    JSON.stringify(initialViewer.srcIndexes) === JSON.stringify([0, 1]),
    JSON.stringify(initialViewer.srcIndexes),
  );
  assert(
    "未加载页显示粗环加载动画，已加载页隐藏",
    initialViewer.slide0SpinnerHidden &&
      initialViewer.slide2Spinner?.display !== "none" &&
      initialViewer.slide2Spinner?.width === "52px" &&
      initialViewer.slide2Spinner?.borderTopWidth === "5px" &&
      initialViewer.slide2Spinner?.animationName === "ssd-viewer-spin",
    JSON.stringify({
      slide0SpinnerHidden: initialViewer.slide0SpinnerHidden,
      slide2Spinner: initialViewer.slide2Spinner,
    }),
  );
  assert(
    "小图按实际尺寸展示且不超过视口",
    initialViewer.loadedImage?.naturalWidth > 0 &&
      Math.abs(initialViewer.loadedImage.width - initialViewer.loadedImage.naturalWidth) <= 1 &&
      Math.abs(initialViewer.loadedImage.height - initialViewer.loadedImage.naturalHeight) <= 1 &&
      initialViewer.loadedImage.width <= initialViewer.loadedImage.viewportWidth &&
      initialViewer.loadedImage.height <= initialViewer.loadedImage.viewportHeight,
    JSON.stringify(initialViewer.loadedImage),
  );

  // 连续翻到第 6 张（6 / 12）
  for (let step = 2; step <= 6; step += 1) {
    await ev(`document.querySelector('.ssd-viewer-next')?.click()`);
    const ready = await waitFor(
      () =>
        ev(`(() => {
          const track = document.querySelector('.ssd-viewer-track');
          if (!track) return false;
          const target = track.clientWidth * ${step - 1};
          return (
            document.querySelector('.ssd-viewer-counter')?.textContent?.trim() === '${step} / 12' &&
            Math.abs(track.scrollLeft - target) <= 2
          );
        })()`),
      2500,
    );
    assert(`下一张翻到 ${step} / 12`, ready);
    if (step === 2) {
      const nextPrefetch = await waitFor(
        () =>
          ev(`(() => {
            const slides = [...document.querySelectorAll('.ssd-viewer-slide')];
            return slides[2]?.classList.contains('is-loaded') === true;
          })()`),
        4000,
      );
      const prefetchSnapshot = await ev(`(() => {
        const imgs = [...document.querySelectorAll('.ssd-viewer-slide')].map((slide) =>
          slide.querySelector('.ssd-viewer-image')
        );
        return imgs
          .map((img, idx) => (img?.getAttribute('src') ? idx : -1))
          .filter((idx) => idx >= 0);
      })()`);
      assert(
        "翻到第 2 张后只预取第 3 张，第 4 张仍不加载",
        nextPrefetch && JSON.stringify(prefetchSnapshot) === JSON.stringify([0, 1, 2]),
        JSON.stringify(prefetchSnapshot),
      );
    }
  }

  await ev(`document.querySelector('.ssd-viewer-close')?.click()`);
  const synced = await waitFor(
    () =>
      ev(`(() => {
        const img = document.querySelector('.ssd-dp-modal .ssd-dp-pfavatar');
        return (
          document.querySelector('.ssd-dp-modal .ssd-dp-avcount')?.textContent === '6/12' &&
          img?.getAttribute('src') === window.__ssdMockAvatarUrls[5]
        );
      })()`),
    4000,
  );
  const syncedSnapshot = await ev(`(() => ({
    count: document.querySelector('.ssd-dp-modal .ssd-dp-avcount')?.textContent || '',
    src: document.querySelector('.ssd-dp-modal .ssd-dp-pfavatar')?.getAttribute('src') || '',
    expected: window.__ssdMockAvatarUrls[5],
    prevDisabled: document.querySelector('.ssd-dp-modal .ssd-dp-avnav.prev')?.disabled,
    nextDisabled: document.querySelector('.ssd-dp-modal .ssd-dp-avnav.next')?.disabled,
  }))()`);
  assert(
    "关闭查看器后弹窗同步到最后停留的第 6 张头像",
    synced &&
      syncedSnapshot.count === "6/12" &&
      syncedSnapshot.src === syncedSnapshot.expected &&
      syncedSnapshot.prevDisabled === false &&
      syncedSnapshot.nextDisabled === false,
    JSON.stringify(syncedSnapshot),
  );

  // 重新打开查看器应从弹窗当前第 6 张开始；Esc 仅关查看器，不关弹窗
  await ev(`document.querySelector('.ssd-dp-modal .ssd-dp-pfpic')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-viewer')`), 3000);
  await waitFor(
    () => ev(`document.querySelector('.ssd-viewer-counter')?.textContent?.trim() === '6 / 12'`),
    3000,
  );
  const reopenedCounter = await ev(
    `document.querySelector('.ssd-viewer-counter')?.textContent || ''`,
  );
  assert("再次打开查看器定位到当前第 6 张", reopenedCounter.trim() === "6 / 12", reopenedCounter);
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await sleep(200);
  const afterEsc = await ev(`(() => ({
    viewer: !!document.querySelector('.ssd-viewer'),
    modal: !!document.querySelector('.ssd-dp-modal'),
  }))()`);
  assert("Esc 仅关闭头像查看器，外部演员弹窗保持打开", !afterEsc.viewer && afterEsc.modal);

  // 点击「＋ 加入库」→ 入库预览头像字段应显示第 6 / 12 张
  await ev(`window.__ssdAllowEmptyLib = true`);
  const addClicked = await ev(`(() => {
    const btn = document.querySelector('.ssd-dp-modal .ssd-dp-pfactions .ssd-dp-btn.primary');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert("弹窗存在可用的加入库按钮", addClicked);
  const importReady = await waitFor(
    () =>
      ev(`(() => {
        const rows = [...document.querySelectorAll('.ssd-imp-list .ssd-imp-row')];
        return rows.some((r) => /头像|Image/.test(r.querySelector('.ssd-imp-name')?.textContent || ''));
      })()`),
    8000,
  );
  assert("打开演员入库预览并出现头像字段", importReady);
  const imageRow = await ev(`(() => {
    const rows = [...document.querySelectorAll('.ssd-imp-list .ssd-imp-row')];
    const row = rows.find((r) => /头像|Image/.test(r.querySelector('.ssd-imp-name')?.textContent || ''));
    return row
      ? {
          label: row.querySelector('.ssd-imp-name')?.textContent || '',
          value: row.querySelector('.ssd-imp-val')?.textContent || '',
        }
      : null;
  })()`);
  assert(
    "入库预览头像字段显示源域名与当前 6 / 12",
    imageRow && imageRow.value === "localhost:9999 · 6 / 12",
    JSON.stringify(imageRow),
  );
  const confirmClicked = await ev(`(() => {
    const btn = document.querySelector('.ssd-imp .ssd-imp-foot .ssd-dp-btn.primary');
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`);
  assert("演员入库预览可点击确认入库", confirmClicked);
  const created = await waitFor(
    () => ev(`window.__ssdCreatedPerformerInput ? window.__ssdCreatedPerformerInput : null`),
    6000,
  );
  const selectedAvatar = await ev(`window.__ssdMockAvatarUrls[5]`);
  assert(
    "提交入库时 image 使用弹窗最后显示的第 6 张头像",
    created && created.image === selectedAvatar,
    JSON.stringify({ image: created?.image, selectedAvatar }),
  );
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

// 忽略图标 / 已忽略管理布局与令牌 / 网络状态口径回归（页面只读验证，不写真实服务端数据）。
// 跑法：先部署当前 build 到 http://localhost:9999，再 `node tools/verify/verify-ignore-network.mjs`。
// 可选环境变量：CHROME（Chrome 路径）、SSD_CDP_PORT（默认 9408）；临时 profile 建在系统 temp 并在 finally 清理。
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

const port = Number(process.env.SSD_CDP_PORT || 9408);
const profile = path.join(os.tmpdir(), `ssd-chrome-ign-net-${process.pid}`);
fs.rmSync(profile, { recursive: true, force: true });
let proc = null;
let ws = null;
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
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message.result);
      pending.delete(message.id);
    }
  });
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
      throw new Error(
        result.exceptionDetails.exception?.description || result.exceptionDetails.text,
      );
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
  /** 用 CDP forcePseudoState 测 :hover 的 computed style（无头里 mouseMoved 不可靠） */
  const hoverSnapshot = async (selector, props) => {
    const doc = await send("DOM.getDocument", { depth: 0 });
    const found = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector });
    if (!found.nodeId) return null;
    await send("CSS.forcePseudoState", {
      nodeId: found.nodeId,
      forcedPseudoClasses: ["hover"],
    });
    // 按钮有 background/border 0.15s transition，等过渡结束再取色
    await sleep(260);
    const out = await ev(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return null;
      const s = getComputedStyle(node);
      return { ${props.map((p) => `${JSON.stringify(p)}: s.${p}`).join(", ")} };
    })()`);
    await send("CSS.forcePseudoState", { nodeId: found.nodeId, forcedPseudoClasses: [] });
    await sleep(40);
    return out;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("DOM.enable");
  await send("CSS.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const seeded = {
    modules: {
      latest: { ms: 100, ok: true, at: 1 },
      popular: { ms: 5000, ok: true, at: 1 },
      studios: { ms: 300, ok: true, at: 1 },
    },
    rounds: [
      {
        at: 1,
        totalMs: 580,
        ok: false,
        requests: 2,
        failures: 1,
        modules: { latest: { ms: 100, ok: true }, studios: { ms: 300, ok: false } },
      },
    ],
    side: {
      server: { ms: 120, ok: true, at: 1 },
      followPoll: { ms: 80, ok: true, at: 1 },
    },
  };
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { if (!localStorage.getItem("SSD:dp:network.v1")) localStorage.setItem("SSD:dp:network.v1", ${JSON.stringify(JSON.stringify(seeded))}); } catch {}`,
  });
  await send("Page.navigate", { url: "http://localhost:9999/plugins/stashDiscover?view=overview" });
  await waitFor(
    () => ev(`!!document.querySelector('.ssd-overview-module .ssd-scene-card')`),
    25000,
  );
  await sleep(2500);

  // 1) 场景弹窗「忽略」：实心 512 禁止符 + banico 深红
  await waitFor(
    () =>
      ev(`(() => {
        const modules = [...document.querySelectorAll('.ssd-overview-module')];
        return modules.some(
          (node) =>
            /热门|Trending|网站上新|New on site/.test(node.querySelector('.ssd-sec-title')?.textContent || '') &&
            !!node.querySelector('.ssd-scene-card')
        );
      })()`),
    20000,
  );
  const opened = await ev(`(() => {
    const modules = [...document.querySelectorAll('.ssd-overview-module')];
    const trend = modules.find((node) =>
      /热门|Trending|网站上新|New on site/.test(node.querySelector('.ssd-sec-title')?.textContent || '')
    );
    const card = trend ? trend.querySelector('.ssd-scene-card') : null;
    if (!card) return false;
    const title = card.querySelector('.card-section-title');
    if (title) title.click();
    else card.click();
    return true;
  })()`);
  assert("总览存在可打开的热门场景卡", opened);
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-banbtn')`), 8000);
  const ban = await ev(`(() => {
    const button = document.querySelector('.ssd-dp-banbtn');
    if (!button) return null;
    const slot = button.querySelector('.ssd-dp-banico');
    const svg = slot?.querySelector('svg');
    return {
      slot: slot?.className || '',
      color: slot ? getComputedStyle(slot).color : '',
      viewBox: svg?.getAttribute('viewBox') || '',
    };
  })()`);
  assert("忽略按钮图标槽为 .ssd-dp-banico", ban?.slot === "ssd-dp-banico", JSON.stringify(ban));
  assert("忽略图标固定深红", ban?.color === "rgb(175, 48, 41)", JSON.stringify(ban));
  assert("忽略图标为原版实心禁止符", ban?.viewBox === "0 0 512 512", JSON.stringify(ban));
  const sceneClose = await ev(`(() => {
    const svg = document.querySelector('.ssd-modal-close svg');
    return svg ? { viewBox: svg.getAttribute('viewBox'), stroke: svg.getAttribute('stroke-width') } : null;
  })()`);
  assert(
    "场景弹窗关闭叉沿用原版粗线（14 视口 / 1.9）",
    sceneClose?.viewBox === "0 0 14 14" && sceneClose?.stroke === "1.9",
    JSON.stringify(sceneClose),
  );
  await ev(`document.querySelector('.ssd-dp-modal-close')?.click()`);
  await sleep(300);

  // 2) 设置页「已忽略管理」图标固定深红
  await ev(
    `[...document.querySelectorAll('.ssd-dp-tab')].find((node) => /设置|Settings/.test(node.textContent || ''))?.click()`,
  );
  await waitFor(() => ev(`!!document.querySelector('.ssd-set-ignbtn')`));
  const settingsIgn = await ev(`(() => {
    const button = document.querySelector('.ssd-set-ignbtn');
    const svg = button?.querySelector('svg');
    return svg ? { color: getComputedStyle(svg).color, viewBox: svg.getAttribute('viewBox') } : null;
  })()`);
  assert(
    "已忽略管理图标固定深红",
    settingsIgn?.color === "rgb(175, 48, 41)",
    JSON.stringify(settingsIgn),
  );
  assert(
    "已忽略管理图标为实心禁止符",
    settingsIgn?.viewBox === "0 0 512 512",
    JSON.stringify(settingsIgn),
  );

  // 3) 已忽略管理：行内对齐 + 卡片主题令牌
  await ev(`document.querySelector('.ssd-set-ignbtn')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-ignhead')`));
  await sleep(1200);
  const head = await ev(`(() => {
    const box = (selector) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        top: rect.top,
        height: rect.height,
        width: rect.width,
        marginBottom: style.marginBottom,
        display: style.display,
      };
    };
    return {
      search: box('.ssd-dp-ignsearch'),
      tabs: box('.ssd-dp-igntabs'),
      tools: box('.ssd-dp-igntools'),
    };
  })()`);
  assert(
    "已忽略管理桌面端搜索 / 场景演员 / 工具同一水平线",
    head?.search &&
      head?.tabs &&
      head?.tools &&
      Math.abs(head.search.top - head.tabs.top) < 0.5 &&
      Math.abs(head.search.top - head.tools.top) < 0.5,
    JSON.stringify(head),
  );
  assert(
    "场景 / 演员按钮组无额外下边距且高度 30",
    head?.tabs?.marginBottom === "0px" && Math.abs(head.tabs.height - 30) < 0.5,
    JSON.stringify(head?.tabs),
  );
  const tokens = await ev(`(() => {
    const root = getComputedStyle(document.documentElement);
    const toRgb = (value) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const card = document.querySelector('.ssd-dp-igcard');
    const thumb = document.querySelector('.ssd-dp-igthumb');
    return {
      bg2: toRgb(root.getPropertyValue('--ssd-bg2').trim()),
      ui2: toRgb(root.getPropertyValue('--ssd-ui2').trim()),
      card: card ? getComputedStyle(card).backgroundColor : null,
      thumb: thumb ? getComputedStyle(thumb).backgroundColor : null,
    };
  })()`);
  if (tokens?.card !== null || tokens?.thumb !== null) {
    if (tokens.card !== null)
      assert("已忽略场景卡背景 = --ssd-bg2", tokens.card === tokens.bg2, JSON.stringify(tokens));
    if (tokens.thumb !== null)
      assert("已忽略缩略图占位 = --ssd-ui2", tokens.thumb === tokens.ui2, JSON.stringify(tokens));
  }

  // 3.0) 逐项样式对照：trimmer 令牌 / 演员副标色 / 卡片恢复按钮高度
  const styleAudit = await ev(`(() => {
    const root = getComputedStyle(document.documentElement);
    const toRgb = (value) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const trim = document.querySelector('.ssd-dp-igntrim');
    const sub = document.querySelector('.ssd-dp-igperfinfo .ssd-dp-mini-sub');
    const cardBtn = document.querySelector('.ssd-dp-igrestore');
    const perfBtn = document.querySelector('.ssd-dp-igperf > .ssd-dp-btn');
    const toolBtn = document.querySelector('.ssd-dp-igntools .ssd-dp-btn');
    return {
      trimColor: trim ? getComputedStyle(trim).color : null,
      yeTx: toRgb(root.getPropertyValue('--ssd-ye-tx').trim()),
      subColor: sub ? getComputedStyle(sub).color : null,
      tx2: toRgb(root.getPropertyValue('--ssd-tx2').trim()),
      cardBtnH: cardBtn ? cardBtn.getBoundingClientRect().height : null,
      perfBtnH: perfBtn ? perfBtn.getBoundingClientRect().height : null,
      toolBtnH: toolBtn ? toolBtn.getBoundingClientRect().height : null,
      sceneCardW: document.querySelector('.ssd-dp-igcard')?.getBoundingClientRect().width ?? null,
      perfCardW: document.querySelector('.ssd-dp-igperf')?.getBoundingClientRect().width ?? null,
    };
  })()`);
  if (styleAudit?.trimColor !== null) {
    assert(
      "淘汰提示条用主题黄令牌",
      styleAudit.trimColor === styleAudit.yeTx,
      JSON.stringify(styleAudit),
    );
  }
  if (styleAudit?.subColor !== null) {
    assert(
      "已忽略演员卡副标文字 = --ssd-tx2",
      styleAudit.subColor === styleAudit.tx2,
      JSON.stringify(styleAudit),
    );
  }
  assert(
    "已忽略卡片恢复按钮不锁 30 高，工具行按钮保持 30 高",
    styleAudit?.cardBtnH > 20 &&
      styleAudit.cardBtnH < 30 &&
      styleAudit.toolBtnH >= 29.5 &&
      styleAudit.toolBtnH <= 30.5,
    JSON.stringify(styleAudit),
  );
  if (styleAudit?.sceneCardW !== null) {
    assert(
      "已忽略场景卡保持原版 170 宽",
      Math.abs(styleAudit.sceneCardW - 170) < 0.6,
      JSON.stringify(styleAudit),
    );
  }
  if (styleAudit?.perfCardW !== null) {
    assert(
      "已忽略演员卡保持原版 236 宽",
      Math.abs(styleAudit.perfCardW - 236) < 0.6,
      JSON.stringify(styleAudit),
    );
  }
  const pagerInfo = await ev(`(() => {
    const wrap = document.querySelector('.ssd-ignored-pager');
    if (!wrap) return null;
    const pager = wrap.querySelector('.ssd-pager');
    return {
      justify: getComputedStyle(wrap).justifyContent,
      count: !!pager?.querySelector('.ssd-pagecount'),
      pagerRight: pager ? pager.getBoundingClientRect().right : 0,
      wrapRight: wrap.getBoundingClientRect().right,
      marginTop: pager ? getComputedStyle(pager).marginTop : '',
    };
  })()`);
  if (pagerInfo) {
    assert(
      "已忽略管理分页靠右、不重复显示总数（原版 plain pager）",
      pagerInfo.justify === "flex-end" &&
        pagerInfo.count === false &&
        Math.abs(pagerInfo.pagerRight - pagerInfo.wrapRight) < 1 &&
        pagerInfo.marginTop === "12px",
      JSON.stringify(pagerInfo),
    );
  }

  // 3.1) 已忽略管理-场景卡片弹窗：底色/边框/关闭叉与悬停按原版对齐
  const ignoredCardClicked = await ev(`(() => {
    const card = document.querySelector('.ssd-dp-igcard');
    if (!card) return false;
    card.click();
    return true;
  })()`);
  assert("已忽略管理存在可打开的场景卡片", ignoredCardClicked);
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-igmodal')`), 5000);
  const ignoredModal = await ev(`(() => {
    const modal = document.querySelector('.ssd-dp-igmodal');
    const close = modal?.querySelector('.ssd-dp-modal-close');
    if (!modal || !close) return null;
    const root = getComputedStyle(document.documentElement);
    const toRgb = (value) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const rect = close.getBoundingClientRect();
    const style = getComputedStyle(modal);
    const cstyle = getComputedStyle(close);
    const svg = close.querySelector('svg');
    return {
      bg: style.backgroundColor,
      sheet: toRgb(root.getPropertyValue('--ssd-sheet').trim()),
      borderW: style.borderTopWidth,
      borderColor: style.borderTopColor,
      ui3: toRgb(root.getPropertyValue('--ssd-ui3').trim()),
      close: {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        top: cstyle.top,
        right: cstyle.right,
        width: rect.width,
        height: rect.height,
        bg: cstyle.backgroundColor,
        borderColor: cstyle.borderTopColor,
        viewBox: svg?.getAttribute('viewBox') || '',
        stroke: svg?.getAttribute('stroke-width') || '',
      },
    };
  })()`);
  assert(
    "已忽略场景弹窗底色 = --ssd-sheet",
    ignoredModal && ignoredModal.bg === ignoredModal.sheet,
    JSON.stringify(ignoredModal),
  );
  assert(
    "已忽略场景弹窗 1px --ssd-ui3 边框",
    ignoredModal?.borderW === "1px" && ignoredModal.borderColor === ignoredModal.ui3,
    JSON.stringify(ignoredModal),
  );
  assert(
    "已忽略弹窗关闭叉粗度与原版一致",
    ignoredModal?.close.viewBox === "0 0 14 14" && ignoredModal.close.stroke === "1.9",
    JSON.stringify(ignoredModal?.close),
  );
  assert(
    "已忽略弹窗关闭钮尺寸/位置/默认底与边框对齐原版",
    ignoredModal?.close.top === "10px" &&
      ignoredModal.close.right === "12px" &&
      Math.abs(ignoredModal.close.width - 30) < 0.5 &&
      Math.abs(ignoredModal.close.height - 30) < 0.5 &&
      ignoredModal.close.bg === "rgba(20, 20, 20, 0.7)" &&
      /0\.15\)/.test(ignoredModal.close.borderColor),
    JSON.stringify(ignoredModal?.close),
  );
  // 3.2) 弹窗按钮 hover 按原版：恢复显示（primary）加深到 --ssd-acc-d；关闭（ghost）换 --ssd-ui2 底
  const modalTokens = await ev(`(() => {
    const root = getComputedStyle(document.documentElement);
    const toRgb = (value) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    return {
      accD: toRgb(root.getPropertyValue('--ssd-acc-d').trim()),
      accTx: toRgb(root.getPropertyValue('--ssd-acc-tx').trim()),
      ui2: toRgb(root.getPropertyValue('--ssd-ui2').trim()),
    };
  })()`);
  const primaryHover = await hoverSnapshot(
    ".ssd-dp-igmodal .ssd-dp-pfactions .ssd-dp-btn.primary",
    ["backgroundColor", "borderTopColor", "color", "filter"],
  );
  assert(
    "恢复显示按钮 hover 底色/边 = --ssd-acc-d，不用 brightness 提亮",
    primaryHover &&
      primaryHover.backgroundColor === modalTokens.accD &&
      primaryHover.borderTopColor === modalTokens.accD &&
      primaryHover.color === modalTokens.accTx &&
      (!primaryHover.filter || primaryHover.filter === "none"),
    JSON.stringify({ primaryHover, modalTokens }),
  );
  const ghostHover = await hoverSnapshot(".ssd-dp-igmodal .ssd-dp-pfactions .ssd-dp-btn.ghost", [
    "backgroundColor",
  ]);
  assert(
    "关闭按钮 hover 底色 = --ssd-ui2",
    ghostHover?.backgroundColor === modalTokens.ui2,
    JSON.stringify({ ghostHover, modalTokens }),
  );
  const closeHover = await hoverSnapshot(".ssd-dp-igmodal .ssd-dp-modal-close", [
    "backgroundColor",
  ]);
  assert(
    "已忽略弹窗关闭钮悬停底 = --ssd-ui3",
    closeHover?.backgroundColor === ignoredModal?.ui3,
    JSON.stringify({ closeHover, ui3: ignoredModal?.ui3 }),
  );
  await ev(`document.querySelector('.ssd-dp-igmodal .ssd-dp-modal-close')?.click()`);
  await sleep(250);

  // 3.3) 窄屏：场景/演员按钮铺满一行，卡片维持原版定宽
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(500);
  const narrow = await ev(`(() => {
    const head = document.querySelector('.ssd-dp-ignhead');
    const node = document.querySelector('.ssd-dp-igntabs');
    const tabs = [...document.querySelectorAll('.ssd-dp-igntabs .ssd-dp-tab')];
    const scene = document.querySelector('.ssd-dp-igcard');
    const perf = document.querySelector('.ssd-dp-igperf');
    if (!node || !head) return null;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const hrect = head.getBoundingClientRect();
    return {
      width: rect.width,
      headWidth: hrect.width - parseFloat(getComputedStyle(head).paddingLeft) - parseFloat(getComputedStyle(head).paddingRight),
      display: style.display,
      marginBottom: style.marginBottom,
      tabWidths: tabs.map((tab) => tab.getBoundingClientRect().width),
      sceneW: scene ? scene.getBoundingClientRect().width : null,
      perfW: perf ? perf.getBoundingClientRect().width : null,
    };
  })()`);
  assert(
    "已忽略管理窄屏场景/演员按钮铺满一行且等宽",
    narrow &&
      narrow.display === "flex" &&
      narrow.marginBottom === "0px" &&
      Math.abs(narrow.width - narrow.headWidth) < 1.5 &&
      narrow.tabWidths.length === 2 &&
      Math.abs(narrow.tabWidths[0] - narrow.tabWidths[1]) < 1 &&
      narrow.width > 300,
    JSON.stringify(narrow),
  );
  assert(
    "已忽略管理窄屏卡片保持原版定宽（170 / 236，不被拉伸成 50%）",
    (narrow?.sceneW === null || Math.abs(narrow.sceneW - 170) < 0.6) &&
      (narrow?.perfW === null || Math.abs(narrow.perfW - 236) < 0.6),
    JSON.stringify(narrow),
  );
  // 窄屏弹窗留白与关闭钮位置对齐原版 720 档
  await ev(`document.querySelector('.ssd-dp-igcard')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('.ssd-dp-igmodal')`), 5000);
  const narrowModal = await ev(`(() => {
    const overlay = document.querySelector('.ssd-dp-modal-overlay');
    const body = document.querySelector('.ssd-dp-igmodal .ssd-dp-modal-body');
    const close = document.querySelector('.ssd-dp-igmodal .ssd-dp-modal-close');
    if (!overlay || !body || !close) return null;
    const os = getComputedStyle(overlay);
    const bs = getComputedStyle(body);
    const cs = getComputedStyle(close);
    return {
      overlayPad: os.paddingTop,
      bodyPad: bs.paddingTop,
      closeTop: cs.top,
      closeRight: cs.right,
    };
  })()`);
  assert(
    "已忽略管理窄屏弹窗留白与关闭钮位置对齐原版（10 / 14 / 10·12）",
    narrowModal &&
      narrowModal.overlayPad === "10px" &&
      narrowModal.bodyPad === "14px" &&
      narrowModal.closeTop === "10px" &&
      narrowModal.closeRight === "12px",
    JSON.stringify(narrowModal),
  );
  await ev(`document.querySelector('.ssd-dp-igmodal .ssd-dp-modal-close')?.click()`);
  await sleep(200);

  // 4) 网络状态：累计热门不计入占比；失败率替代丢包；自动加载不写 rounds
  await send("Page.navigate", { url: "http://localhost:9999/plugins/stashDiscover?view=settings" });
  await waitFor(() => ev(`!!document.querySelector('.ssd-net-box')`), 20000);
  await sleep(1500);
  const net = await ev(`(() => {
    const box = document.querySelector('.ssd-net-box');
    if (!box) return null;
    return {
      stats: [...box.querySelectorAll('.ssd-net-stat')].map((node) => ({
        key: node.dataset.stat,
        label: node.querySelector('.ssd-net-stat-label')?.textContent || '',
        value: node.querySelector('.ssd-net-stat-value')?.textContent || '',
        sub: node.querySelector('.ssd-net-stat-sub')?.textContent || '',
      })),
      legend: [...box.querySelectorAll('.ssd-net-legend-item')].map((node) => ({
        key: node.dataset.key,
        side: node.classList.contains('is-side'),
        label: node.querySelector('.ssd-net-legend-name')?.textContent || '',
      })),
      sideIcons: Object.fromEntries(
        [...box.querySelectorAll('.ssd-net-legend-item.is-side')].map((node) => {
          const svg = node.querySelector('.ssd-net-sideico svg');
          return [
            node.dataset.key,
            {
              viewBox: svg?.getAttribute('viewBox') || '',
              d: svg?.querySelector('path')?.getAttribute('d') || '',
              value: node.querySelector('.ssd-net-legend-val')?.textContent || '',
              title: node.getAttribute('title') || '',
            },
          ];
        }),
      ),
      barKeys: [...box.querySelectorAll('.ssd-net-bar .ssd-net-seg')].map((node) => node.dataset.key),
      badge: [...box.querySelectorAll('.ssd-net-badge')].map((node) => node.textContent || ''),
      hint: box.querySelector('.ssd-set-hint')?.textContent || '',
      hasReset: !!box.querySelector('.ssd-net-reset'),
      stored: JSON.parse(localStorage.getItem('SSD:dp:network.v1') || '{}'),
    };
  })()`);
  const fmtMs = (ms) =>
    ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)} s` : `${Math.round(ms)} ms`;
  const shareRows = (net?.legend || []).filter((item) => !item.side);
  const shareKeys = shareRows.map((item) => item.key);
  const slowRow = shareRows
    .filter((item) => net?.stored?.modules?.[item.key])
    .sort((a, b) => net.stored.modules[b.key].ms - net.stored.modules[a.key].ms)[0];
  const expectedSlowMs =
    slowRow && net?.stored?.modules?.[slowRow.key] ? fmtMs(net.stored.modules[slowRow.key].ms) : "";
  const slowCard = net?.stats?.find((item) => item.key === "slowest");
  assert(
    "网络状态不再显示「丢包」",
    !net?.stats?.some((item) => /丢包|Packet loss/.test(item.label)),
  );
  assert(
    "网络状态指标卡改为「最慢模块」并显示模块名与耗时",
    slowCard?.label === "最慢模块" &&
      slowRow !== undefined &&
      slowCard?.value === slowRow.label &&
      slowCard?.sub === expectedSlowMs &&
      !net?.stats?.some((item) => item.key === "fail"),
    JSON.stringify({ slowCard, slowRow, expectedSlowMs }),
  );
  assert(
    "累计热门不进入模块占比图例与横条，只作为侧项展示",
    net?.legend &&
      !shareKeys.includes("popular") &&
      !net?.barKeys?.includes("popular") &&
      shareKeys.length > 0,
    JSON.stringify({ legend: net?.legend, barKeys: net?.barKeys }),
  );
  const legendKeys = (net?.legend || []).map((item) => item.key);
  const popularRow = (net?.legend || []).find((item) => item.key === "popular");
  assert(
    "累计热门侧项排在服务端 / 关注轮询下面",
    popularRow?.side === true &&
      legendKeys.indexOf("popular") > legendKeys.indexOf("server") &&
      legendKeys.indexOf("popular") > legendKeys.indexOf("followPoll"),
    JSON.stringify(net?.legend),
  );
  assert(
    "占比徽章只数参与占比的模块",
    net?.badge?.[0]?.includes(`${shareKeys.length} 个模块`),
    JSON.stringify(net?.badge),
  );
  assert(
    "关注轮询侧项图标改用关注爱心（ICONS.follow 同一路径）",
    net?.sideIcons?.followPoll?.viewBox === "0 0 24 24" &&
      net.sideIcons.followPoll.d.startsWith("M12 20s-7-4.5-9-9c-1.5-3.5"),
    JSON.stringify(net?.sideIcons),
  );
  assert(
    "关注轮询侧项带上次轮询悬停提示且未轮询时显示占位/耗时",
    /^(?:(?:服务端回源耗时 · 上次轮询：.+ · (成功|失败))|(?:Server source-fetch time · last poll: .+ · (OK|failed))|尚未轮询|Not polled yet)$/.test(
      net?.sideIcons?.followPoll?.title || "",
    ) && (net?.sideIcons?.followPoll?.value || "").length > 0,
    JSON.stringify(net?.sideIcons?.followPoll),
  );
  assert(
    "网络状态 hint 说明现行口径，且不再重复最慢模块",
    net?.hint?.includes("模块取各链路最近一次真实回源/直查耗时") &&
      net.hint.includes("抖动=相邻同模块刷新耗时差均值") &&
      !net.hint.includes("最慢："),
    net?.hint,
  );
  assert(
    "网络状态模块带「重置」按钮，服务端侧项悬停说明通信延迟口径",
    net?.hasReset === true &&
      /浏览器与 Stash 服务端最近一次轻量通信往返延迟/.test(net?.sideIcons?.server?.title || ""),
    JSON.stringify({ hasReset: net?.hasReset, server: net?.sideIcons?.server }),
  );
  assert(
    "刷新网页 / 切换设置页不新增 refresh rounds",
    net?.stored?.rounds?.length === 1 && net?.stored?.rounds?.[0]?.at === 1,
    JSON.stringify(net?.stored?.rounds),
  );

  for (const [name] of results) console.log("PASS", name);
  console.log(`\n${results.length} PASS`);
} finally {
  try {
    ws?.close();
  } catch {}
  try {
    proc?.kill();
  } catch {}
  await Promise.race([new Promise((resolve) => proc?.once("exit", resolve)), sleep(1500)]);
  for (let i = 0; i < 6; i += 1) {
    try {
      fs.rmSync(profile, { recursive: true, force: true });
      break;
    } catch {
      await sleep(300);
    }
  }
}
process.exit(0);

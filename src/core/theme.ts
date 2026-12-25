/**
 * 主题令牌层：把 Stash 当前主题（默认 / Flexoki / Sticky / Refract …）折算成
 * 一套 `--ssd-*` 令牌挂到 :root，供样式表消费；不写死任何品牌色。
 *
 * 算法与原版（2.10.1 的 suiteTheme）一致：无主题时从页面背景 / 卡片面 / 正文色 /
 * 静音文 / 主按钮按 WCAG 对比度推算面板层次；Flexoki 直接用它的精确色板。
 * 这样默认主题下的取值与原版逐项相同（例如面板 #283640、卡片面 #30404D、
 * 主色 #3991C8），其它主题也保持原版的行为。
 */

export interface ThemeTokens {
  bg: string;
  bg2: string;
  sheet: string;
  panel: string;
  "panel-strong": string;
  panel2: string;
  bar: string;
  ui: string;
  ui2: string;
  ui3: string;
  edge: string;
  line: string;
  line2: string;
  deep: string;
  tx: string;
  tx1b: string;
  tx2: string;
  tx3: string;
  hi: string;
  acc: string;
  "acc-d": string;
  "acc-l": string;
  "acc-tx": string;
  /** 主题成功绿（补档 SF 的「确定色」）：采样 .btn-success / .text-success 后按对比度拟合 */
  success: string;
  [key: string]: string;
}

type RGB = [number, number, number, number];

/** 默认主题的采样基线（Stash 自带暗色） */
const STASH = {
  bg: "#202B33",
  surface: "#30404D",
  text: "#F5F8FA",
  muted: "#BFCCD6",
  primary: "#137CBD",
};

/** Flexoki 的精确色板（设计稿） */
const FLEX: Record<string, string> = {
  bg: "#100F0F",
  bg2: "#1C1B1A",
  ui: "#282726",
  ui2: "#343331",
  ui3: "#403E3C",
  edge: "#48463F",
  line: "#0D0C0C",
  line2: "#0B0A0A",
  deep: "#000000",
  tx3: "#575653",
  tx2: "#878580",
  tx1b: "#B7B5AC",
  tx: "#CECDC3",
  hi: "#E6E4D9",
  acc: "#DA702C",
  "acc-tx": "#100F0F",
};

const HUES: Record<string, [string, string, string]> = {
  re: ["#D14D41", "#AF3029", "#E8705F"],
  or: ["#DA702C", "#BC5215", "#EC8B49"],
  ye: ["#D0A215", "#AD8301", "#DFB431"],
  gr: ["#879A39", "#66800B", "#A9BA5A"],
  bl: ["#4385BE", "#205EA6", "#66A0C8"],
  ma: ["#CE5D97", "#A02F6F", "#E47DA8"],
};
for (const [hue, value] of Object.entries(HUES)) {
  FLEX[hue] = value[0];
  FLEX[`${hue}-tx`] = value[2];
}
// 提醒粉红：Flexoki 的 --ssd-re 与 --ssd-re-tx 同用粉红档，避免落回深红
FLEX.re = FLEX["re-tx"] ?? "#E8705F";
FLEX["re-d"] = HUES.re?.[1] ?? "#AF3029";

/** 从 documentElement 读一个自定义属性；空串按「没有」处理 */
export function readVar(name: string, fallback = ""): string {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value === "" ? fallback : value;
  } catch {
    return fallback;
  }
}

function parseColor(input: unknown): RGB | null {
  if (Array.isArray(input)) return input as RGB;
  const text = String(input ?? "")
    .trim()
    .toLowerCase();
  if (text === "transparent") return [0, 0, 0, 0];
  let hex = /^#([0-9a-f]{3,8})$/.exec(text);
  if (hex?.[1] !== undefined) {
    let raw = hex[1];
    if (raw.length === 3 || raw.length === 4) {
      raw = raw
        .split("")
        .map((ch) => ch + ch)
        .join("");
    }
    if (raw.length !== 6 && raw.length !== 8) return null;
    const n = (i: number): number => Number.parseInt(raw.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), raw.length === 8 ? n(6) / 255 : 1];
  }
  hex = /^rgba?\(([^)]*)\)$/.exec(text);
  if (hex?.[1] !== undefined) {
    const parts = hex[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const channel = (v: string): number =>
      v.endsWith("%") ? Number.parseFloat(v) * 2.55 : Number.parseFloat(v);
    const alpha = (v: string | undefined): number =>
      v === undefined ? 1 : v.endsWith("%") ? Number.parseFloat(v) / 100 : Number.parseFloat(v);
    const out: RGB = [
      channel(parts[0] ?? "0"),
      channel(parts[1] ?? "0"),
      channel(parts[2] ?? "0"),
      alpha(parts[3]),
    ];
    return out.some((x) => Number.isNaN(x)) ? null : out;
  }
  hex = /^color\(srgb\s+([^)]*)\)$/.exec(text);
  if (hex?.[1] !== undefined) {
    const parts = hex[1]
      .split(/[\s/]+/)
      .filter(Boolean)
      .map(Number.parseFloat);
    return parts.length >= 3 && !parts.some(Number.isNaN)
      ? [
          (parts[0] ?? 0) * 255,
          (parts[1] ?? 0) * 255,
          (parts[2] ?? 0) * 255,
          parts[3] === undefined ? 1 : parts[3],
        ]
      : null;
  }
  return null;
}

const clamp = (x: number): number => Math.max(0, Math.min(255, Math.round(x)));

function toHex(color: RGB | null): string {
  if (color === null) return FLEX.bg ?? "#100F0F";
  return (
    "#" +
    color
      .slice(0, 3)
      .map((x) => clamp(x).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function over(color: RGB, base: RGB): RGB {
  const a = color[3];
  return [
    color[0] * a + base[0] * (1 - a),
    color[1] * a + base[1] * (1 - a),
    color[2] * a + base[2] * (1 - a),
    1,
  ];
}

function mix(a: RGB, b: RGB, weight: number): RGB {
  return [
    a[0] + (b[0] - a[0]) * weight,
    a[1] + (b[1] - a[1]) * weight,
    a[2] + (b[2] - a[2]) * weight,
    1,
  ];
}

function luminance(color: RGB): number {
  const channel = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
}

function contrast(a: RGB, b: RGB): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function fit(color: RGB, against: RGB[], ratio: number, dark: boolean): RGB {
  const to = parseColor(dark ? "#FFFFFF" : "#000000") ?? ([255, 255, 255, 1] as RGB);
  const worst = (x: RGB): number => Math.min(...against.map((b) => contrast(x, b)));
  let out = color;
  for (let i = 1; i <= 25 && worst(out) < ratio; i += 1) out = mix(color, to, i * 0.04);
  return out;
}

/** 主色实底上压白字还是黑字：对比度高的那个 */
export function accentInk(accent: string): string {
  const rgb = parseColor(accent);
  if (rgb === null) return "";
  const darkLum = luminance([17, 17, 17, 1]);
  const lum = luminance(rgb);
  const vsWhite = 1.05 / (lum + 0.05);
  const vsDark = (lum + 0.05) / (darkLum + 0.05);
  return vsDark >= vsWhite ? "#111111" : "#ffffff";
}

function flexokiOn(): boolean {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue("--fx-bg").trim() !== "";
  } catch {
    return false;
  }
}

interface Sample {
  bg?: string;
  text?: string;
  surface?: string;
  border?: string;
  muted?: string;
  primary?: string;
  sheet?: string;
  accent?: string;
  accentRgb?: string;
  accentBright?: string;
  accentInk?: string;
  btnBorder?: string;
  btnText?: string;
  successBg?: string;
  successFg?: string;
}

function sample(): Sample {
  const out: Sample = {};
  const cs = (e: Element): CSSStyleDeclaration => getComputedStyle(e);
  const body = document.body;
  const hb = parseColor(cs(document.documentElement).backgroundColor);
  const bb = body ? parseColor(cs(body).backgroundColor) : null;
  const stashBg = parseColor(STASH.bg) ?? ([32, 43, 51, 1] as RGB);
  let page = hb && hb[3] > 0 ? over(hb, stashBg) : null;
  if (bb && bb[3] > 0) page = over(bb, page ?? stashBg);
  if (page) out.bg = toHex(page);
  if (!body) return out;
  out.text = cs(body).color;

  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText =
    "position:absolute;left:-9999px;top:0;width:10px;height:10px;visibility:hidden;pointer-events:none";
  box.innerHTML =
    '<div class="scene-card card"><div class="card"><span class="text-muted">x</span><span class="text-success">x</span><button type="button" class="btn btn-primary">x</button></div></div>' +
    '<button type="button" class="btn btn-success">x</button>';
  body.appendChild(box);
  const sheetProbe = document.createElement("div");
  sheetProbe.className = "detail-header full-width";
  sheetProbe.setAttribute("aria-hidden", "true");
  sheetProbe.style.cssText =
    "position:absolute;left:-9999px;top:0;width:400px;height:80px;visibility:hidden;pointer-events:none";
  box.appendChild(sheetProbe);

  try {
    out.sheet = cs(sheetProbe).backgroundColor;
    const shell = box.firstElementChild as HTMLElement;
    const card = shell.firstElementChild as HTMLElement;
    const cardCs = cs(card);
    const shellCs = cs(shell);
    const shellBg = parseColor(shellCs.backgroundColor);
    out.surface = shellBg && shellBg[3] > 0 ? shellCs.backgroundColor : cardCs.backgroundColor;
    if (Number.parseFloat(cardCs.borderTopWidth) > 0) out.border = cardCs.borderTopColor;
    else if (Number.parseFloat(shellCs.borderTopWidth) > 0) out.border = shellCs.borderTopColor;
    const mutedNode = card.firstElementChild;
    if (mutedNode) out.muted = cs(mutedNode).color;
    const btn = card.lastElementChild;
    const btnCs = btn ? cs(btn) : null;
    if (btnCs) {
      out.primary = btnCs.backgroundColor;
      out.btnBorder = btnCs.borderTopColor;
      out.btnText = btnCs.color;
    }
    const successFgNode = card.querySelector(".text-success");
    if (successFgNode) out.successFg = cs(successFgNode).color;
    const successBtn = box.querySelector(".btn-success");
    if (successBtn) out.successBg = cs(successBtn).backgroundColor;
    if (cardCs.color !== "") out.text = cardCs.color;
    const tokens = cs(box);
    const token = (n: string): string => (tokens.getPropertyValue(n) || "").trim();
    out.accent = token("--accent");
    out.accentRgb = token("--accent-rgb");
    out.accentBright = token("--accent-bright");
    out.accentInk = token("--accent-ink");
  } finally {
    box.remove();
  }

  try {
    const bgRef = parseColor(out.bg ?? STASH.bg) ?? ([0, 0, 0, 1] as RGB);
    const shellBg = out.surface ? toHex(over(parseColor(out.surface) ?? bgRef, bgRef)) : out.bg;
    const shellRef = parseColor(shellBg) ?? bgRef;
    const primaryRaw = out.primary ? parseColor(out.primary) : null;
    const btnC = primaryRaw ? over(primaryRaw, shellRef) : null;
    const satOf = (c: RGB): number => {
      const mx = Math.max(c[0], c[1], c[2]);
      const mn = Math.min(c[0], c[1], c[2]);
      return mx ? (mx - mn) / mx : 0;
    };
    const chromaOf = (c: RGB): number => {
      const mx = Math.max(c[0], c[1], c[2]);
      const mn = Math.min(c[0], c[1], c[2]);
      return (mx - mn) / 255;
    };
    const reverse = !!(
      btnC &&
      luminance(bgRef) < 0.4 &&
      luminance(btnC) >= 0.62 &&
      satOf(btnC) < 0.3
    );
    const accentRgbC = /^\d{1,3}[\s,]+\d{1,3}[\s,]+\d{1,3}$/.test(out.accentRgb ?? "")
      ? `rgb(${out.accentRgb ?? ""})`
      : null;
    const accentC = parseColor(out.accent) ? (out.accent ?? null) : accentRgbC;
    const tinted = !!(primaryRaw && primaryRaw[3] > 0 && primaryRaw[3] < 0.6);
    if (reverse) out.primary = toHex(btnC);
    else if (tinted) {
      const candidates = [
        out.accent,
        accentRgbC,
        out.accentBright,
        out.accentInk,
        out.btnBorder,
        out.btnText,
      ];
      let picked: string | null = null;
      for (const candidate of candidates) {
        const parsed = candidate ? parseColor(candidate) : null;
        if (!parsed || parsed[3] <= 0.5) continue;
        const shown = parseColor(toHex(over(parsed, bgRef)));
        if (shown === null) continue;
        if (chromaOf(shown) >= 0.15 && contrast(shown, bgRef) >= 1.8) {
          picked = toHex(shown);
          break;
        }
      }
      if (picked !== null) out.primary = picked;
      else if (btnC) out.primary = toHex(btnC);
    } else if (accentC) out.primary = accentC;
    else if (btnC) out.primary = toHex(btnC);
  } catch {
    // 采样失败就按默认基线走
  }
  return out;
}

/** 成功绿：与原版 SF 同口径——优先 .btn-success 实底，其次 .text-success 前景，最后回退橄榄绿 */
function fitSuccess(sampleIn: Sample, dark: boolean, against: RGB[], fallback: RGB): RGB {
  const bg = sampleIn.successBg ? parseColor(sampleIn.successBg) : null;
  const fg = sampleIn.successFg ? parseColor(sampleIn.successFg) : null;
  const raw = bg && bg[3] > 0.5 ? bg : (fg ?? fallback);
  return fit(raw, against, 3, dark);
}

function derive(sampleIn: Sample): ThemeTokens {
  const pick = (value: string | undefined, fallback: string): RGB =>
    (value ? parseColor(value) : null) ?? parseColor(fallback) ?? ([0, 0, 0, 1] as RGB);
  const bg = toHex(parseColor(toHex(over(pick(sampleIn.bg, STASH.bg), [0, 0, 0, 1]))) ?? null);
  const bgRgb = parseColor(bg) ?? ([32, 43, 51, 1] as RGB);
  let tx = parseColor(toHex(over(pick(sampleIn.text, STASH.text), bgRgb))) ?? bgRgb;
  const dark =
    luminance(bgRgb) < luminance(tx) || (luminance(bgRgb) < 0.18 && contrast(bgRgb, tx) < 3);
  if (contrast(tx, bgRgb) < 4.5) tx = parseColor(dark ? "#F5F8FA" : "#1C2127") ?? tx;

  const surfaceFallback = sampleIn.bg ? bg : STASH.surface;
  let ui = parseColor(toHex(over(pick(sampleIn.surface, surfaceFallback), bgRgb))) ?? bgRgb;
  if (
    contrast(ui, bgRgb) < 1.04 ||
    contrast(ui, bgRgb) > 3 ||
    (dark ? luminance(ui) < luminance(bgRgb) : false)
  ) {
    ui = mix(bgRgb, tx, dark ? 0.07 : 0.035);
  }
  if (!dark && contrast(ui, bgRgb) < 1.04) ui = bgRgb;

  const sheetSample = sampleIn.sheet ? parseColor(sampleIn.sheet) : null;
  let sheet = sheetSample && sheetSample[3] > 0 ? over(sheetSample, bgRgb) : bgRgb;
  if (luminance(sheet) > luminance(bgRgb) && contrast(sheet, bgRgb) > 1.1) sheet = bgRgb;

  const bg2 = dark ? mix(bgRgb, ui, 0.5) : mix(ui, tx, 0.04);
  const ui2 = mix(ui, tx, dark ? 0.075 : 0.06);
  const ui3 = mix(ui, tx, dark ? 0.145 : 0.13);
  const useBar = contrast(bg2, bgRgb) >= 1.1;
  const bar = useBar ? bg2 : ui;

  let border = ui3;
  const borderSample = sampleIn.border ? parseColor(sampleIn.border) : null;
  if (borderSample && borderSample[3] > 0) {
    const candidate = over(borderSample, ui);
    const ratio = contrast(candidate, ui);
    if (ratio > 1.1 && ratio < 3) border = candidate;
  }

  const edge = dark ? mix(ui, tx, 0.19) : mix(ui, parseColor("#FFFFFF") ?? ui, 0.7);
  const line = dark ? mix(bgRgb, [0, 0, 0, 1], 0.19) : mix(ui, tx, 0.2);
  const line2 = dark ? mix(bgRgb, [0, 0, 0, 1], 0.31) : mix(ui, tx, 0.22);
  const deep = dark ? ([0, 0, 0, 1] as RGB) : mix(ui, tx, 0.25);
  const hi = mix(tx, dark ? [255, 255, 255, 1] : [0, 0, 0, 1], 0.45);
  const tx1b = mix(tx, ui, 0.14);

  let tx2 = mix(tx, ui, 0.43);
  const mutedSample = sampleIn.muted ? parseColor(sampleIn.muted) : null;
  if (mutedSample && mutedSample[3] > 0) {
    const muted = over(mutedSample, ui);
    if (contrast(muted, ui) < contrast(tx, ui) * 0.92) tx2 = muted;
  }
  tx2 = fit(tx2, [ui, bgRgb], 4.5, dark);
  const tx3 = mix(tx, ui, 0.66);
  const on = dark ? mix(bgRgb, [0, 0, 0, 1], 0.4) : (parseColor("#FFFFFF") ?? tx);

  const tokens: ThemeTokens = {
    bg,
    bg2: toHex(bg2),
    sheet: toHex(sheet),
    panel: "",
    "panel-strong": "",
    panel2: "",
    bar: toHex(bar),
    ui: toHex(ui),
    ui2: toHex(ui2),
    ui3: toHex(border),
    edge: toHex(edge),
    line: toHex(line),
    line2: toHex(line2),
    deep: toHex(deep),
    tx: toHex(tx),
    tx1b: toHex(tx1b),
    tx2: toHex(tx2),
    tx3: toHex(tx3),
    hi: toHex(hi),
    acc: "",
    "acc-d": "",
    "acc-l": "",
    "acc-tx": "",
    success: "",
  };

  // 面板层次：壳 < 框 ≤ 卡（与原版 panelFor 同规则）
  const panel = ((): RGB => {
    if (luminance(bg2) > luminance(sheet) && contrast(bg2, sheet) >= 1.08) return bg2;
    const mid = mix(sheet, ui, 0.5);
    return luminance(mid) > luminance(sheet) ? mid : bg2;
  })();
  tokens.panel = toHex(panel);
  tokens["panel-strong"] = toHex(useBar ? panel : ui);
  tokens.panel2 = toHex(useBar ? ui2 : mix(panel, ui, 0.5));

  for (const [hue, value] of Object.entries(HUES)) {
    tokens[hue] = toHex(fit(parseColor(dark ? value[0] : value[1]) ?? tx, [ui, bgRgb], 3, dark));
    tokens[`${hue}-tx`] = toHex(
      fit(parseColor(dark ? value[2] : value[1]) ?? tx, [ui, bgRgb], 4.5, dark),
    );
  }
  // 提醒粉红：--ssd-re 给红点 / 未读框 / 圆点 / 导航角标底色，使用粉红源 #E8705F
  // 按非文字对比度（3.5）拟合，深色默认即 #E8705F；不要按 4.5 拟合成 #EE9285，
  // 小面积形状会发白。文字粉红 --ssd-re-tx 仍在下方按 4.5 拟合。
  tokens.re = toHex(
    fit(parseColor(HUES.re?.[2] ?? "#E8705F") ?? tx, [ui, bgRgb], dark ? 3.5 : 2.5, dark),
  );
  tokens["re-d"] = toHex(
    dark
      ? (parseColor(HUES.re?.[1] ?? "#AF3029") ?? tx)
      : mix(parseColor(HUES.re?.[1] ?? "#AF3029") ?? tx, [0, 0, 0, 1], 0.2),
  );
  tokens.success = toHex(
    fitSuccess(sampleIn, dark, [ui, bgRgb], parseColor(dark ? "#a9ba5a" : "#66800b") ?? tx),
  );

  const primarySample = sampleIn.primary ? parseColor(sampleIn.primary) : null;
  let acc =
    primarySample && primarySample[3] > 0
      ? fit(over(primarySample, ui), [ui], 3, dark)
      : (parseColor(tokens.or ?? "#DA702C") ?? tx);
  if (luminance(acc) < 0.09) acc = parseColor(tokens.or ?? "#DA702C") ?? acc;
  tokens.acc = toHex(acc);
  tokens["acc-d"] = toHex(mix(acc, [0, 0, 0, 1], dark ? 0.2 : 0.14));
  tokens["acc-l"] = toHex(
    dark ? fit(mix(acc, [255, 255, 255, 1], 0.25), [ui, bgRgb], 4.5, true) : acc,
  );
  const accWhite = contrast(acc, [255, 255, 255, 1]);
  const accInk = dark ? on : tx;
  tokens["acc-tx"] = accWhite >= 3 || accWhite >= contrast(acc, accInk) ? "#FFFFFF" : toHex(accInk);
  return tokens;
}

function computeTokens(): ThemeTokens {
  if (flexokiOn()) {
    const tokens = {
      ...FLEX,
      panel: "",
      "panel-strong": "",
      panel2: "",
      success: "",
    } as ThemeTokens;
    tokens.sheet = tokens.bg ?? "#100F0F";
    const accent = parseColor(readVar("--fx-acc"));
    if (accent) tokens.acc = toHex(accent);
    const acc = parseColor(tokens.acc ?? "#DA702C") ?? ([218, 112, 44, 1] as RGB);
    tokens["acc-d"] = toHex(mix(acc, [0, 0, 0, 1], 0.2));
    const ui = parseColor(tokens.ui ?? "#282726") ?? acc;
    const bg = parseColor(tokens.bg ?? "#100F0F") ?? acc;
    const darkFx = luminance(bg) < 0.35;
    tokens.success = toHex(
      fitSuccess(sample(), darkFx, [ui, bg], parseColor(darkFx ? "#a9ba5a" : "#66800b") ?? acc),
    );
    tokens["acc-l"] = toHex(fit(mix(acc, [255, 255, 255, 1], 0.25), [ui, bg], 4.5, true));
    const bg2 = parseColor(tokens.bg2 ?? "#1C1B1A") ?? ui;
    const useBar = contrast(bg2, bg) >= 1.1;
    tokens.bar = toHex(useBar ? bg2 : ui);
    tokens.panel = tokens.ui ?? "#282726";
    tokens["panel-strong"] = tokens.ui ?? "#282726";
    tokens.panel2 = tokens.ui2 ?? "#343331";
    tokens["acc-tx"] = "#100F0F";
    return tokens;
  }
  return derive(sample());
}

/** 上次写出的令牌指纹：避免写 style 触发 observer 再算一遍的死循环 */
let lastTokens = "";

/** 把令牌写到 :root；同时写出 --ssd-* 别名，兼容仍读取这些别名的弹窗 / 设置样式 */
export function applyThemeTokens(): void {
  if (!document.body) return;
  const tokens = computeTokens();
  const fingerprint = JSON.stringify(tokens);
  if (fingerprint === lastTokens) return;
  lastTokens = fingerprint;
  const root = document.documentElement;
  for (const [name, value] of Object.entries(tokens)) {
    if (value === "") continue;
    root.style.setProperty(`--ssd-${name}`, value);
  }
  root.style.setProperty("--ssd-fg", tokens.tx);
  root.style.setProperty("--ssd-muted", tokens.tx2);
  root.style.setProperty("--ssd-border", tokens.edge);
  root.style.setProperty("--ssd-accent", tokens.acc);
  root.style.setProperty("--ssd-accent-text", tokens["acc-l"]);
  root.style.setProperty("--ssd-accent-ink", tokens["acc-tx"]);
  root.style.setProperty(
    "--ssd-scheme",
    luminance(parseColor(tokens.bg) ?? [0, 0, 0, 1]) < 0.35 ? "dark" : "light",
  );
}

/** 主题变化（含系统深浅色切换）时回调；返回取消订阅 */
export function onThemeChange(callback: () => void): () => void {
  let timer = 0;
  const fire = (): void => {
    if (timer !== 0) return;
    timer = window.setTimeout(() => {
      timer = 0;
      callback();
    }, 120);
  };

  const observer = new MutationObserver(fire);
  const root = document.documentElement;
  observer.observe(root, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme", "data-bs-theme", "data-fx-accent"],
  });
  if (document.body) {
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
  }

  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener?.("change", fire);

  return () => {
    observer.disconnect();
    media?.removeEventListener?.("change", fire);
    if (timer !== 0) window.clearTimeout(timer);
  };
}

/** 挂好令牌并跟着主题变化重算；返回取消订阅 */
export function installThemeTokens(): () => void {
  applyThemeTokens();
  if (!document.body)
    document.addEventListener("DOMContentLoaded", applyThemeTokens, { once: true });
  return onThemeChange(applyThemeTokens);
}

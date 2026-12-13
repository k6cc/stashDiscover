/**
 * 主题令牌：只读不写（除了把从主题里采到的颜色挂成 `--ssd-*`）。
 *
 * 颜色一律走主题令牌（`--sx-*`，读不到再退回 Stash 原生变量），不在代码里写死色值。
 * 注意 Stash 0.32 只有 `--primary` / `--secondary` 这一档原生变量，没有 `--bs-*`；
 * 文字色只能从 body 的 computed style 采（这就是旧实现 suiteTheme 的第一步），
 * 所以这里负责把「正文色」及其两个派生档挂到 :root，供 CSS 直接消费。
 */

/** 从 documentElement 读一个自定义属性；空串按「没有」处理 */
export function readVar(name: string, fallback = ""): string {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value === "" ? fallback : value;
  } catch {
    return fallback;
  }
}

/** 依次尝试多个令牌名，返回第一个非空的 */
export function readToken(...names: string[]): string {
  for (const name of names) {
    const value = readVar(name);
    if (value !== "") return value;
  }
  return "";
}

/**
 * 从 body 读一个自定义属性。主题插件多把主色挂在 body 上（Refract / Sticky 的
 * `--accent`），`documentElement` 上读不到；挂在 root 上的（Flexoki 的 `--fx-acc`）
 * body 也能继承到，所以这一个入口能覆盖两种挂法。
 */
export function readBodyVar(name: string): string {
  try {
    return getComputedStyle(document.body).getPropertyValue(name).trim();
  } catch {
    return "";
  }
}

/** 采样主题的正文色，派生出 P1 需要的三档（主题自己给了 --sx-* 就用主题的） */
export function applyThemeTokens(): void {
  const body = document.body;
  if (!body) return;
  const root = document.documentElement;
  const color = getComputedStyle(body).color;

  if (readVar("--sx-tx") === "") root.style.setProperty("--ssd-fg", color);
  if (readVar("--sx-tx2") === "") {
    root.style.setProperty("--ssd-muted", `color-mix(in srgb, ${color} 64%, transparent)`);
  }
  if (readVar("--sx-edge") === "") {
    root.style.setProperty("--ssd-border", `color-mix(in srgb, ${color} 22%, transparent)`);
  }

  // 主色：CSS 兜底链在 :root 上做 var() 替换，而主题挂在 body 上的变量替换不到，
  // 所以这里从 body 采一次再写回 :root；两档分开取，文字档优先用主题给的可读色
  const accent = readBodyVar("--sx-acc") || readBodyVar("--fx-acc") || readBodyVar("--accent");
  if (accent !== "") root.style.setProperty("--ssd-accent", accent);
  else root.style.removeProperty("--ssd-accent");
  const accentText =
    readBodyVar("--sx-acc-l") ||
    readBodyVar("--fx-acc-l") ||
    readBodyVar("--accent-ink") ||
    readBodyVar("--accent-bright");
  if (accentText !== "") root.style.setProperty("--ssd-accent-text", accentText);
  else root.style.removeProperty("--ssd-accent-text");
  // 实底按钮 / 选中片的字色：主色亮就用近黑，暗就用白（主题主色有橙有绿有蓝，
  // 写死 #fff 在浅主色上只有 2.3:1）。主题没给 accent 变量时（Stash UI 只改
  // --primary）拿 --primary 算。
  const ink = accentInk(accent !== "" ? accent : readBodyVar("--primary"));
  if (ink !== "") root.style.setProperty("--ssd-accent-ink", ink);
  else root.style.removeProperty("--ssd-accent-ink");
}

/** 解析 #rgb / #rrggbb / rgb()/rgba() 成 [r,g,b]；认不出返回 null */
function parseColor(value: string): [number, number, number] | null {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex?.[1] !== undefined) {
    const raw =
      hex[1].length === 3
        ? hex[1]
            .split("")
            .map((ch) => ch + ch)
            .join("")
        : hex[1];
    return [
      Number.parseInt(raw.slice(0, 2), 16),
      Number.parseInt(raw.slice(2, 4), 16),
      Number.parseInt(raw.slice(4, 6), 16),
    ];
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(text);
  if (rgb?.[1] !== undefined) {
    const parts = rgb[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
    }
  }
  return null;
}

/** 主色实底上压白字还是黑字：对比度高的那个 */
export function accentInk(accent: string): string {
  const rgb = parseColor(accent);
  if (rgb === null) return "";
  const channel = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
  // 深色档用 #111 的亮度比（不是纯黑），否则算出来的余量会被高估
  const darkLum = channel(17);
  const vsWhite = 1.05 / (lum + 0.05);
  const vsDark = (lum + 0.05) / (darkLum + 0.05);
  return vsDark >= vsWhite ? "#111111" : "#ffffff";
}

/** 挂好令牌并跟着主题变化重算；返回取消订阅 */
export function installThemeTokens(): () => void {
  applyThemeTokens();
  if (!document.body)
    document.addEventListener("DOMContentLoaded", applyThemeTokens, { once: true });
  return onThemeChange(applyThemeTokens);
}

/** 透明判定：空值 / `transparent` / alpha 为 0 都算「这一层没有底色」。
 *  半透明玻璃层（Sticky 等主题）不在此列 —— 它们能当底色用。 */
export function isTransparent(value: string): boolean {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (text === "" || text === "transparent") return true;
  const rgba = /^rgba?\(([^)]*)\)$/.exec(text);
  const inner = rgba?.[1];
  if (inner === undefined) return false;
  const parts = inner.split(/[\s,/]+/).filter(Boolean);
  const alphaText = parts[3];
  if (alphaText === undefined) return false;
  const alpha = alphaText.endsWith("%")
    ? Number.parseFloat(alphaText) / 100
    : Number.parseFloat(alphaText);
  return Number.isFinite(alpha) && alpha === 0;
}

/**
 * Sticky 主题把顶栏做成透明叠加层：这时不能把顶栏的背景色当成页面底色采样，
 * 否则派生出来的面板会在透明处「看不见」。判据就是顶栏背景是否透明。
 */
export function navBackgroundIsTransparent(): boolean {
  const nav = document.querySelector("nav.top-nav");
  if (!nav) return false;
  try {
    return isTransparent(getComputedStyle(nav).backgroundColor);
  } catch {
    return false;
  }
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

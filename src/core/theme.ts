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

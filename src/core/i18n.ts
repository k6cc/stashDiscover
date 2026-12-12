/**
 * 双语：全站文案只走 `tc(中文, English)`。
 *
 * 语言来源是 Stash 自己的 intl（`PluginApi.libraries.Intl.useIntl().locale`），
 * 由 entry 的 IntlBridge 桥接进来 —— 这里不碰 window/document，保持可单测。
 */

let locale = "";

/** 写入当前 locale；返回是否真的发生变化（供需要重绘的地方判断） */
export function setLocale(next: string): boolean {
  if (next === locale) return false;
  locale = next;
  return true;
}

export function getLocale(): string {
  return locale;
}

/** 旧实现的判据：locale 以 zh 开头即为中文 */
export function isZh(): boolean {
  return /^zh/i.test(locale);
}

export function tc(zh: string, en: string): string {
  return isZh() ? zh : en;
}

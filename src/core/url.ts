/**
 * URL 拼接：Stash 可能被反代到子路径（`<base href="/stash/">`），
 * 所以站内地址一律按 `document.baseURI` 解析，不能写死 `/graphql`。
 */

export function appUrl(path: string): string {
  const raw = String(path ?? "");
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw)) return raw;
  if (raw.startsWith("data:") || raw.startsWith("blob:")) return raw;
  try {
    const base = document.baseURI || `${location.origin}/`;
    return new URL(raw.replace(/^\/+/, ""), base).toString();
  } catch {
    return raw;
  }
}

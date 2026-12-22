/**
 * Sticky 环境变量：把 Stash 顶栏 / 底部导航的实测高度写到 `:root`。
 *
 * - `--ssd-stick-top`：发现页 / 详情页多选工具条吸顶偏移；只认固定在顶部的 `nav.top-nav`。
 * - `--ssd-pager-offset`：底部吸底分页条避让移动端底部导航；只认固定在底部的同一个 nav。
 * 发现页壳与演员 / 工作室详情页的「发现」tab 共用，避免后者脱离发现页时拿不到移动端偏移。
 */
export function syncStickyEnv(): void {
  const root = document.documentElement;
  const nav = document.querySelector<HTMLElement>("nav.top-nav");
  if (nav === null) {
    root.style.setProperty("--ssd-stick-top", "0px");
    root.style.setProperty("--ssd-pager-offset", "0px");
    return;
  }
  const rect = nav.getBoundingClientRect();
  if (rect.height <= 0) {
    root.style.setProperty("--ssd-stick-top", "0px");
    root.style.setProperty("--ssd-pager-offset", "0px");
    return;
  }
  const position = getComputedStyle(nav).position;
  const pinned = position !== "static";
  const pinnedTop = pinned && rect.top <= 8;
  const pinnedBottom = pinned && rect.bottom >= window.innerHeight - 8;
  root.style.setProperty("--ssd-stick-top", `${pinnedTop ? Math.round(rect.height) : 0}px`);
  root.style.setProperty("--ssd-pager-offset", `${pinnedBottom ? Math.round(rect.height) : 0}px`);
}

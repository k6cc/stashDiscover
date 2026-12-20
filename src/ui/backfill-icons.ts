/**
 * 补档页图标：沿用原版 SceneBackfill 的 16×16 描边图标（stroke 1.6）。
 * 分组头和卡片上的图标语义与形状都和原版一致，避免混用 3.0 的 24 网格图标。
 */

const svg = (body: string): string =>
  `<svg class="sb-ico-svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const BF_ICONS = {
  search: svg('<circle cx="7" cy="7" r="4.2"/><path d="M10.3 10.3 13.6 13.6"/>'),
  download: svg('<path d="M8 2.6v7.2M4.9 6.9 8 10l3.1-3.1M2.8 13h10.4"/>'),
  clock: svg('<circle cx="8" cy="8" r="5.4"/><path d="M8 4.9V8l2.2 1.5"/>'),
  check: svg('<path d="M3 8.6l3.2 3.1L13 4.9"/>'),
  alert: svg('<path d="M8 2.8 14 13H2z"/><path d="M8 6.6v3.1M8 11.5v.1"/>'),
  x: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
  ban: svg('<circle cx="8" cy="8" r="5.4"/><path d="M4.4 11.6 11.6 4.4"/>'),
  lock: svg(
    '<rect x="3.4" y="6.9" width="9.2" height="6.2" rx="1.4"/><path d="M5.5 6.9V5.1a2.5 2.5 0 0 1 5 0v1.8"/>',
  ),
  pause: svg('<path d="M5.8 3.6v8.8M10.2 3.6v8.8"/>'),
  play: svg('<path d="M5.4 3.4 12.4 8l-7 4.6z"/>'),
  trash: svg('<path d="M3.2 4.6h9.6M6.3 4.6V3.1h3.4v1.5M4.8 4.6l.6 8.4h5.2l.6-8.4"/>'),
  refresh: svg('<path d="M13.2 8a5.2 5.2 0 1 1-1.7-3.9M13.4 2.6v3h-3"/>'),
  history: svg(
    '<path d="M3.2 8a4.9 4.9 0 1 0 1.5-3.5"/><path d="M3.4 2.6v2.4h2.4"/><path d="M8 5.6V8l2 1.3"/>',
  ),
  grid: svg(
    '<rect x="2.6" y="2.6" width="4.6" height="4.6" rx="1"/><rect x="8.8" y="2.6" width="4.6" height="4.6" rx="1"/><rect x="2.6" y="8.8" width="4.6" height="4.6" rx="1"/><rect x="8.8" y="8.8" width="4.6" height="4.6" rx="1"/>',
  ),
  list: svg(
    '<circle cx="3.4" cy="4.4" r=".9" fill="currentColor" stroke="none"/><circle cx="3.4" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="3.4" cy="11.6" r=".9" fill="currentColor" stroke="none"/><path d="M6.2 4.4h7.2M6.2 8h7.2M6.2 11.6h7.2"/>',
  ),
  external: svg('<path d="M9.6 2.8h3.6v3.6M13.2 2.8 7.8 8.2M6 4.2H3v8.8h8.8V10"/>'),
  chevron: svg('<path d="M4.6 6.2 8 9.6l3.4-3.4"/>'),
  magnet: svg('<path d="M4.2 3v4.4a3.8 3.8 0 0 0 7.6 0V3"/><path d="M4.2 6.6h2.6M9.2 6.6h2.6"/>'),
  calendar: svg(
    '<rect x="2.7" y="3.7" width="10.6" height="9.6" rx="1.6"/><path d="M2.7 6.9h10.6M5.6 2.4v2.3M10.4 2.4v2.3"/>',
  ),
  heartbeat: svg('<path d="M1.6 8.4h3l2-5.2 3.1 10.4 2-5.2h2.7"/>'),
  plus: svg('<path d="M8 4v8M4 8h8"/>'),
  edit: svg(
    '<path d="M8.3 2H3.7a1.3 1.3 0 0 0-1.3 1.3v9.4a1.3 1.3 0 0 0 1.3 1.3h8.6a1.3 1.3 0 0 0 1.3-1.3V8.3"/><path d="M11.7 2.4l1.9 1.9-5.9 5.9-2.5.6.6-2.5z"/>',
  ),
  gear: svg(
    '<circle cx="8" cy="8" r="4.9"/><circle cx="8" cy="8" r="1.9"/><path d="M8 1.4v1.7M8 12.9v1.7M1.4 8h1.7M12.9 8h1.7M3.3 3.3l1.2 1.2M11.5 11.5l1.2 1.2M12.7 3.3l-1.2 1.2M4.5 11.5l-1.2 1.2"/>',
  ),
  seed: svg('<circle cx="8" cy="8" r="5.4"/><path d="M8 11.2V5.4M5.5 7.9 8 5.4l2.5 2.5"/>'),
  folder: svg('<path d="M2.6 4.2h4l1.2 1.6h5.6v6.4H2.6z"/>'),
  link: svg(
    '<path d="M6.6 9.4a3.3 3.3 0 0 0 4.7.1l1.3-1.3a3.3 3.3 0 0 0-4.7-4.7l-.7.7"/><path d="M9.4 6.6a3.3 3.3 0 0 0-4.7-.1L3.4 7.8a3.3 3.3 0 0 0 4.7 4.7l.7-.7"/>',
  ),
  hourglass: svg(
    '<path d="M4.3 2.6h7.4M4.3 13.4h7.4M5 2.6c0 3 3 3.5 3 5.4s-3 2.4-3 5.4M11 2.6c0 3-3 3.5-3 5.4s3 2.4 3 5.4"/>',
  ),
  /** SF 没有的两枚补档补充图标，保持同一 16 网格 / 1.6 线宽 */
  upload: svg('<path d="M8 10.4V3.2M4.9 6.3 8 3.2l3.1 3.1M2.8 13h10.4"/>'),
  film: svg(
    '<rect x="2" y="3" width="12" height="10" rx="1.6"/><path d="M5 3v10M11 3v10M2 6h3M2 10h3M11 6h3M11 10h3"/>',
  ),
} as const;

/**
 * 图标：与旧实现同一套描边 SVG（设计原型同款），保证差分对比时视觉一致。
 * 统一 24×24、`currentColor`，颜色跟着主题走。
 */

const svg = (body: string, fill = "none"): string =>
  `<svg class="svg-inline--fa fa-icon" role="img" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="${
    fill === "currentColor" ? "0" : "2"
  }" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** 弹窗右上角关闭叉：沿用 V2 MODAL_X_SVG（14 视口、stroke 1.9），比 24 视口描边更粗 */
export const MODAL_X_ICON =
  '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M3.2 3.2l7.6 7.6M10.8 3.2l-7.6 7.6"/></svg>';

/** 磁铁（FA6 solid/magnet）：导航项与补档 tab 共用，贴近原版 SF 导航的 faMagnet */
const MAGNET_PATH =
  "M96 240v112c0 123.7 100.3 224 224 224s224-100.3 224-224V240H416v112c0 53-43 96-96 96s-96-43-96-96V240zm0-48h128v-64c0-17.7-14.3-32-32-32h-64c-17.7 0-32 14.3-32 32zm320 0h128v-64c0-17.7-14.3-32-32-32h-64c-17.7 0-32 14.3-32 32z";
/** 卫星天线（FA6 solid/satellite-dish）的路径：导航项与页头共用 */
export const SATELLITE_PATH =
  "M192 32c0-17.7 14.3-32 32-32C383.1 0 512 128.9 512 288c0 17.7-14.3 32-32 32s-32-14.3-32-32C448 164.3 347.7 64 224 64c-17.7 0-32-14.3-32-32zM60.6 220.6L164.7 324.7l28.4-28.4c-.7-2.6-1.1-5.4-1.1-8.3c0-17.7 14.3-32 32-32s32 14.3 32 32s-14.3 32-32 32c-2.9 0-5.6-.4-8.3-1.1l-28.4 28.4L291.4 451.4c14.5 14.5 11.8 38.8-7.3 46.3C260.5 506.9 234.9 512 208 512C93.1 512 0 418.9 0 304c0-26.9 5.1-52.5 14.4-76.1c7.5-19 31.8-21.8 46.3-7.3zM224 96c106 0 192 86 192 192c0 17.7-14.3 32-32 32s-32-14.3-32-32c0-70.7-57.3-128-128-128c-17.7 0-32-14.3-32-32s14.3-32 32-32z";

export const ICONS = {
  overview: svg('<path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>'),
  follow: svg(
    '<path d="M12 20s-7-4.5-9-9c-1.5-3.5 1-7 4.5-7 2 0 3.5 1 4.5 2.5C13 5 14.5 4 16.5 4 20 4 22.5 7.5 21 11c-2 4.5-9 9-9 9z"/>',
  ),
  latest: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>'),
  trending: svg(
    '<path d="M12 3s5 4 5 9a5 5 0 0 1-10 0c0-2 1-3.5 2-5 .5 1.5 1.5 2 2.5 2C11 7 11 5 12 3z"/>',
  ),
  /** 补档：原版 SF 导航同款 FontAwesome 磁铁（FA6 solid/magnet，fill 版）。
      视口四周留白与 24 网格描边图标的光学尺寸对齐（tab 栏统一 16/15/14px 盒）。 */
  backfill: `<svg class="svg-inline--fa fa-icon" role="img" viewBox="64 32 512 608" fill="currentColor" stroke="none" aria-hidden="true"><path d="${MAGNET_PATH}"/></svg>`,
  performers: svg(
    '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c.8 1.2 2 2 3.5 2s2.7-.8 3.5-2"/><path d="M9 9.5h.01M15 9.5h.01"/>',
  ),
  studios: svg(
    '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  ),
  refresh: svg('<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4h-4"/>'),
  settings: svg(
    '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
  ),
  calendar: svg(
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>',
  ),
  /** 重建镜像：双向循环箭头（与页头单向刷新区分） */
  rebuild: svg(
    '<path d="M20 11a8 8 0 0 0-14-5"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14 5"/><path d="M20 20v-5h-5"/>',
  ),
  /** 禁止 / 忽略：原版 512 实心禁止符（与 V2 discover.js 的 I.ban 同一路径） */
  ban: '<svg class="svg-inline--fa fa-icon" role="img" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true"><path d="M367.2 412.5L99.5 144.8C77.1 176.1 64 214.5 64 256c0 106 86 192 192 192c41.5 0 79.9-13.1 111.2-35.5zm45.3-45.3C434.9 335.9 448 297.5 448 256c0-106-86-192-192-192c-41.5 0-79.9 13.1-111.2 35.5L412.5 367.2zM0 256a256 256 0 1 1 512 0A256 256 0 1 1 0 256z"/></svg>',
  film: svg(
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  ),
  person: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>'),
  grid: svg(
    '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  ),
  list: svg('<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>'),
  /** 详情页「发现」tab 原版工具栏图标（FontAwesome solid 路径） */
  gridLarge:
    '<svg data-prefix="fas" data-icon="table-cells-large" class="svg-inline--fa fa-table-cells-large fa-icon" role="img" viewBox="0 0 448 512" aria-hidden="true"><path fill="currentColor" d="M384 96l-128 0 0 128 128 0 0-128zm64 128l0 192c0 35.3-28.7 64-64 64L64 480c-35.3 0-64-28.7-64-64L0 96C0 60.7 28.7 32 64 32l320 0c35.3 0 64 28.7 64 64l0 128zM64 288l0 128 128 0 0-128-128 0zm128-64l0-128-128 0 0 128 128 0zm64 64l0 128 128 0 0-128-128 0z"/></svg>',
  listFilled:
    '<svg data-prefix="fas" data-icon="list" class="svg-inline--fa fa-list fa-icon" role="img" viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M40 48C26.7 48 16 58.7 16 72l0 48c0 13.3 10.7 24 24 24l48 0c13.3 0 24-10.7 24-24l0-48c0-13.3-10.7-24-24-24L40 48zM192 64c-17.7 0-32 14.3-32 32s14.3 32 32 32l288 0c17.7 0 32-14.3 32-32s-14.3-32-32-32L192 64zm0 160c-17.7 0-32 14.3-32 32s14.3 32 32 32l288 0c17.7 0 32-14.3 32-32s-14.3-32-32-32l-288 0zm0 160c-17.7 0-32 14.3-32 32s14.3 32 32 32l288 0c17.7 0 32-14.3 32-32s-14.3-32-32-32l-288 0zM16 232l0 48c0 13.3 10.7 24 24 24l48 0c13.3 0 24-10.7 24-24l0-48c0-13.3-10.7-24-24-24l-48 0c-13.3 0-24 10.7-24 24zM40 368c-13.3 0-24 10.7-24 24l0 48c0 13.3 10.7 24 24 24l48 0c13.3 0 24-10.7 24-24l0-48c0-13.3-10.7-24-24-24l-48 0z"/></svg>',
  warnFilled:
    '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M256 32c14.2 0 27.3 7.5 34.5 19.8l216 368c7.3 12.4 7.3 27.7 .2 40.1S486.3 480 472 480L40 480c-14.3 0-27.6-7.7-34.7-20.1s-7-27.8 .2-40.1l216-368C228.7 39.5 241.8 32 256 32zm0 128c-13.3 0-24 10.7-24 24l0 112c0 13.3 10.7 24 24 24s24-10.7 24-24l0-112c0-13.3-10.7-24-24-24zm32 224a32 32 0 1 0 -64 0 32 32 0 1 0 64 0z"/></svg>',
  infoFilled:
    '<svg viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M256 512A256 256 0 1 0 256 0a256 256 0 1 0 0 512zM216 336l24 0 0-64-24 0c-13.3 0-24-10.7-24-24s10.7-24 24-24l48 0c13.3 0 24 10.7 24 24l0 88 8 0c13.3 0 24 10.7 24 24s-10.7 24-24 24l-80 0c-13.3 0-24-10.7-24-24s10.7-24 24-24zm40-208a32 32 0 1 1 0 64 32 32 0 1 1 0-64z"/></svg>',
  refreshAlt:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>',
  /** 云：设置页「预取设置与状态」入口（24 视口描边，与刷新等图标同套线条） */
  cloud: svg('<path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>'),
  xmark:
    '<svg role="img" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5l15 15M19.5 4.5l-15 15"></path></svg>',
  /** 列表字段开关：Stash 原生 `fa-table-columns`（双竖窗格，表头最左列） */
  columns:
    '<svg class="svg-inline--fa fa-icon fa-table-columns" role="img" viewBox="0 0 448 512" fill="currentColor" aria-hidden="true"><path d="M0 96C0 60.7 28.7 32 64 32l320 0c35.3 0 64 28.7 64 64l0 320c0 35.3-28.7 64-64 64L64 480c-35.3 0-64-28.7-64-64L0 96zm64 64l0 256 128 0 0-256-128 0zm320 0l-128 0 0 256 128 0 0-256z"/></svg>',
  /** 更多工具：两横 + 两圈（原版折叠入口） */
  sliders: svg(
    '<path d="M3 8h10M17 8h4M3 16h4M11 16h10"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>',
  ),
  /** 标签筛选：原版是两枚叠在一起的价签（FA solid/tags，路径同 Stash 原生工具栏） */
  tags: '<svg data-prefix="fas" data-icon="tags" class="svg-inline--fa fa-tags fa-icon" role="img" viewBox="0 0 576 512" aria-hidden="true"><path fill="currentColor" d="M401.2 39.1L549.4 189.4c27.7 28.1 27.7 73.1 0 101.2L393 448.9c-9.3 9.4-24.5 9.5-33.9 .2s-9.5-24.5-.2-33.9L515.3 256.8c9.2-9.3 9.2-24.4 0-33.7L367 72.9c-9.3-9.4-9.2-24.6 .2-33.9s24.6-9.2 33.9 .2zM32.1 229.5L32.1 96c0-35.3 28.7-64 64-64l133.5 0c17 0 33.3 6.7 45.3 18.7l144 144c25 25 25 65.5 0 90.5L285.4 418.7c-25 25-65.5 25-90.5 0l-144-144c-12-12-18.7-28.3-18.7-45.3zm144-85.5a32 32 0 1 0 -64 0 32 32 0 1 0 64 0z"/></svg>',
  /** 多选入口：原版是「笔 + 框」（SSD_ICON_EDIT），全选按钮才用方框 */
  edit: svg(
    '<path d="M12.5 3H5.5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6.5"/><path d="M17.6 3.6l2.8 2.8L11.6 15l-3.7.9.9-3.7z"/>',
  ),
  /** 全选按钮：未全选空框 / 已全选框 + 勾（SSD_ICON_BOX / SSD_ICON_BOX_ON） */
  box: svg('<rect x="3" y="3" width="18" height="18" rx="3.5"/>'),
  boxOn: svg(
    '<rect x="3" y="3" width="18" height="18" rx="3.5"/><path d="M7.5 12.3l3.2 3.2 5.8-6.4"/>',
  ),
  close: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  /** 卡片徽章用的实心图标：与旧实现同一套 FontAwesome 路径，尺寸随字号 */
  tagFilled:
    '<svg class="svg-inline--fa fa-icon" role="img" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true"><path d="M32.5 96l0 149.5c0 17 6.7 33.3 18.7 45.3l192 192c25 25 65.5 25 90.5 0L483.2 333.3c25-25 25-65.5 0-90.5l-192-192C279.2 38.7 263 32 246 32L96.5 32c-35.3 0-64 28.7-64 64zm112 16a32 32 0 1 1 0 64 32 32 0 1 1 0-64z"/></svg>',
  userFilled:
    '<svg class="svg-inline--fa fa-icon" role="img" viewBox="0 0 448 512" fill="currentColor" aria-hidden="true"><path d="M224 248a120 120 0 1 0 0-240 120 120 0 1 0 0 240zm-29.7 56C95.8 304 16 383.8 16 482.3 16 498.7 29.3 512 45.7 512l356.6 0c16.4 0 29.7-13.3 29.7-29.7 0-98.5-79.8-178.3-178.3-178.3l-59.4 0z"/></svg>',
  check: svg('<path d="M20 6L9 17l-5-5"/>'),
  /** 双勾：「全部标记为已读」按钮（原版 checks 图标） */
  checks: svg('<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>'),
  /** 实心五角星：总览「有新发布的演员」模块标题（原版同一颗星） */
  star: svg(
    '<path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2l-6.1 3.4 1.4-6.8L2.2 9.1l6.9-.8z"/>',
    "currentColor",
  ),
  /** 排序方向：向下 = 降序，CSS 旋转 180° 表示升序（与旧实现同一颗 caret） */
  caretDown:
    '<svg class="svg-inline--fa fa-icon" role="img" viewBox="0 0 320 512" fill="currentColor" aria-hidden="true"><path d="M140.3 376.8c12.6 10.2 31.1 9.5 42.8-2.2l128-128c9.2-9.2 11.9-22.9 6.9-34.9S301.4 192 288.5 192l-256 0c-12.9 0-24.6 7.8-29.6 19.8S.7 237.5 9.9 246.6l128 128 2.4 2.2z"/></svg>',
  /** 外链：方框 + 右上角箭头（「在源站打开」按钮尾随图标） */
  external: svg(
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  ),
  /** 忽略：斜杠眼睛（卡片 / 弹窗动作） */
  eyeOff: svg(
    '<path d="M2 2l20 20"/><path d="M6.7 6.7C4.6 8.2 3 10 2 12c2 4 6 7 10 7 2 0 3.7-.7 5.2-1.8"/><path d="M10.6 5.2A11 11 0 0 1 12 5c4 0 8 3 10 7a15 15 0 0 1-2.1 2.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  ),
  /** 实心爱心（已关注 / 导入按钮）与斜杠爱心（取消关注） */
  heartFill:
    '<svg class="svg-inline--fa fa-icon" role="img" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true"><path d="M47.6 300.4L228.3 469.1c7.5 7 17.4 10.9 27.7 10.9s20.2-3.9 27.7-10.9L464.4 300.4c30.4-28.3 47.6-68 47.6-109.5v-5.8c0-69.9-50.5-129.5-119.4-141C347 36.5 300.6 51.4 268 84L256 96 244 84c-32.6-32.6-79-47.5-124.6-39.9C50.5 55.6 0 115.2 0 185.1v5.8c0 41.5 17.2 81.2 47.6 109.5z"/></svg>',
  /** 实心爱心 + 斜杠（取消关注）：在实心爱心上切出一条斜杠 */
  heartOff:
    '<svg class="svg-inline--fa fa-icon" role="img" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true"><path d="M47.6 300.4L228.3 469.1c7.5 7 17.4 10.9 27.7 10.9s20.2-3.9 27.7-10.9L464.4 300.4c30.4-28.3 47.6-68 47.6-109.5v-5.8c0-69.9-50.5-129.5-119.4-141C347 36.5 300.6 51.4 268 84L256 96 244 84c-32.6-32.6-79-47.5-124.6-39.9C50.5 55.6 0 115.2 0 185.1v5.8c0 41.5 17.2 81.2 47.6 109.5z"/><path d="M78 62L434 450" fill="none" stroke="var(--ssd-ui, #202b33)" stroke-width="64" stroke-linecap="round"/></svg>',
  /** 导航项用的卫星天线（FA6 solid/satellite-dish，fill 版）；视口留白与 tab 栏描边图标对齐。
      路径单独导出：导航项要直接用 `<svg>`（不能套 span，Sticky 会把 span 后的节点当角标）。 */
  satellite: `<svg class="svg-inline--fa fa-icon" role="img" viewBox="-32 -32 576 576" fill="currentColor" aria-hidden="true"><path d="${SATELLITE_PATH}"/></svg>`,
  /** 补档配置齿轮 */
  gear: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  ),
  play: svg('<path d="M8 5v14l11-7z"/>', "currentColor"),
  pause: svg(
    '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    "currentColor",
  ),
  trash: svg(
    '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>',
  ),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20.5 20.5L16.5 16.5"/>'),
  upload: svg('<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M4 20h16"/>'),
  download: svg('<path d="M12 4v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>'),
  link: svg(
    '<path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1"/>',
  ),
  /** 本地关联标记：订书针（回形针） */
  paperclip: svg(
    '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  ),
  eye: svg(
    '<path d="M2 12c2-4 6-7 10-7s8 3 10 7c-2 4-6 7-10 7S4 16 2 12z"/><circle cx="12" cy="12" r="3"/>',
  ),
} as const;

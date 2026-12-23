# 更改记录

> 记录范围：从空仓库到当前 3.0 实现的全部提交，按「阶段 + 收口轮次」组织。
> 单个提交的完整 diff 用 `git show <hash>` 查；这里只记「改了什么、为什么、影响到哪」。
> 口径细节见 [BEHAVIOR.md](BEHAVIOR.md)，平台坑见本地 `docs/LESSONS.md`（仅本地保留，不进仓库）。

## 版本线

| 版本 | 状态 | 说明 |
|---|---|---|
| `3.0` | 开发完成，未发布 | 功能对齐原版 v2.10.1；106 个提交；清单 `version` 仍为 `0.1.0`，发布时统一提升 |
| 原版 `2.10.1` | 已发布（基线） | 行为与视觉的对照标准，装在 9998 实例 |

产物基线（`pnpm build`）：`stashDiscover.js` 约 616 KB、`stashDiscover.css` 约 121 KB、
`stashDiscover.py` 约 104 KB、`stashDiscover.yml` 约 3.9 KB。

## 一、阶段总表

| 阶段 | 主题 | 代表提交 |
|---|---|---|
| P0 | 工程基座：构建管线、类型闸门、测试、部署脚本、版本单一来源 | `0f31421` `1ac22ab` `fbf882d` |
| P1 | 骨架与横切：单 bundle 入口、导航、两个面板注入点、双语、主题令牌 | `ecc1281` |
| P2 | 源接入层：stash-box / TPDB 取数、限流退避、端点自愈、能力探测 | `0430870` |
| P3 | 窗口、镜像与缓存：分块落盘、catalog 指纹、前端镜像、容量 | `e2599b2` |
| P4 | 发现页壳：页头三态、看门狗、工具栏、筛选行、镜像接线 | `679000a` |
| P5 | 场景卡与详情弹窗：角标、多选、链接去重、返回原位 | `47f5f89` |
| P6 | 六个主视图接真实数据：总览 / 最新 / 热门 / 演员 / 工作室 | `acd3c43` |
| P7 | 关注、已读、角标：6 小时轮询、未读红框、跨设备按服务端重建 | `a3b1181` `8d7adf1` |
| P8 | 入库与忽略：三态演员、忽略快照、分块查询、导出导入 | `7ee0d03` `9613a05` `5436ff7` |
| P9 | 找资源与推送：搜索词推断、匹配折叠、qB/Motrix/Whisparr | `2327ff3` `a2e0817` `d0ee23c` |
| P10 | 面板注入：演员/工作室「发现」tab、扫描预算、编号查找 | `05ab8f7` `5d9f5cc` |
| P11 | 设置页与维护入口：全部分组、五项上限、初始化/重建 | `a825d62` `3a848d1` |
| P12 | 收口与差分验收：失败文案、离线兜底、对拍脚本 | `9830a66` `77bdb46` `30168fa` |
| P13 | 发布准备：zip 结构、版本与安装路径 | `fc05694` 起进入视觉收口 |

## 二、视觉与交互对齐（P12 之后）

原版逐屏对照后集中修的一批，按提交顺序：

| 提交 | 改动 |
|---|---|
| `015bb54` | 移植原版 `suiteTheme` 令牌层，图标补 FontAwesome 类 |
| `eb8c3d5` | 主界面按原版复刻：页头 / tab / 工具栏 / 卡片 / 分页 / 子 tab |
| `f5570c2` | 分页顺序与原版一致；子 tab 改分段胶囊 |
| `95edb61` | 子 tab 与计数分页同排；网格下补分页条；最新子 tab 带计数 |
| `b332abe` | 关注 / 工作室 / 设置 / 详情弹窗按原版复刻（卡片、chip、pfhead、set-box） |
| `a9ce920` | 工作室改筛选 chip + 合并网格；钻取带 pfhead；弹窗封面通栏、动作行上移 |
| `d23aea4` | 性别缺失的演员按兜底纳入榜单，避免源站不填 gender 时列表全空 |
| `300eb3b` | 发现演员改迷你卡；演员钻取用 pfhead；总览模块头对齐 |
| `7debebd` `e83e4d9` | 小弹窗改原版 420 宽卡片；回看窗口 / 全部已读 / 初始化确认统一用小弹窗 |
| `2da2478` `536edd6` | 标签浮层按原版复刻；去掉未接线的源站筛选开关，补 aria 与窄屏定位 |
| `97c57c6` `0a599bd` `6355174` | 发现演员三个子源、本地有更新/共同出演派生、迷你卡角标与窄屏分页 |
| `58dd589` `1232427` | 找资源改为场景弹窗内嵌搜索区；入库预览独立 560 面板 |
| `3663cbc` `dd6375b` `af26064` `de33c2d` | 场景弹窗动作行、演员钻取头与动作行按原版 |
| `42ec404` `172af06` `7072472` | 总览补「有新发布的演员」、热门∥即将发布并排、模块跟随全局排序 |
| `86fcf2e` `3bfe091` | 设置页分区重排、总览行数设置、窄下拉 |
| `4cce40f` | 共同出演 / 热门榜 / 总览发现演员改开演员详情弹窗 |

## 三、收口轮次（第三十轮起）

### 第三十轮：全页对拍

- 六视图 + 设置 + 弹窗 + 390 窄屏逐页与 9998 对比。
- 修掉：图标 5.6px 外边距、品牌图标尺寸、分页首页按钮（改双箭头）、全部已读按钮高度、
  累计热度补「自某日起」范围与更新时间、热门子 tab 持久化。
- 相关提交：`4c2c74a` `84c61f8`。

### 第三十一 ~ 三十三轮：导航数字角标

| 轮次 | 问题 | 修复 |
|---|---|---|
| 31 | 原版有导航角标，3.0 没有 | 复刻角标节点与样式：`<b class="ssd-navdot" data-n=... data-nav=...>`，15px、`width: max-content`、深底白字 |
| 31 | 角标位置判断错误 | 放弃 `getComputedStyle(...).right !== "auto"`（绝对定位 used value 也是 px），改为检测 `nav.top-nav .sticky-probe` 是否存在 |
| 32 | Sticky 主题下角标坍塌 | 按主题约定改定位：默认左上 `2px`；Sticky 由主题规则接管到右上；`data-nav` 区分 tab / more / nav |
| 32 | 首屏 logo 与刷新图标一直转圈 | `boot()` 清 `booting` 后补一次 `render()`；实机采样 `.spinning` 连续 8 次为 0 |
| 33 | Sticky 下「发现」两字消失 | 根因：图标被包在 `<span class="fa-icon">`，主题的 `.btn > span ~ *` 把标签 span 也当角标压成 9.1px 绝对定位。改为直接渲染 `<svg>` 本体，导航项恢复 67.2×34.4，label 33.6×21.8 |

相关提交：`9f9f049` `e223063` `56253e6`。

### 第三十四 ~ 三十六轮：逻辑核对与修复

按「后台 / 底层 / 轮询 / 查询 / 缓存」五块核对，P1 四项先修，再 P2/P3。

**P1（正确性）**

| 问题 | 修复 | 提交 |
|---|---|---|
| 轮询指定的源匹配不上时会回退到别的源，角标算成另一个源的未读并锁 6 小时 | 匹配不上直接返回缓存：不发请求、不写 poll | `259f7a5` |
| 已读记录 `meta_patch` 丢了 `cut` 裁剪，过期记录被服务端写回 | 恢复 `cut` 裁剪，`submit` / stale 重试传同一个 cut | `c3de2c1` |
| 切源时旧源的请求回来会覆盖新源状态 | 引入 `dataEpoch` + 每数据集 `loadEpoch`：切源自增代次、清 loading、旧结果直接丢弃 | `259f7a5` |
| 换装后角标缓存口径过期，仍要等 6 小时才重算 | 缓存带 `v`，`v !== UNREAD_VERSION` 时跳过 6h 节流立刻重算 | `259f7a5` |

**P2/P3（健壮性）**

| 问题 | 修复 | 提交 |
|---|---|---|
| 镜像容量淘汰只删块，不删 meta 指纹 → 缺块永不补回 | 新增 `pruneMetaChunks`，按 ns 同步清理 | `0c71596` |
| 同源 `refresh` 参数不同会并行，两个 `sync_fetch` 同时改 catalog | `inflightRefresh` 改 Map，同参复用、异参等落地后重跑 | `0c71596` |
| TPDB 下仍渲染热门子 tab，点了没数据 | `popular = !tpdb && trendSub === "popular"`，TPDB 直接给「这个源不提供热度榜」 | `0c71596` |
| `markRead` 每条都整份写 localStorage，翻页时抖动 | 内存即时 + 300 ms 合并写；`flushRead` 前先 flush 本地 | `0c71596` |
| 后端 meta 写路径并发读改写会丢更新 | `do_meta_*` 加 `_META_LOCK`，`ingest` 加 `_SYNC_LOCK`（进程内 RLock） | `51a0a60` |
| 页面缓存层无调用者，白占体积与维护成本 | 删除 `src/store/cache.ts`；`ssdDiscoverCache` 仅保留初始化清理 | `270f896` |
| 轮询未读没排除已入库、已忽略的场景与已忽略的演员 | 轮询补 `ownedSceneKeys`、`isSceneIgnored`、`isPerformerIgnored` 过滤，与关注页同口径 | `3157f54` |
| `attemptOnce` 可能在预算耗尽后仍发一次请求 | 每次尝试按剩余预算压 `timeoutMs`，耗尽直接 `timeout` | `0c71596` |

### 第三十七轮：限流口径与原版对齐

起因是审阅时发现后端 `SourceGate.penalize()` 从未被调用，顺着查下去是整层死接线：

| 结论 | 依据 |
|---|---|
| 原版只有浏览器侧有 429 惩罚（5 分钟 / 1 s） | 原版 bundle `boxPenalize` 调用点仅 `:750`、`:1086`；原版 py 里 `penaliz|PENALTY` 命中 0 |
| 原版 py 的口径是 3 次重试 + 1.5 s×n 退避 + 4xx（含 429）直接抛 | 原版 `_box_api` / `_tpdb_api` |
| 3.0 后端那套 `SourceGate` / `request_json` / `box_gql` / `tpdb_get` / `tpdb_page` 生产 0 调用 | 只有 `tests/python` 引用；`do_sync_fetch` 走 `_box_api` / `_tpdb_api` |
| 3.0 漏了原版的 TPDB 0.4 s 串行节流 | 原版 `TPDB_REST_GAP` 在每次尝试前 sleep |

处理（方案 A：严格对齐原版）：

- 删掉后端未接线的源接入层与只服务它的常量，共 287 行（`backend` 94.7 KB → 84.7 KB）。
- `_tpdb_api` 补回 `TPDB_REST_GAP = 0.4`，每次尝试前 sleep（`test_gap_constant_matches_original` 守住）。
- `tests/python/test_source.py` 改写成覆盖生产路径：`_box_api` 成功 / 429 不重试 / 401 不重试 /
  5xx 退避三次 / 网络偶发后成功 / GraphQL errors 重试；`_tpdb_api` 404→None / 节流位置 / 5xx 三次。
- 文档：BEHAVIOR §0 把 429 重试、退避、惩罚标注为「浏览器直连」，新增 §15.4 后端回源口径表。

未做真机实测，按原版口径先落地；后续实测再调。

### 第三十八轮：清死代码与旧注释

审阅清单（`docs/dev/audit-deadcode.md`）里的三项一起收拾：

| 项 | 处理 |
|---|---|
| TS 23 个「源码与测试都不引用」的导出 | 删定义体：`sceneByIds`、`mirrorIsStale`、`hasRouteApi`、`pushTest`（含 `PushTestArgs`）、`getLocale`、`readToken`、`readBodyVar`、`navBackgroundIsTransparent`（连带只剩它用的 `isTransparent`）、`tabScanBudget`、`OVERVIEW_CAP_COSTAR`、`uniqueTags`、`SEARCH_FIELDS`、`resolveSource`（连带 `sourceWithHost` / `sameSource` / `SourcePreference` 与 `hostOf` 导入）、`followIds`、`idbRequest`（连带内部 `request`）、`ignoreRev` / `ignoreTrimmed` / `ignoredSceneKeys`、`PREF_PREFIX` / `readBool` / `writeBool`、`IconName`、`studioSection`；`sceneByIds` 的唯一下游 `tpdbSceneById` 随之删除 |
| 6 处死 CSS（约 105 行） | `list.css` 旧分页三件、`views.css` 的 `.ssd-drill-*`、`dialog.css` 与 `mobile.css` 的 `.ssd-dialog-act`、`follow.css` 的 `.ssd-follow-unfollow`、`ignore.css` 的 `.ssd-follow-ignored`、`find.css` 的 `.ssd-search-empty` 选择器 |
| 用户可见报错里的开发期编号 | `box.ts` 的 `"tpdb: batch filters not supported in P2"` → `"这个源暂不支持同时筛选多个演员或工作室，请逐个查看"` |

顺带修掉 lint 直接点名的三处局部死代码（`shell.ts` 的 `pagedScenes` 导入与
`currentPageItems()`、`view-data.ts` 的 `sourceName()`），并把 `idb.ts` 提到页面缓存的旧头注、
`list.css` 的「P4 临时渲染」头注改成现状。

产物：`css` 122.1 KB → 119.8 KB，`js` 597.0 KB → 596.4 KB。

未处理（需要判断，不是单纯删除）：18 个「只有单测在跑」的导出（`selectItems`、
`mergeById` / `filterOwned`、`toggleOverviewModule` 等），要么接回调用点、要么连测试一起删。
另外 `store/stale.ts` 整文件同属这一类，仍只在单测里跑。
（这一项已在第三十九轮逐条核查并处理。）

### 第三十九轮：清「只有单测在跑」的 18 个导出

核查文档 `docs/dev/test-only-exports-review.md`、施工清单 `docs/dev/test-only-exports-cleanup-plan.md`。
结论：18 项里**没有**「线上该跑却没跑」的功能缺口，12 项删、6 项改。

删除（生产已有等价或更全实现）：

| 删掉的 | 生产走哪 |
|---|---|
| `isDiscoverPageEnabled` | `entry/index.ts` 直读 `settings.enableDiscoverPage` |
| `mergeById` | 视图始终单源，无跨源合并入口；面板按 `dedupeByCode` |
| `filterOwned` | `views/shared.ts filterScenes` 内联在库 + 忽略过滤 |
| `performerPassesGender` | `api/box.ts trendingPerformers`：严格过滤 → 不足补未知 → 按性别逐个补查 |
| `findDuplicateScene` + `LocalSceneRef` | `api/stash.ts` 走 GraphQL `findScenes` 判重 |
| `selectItems`（连带 `ListQuery` / `ListResult` / `filterBySource`） | `filterScenes` → `pageOf` 链路 |
| `firstHit` | `matchesQuery` / `filterByQuery` / `highlight` |
| `toggleOverviewModule` | 设置页内联，且支持热门+预告成对联动 |
| `isPreviewDate` / `previewUntil` | `tabWindow*` 给出 `previewUntilDate` + `hidePreview` |
| `clearAll` | `store/reset.ts` 直接 `deleteDb` |
| `store/stale.ts` 整文件（`loadMirrorWithFallback` / `loadStaleMirror` / `MirrorLoad`） | `api/mirror-data.ts` 自实现读镜像 + 兜底 |

改成单一来源：

- 五项上限默认值只写在 `domain/caps.ts` 的常量里，`DEFAULT_CAPS` 改为引用（值为原样 2/2/2/6/6；
  `OVERVIEW_CAP_COSTAR` 因重新有了调用者而恢复）。
- 设置页的本地 `move()` 改为调用 `moveOverviewModule`。
- 总览渲染的启用模块过滤改为调用 `enabledOverviewModules`。

测试同步：删掉只测这些函数的用例（`list` / `dedupe` / `gender` / `import-scene` / `search` /
`window` / `mirror` / `core-logic` / `settings-prefs` 九个文件），单测 318 → 298 例全绿，
`py` 57 例与 ruff 仍全绿。

产物：`js` 596446 → 596883 字节（两处改调用后 `moveOverviewModule` / `enabledOverviewModules`
不再被摇掉，净增约 0.4 KB），`css` 与 `py` 不变。

未做（等真人实测）：`BEHAVIOR.md` §5「热门演员榜未知性别剔除」与代码「不足时补未知」的口径分歧；
多源合并（§3.3）在 3.0 无入口，`mergeById` 已删但文档表述待实测后再定。

### 第四十轮：非 UI parity 差异 D1/D2/D3 对齐（D8 结案）

依据 `docs/dev/parity-audit-non-ui.md`（26 项一致 + D1–D9 差异）与用户裁决，施工清单
`docs/dev/parity-align-d1d2d3-plan.md`。用户口径：**D2、D3 按建议修；D1 要补；先严格对齐原版，
不做真人实测再改口径。**

D1 常驻频率闸（补漏实现）：

- `core/ratelimit.ts` 增 `RequestLimiter`：`BOX_MAX_CONCURRENT = 3`、`BOX_DISPATCH_GAP_MS = 300`，
  派发时刻在 `await` 前同步预约，多个等待者不会挤在同一毫秒发出；`release` 幂等。
- `api/transport.ts`：`TransportDeps` 增 `limiter`、请求选项增 `limited`，一次调用（含内部重试）
  只占一个槽位，与原版 `submit(fn)` 包住整段重试同口径。
- `api/context.ts`：`SourceContext` 增 `limiter`，`createSourceContext` 默认按注入的 `now`/`sleep` 构造
  （单测不会真等 300 ms）。
- `api/box.ts`：按原版**实际过闸的路径**置位 —— `sceneList`（含演员/工作室 tab、关注页批量取数）、
  `findPerformer`（跨源演员搜索）、`performerDetail`。TPDB 各路径、标签、工作室树等轻查询不过闸。
- 复核发现原版第 4 条过闸路径（关注轮询 `:14353`）在 3.0 不存在：轮询已改读后端镜像，
  不再直连源站。

D2 搜索补「源名」段：

- `domain/scene.ts`：`SceneItem` 增 `sourceName`，`fromSourceScene` 与 `hydrateScenes` 增第三参。
- `domain/search.ts`：`SearchField` 增 `source`，`fieldTexts` 增第 7 段（`sourceName ?? host`），
  头注改成与代码一致的口径说明（发现页 7 段、tab 8 段含导演）。
- 传源名的调用点：`page/view-data.ts`（`rankAndShape` 增 `sourceName` 参数、演员场景、镜像工作室分组）、
  `panel/data.ts`（tab 取数）、`api/mirror-data.ts`（镜像数据集）。

D3 未读只排序不过滤：

- `ui/views/overview.ts`：删掉工作室模块 `sort === "unread"` 时的 `filter((item) => !isReadScene())`
  与配套空态文案分支，恢复「未读优先、已读沉底、全部保留」，与最新/热门模块及 BEHAVIOR §8.2 一致。

D8 结案（代码不动）：用户明确「只有 tab 页有多源合并，发现页设计目标就是单源」。复核原版 tab 合并
恒按番号去重、先到先得（`codeDedupe` 只影响是否算在库），3.0 `panel/data.ts mergedItems()` 同口径。
文档侧把 BEHAVIOR §3.3 改成限定范围的说法。

测试与产物：新增 3 例（并发上限 3、派发间隔 300 ms、`limited` 占闸而普通请求不占），
单测 298 → 301 例全绿；`py` 57 例 + ruff 全绿；`lint` 仅剩既有 `useTemplate` 风格提示。
`js` 596883 → 599212 字节，`css` / `py` 不变。

未动（用户未表态，待实测）：D4 未读三档、D5 错误分类粒度、D6 `push_test` 不做 stash-box 探活、
D7 `meta-prefs` 未接、D9 `title` 排序大小写。

### 第四十一轮：非 UI parity 差异 D4/D5/D6/D7/D9 + 热门演员口径

依据 `docs/dev/parity-align-d4d9-plan.md`。用户口径（2026-12-15）：**D4、D5、D6、D7、D9 与热门演员
「未知剔除 vs 补未知」全部按原版严格对齐；由我读原版确认口径并自证，暂不做真人实测再改口径。**

- **D9**：`domain/list.ts` 的 `title` 排序去掉 `sensitivity: "base"`，回 `localeCompare` 默认。
- **热门演员**：`api/box.ts trendingPerformers` 删掉「strict 不够就把未知性别补回来」的兜底，
  改原版纯严格过滤（未知一律剔除）；`genders` 为空时回 `DEFAULT_GENDERS`。
- **D5**：`ErrorKind` 6 → 9 类（增 `blocked` / `graphql` / `parse`）+ 三条中英文案 + `classifyError` 映射
  （其它非 2xx→`blocked`、`graphql:` 前缀→`graphql`、非 JSON→`parse`）+ 新增 `errorSeverity()`
  （auth6/rate-limit5/blocked4/graphql3/parse2/timeout2/unreachable1/unknown0）；
  `api/transport.ts` 非 JSON→`parse`、4xx 非 401/403/429→`blocked`；`api/box.ts assertNoErrors`→`graphql`；
  `ui/page/shell.ts failNote` 的「源站取数失败」分支扩到四类并回传原始 message。
- **D4**：`domain/list.ts` 引入 `UnreadMode`（all/follow/follow3）与 `UnreadSort`，`unreadTier()` 按原版三档；
  `sortOverviewItems` 按模块定档（latest→follow3、studios→all、preview→follow 且档内升序）；
  `views/shared.ts` 新增 `unreadSortFor()`、`views/overview.ts` 新增 `unreadSortOf()`，各调用点传同一份档位。
- **D6**：后端 `do_push_test` 换成 `do_test`（`OP_HANDLERS` 里 `push_test` → `test`），一次全测三项并逐项回报：
  Jackett（caps 可达 + key 通过，200 回 `<error>` 也算失败）、下载器（qb 含 preferences 与分类自检 /
  Motrix 含 aria2 版本与 Server 白名单目录）、Whisparr（未配置 `skip`，通了读版本与根目录）；
  文案走新 `_t(args, zh, en)`（`runPluginOperation` 本来每次带 `lang`）。
  前端新增 `api/conn-test.ts`：后端三项 + 每个 stash-box 一项（直连 Stash 读 `stashBoxes` + 统计本地
  `stash_ids`，**不发任何 stash-box 请求**），设置页新增「连接测试」区，三态渲染（`is-ok` / `is-bad` / `is-skip`，
  与原版同名 class），补 `--ssd-success` 令牌。
- **D7**：新增 `store/shared-prefs.ts` 接通 `meta-prefs`：白名单 `source` / `lookbackDays`（兼容旧文档
  `recentDays`）/ `notifyPreviewScenes` / `whisparrProfile` / `tagButton` / `askTags` + 入库默认字段整份 +
  通知总闸；启动拉一次字段级 adopt（白名单外不认、广播 `ssd:prefs-changed`），写入后 200 ms 合并上传，
  rev 落后拉最新合并重写一次，失败只提示一次。`page-prefs` / `import-prefs` 增写入监听与 `{ silent: true }`
  回写（store 层不碰网络，adopt 也不会再触发一轮上传）；`entry/index.ts` 装配，`ui/page/shell.ts` 启动先
  `syncSharedPrefs()` 再选源、并监听事件把新值搬进内存状态。

测试与产物：新增 13 例（`api/conn-test` 5 例、`store/shared-prefs` 8 例），`list` 增 follow3/follow 两例、
`core-logic` 改状态码期望为 `blocked` 并增 graphql/parse 与严重度用例、`source-layer` 增 parse 与热门演员两例；
单测 306 → 321 例全绿；`py` 58 例（`test_push.py` 两例改为按 `items[]` 断言）+ ruff 全绿；
`js` 599212 → 614430 字节，`css` 119794 → 120737，`py` 84703 → 99154。

未动：关注页组内排序 3.0 恒「未读优先」（原版仅选中 `unread` 时重排）；多源错误择优合并（3.0 单数据集无落点）；
D6/D7 的真机点击与真跨设备验证。

### 第四十二轮：双实例真机对照，收掉遗留差异

依据 `docs/dev/dual-instance-parity-plan.md`（用户 2026-12-15：「看两个实例做对照，把其他的已知差异也处理掉」）。
把原版 v2.10.1 装成第二个实例（`E:\Temp\sd-orig`，端口 9998，同库同 Stash v0.32.0），
与 9999 的 3.0 逐项实测对照。

- **关注页组内排序**：`domain/unread.ts` 新增 `unreadSort` 参数；默认保持取数顺序，只有关注页排序选
  「未读」时才 `orderUnreadFirst`（原版 `discover.js:7587`）；`shell.ts rebuildFollow` 传入
  `state.sortByView.follow === "unread"`。顺带修掉「`previewCounted` 恒未读优先」的同源问题。
- **入库默认字段结构（实测新发现）**：原版 `SSD:dp:import.v1` 是 `{scene:{…}, performer:{…}}`
  （`stashDiscover.js:13205-13252`），3.0 曾平铺场景字段 → 换装丢默认值、`meta-prefs.import` 也不同形。
  `store/import-prefs.ts` 改为读写原版结构，旧平铺数据读时折叠进 `scene`，写出一律收敛。
- **meta-prefs 键名（实测新发现）**：原版同步段写 `recentDays`，3.0 曾写 `lookbackDays`。
  `store/shared-prefs.ts` 引入 `PREFS_DOC_KEYS` 映射：文档侧 `recentDays`、本地侧 `lookbackDays`；
  `pickPrefs` 拆成 `prefsToDoc` / `prefsFromDoc` / `pickLocal`，旧文档两种都认。
- **`search` 校验次序**：关键词先于 Jackett 配置（原版在分发处先校验），文案「没有搜索关键词。」对齐。
- **`push_download` 校验次序**：下载器地址先于种子/磁力（原版 `985-1001`）。
- **连接测试下载器项（真机点 UI 抓到）**：前端把未填项当空串传，后端 `_arg_text` 不兜底空串 →
  渲染成 `✗ 暂不支持`。改为空串兜底 `qbittorrent`，label 恒 `qBittorrent`（原版同）。
- **stash-box label 兜底**：没有 `name` 时回源站主机名（原版 `_host_of`），不再显示整条 endpoint。

真机验证：9999 后端 `test` 三项与原版逐字同形；设置页「连接测试」三态实测通过（含
`theporndb · 本地 9 位演员带该 box 的 ID`）；切一次设置后 `meta-prefs.json` rev 1→2、
`prefs` 只剩 `recentDays`（无 `lookbackDays`）、`import` 结构不变；localStorage
`SSD:dp:import.v1` = `{performer, scene}`。

测试与产物：单测 321 → 324 例（`unread` 两例改写 + 新增组内默认序断言、`settings-import-prefs` 增 2 例、
`shared-prefs` 键名断言改写、`conn-test` 增 label 兜底 1 例）；`py` 58 → 59 例（增空类型兜底）；
`js` 614430 → 616465 字节，`py` 99154 → 99960。

未动（记入 BEHAVIOR §21）：`mergeErr`（3.0「发现演员」单数据集无落点）、后端信封多 `error`/`version`、
`whisparr_status` 回报真实 `mode`；§21 三条历史欠账照旧。

### 第四十三轮：排掉三条历史欠账（跨进程锁 / 截断保护 / 已读落盘）

依据 `docs/dev/hardening-history-debts-plan.md`（用户 2026-12-15：「排一轮三条历史欠账」，
即 BEHAVIOR §21 长期挂着的三项）。三条都是 3.0 自己的加固，不改原版对外契约。

- **跨进程 meta 锁**：Stash 每个插件操作都可能起新进程，原来的 `threading.RLock` 跨不过去。
  新增 `_CrossProcessLock`（POSIX `fcntl.flock` / Windows `msvcrt.locking`，锁文件
  `.meta.lock` / `.sync.lock` 各一个字节，50 ms 轮询、10 s 超时后报「另一个插件进程正在写
  这份数据」）；`_serialized(lock, cross)` 线程锁在外、文件锁在内，五个已串行的入口
  （`ingest` / `meta_merge` / `meta_put` / `meta_patch` / `meta_reset`）全部接上。
  两平台模块都不可用时退化成空上下文，不挡住写盘。
- **TPDB 截断 + full 删除保护**：`full` 原本无条件把「本轮没出现的块」当源站已删。新增判据
  `rows < 上一轮 rows × 0.5` 且上一轮 `rows ≥ 20`（`SYNC_TRUNC_RATIO` / `SYNC_TRUNC_MIN_ROWS`），
  命中则保留旧块（分片级也保留），返回值加 `truncationSuspected` / `keptStale`，catalog 打
  `truncated: true`；下一轮条数恢复后照常清理。窗口外按日期裁剪不变。
- **markRead 崩溃窗口**：本机镜像原来 300 ms 去抖合并写，窗口内的记录只活在内存里。
  `store/read.ts` 改为 `markRead` 返回前即时落盘、`markReadAll` 整批只写一次；
  服务端 1.5 s 合并提交不变。

测试：单测 324 → 328 例（新增 `tests/unit/store/read-write.test.mjs` 4 例）；
`py` 59 → 66 例（新增 `tests/python/test_hardening.py` 7 例，锁的两例真起子进程）。
产物：`js` 616465 → 616277、`py` 99960 → 104261 字节。

### 第四十五轮：页面层计数口径对齐原版（三条建议 + 每演员上限）

依据 `docs/dev/parity-align-plan-1215.md`，双实例（9999 = 3.0 / 9998 = 原版 2.10.1）实测对比后施工。

- **镜像读取两道过滤**：`latestItems()` 补回看窗口下界（`since`）与性别偏好（TPDB 放行未知性别、
  其它源严格）；纯本地计算，memo 按「源数组 + since + 性别 + 源类型」四项比对，零额外请求。
- **页头计数**：`367 个场景` 改为「演员侧（去已拥有 / 已忽略）∪ 工作室侧，按 `endpoint:id` 去重」；
  `124 位演员` 取本地关联条数（不是镜像里出现过的演员数）。
- **任意 tab 都带 latest + studios**：`loadKeys()` 统一取数键，切到的每一页页头数字都一致。
- **首屏打开即增量 pull**：`mirror.load()` 先按 catalog 指纹 `pull` 再读本机，拉取失败标 stale 退回本机拼装。
- **每演员上限（本轮实测发现的真凶）**：`capPerKeys` 增加软上限模式——原版 `capByActor` 是
  「任一库内演员还有名额就保留整条、全员 +1」，且**只给库内关联演员计名额**；3.0 原先按硬上限、
  给所有演员计名额，所以最新列表少算了 40 多部。新增 `capPerLinkedPerformer`（`linked` 未读到时退回全员）。
- **子 tab 与模块副标跟着上限走**：最新「已发布 / 预告」计数与「共 N 部」都取套完上限的那份列表
  （已发布 date-desc、预告 date-asc 各裁一次）；总览「最新发布 / 即将发布」副标同理。
- **总览「有新发布的演员」人次**：分组与「新作 N」都在「去已拥有 / 去已忽略」之后统计，预告不计入时整组剔除。

测试：单测 328 → 335 例（`caps` 新增 7 例：软上限、库内计名额、`null` 兜底）。
产物：`js` 616277 → 620160、`css` 120737 字节不变。

### 第四十六轮：预告开关「向原版对齐」（排序 / 显示名 / 钻取头部）

依据 `docs/dev/preview-stat-align-plan.md`。先确认 3.0 的「预告（未上映）也计入统计」开关（`prefs.notifyPreviewScenes`，
内部字段 `previewCounted`）已覆盖页头、总览、最新子 tab、关注、演员分组，双实例同值下数字逐字一致；
再把三处可见差异按原版改掉：

- **演员卡排序**：`buildLocalPerformers` 由「最新日期 → 条数 → 名字」改为「条数降序 → 最新日期降序 → 插入序」，
  对齐原版 `sortActorGroupsByStats`。开启态首屏因此从 `花守 43 / 佐藤 32` 变回原版的 `逢沢みゆ 61 / 北岡果林 54`。
- **工作室分组名**：新增 `favoriteStudioRows()`（`findStudios(studio_filter:{favorite:true})`）+ `favoriteStudioNames()`，
  用收藏工作室的本地名覆盖镜像名（`Prestige` 而非 `PRESTIGE`），查不到才退回镜像名——同原版 `studioByStashId[stId] || sc.studio.name`。
- **工作室 chips**：按 `statItems` 条数降序 → 最新日期降序排；chip 文本与未读点都走 `statItems`
  （关闭=只数已发布，开启=全量），合并网格也用 `statItems(group)` 再过滤 + 套上限。
- **工作室钻取头部**：`N 部场景` 改为原版的 `N 部新作品 · M 部预告 · 最新 Y`；`最新` 取已发布侧最大值，
  开关开启时不再单列预告段。列表本身照常给全量（含预告），未按开关裁剪——这一点原版也是照常显示。

测试：单测 335 例保持全绿。产物：`js` 620160 → 621848。

### 第四十七轮：工作室 chips 计数与取数时机对齐

接第四十六轮。两处实测差异查清后都不是「口径分歧」，而是本侧少了两个动作：

- **chips 计数要剔除已拥有 / 已忽略**：原版 chip 数字是「statItems → 视图过滤」之后的条数。
  实测 PRESTIGE 镜像 8 部已发布、chip 只显示 6，差的正是库里已有的 `ABF-397` / `ABF-398`。
  `studios.ts` 新增 `statList()`（`filterScenes(statItems(group))`），chip 数字、未读点、
  「最新」日期与合并网格统一吃这份列表。改完关闭态 `39 / 11 / 6`、开启态 `75 / 17 / 14`，与原版逐字一致。
- **打开页面要连工作室块一起拉**：`mirror-data.load()` 原来只 `pull(scope:"perf")`，工作室 tab
  停在上一次的块上，于是出现「本中 14 vs 原版 17」的假差异（镜像里其实也是 17）。
  现在 perf 与 studios 各拉一次，都只发 `chunk_get`、不查源站。

实测（同一镜像、两边开关同值）：关闭态 chips `S1 No.1 Style · 39 / 本中 · 11 / Prestige · 6`、
本中钻取 `11 部新作品 · 6 部预告 · 最新 2026-12-15`；开启态 chips `75 / 17 / 14`——均与原版逐字一致。

### 第四十八轮：列表视图改为原版表格

接页面分批对拍的第 ① 项差异：3.0 的列表是自造紧凑文本行，原版是 Stash 原生表格。

- **DOM 换成原版那套**：`sceneRows()` 现在输出 `div.table-list.scene-table.ssd-scene-table` >
  `table.table.table-striped.table-bordered`，表头 8 列（封面图片 / 标题 / 日期 / 工作室代码 /
  时长 / 工作室 / 演员 / 标签）+ `th.border-row[colspan=100]`；行是 `tr`，单元格 class 与原版同名
  （`cover_image-data` / `title-data` / …），未读行加 `ssd-row-new`。
- **跳源站**：标题格是 `a[href=源站场景页][target=_blank][rel=noopener noreferrer]`，指向镜像里记录的
  源站 url（实测是 `r18.dev` 的详情页）；封面格是 `a[href=javascript:void(0)]` + `img.image-thumbnail`。
- **去掉两样东西**：列表里的「预告」角标与 `#N` 名次号——原版表格没有这两列。热门列表因此不再有排名号，
  与 9998 一致；名次仍只在卡片角标里出现（第 ② 项处理跳号口径）。
- **样式按原版实测值**：封面 133×100、行高 100、`td` padding `3.5px 10.5px`（封面格 0）、
  表头 `14px/700` 居中、奇偶条纹、无内部分隔线；列最小宽 160/211/90/95/67/197/211/211，
  表格 `min-width: 1240px` 窄屏横向滚动（实测渲染 1248px，原版 1242px）。
- **未读底**：用 `--ssd-danger` 的淡红底 + 封面 2px 描边，对应原版 `--sx-re` 那套标记。
- **多选勾**：画在封面左上（原版同位置），进多选态才显示。
- **死代码**：删掉旧 flex 行样式（`.ssd-dp-row-date/-main/-title/-meta/-tags/-rank/-badge`、
  `.ssd-dp-row .ssd-scene-card-check` 那组特例）与 `views.css` 里的 `.ssd-dp-row-rank`。

实测（9999 vs 9998，同 tab 同开关）：最新页列宽逐项 160/211/94/97/67/197/211/211、行高 100、
封面 133×100；关注页未读行 2 条淡红底；多选「已选 1 · 本页 10 项」正常。

### 第四十九轮：热门演员榜名次与补位对齐原版

接对拍第 ② 项。原版的角标跳号不是 bug，是「补位不重编号」：

- **榜位条数**：`trendingPerformers` 的 `perPage` 从 24 改为 **30**（原版 `TRENDING_POOL`）。
  取数层仍是 `max(perPage×3, 90)` 条、本地性别过滤后分桶交错——所以 30 就是「前 30 个榜位」；
  传 24 会让交错结果只到 24 位，补位一补就见底。`PerformerItem` 新增 `rank`（取数时按下标记）。
- **补位**：已忽略（`ctx.isIgnoredPerformer`）与已在库（`ctx.libIds`）的演员从榜上摘掉，
  后面的顶上来；**角标保留原始榜位**，于是出现 #6/#10/#14… 的跳号。抽成 `trendingPool(ctx, limit)`，
  热门榜子 tab（`TRENDING_SHOW = 24`）与总览「发现演员」模块（按行数截断）共用同一池子。
- **打开热门榜也要读库内演员表**：`ensurePerformerLibrary()` 原来只在非 hot 子源跑，热门榜拿不到
  `libIds` 就没法剔除，现在 performers 视图一律先读。
- **卡副标改回「N 部作品」**（原版 `trendingPerfMini` 只留作品数，不带性别前缀）。
- 常量 `TRENDING_SHOW` / `TRENDING_POOL` 落 `domain/performers.ts`（取数层与视图层都要用）。

实测（两边同一次刷新后逐项对照）：
`#1 尾崎えりか · #2 香澄彩乃 · #3 成田かなこ · #4 愛川由美 · #5 坂井希 · #7 恋渕ももな ·
#11 鳥羽いく · #12 高瀬りな · #13 高嶋和 · #15 長谷川雪音 · #16 都月るいさ · #22 藤森里穂 ·
#29 花音うらら` —— 9999 与 9998 完全一致，缺的正是 #6/#10/#14/#17/#23（库内或已忽略）。
先前一轮对不上的原因查明是**数据时点差**（原版缓存 1 小时前、榜位随新片发布漂移），
刷新原版后即逐项相同。

### 第五十轮：关注页三处对齐（标签按钮 / 默认折叠 / 卡副标）

接对拍第 ③ 项：

- **标签筛选按钮回到关注页**：3.0 的 `showTags` 只认 `latest/trending/studios`，关注页因此少一个 34px 按钮，
  工具条刚好装得下全部控件、于是「不折叠」——这正是第一轮误判「工具条展开」的根因。
  改成原版 `TAG_VIEWS` 口径（`discover.js:3667`：follow / latest / preview / trending / studios /
  演员钻取 / 工作室钻取），关注页与两个钻取页都挂按钮；工具条随之折叠成「搜索 + 漏斗」。
- **关注分组默认全折叠**：删掉 3.0 自加的「首个未读组自动展开」，对齐原版 `followOpenKey: null`
  （展开态只由用户点击决定）。
- **卡副标**：热门演员榜卡改回 `N 部作品`（第四十九轮已随 `trendingPool` 一并处理），
  关注页组头副标本就与原版逐字一致（`3 部新作品 · 7 部预告 · 2 部未读`）。

实测（9999 vs 9998，同视口 628）：关注页 4 组全折叠、标签按钮 34px、工具条折叠；展开首组后
组内表格 3 行（伊藤舞雪 3 部）、未读行淡红底；标签面板可选（`中出し 287 / 巨乳 179 / …`）。
### 第五十一轮：设置页布局与文案对齐

接对拍第 ④ 项。先纠正一条误判：原版设置行**不是**天生「标题上、控件下」——基础规则是横排
（`display:flex; justify-content:space-between; flex-wrap:wrap`），到 `@media (max-width:720px)`
才改 `flex-direction: column`、控件跟标题靠左、开关单独靠右（`stashDiscover.css:4945`）。
3.0 的竖排阈值写的是 480px，628 视口下不命中，所以一直横排。

- 阈值改 720（原版同值），竖排规则按原版：`align-items: flex-start`、`.ssd-set-ctl` 靠左、
  `.ssd-set-switch` 靠右；顺手去掉 3.0 自加的「控件铺满」（原版控件保持自然宽度）。
- 删掉「控件铺满」那条 `flex:1` 后，「回看窗口」「角标」「行数」下拉恢复原版宽度。
- 两条文案改回原版逐字：
  - 回看窗口：`0 = 不限。只影响发现页；演员详情「发现」标签的窗口在设置的 Recent Window 调整。`
  - 预告（未上映）也计入统计：`关闭：预告不计未读与各类计数，列表照常显示（关注页排末尾）。开启：预告当已发布处理，点开即记为已读。`

实测（9999 vs 9998，同一 628 视口）：查询源 / 本地镜像 / 回看窗口 / 两个开关 / 角标三项 /
上限五项逐行对照，均为「标题在上、控件在下、左对齐」，开关靠右；文案逐字一致。
### 第五十二轮：两处图标对齐（星形 / 编辑）

接对拍第 5 项，图标全按原版 `discover.js` 里的 SVG 路径抄：

- **「有新发布的演员」模块标题**：原版是实心五角星，3.0 用的是心形。`ICONS.star`（`fill=currentColor`）
  新增，总览模块与设置页「总览模块」列表里的同名图标一起换。
- **工具条「多选」按钮**：原版是「纸 + 笔」的编辑图标，3.0 用的是对勾。新增 `ICONS.edit`。
  （多选条里的「全选本页」仍用对勾，原版也是。）
### 第五十三轮：详情页「发现」tab 工具条与卡片列数对齐

接对拍第 6 项（J 批）。原版演员详情「发现」tab 实测控件：搜索 184 + 标签筛 36 + 发行时间
`select.ssd-range-sel` 105（六项）+ 排序下拉 50（日期/标题/时长/演员数/热度）+ 每页
`select` 74（20/40/80）+ 多选 36 + 网格·列表 40 + 刷新 33 + 缩放滑杆 60。本轮改：

- **发行时间补三档**：原版是「默认（近 180 天）/ 近一周 / 近一个月 / 近一年 / 不限时间 /
  自某日起…」，3.0 之前只有默认、不限、自某日起三项。近一周/月/年按天数算本地日历日起点
  （`windowStart`，原版 `recentCutoffDate` 同口径）。
- **原生下拉按内容定宽**：3.0 的每页下拉被 flex 挤成 27px（「80」都显示不全）。现在发行
  时间 105、每页 74，与原版实测一致；`.ssd-panel-select` 与三个容器都不再参与压缩。
- **卡片列数回到原版公式**：原版 `layoutCardGrid` 是 `cols = ceil((容器宽−30)/ZOOM_WIDTHS[zoom])`、
  卡宽 `= 可用宽/cols − 10`，窄屏（≤576）单列全宽。3.0 之前用 `auto-fill minmax(--ssd-card-min)`，
  档位 1 的 300px 最小宽把 577 的容器压成单列（卡片 577 宽）。新增 `domain/grid.ts`
  （`ZOOM_WIDTHS = 280/340/480/640`、`cardColumns()`），渲染后与 resize 时写入
  `--ssd-panel-cols`，容器左右各 15px。实测：2 列、卡片 269×280（原版 267×331，宽度对齐）。

### 第五十四轮：详情页 tab 的卡片字号不再走窄屏档

上一轮把列数修到 2 列之后，卡片仍比原版矮 51px：标题 12px／简介 11px 两行，而原版是
17.5px／14px 三行。根因是 `mobile.css` 的窄屏字号档写成了 `.ssd-scene-card` 全局选择器，
把详情页 tab 的网格也一起缩了；原版这两组覆盖都限定在 `.ssd-dp-page`（发现页）与
`.ssd-dp-modal-scenes`（演员弹窗）作用域内。现在同样加作用域。实测卡片 269×353
（原版 267×331），标题 17.5px/行高 21、简介 14px/84 高、文字区 133 高，与原版一致。

### 第五十五轮：排序补「热度」、工具条两处度量对齐

- **热度排序**：原版 `SORT_FIELDS` 是五项（日期/标题/时长/演员数/热度），`POPULARITY` 原样下发
  源端（本地没有这个数），切到该字段强制降序、方向按钮禁用；换「演员数」默认升序。
  3.0 之前只有四项、下发恒为 `DATE/DESC`。改：`data.ts` 的 `PanelLoadOptions` 增
  `sort`/`direction`，`scanSource` 按 `serverSortField` 口径下发（演员数下发 `DATE` 再本地排），
  多源合并只在按日期排时才本地重排时间序；`view.ts` 增第五项「热度」，进出热度都重新问源站，
  方向按钮在热度下禁用并置灰（`.ssd-panel-dir.is-disabled`）。
- **度量**：搜索框 220 → 184（原版实测）、标签筛按钮 30×30 → 36×34（与旁边原生下拉同高）。

实测（9999 对 9998，同一演员、切「热度」）：两边前 8 条逐条一致——`MIRD-284 / CAWD-989 /
「記憶ない…」/ CAWB-019 / ムラついたら… / Here We Go… / KAVR-506 / SNOS-472`，方向按钮置灰；
切回「日期」恢复新→旧、方向按钮恢复可用。

### 第五十六轮：热度排序下的多源合并改为名次交错

上一轮热度顺序只与前两名单一致，第 3 位起漂移。根因不是并列排序，而是合并方式：原版在
`POPULARITY` 下把各源的当页结果**按名次轮转交错**（第 1 名、第 1 名、第 2 名、第 2 名…，
原版 2969 行），只有非热度才 `concat`；3.0 不管什么排序都按源顺序拼接，于是第一个源的
12 条整段占满前一屏。`data.ts` 新增 `interleaveByRank()` 并在热度分支走它（同 code 去重仍在
交错过程中做）。实测前 8 条与原版逐条一致。

### 第五十七轮：CI 的 `format:check` 清零

CI 每次推送都红，原因不是测试挂，而是 `pnpm test` 里的第 2 道闸门 `biome format .` 一直没过：
12 个文件不合规，其中 7 个是行宽超限需要折行（`caps.ts`、`latest.ts`、`overview.ts`、
`performers.ts`、`shared.ts`、`shell.ts`、`caps.test.mjs`），另 5 个是文件末尾换行不对
（`list.css`、`grid.ts` 缺末尾换行；`view-data.ts`、`context.ts`、`studios.ts` 末尾多空行）。
这些都不影响运行，所以本地跑「五道」时看不出来，只有第 6 道 `format:check` 会红。
本轮按 `biome format` 的期望逐文件改正，现在 `biome format .` = 185 文件 0 错，
`lint` 仍为 0 error / 57 warning，`typecheck`、`build`、335 个单测、`ruff` + 66 个 py 单测全绿。
行为零变化。

### 第五十八轮：SceneBackfill 并入 3.0（补档 tab / 引擎内嵌 / 入口与设置 / 胶囊）

按 `docs/dev/backfill-integration-plan-1215.md` 第 3 版定稿，分 B → P1 → P2 → P3 → P4 施工：

- **B 构建**：`build.mjs` 增拷 `backend/**` 与 `assets/**`，`selfCheck` 按 `architecture.md` §6.1 重写（入口注入版本、顶层白名单、禁 `__pycache__`/`tests/` 等）；`dev-install.mjs` 清 `dest/backend` 子树后逐文件拷贝；`zip.mjs` 按 dist 目录树打包。
- **P1 后端**：新建 `backend/backfill/`：`engine.py`（SB 1.3.2 原样内嵌 + 头部适配：数据目录 `plugin-data/stashDiscover/backfill/`、yml 键名映射、版本从入口取、`src:` 搜索分支）、`history.py`（终态记录、1000 条环形裁剪、原子写）、`subs.py`（B 型订阅 `src:<host>:<remoteId>`、下载后扫新场景回填元数据，不 merge 不写 `sb_merge_to`）、`ops.py`（`backfill_*` / `task` / `progress` 分发）、`ticker.py`（常驻进程）；入口 `stashDiscover.py` 懒加载分发；yml 增三项 task 与 8 项补档设置 + `saveBackfillMeta`；`tests/python/test_backfill.py` 覆盖胶囊口径、记录裁剪、订阅/重订阅、删除写记录、list、yml tasks 一致。
- **P2 补档页 UI**：新增一级 tab「补档」（热门之后、发现演员之前，`ICONS.backfill`）；`ui/views/backfill.ts` 含「订阅 / 下载 / 记录」三子 tab、导入弹窗（库内无文件场景勾选/全选/已订阅置灰）、推送/确认/重试/删除、下载分组与速度、记录筛选/搜索(≥6 条)/日期分组/每页 50/重新订阅防重、可见 15s 轮询（不可见停、连续相同降到 60s）；新增 `domain/backfill.ts`、`api/backfill.ts`、`css/backfill.css` 与前端单测。
- **P3 入口/设置/胶囊**：详情弹窗按钮随 `enableDiscoverPage` 切「订阅 / 入库」（订阅默认只入队；开 `saveBackfillMeta` 时先建无文件场景再 A 型订阅）；工具栏场景批量改「订阅」；设置页增「补档」区（自动搜索/自动推送/自动关联 + 四项限额，连接/路径走 Stash 原生插件设置页）；tab 栏右侧胶囊（订阅/下载/记录 + 红点，仅下载唯一非零时 3s 轮播任务数↔速度，点击进补档落上次子 tab），宽/中/窄三档布局。
- 口径与实现细节见 `docs/BEHAVIOR.md` §22；施工偏差见 `docs/dev/backfill-work-checklist-1218.md`。

### 第五十九轮：补档页 UI 对齐发现页 + 搬 SB 卡片/列表设计

按用户 2026-12-18 要求与 `docs/dev/backfill-ui-sb-style-1218.md` 清单：

- **子 tab**：补档子 tab 改用发现页同款分段胶囊（复用 `views/shared.ts` 的 `subtabs()`，`.ssd-dp-tabs.ssd-dp-subtabs`）；去掉原顶部标题、自写 `.ssd-bf-tabs` 与重复胶囊。
- **工具栏**：移除外壳对 `backfill` 隐藏工具栏的逻辑；新增 `bfSearch`，补档视图复用 `mountToolbar`（搜索 + 网格/列表 + 卡片大小），排序 / 每页 / 多选 / 标签筛选 / 数据源按 `ToolbarState` 能力开关隐藏；搜索同时过滤当前子 tab，记录页原本地搜索框移除；`toolbar.css` 补 `[hidden]` 显式隐藏规则。
- **SB 卡片 / 列表**：重写 `ui/views/backfill.ts` 渲染层与 `css/backfill.css`：订阅三组「待推送 / 待判断 / 待搜索」、下载四组「下载中 / 暂停 / 待关联 / 失败」使用 SB 可折叠分组头（仅显示非空分组），组内按模式渲染 `.sb-cards` / `.sb-rows`；卡片含封面状态 pill、番号/搜索方式、日期或进度条、判定徽章、最佳候选凹块与操作；列表行为封面+进度条 | 详情 | 状态 | 其他徽章 | 操作，并对齐 SB 的 1100 / 759 / 640 响应式断点；记录子 tab 使用同一套 tile / row 外壳、日期分组头与分段筛选；导入 / 确认弹窗与轮询、推送 / 确认 / 重试 / 删除 / 重订阅防重、记录已读基线、胶囊逻辑保持不变。
- **领域纯函数**：`domain/backfill.ts` 新增 `BackfillCandidate` 类型、`verdictCounts`、`bestCandidate`、`filterScenesByQuery`、`filterProgressByQuery` 并补单测；视觉变量映射到 3.0 `--ssd-*` 令牌（`color-mix` 派生半透明底/边），作用域 `.ssd-bf` / `.ssd-bf-dialog`。
- 文档同步 `docs/BEHAVIOR.md` §22.5 / §22.6；施工清单见 `docs/dev/backfill-ui-sb-style-1218.md`。

### 第六十轮：总览源站数据持久缓存 + 模块级局部刷新

针对「刷新总览要等 7–8 秒」「3.0 封面逐张加载」两个现象：

- **持久缓存（SWR）**：新增 `store/view-cache.ts`，复用原版 `ssdDiscoverCache`（store `cache`，记录键 `ssd3:` 前缀）；缓存 `trending` / `popular` / `performers` 与演员头像，缓存键带源 host 及性别 / 番号去重 / 累计热度日期条件。12h 内直接命中不查源站；陈旧（≤7d）先渲染缓存再后台刷新并回写；后台失败保留缓存画面；手动刷新 / 重试强制绕过缓存。`shell.ts` 用独立 `inFlight` 集合防重复请求。
- **总览局部刷新**：`overview.ts` 模块根节点写 `data-mod` 并导出 `renderOverviewModule` / `flushOverviewTrims`；`shell.ts` 的 `afterDataset` 在总览只替换受该数据集影响的模块（`latest → actors/latest/preview`、`trending → trending`、`performers → performers`、`studios → studios`）；`ensurePerformerLibrary` 与 `doRefresh` 不再在总览整页清空重建，避免封面 `<img>` 被反复销毁重建。
- **封面**：`scene-card.ts` 去掉 `decoding="async"`，保留 `loading="lazy"`。
- 单测：新增 `tests/unit/store/view-cache.test.mjs`（5 项）；353 个前端单测、typecheck、build、biome format 全绿；9999 实机复测刷新总览 0 条 javstash GraphQL 请求、约 4.4s 出全量卡片（原约 10.9s），手动刷新仍触发源站请求且不立刻清空旧卡；施工清单 `docs/dev/overview-cache-repaint-1218.md`。

### 第六十一轮：总览刷新首屏直出缓存 + 一级 tab 栏加高

- **一级 tab 栏加高**：`.ssd-dp-tabbar .ssd-dp-tabs:not(.ssd-dp-subtabs)` 桌面端 `min-height: 48px`、tab 高 38px（与原工具栏 48px 齐平）；宽屏补档胶囊高 38px；窄屏四列网格与子 tab 维持原紧凑高度。
- **首屏缓存预填**：`store/view-cache.ts` 新增 `SSD:dp:viewHint.v1` 启动提示（host/endpoint/codeDedupe）；`shell.ts` 新增 `hydrateBootCache()`，在 boot 首次 `render()` 前按提示并行读取 IDB 缓存并预填数据集；`latest` / `studios` 纳入持久缓存、库内演员锚点缓存 `ssd3:<host>:perfLib`；启动前同步垫入本机关注镜像，使总览六个模块（含有新发布的演员）首屏不再显示「正在取数… / 还没有数据 / 这个列表是空的」。
- **启动效率**：`loadDataset` 对预填键区分新鲜态（源站数据集新鲜则跳过请求与重绘；latest/studios 仍校验本机数据但不显示加载占位）；`data.sources()` / `readSettings()` 与 `syncSharedPrefs()` 并行，`loadFollow()` 与 `bootstrapRead()` 并行；boot 末尾只局部刷新 chrome/页头，总览不再整页重建；换源时清理预填状态并更新提示。
- 验证：typecheck / format / 353 前端单测 / build 全绿；9999 实机连续刷新总览多次采样，模块出现即全部有缓存内容，无加载占位，且刷新后 0 条 javstash 源站请求；施工清单 `docs/dev/tabbar-height-cache-first-paint-1218.md`。

### 第六十二轮：总览模块标题图标配色 + 刷新旋转态

- **图标配色**：`views.css` 为 `.ssd-overview-module[data-mod]` 定义 `--ssd-mod-c`（与原版一致的六组色相，混入 `--ssd-tx1b` 适配主题），`.ssd-sec-ico` 改吃该变量。
- **刷新旋转态**：新增 `.ssd-overview-module.is-busy` 样式——标题 `::before` 用 `repeating-conic-gradient` + 环形 mask 画模块色发散条纹旋转圈，原图标淡出、内容降半透明，`prefers-reduced-motion` 下不转；`ViewContext.busyModules` 由 `shell.ts` 按 `state.loading` / `inFlight` / `state.refreshing` 汇总各模块依赖数据集，`renderOverviewModule` 与 `syncOverviewBusy()` 同步类名，数据落地后自动恢复。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机检查六模块图标 computed color 为各自模块色、刷新中带 `is-busy` 且伪元素 `ssd-mod-spin` 生效、落地后恢复；施工清单 `docs/dev/overview-module-icon-busy-1219.md`。

### 第六十三轮：移动端窄屏收紧两侧留白 + 小档恢复三列

- **窄屏留白**：`shell.css` ≤760 页面左右 padding 8→6；`mobile.css` ≤480 页面左右 padding 改 `max(4px, env(safe-area-inset-left/right))`。关注分组补齐原版 `--ssd-grid-pad` 负 margin 机制（桌面 14 / 窄屏 6），窄屏 body `2px 6px 10px`，网格贴齐分组卡内沿；外部演员弹窗窄屏 overlay 10→4、body 14→8、head `8px 36px 8px 8px`、关闭按钮 `top:8px; right:10px`，弹窗网格 `column-gap:6px; row-gap:10px`。
- **小档三列**：3.0 的 `data-csize` 挂在网格自身，移动端补 `.ssd-card-grid[data-csize="0"]:not(.ssd-dp-iggrid)` 三列规则（`[data-csize="2"]` 单列保持不变），中档两列；忽略页定宽 flex 网格排除在外。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 390px 视口确认页面左右 padding 4px、关注分组网格贴齐（grid x=20 / 分组卡 x=19）、外部演员弹窗 overlay 4 / body 8 / 网格 gap `10px 6px`、`data-csize` 0/1/2 计算列数分别为 3/2/1 列；施工清单 `docs/dev/mobile-narrow-spacing-grid-1219.md`。

### 第六十四轮：卡片三档补齐徽章与文字阶梯

- **小档正文**：`card.css` 补 `data-csize="0"` 的窄卡压缩——标题 12px/1.3/1 行、简介 11px/1.35/2 行、日期 11px、计数 10px、分隔线 margin 4px、`.card-section` padding `6px 6px 0`、popover gap 4px / 按钮高 20px。
- **大档浮层/徽章**：`data-csize="2"` 工作室名 12px、时长 14px、自定义徽章 12px，并同步 8px 内缩（含 tl/bl 与左下角标；时长沿用 `!important` 压过 Sticky 主题）；正文保持标准档原生尺寸（原版即如此）。
- **窄屏**：`mobile.css` 正文块补齐原版标题行高 1.3 / margin-bottom 2px 与 `.card-section` padding；封面浮层按 `data-csize` 下移为 9 / 9.5 / 10.5px，工作室/时长/徽章容器贴边与 gap 3px、徽章 padding `0 4px`、工作室 line-height 1.1。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 1280 桌面逐档 computed：小档正文 12/11/11 + 徽章 10.5、标准 17.5/14/14 + 10.5、大档浮层徽章 12/12/14（8px）；390 移动端三档徽章/工作室/时长 9/9.5/10.5（3px、padding `0 4px`），正文统一 12/11/11 且 section padding 6px；施工清单 `docs/dev/card-csize-typography-badges-1219.md`。

### 第六十五轮：卡片简介折叠源换行，消除空行与独占省略号

- **根因**：原生 `.TruncatedText` 带 `white-space: pre-line`，源站简介里的 `\n` / `\n\n` 被保留为强制换行与空行；行数 clamp 把空白行也计入行盒，导致省略号随空白行落到单独一行、简介与下方图标之间多出一行空白。
- **修复**：`card.css` 给 `.ssd-scene-card .scene-card__description` 补 `white-space: normal`，简介按普通段落连续排版，`-webkit-line-clamp` 将省略号稳定留在最后一行末尾。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 390 与 1280 各 8 张卡中 4 张含换行，`white-space` 均为 `normal`，字符行间无空白行（`badCount=0`）；施工清单 `docs/dev/card-desc-newline-ellipsis-1219.md`。

### 第六十六轮：总览排序与未读红框对齐原版

- **总览排序恢复**：`shell.ts` 的 `sortable` 加入 `overview`，总览排序下拉可用，「未读场景」可选并写入全局 `sort` 偏好；总览最新/工作室/即将发布按 §8.3 跟随规则重排。
- **模块级红框**：`cardGrid` / `sceneRows` 支持 `unread`（`true` 所有未读、`false` 不标、函数逐条判、默认关注未读）与 `readable`。总览最新发布默认关注未读、未读排序时所有未读；即将发布仅开启预告计入统计后关注未读；工作室新发布所有未读；热门不标红框且 `readable: false` 点开不写已读。
- **列表视图对齐**：最新已发布在未读排序下标所有未读、其余关注未读；工作室卡片与 chip 圆点改所有未读；热门列表不标红框。`onOpen` 增加 `readable` 参数，并补齐「关闭预告统计时点开预告不写已读」守卫。
- **工作室未读排序**：总览工作室模块选「未读场景」时先从未截断全量筛未读再排序并按工作室上限截断；关闭预告统计时先剔除预告。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 1280 检查总览排序下拉 `disabled=false`、切换未读后最新红框 1→10（全部未读）且工作室 5/5 红、热门 0 红且点击后已读键仍 20 条、刷新后排序保留、恢复 date-desc；工作室页 17/18 卡红且 3 个 chip 均带未读点，热门页 24 卡 0 红；施工清单 `docs/dev/overview-sort-unread-align-1219.md`。

### 第六十七轮：一级 tab 栏文字/图标放大 + 同行卡片等高

- **tab 栏放大**：`shell.css` 桌面一级 tab 栏最小高度 48→50px（对齐工具栏实测 49.5px），tab 按钮 38→40px；>840px 主 tab 字号 13→14.5px、图标 14→18px、内边距 0 16px、gap 0.45rem；761–840px 平板窄宽收为字号 13.5px、图标 16px、内边距 0 12px，避免 768 宽度下 8 个 tab 换行成两行；选中态 `.ssd-dp-tab.on` 字重 500→700。
- **胶囊对齐**：宽屏补档胶囊高度 38→40px，与放大后的一级 tab 同高。
- **卡片同行等高**：`card.css` `.ssd-card-grid` 由 `align-items: start` 改为 `stretch`（与原版模块网格默认值一致），同一行卡片高度一致。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 1280/1024/768/390 检查 tab 栏高 50px、字号 14.5/13.5/12、图标 18/16、选中字重 700；总览与最新页同一行卡片高度 spread=0；768 单行不溢出、390 窄屏紧凑网格不变；施工清单 `docs/dev/tab-enlarge-card-row-height-1219.md`。

### 第六十八轮：卡片简介—图标空行修复 + 一级 tab 栏折中尺寸

- **简介到图标空行**：`.ssd-scene-card > hr` 从固定 `margin: 21px 0 5px` 恢复原生 `margin: auto 0 5px`；旧规则与 `.scene-card__details` 自带 14px 下边距叠加出 41px（约两行空白），修复后为 20px（14 + hr 1 + 5）。桌面标准/大档标题块 `min-height: 2lh`，消除 1 行/2 行标题造成的 21px 高度差，同行日期/简介/图标对齐。
- **tab 栏折中**：桌面一级 tab 栏 50→44px、tab 40→34px、字号 14.5→13.5px、图标 18→16px、内边距 16→14px；选中态保持 700；761–840px 收为字号 13px、图标 15px、内边距 11px、gap 0.35rem，768 宽度带长补档计数仍单行；宽屏补档胶囊高 34px。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 1280/1024/768 最新页 24 卡简介到图标间距均为 20px、同行高度 spread=0、图标底边一致、标题 min-height 42px；总览 17 卡同理；390 窄屏保持 13px 间距与紧凑 tab；小档 title min-height 不生效；施工清单 `docs/dev/card-gap-tab-compromise-1219.md`。

### 第六十九轮：热门模块常驻转圈/发黑修复 + 原版间距分档复刻

- **热门模块常驻转圈/黑卡**：`overviewBusyModules()` 不再把缓存 SWR 后台刷新的 `inFlight` 算作忙碌，只认 `state.loading` 与手动 `state.refreshing`（对齐原版 `syncBusyMarks`）；`loadDataset()` 为缓存先出的后台刷新也挂看门狗，超时清理 `inFlight`/`loadEpoch`/`state.loading` 并保留旧画面，用 `timedOut` 丢弃迟到响应，避免模块永久 `.is-busy` 转圈且内容被 0.5 不透明度压黑。
- **原版间距分档**：`.ssd-dp-page` gap 桌面 `1.1rem` / `≤768px` 10px / `≤720px` 8px；`.ssd-dp-headrow` 与独立 `.ssd-dp-subhead` 恢复 `4/12`、`2/10`、`2/8` 三档 gap+margin；独立 `.ssd-dp-subtabs` 恢复 14/10/8 下边距（headrow 内归 0）；工具栏 `≤720px` gap 8px；总览模块 gap `0.6rem`、模块/duo 下边距 `2.1rem`、`≤900px` duo row-gap `2.1rem`；最新/热门/演员/工作室改块级流、补档 `.ssd-bf` gap 归 0，消除 flex gap 与 headrow 下边距叠加。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 1280/768/720/390 实测 page gap 15.4/10/8/8px，最新与补档 headrow 下边距 12/10/8/8px 且子 tab 到内容同值，总览模块下边距 29.4px、模块内 gap 8.4px、duo row-gap 29.4px（≤900）；CDP 构造 24h 陈旧 trending 缓存并暂停源请求：模块 `is-busy=false`、内容 opacity 1、缓存卡正常显示；施工清单 `docs/dev/trending-busy-spacing-tiers-1219.md`。

### 第七十轮：设置页复刻（值按钮对齐/图标 + 总览模块行 + 分组分隔线）

- **回看窗口值按钮**：`.ssd-set-valbtn` 从 `space-between` / `min-width:8.5rem` 改为原版 88px 宽 + `justify-content:center` + `text-align:center` + tabular-nums + gap 6px；日历图标 `.ssd-set-valico` 13×13、颜色 `--ssd-tx2`，文字与图标整组居中。
- **总览模块设置行**：改为原版结构——左侧 label 内「原生复选框 16×16 → 模块图标 14×14 → 文字」整块可点，右侧只留「行数」标签 + 行数下拉 + ↑↓；移除右侧滑块开关与 `.is-off` 压灰。图标勾选态用该模块原版 `--ssd-mod-c`（78% 混色），未选为 `--ssd-tx2`；行数标签 tx3 / nowrap。
- **设置页箱体**：`.ssd-set-box` 补 flex column；补原版分隔线 `.ssd-set-row + .ssd-set-row` 与 `.ssd-set-hint + .ssd-set-row`（1px `--ssd-line`）。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 1280/390 实测值按钮 88×31px、子项组严格居中、图标 13px gap 6px；模块行子元素顺序 INPUT→icon→text、无滑块开关、checkbox 16px accent 主色；取消勾选图标变 tx2、重新勾选恢复模块色且开关状态落盘；行间分隔 1px；390 窄屏行竖排、控件贴左；施工清单 `docs/dev/settings-align-1219.md`。

### 第七十一轮：设置页自绘下拉（避让浮层）+ 入库字段弹窗复刻

- **设置页自绘下拉**：`ui/settings/common.ts` 的 `selectControl` / `numberSelect` 改为原版 `enhanceSettingSelects` 结构——原生 `<select>` 隐藏留作 value/change 唯一来源，前置按钮 `.ssd-set-nsel-btn`（CSS 三角，canvas 按最长 option 文本测宽 `max(44, ceil+31)`）；点击在 body 挂 `.ssd-set-nsel-panel`（fixed / z-index 30000 / padding 4 / radius 10 / 阴影），下方不足 140px 且上方更宽裕时上翻，高度上限 340，横纵 clamp 进视口；支持外部点击 / 滚动 / resize 关闭、Esc 聚焦回按钮、上下键与 Enter/Space 选择；`renderSettingsView` 开头关闭旧面板。弹窗关联处理下拉保持原生 select。
- **入库字段弹窗复刻**：`openSceneDefaults` / `openActorDefaults` 合并重写为 `openImportFieldsDialog(kind)`：520px 宽 `.ssd-set-fields-modal`、14 圆角、18px 内边距（≤760px 14px）、30×30 深色关闭按钮；标题「场景入库字段 / 演员入库字段」+ 副标题 + 保存失败提示；必填卡（场景番号按 `codeDedupe` 锁定、演员名字/源编号锁定，自绘 `.ssd-set-cbx` + 「必需」标签）、其他字段卡（场景 7 项 / 演员 15 项，两列网格 + `已选 N / M`，≤520px 单列）、场景关联处理卡（演员 / 标签 / 工作室三态 native select）；底部全选 / 全不选 / 恢复默认 / 完成，批量写入 `writeSceneImportPrefs` / `writePerformerImportPrefs`。`SettingsViewState` 补 `codeDedupe` 字段（`shell.ts` 从 `state.codeDedupe` 传入）。
- 验证：typecheck / format / 354 前端单测 / build 全绿；9999 实机 1280/390 检查设置页 14 个下拉全部自绘（0 个可见原生 select），来源下拉切换/恢复成功，底部按钮打开面板上翻（按钮 bottom=900，面板 765–867）、fixed/z30000/圆角10/阴影/视口内、Esc 关闭；场景弹窗 520 宽、三卡、番号可勾/源编号锁定，全不选 0/7 三态 none、恢复默认 7/7 三态 all；演员弹窗两卡 15/15、名字与源编号锁定，全不选 0/15、恢复 15/15；390 窄屏下拉面板与按钮同宽且在视口内，场景弹窗 370 宽、单列网格、底栏 4 按钮不溢出。施工清单 `docs/dev/settings-dropdown-fields-1219.md`。

### 第七十二轮：设置页配置弹窗 + 网络状态 + 自检

- **配置改弹窗**：「总览与列表上限 / 总览模块 / 补档」由整页展开改为单行模块入口（显示上限摘要、启用模块数、补档配置按钮）。点击后打开与入库字段弹窗同视觉的 `.ssd-set-panel-modal`（520 宽、14 圆角、右上关闭按钮、底部「完成」）。上限与总览模块弹窗维护局部最新 `ctx.settings` 并在每次改动后重建弹窗内容，连续改多个控件不会用旧快照互相覆盖；补档弹窗沿用原控件与 `fetchBackfillList` / `saveBackfillControl`，只在打开时初始化一次。
- **网络状态模块**：新增 `src/store/network-stats.ts`（键 `SSD:dp:network.v1`，只存本机）：`loadDataset` 在实际发起加载时记录 5 个数据集最近一次耗时/成败（新鲜缓存跳过不记，超时/失败/被替换计失败）；`doRefresh` 以镜像刷新为 latest、手动刷新触发的其他数据集为任务汇总成一刷新轮次，只保留近 7 轮，换源取消旧轮次。新增 `src/ui/settings/network-status.ts`：分块横条按模块最近耗时占比 + 图例（ms/百分比/失败标记）；SVG 网格折线图展示近 7 次总耗时（横向 + 纵向网格、失败点红色、本次数值标注）；4 张指标卡显示本次耗时、平均耗时、网络抖动（相邻总耗时差均值）、丢包（失败请求/总请求），并注明最慢模块；无数据时给空态。
- **自检模块**：`src/api/backfill.ts` 新增 `runBackfillSelfTest()` 调用 `backfill_selftest`；设置页底部新增自检模块，打开时自动检测并带「重新检测」按钮，结果 60 秒缓存避免弹窗内改设置重绘反复探测；`CheckState` 扩展 `unknown`；状态行汇总「N 项需处理 / M 项无法判断 / 全部通过」。
- **布局**：设置页底部顺序改为 连接测试 → 网络状态 → 自检 → 页脚初始化按钮；窄屏下三类弹窗与网络图表/指标卡均无横向溢出。
- 验证：typecheck / lint / format:check / build / 363 前端单测全绿（顺手修掉 `ui/settings/common.ts` 两处既有 lint error：canvas 赋值表达式与 forEach 返回值）；9999 实机 1280/390 验证三个弹窗开关与连续操作（上限两值同时保留、总览开关与行数重绘后保留、补档 3 开关 + 4 输入与 Esc 关闭）、网络模块 5 段占比 / 12 条网格线 / 7 个点 / 4 指标卡、自检显示 `?` unknown 项、390 无横向滚动；全新配置实测真实加载会写入 `SSD:dp:network.v1` 的模块耗时。施工清单 `docs/dev/settings-panels-network-1219.md`。

### 第七十三轮：自检模块改名「自检」并复刻原版检查面板视觉

- **改名**：设置页模块标题去掉「SB」前缀，统一为「自检」（英文 `Self-check`）；自检面板自带标题头，不再额外输出独立 `sectionTitle`。
- **视觉复刻原版 checks panel**：`.ssd-set-self` 面板改为强调色顶边（2px 渐变）+ 46% 渐变底 + 13px 圆角；头部是绿色图标块 +「自检」标题 + 状态胶囊 +「重新检测」按钮（26px 高）。状态胶囊按结果分色：全部通过绿、无法判断黄、需处理红、检测中中性；说明行保留只读与未知项口径。
- **检查卡**：新增 `selfCheckRowNode()` 输出原版同款结构——`OK / ! / ? / –` 状态胶囊 + 固定宽名称列（≥641px 196px）+ 说明/建议合成一段（非 ok 才带 ` — hint`），行卡左侧 3px 状态色条（ok 绿 / bad 红 / unknown 黄 / skip 中性），背景取 `--ssd-panel-strong`；加载/失败/无项目用虚线空态块。≤640px 按原版收成 `36px + 1fr` 两列，值列落在名称下方。
- 验证：typecheck / lint / format:check / build / 363 前端单测全绿；9999 实机 1280/390 检查标题无「SB」、面板渐变/图标块/状态胶囊/检查卡左色条与胶囊宽度、重新检测可触发并更新结果、390 无横向滚动与控制台异常。施工清单 `docs/dev/settings-selfcheck-style-1219.md`。

### 第七十四轮：设置页「界面」分组、删除连接测试、网络状态压高、补档总开关

- **界面分组**：「场景卡角标 / 总览与列表上限 / 总览模块」合并到同一个分组标题「界面」下，三个模块卡保持原样；设置页分组依次为 通用 / 筛选 / 界面 / 补档 / 网络状态。
- **删除连接测试**：移除设置页「连接测试」模块及其专用 `testBox / runTests / testRowNode` 代码、import 与 `.ssd-test-* / .ssd-set-tests` 样式；自检列表容器改名 `ssd-set-self-checks`。`api/conn-test.ts` 与 `CheckItem` 类型保留（自检、单测仍用），同等检查由「自检」承接。
- **网络状态压高**：顶部一行 4 张指标卡，下方 `.ssd-net-layout` 两栏面板——左「模块加载耗时占比」（占比条 + 2 列图例）、右「近 7 次刷新总耗时」（SVG 高度压到 112、内边距收紧）；`.ssd-net-box` padding / 指标卡 / hint 同步收紧；≤720px 指标 2×2、两栏单列。桌面模块高 288px，390 窄屏高 455px 且无横向溢出。
- **补档总开关（端到端）**：
  - 服务端 `control.enabled` 默认 `true`；`set_control` / `do_control` 支持 `enabled`，仅当本次请求带 `enabled` 参数时才处理 worker 停标记（关闭写 stop / 清 want / 通知 daemon 退出，开启清 stop），改自动开关或限额不会清掉手动停止标记；`do_tick` 在同步管线前判断 `enabled=false` 直接返回 `disabled` idle，`ticker.py` 同步视作 idle。
  - 新增 `src/store/backfill-switch.ts`：`SSD:backfillEnabled` 缓存（缺省开）+ `ssd:backfill-enabled` 事件广播；`BackfillControl.enabled` 类型与单测。
  - 设置页「补档」模块第一行新增「启用补档功能」开关（读取服务端回填、保存失败回滚并 toast、保存成功广播、`touched` 防初始回填覆盖操作）；第二行保留「自动化开关与限额 / 配置」。
  - `shell.ts`：首帧按缓存隐藏补档 tab，监听开关事件与轮询状态同步；关闭时隐藏 tab（补 `.ssd-dp-tab[data-view="backfill"][hidden] { display:none }`，避免作者样式覆盖 UA `[hidden]`）与胶囊、清定时器、当前在补档页回总览、深链 `?view=backfill` 落总览；开启恢复轮询。已有订阅/下载/记录保留。
- 验证：lint / format:check / typecheck / build / 365 前端单测（新增 backfill-switch 2 项）全绿；Python 单测 83 项全绿（新增总开关持久化 + `do_tick` disabled 短路测试；本机无 ruff 未跑 lint）。9999 实机 1280/390 验证：分组标题 通用/筛选/界面/补档/网络状态、无旧标题与连接测试文本、界面组 3 卡；网络模块桌面 288px 双栏、390 455px 单列无横向滚动；补档开关关闭后缓存 `0`、tab computed `display:none`、胶囊隐藏，`?view=backfill` 深链落 overview 且 tab 仍隐藏；重新开启后缓存 `1`、tab 与胶囊恢复；控制台无异常。测试结束已恢复补档总开关为开启。施工清单 `docs/dev/settings-merge-network-backfill-switch-1219.md`。

### 第七十五轮：界面三框合一与改名、网络状态渐变底、页脚间距对称

- **界面合并**：`renderSettingsView` 不再分别 append 三个框，改为 `settingBox()` 共享给 `badgeBox / capsModule / overviewModule`，整个「界面」分组只有一个 `.ssd-set-box`：3 行角标 + 提示 +「总览与列表上限」行 +「总览模块」行，行间 1px 分隔线保留（含 hint 后分隔线）。
- **文案改名**：行名「显示数量上限」→「总览与列表上限」；「模块开关、顺序与行数」→「总览模块」（与弹窗标题一致）。
- **网络状态渐变底**：`.ssd-net-box` 增加 `--net-accent:#60a5fa`、13px 圆角、1px 柔边框、`linear-gradient(180deg, color-mix(--net-accent 8%), transparent 46%)` 叠加 `--ssd-bar` 底，以及 `::before` 顶部 2px 渐变条，与自检面板同款视觉处理。
- **页脚间距**：`.ssd-set-foot` 改为 `margin-top:0; padding-top:14px`，自检模块到底部、分隔线到「初始化插件」按钮均为 14px。
- **存储归属核对**：界面（角标/上限/总览模块）、工具栏、网络状态均在浏览器本地 `SSD:dp:prefs` / `SSD:dp:network.v1`；自检只有内存 60s 缓存无持久化；跨设备项为 `meta-prefs.json` 白名单（查询源、回看窗口、通知总闸、预告统计、标签按钮、问源标签、Whisparr 档案、入库默认字段）+ 关注/忽略/已读 meta + 补档服务端 `control`。核对发现性别偏好当前仅写本地，尚未接 `meta-gender.json`（已记入 BEHAVIOR，本轮未改行为）。
- 验证：lint / format:check / typecheck / build / 365 前端单测全绿；9999 实机 1280/390 验证：界面仅 1 个 box 且 5 行文案正确、旧文案消失、hint 与分隔线保留；网络模块计算样式含渐变底 + 2px 渐变顶条 + 13px 圆角；页脚自检→分隔线与分隔线→按钮均 14px；390 无横向溢出、控制台无异常。施工清单 `docs/dev/settings-interface-merge-net-gradient-1219.md`。

### 第七十六轮：性别偏好服务端跨设备、文案与弹窗细节、初始化红按钮

- **性别偏好跨设备**：新增 `src/store/gender.ts`（服务端 `meta-gender.json`，`{ filter: string[] }`）：启动 `syncGender()` 并行参与 `boot`，服务端有合法项即采用并回写本地 `genderFilter` 镜像，服务端为空才把本地值上传做迁移；若服务端值与本地镜像不同，丢弃按旧偏好预填的缓存并重取。`entry/index.ts` 启动同步也调用 `syncGender()` 覆盖演员/工作室「发现」tab。设置页点性别按钮改为先 `meta_put` 成功后落本地 + `applyGenders`，保存期间禁用整组防并发；`stale` 回拉服务端最新值、提示重试并采用；失败 toast 并还原界面。新增 `tests/unit/store/gender.test.mjs` 5 项测试。
- **补档控制确认**：总开关、自动搜索/自动推送/自动关联、四项限额全部走服务端 `backfill_control` → `state.json` 的 `control`；设置弹窗打开从服务端读取，跨设备保存后另一台设备打开/轮询即同步。实机验证临时把「每小时搜索上限」60 改 61 写回服务端并恢复 60。
- **文案/间距**：补档总开关说明删除「；已有订阅与记录保留，重新打开即可恢复。」；角标说明上方新增 6px 间距（`.ssd-set-hint-gap`）。
- **弹窗说明外置**：「总览与列表上限」「总览模块」说明从框内移到弹窗 footer 左侧，与「完成」按钮同一行；弹窗内容框只保留设置行。
- **初始化按钮**：「初始化插件？」弹窗「初始化」按钮改为红底 `#c0392b` 白字（`.ssd-dp-btn-danger`）。
- 验证：lint / format:check / typecheck / build / 370 前端单测全绿；9999 实机 1280/390 验证：文案、角标 margin-top 6px、两个弹窗说明在框外且与完成按钮同一行、初始化按钮 computed `rgb(192,57,43)` / `rgb(255,255,255)`、无横向溢出；性别真机跨设备：本地镜像改成 MALE 后启动被服务端默认值覆盖，点选 MALE 后 `meta-gender.json` rev 3→4 写入，第二套独立 Chrome profile 打开设置页读到三项；测试后恢复默认偏好（rev 5/7）并把 searchPerHour 恢复 60。施工清单 `docs/dev/settings-gender-copy-dialog-1219.md`。

### 第八十一轮：恢复默认布局反馈、补档弹窗移植 SceneBackfill 三模块

- **恢复默认布局点击动画**：`ShellState` 增加 `resetLayoutFace: "ok" | null` 与 1.4s 定时器（卸载清理）；`applySettingsPatch` 执行 `resetUiLayout` 回滚默认布局后置 `ok`；`SettingsViewState.uiResetFace` 下发；按钮改为 `.ssd-reset-layout`，点击后进入 `ok` 绿色实心「已恢复」 + `ssd-dp-pop` 弹跳，约 1.4s 后恢复 ghost，期间忽略重复点击。
- **补档文案与弹窗**：设置页入口行「自动化开关与限额」改名「自动化开关与筛选」（英文 `Automation switches & filters`），弹窗副标题更新为「配置自动化、筛选规则与推送。」；`showSettingsPanelDialog` 支持可选额外 class，补档弹窗挂 `.ssd-sb-modal`（宽 820px、内容区最大 88vh 滚动、窄屏单列）。
- **移植 SceneBackfill 三模块**：新增 `src/ui/settings/backfill-panels.ts`（全部 TS 渲染，不加载原版 JS/CSS），删除旧 `backfillBox` 简化控制区；自动化（三开关 + 四项限额 + 守护状态/占用/本小时搜索/最近动作 + 保存与启动停止守护，Whisparr 隐藏搜索项并改文案）、筛选规则（数字/分辨率与格式 chips/标题三栏/四个下拉/高级折叠排序表与偏好词表/取清单强度/磁力补取/规则原文/错误行/保存与恢复默认，完整移植 parseForm/buildText/prefTokens 等）、推送（Whisparr 档案下拉 / Motrix 不支持提示 / qB 分类 + 推送标签开关与 fixed 悬浮多选，输入过滤、回车新建或选择、上下键、Esc 只关浮层、点击外部关闭；保存走 `values` 批量入参）。`src/api/backfill.ts` 补齐 control/worker/rules/settings/qb_tags 包装与类型；`settings.css` 新增 `.ssd-sb-*` 样式映射 `--ssd-*` 令牌。
- 验证：biome format / lint / format:check / typecheck / build 通过，374 前端单测全绿；9999 实机 CDP（1280/390，保存类请求用页面 fetch mock 避免写用户真实配置）验证：恢复默认布局 ok 绿色实心「已恢复」+ `ssd-dp-pop` → 1.4s 恢复；配置行改名；弹窗 820px、三面板真实加载（橙/蓝/绿强调色）；自动化浅色改动→保存 payload 7 项不含 `enabled`；规则 chip 改动→保存 payload 含文本与 `suffixList/adFileList` 数组及高级字段、高级折叠 4 偏好卡 + 5 行排序表；推送改分类 + 新建标签 `backfill_qb_tag_create` + 浮层 Esc 不关闭弹窗 + 保存 `values` 带选中标签与 `pushTagsOn=true`；390 窄屏无横向溢出，控制台无异常。施工清单 `docs/dev/reset-fx-backfill-panels-1220.md`。

### 第八十三轮：补档守护改为自动管理，移除手动启动/停止按钮

- **自动化开关位置不变**：三开关仍留在「补档」配置弹窗的自动化面板内。
- **自动守护**：`engine.py` 新增 `auto_daemon_wanted(ctrl)`（`enabled && (autoSearch || autoPush || autoImport)`）。`do_control` 保存后：总开关关 → stop/清 want/标记 stopping；总开关开且有自动化开关 → 清 stop/置 want，守护未存活且锁空闲则自动 `start_worker`（失败返回 `daemonError`、清 want，不推翻已保存设置；总开关重开时撤掉 stopping 继续用旧守护）；总开关开但三开关全关 → 清 stop/stopping/want，不新拉守护，在跑的按空闲 30 分钟退出；返回前重读 state 刷新 daemon 状态。
- **重启自愈**：`do_worker("auto")` 改为按服务端 control 判断，不再依赖 `daemon.want`；总开关与任一自动化开关开启且守护未存活时自动拉起（兼容旧状态/部署后首次打开）。`src/entry/index.ts` 在任意 Stash 页面加载 3 秒后调用一次 `backfill_worker auto`（与原版 App 桥一致）。
- **弹窗收口**：`backfill-panels.ts` 删除「启动守护 / 停止守护」按钮、`daemonBusy` 与 `runBackfillWorker` 引用，只保留只读状态胶囊与「保存」；保存结果带 `daemonError` 时 toast 提示启动失败。
- 验证：新增 Python 单测 6 项（保存开关自动启动/全关不启动/总开关关闭清理/启动失败回报/`worker auto` 按开关自愈/全关跳过），Python 89 项全绿；typecheck / format:check / 374 前端单测 / build 通过；9999 实机：弹窗无启动/停止按钮、自动化页脚仅「保存」、打开页面自动化全关不启动守护；打开「捕获 → 搜索」保存后守护自动启动且状态胶囊变「守护中」；模拟重启（停守护→重新打开页面）3 秒后自动拉起；关闭开关保存后 want 清除；测试后恢复原配置并停掉测试守护，守护未存活。施工清单 `docs/dev/auto-backfill-daemon-1220.md`。

### 第一百一十二轮：悬停隐藏封面徽章、窄屏关闭钮贴窗口角、记录删除、订阅筛选与全选首组、iPad mini 多选工具栏

- **悬停封面**：`backfill.css` 在 `@media (hover: hover)` 下 `.ssd-bf .sb-tile:hover .sb-shot` 内 `.sb-pill` / `.sb-shot-code` / `.sb-shot-date` / `.sb-shot-pct` 淡出透明（0.12s），移开恢复，露出完整封面；仅真 hover 设备生效，避免触屏粘滞。
- **窄屏详情关闭钮**：`≤560px` 详情弹窗（`.ssd-bf-detail-dialog`）关闭钮改为贴弹窗 / 窗口右上角 `top/right:6px`（原 `14px` 压封面角），样式与 26px / 半透明底 / 细边保持不变。
- **记录删除**：后端 `history.remove_history` 按 `kind/at/host/remoteId/sceneId/code` 精确匹配只删一条 `history.json` 记录，新增 `history_delete` op 与前端 `deleteBackfillHistory` API；记录卡片 / 列表行用图标按钮、记录详情弹窗用「删除记录」文字按钮，均先确认再刷新，不动场景 / 订阅 / 文件。待关联下载弹窗补「删除」按钮（复用 `downloadDelete` 确认后走 `backfill_delete` 并关弹窗）。
- **订阅页工具栏筛选**：工具栏新增「索引器 / 分辨率」下拉（`ToolbarState/Events` 扩展，`domain/backfill.ts` 新增 `subsCandidateFilterOptions` / `filterPushScenes`）：选项来自全部待推送场景最佳候选去重排序；只过滤待推送组，与搜索词独立，不持久化；切到下载 / 记录子 tab 自动隐藏；多选时禁用。
- **多选控件**：订阅页选中条无选中时仍保留置灰「删除」；补档页「全选本组」只取第一个未折叠且非空组（`shell.ts::backfillGroupSelectKeys`），再次点击清空全部选择，无目标组时置灰；计数仍按整页。
- **iPad mini 多选工具栏**：`min-width:561px` 下 `.is-selecting` 工具栏右侧预留 `90px` 并在左侧区域居中搜索框 + 多选条，`561–640px` 空间不足时才隐藏视图切换；768 宽实测删除按钮与视图切换间距 23px、左侧内容居中偏差 0。
- 验证：biome format / format:check / typecheck / build 通过；前端 46 文件 383 单测（新增筛选选项 / 组合过滤 2 项）、Python 103 单测（新增 history 精确删除 1 项）全绿；部署 9999 后 `verify-backfill-ui.mjs` 全 PASS（新增悬停淡出、窄屏关闭钮窗口右上角、订阅筛选选项与组合过滤、iPad mini 不重叠居中、无选中删除置灰、全选首组 / 取消、记录卡片 / 列表 / 弹窗删除记录、待关联弹窗删除确认，更新记录行与待关联弹窗旧断言）。施工清单 `docs/dev/112-backfill-polish.md`。

### 第一百一十一轮：卡片内容限行截断、小档减左右留白与窄屏封面徽章贴边

- **卡片限行截断**：`backfill.css` 标题保持 2 行 clamp 并补 `text-overflow: ellipsis` / `overflow-wrap: anywhere`；演员行 `.sb-tile-body .sb-meta` 显式单行 nowrap + ellipsis；卡片徽章区 `.sb-tile .sb-score` 的 `max-height` 改为按三档徽章高度计算 `calc(var(--bf-tile-badge-h) * 2 + 6px)`（删除窄屏固定 40px 覆盖）并 `align-content: flex-start`，超出两行裁切；最佳结果标题 `.sb-best .sb-cand-title` 单行 ellipsis，最佳徽章行 `.sb-best .sb-row-badges` 改 `nowrap` + `overflow: hidden`。
- **小档减留白**：`data-csize=0` 卡片正文与底部横向内边距由 8px 收紧为 6px，小档最佳结果块 padding 收为 `7px 7px 6px`。
- **窄屏封面徽章贴边**：≤640 紧凑断点下 `.sb-shot .sb-pill` left/top 2px、`.sb-shot-code` left 2px / bottom 1px、`.sb-shot-date` right 2px / bottom 1px；带进度条时 code/date bottom 6px。
- **验证与文档**：`verify-backfill-ui.mjs` 新增长文本注入实测（标题 ≤2 行、演员行 ellipsis 溢出、徽章区两行裁切、最佳标题单行裁切、最佳徽章行 nowrap 裁切）、小档 6px 内边距以及 390 宽封面徽章 2px/1px 贴边断言；同步 `BEHAVIOR.md`、`tools/verify/README.md`。format:check / typecheck / build / 前端 381 单测 / Python 102 单测 / 部署 / verify 全 PASS；未改版本号、未 push。施工清单 `docs/dev/111-card-truncation-narrow-badges.md`（收尾删除）。

### 第一百一十轮：补档卡片三档排版与图标按钮、胶囊下载/已关联着色

- **卡片三档排版**：`backfill.ts::iconTextBtn` 把按钮文案包进 `.sb-btn-t` span 并补 `title/aria-label`；`backfill.css` 在 `.sb-cards` 按 `data-csize=0/1/2` 定义标题 / 封面徽章 / 卡片徽章令牌（中档为现有默认：标题 13px、封面徽章 10.5px、卡片徽章 10.5px / 高 19px；小档 12 / 9.5 / 9.5px、高 17px；大档 15 / 12 / 12px、高 22px），并在 ≤1100 / ≤640 紧凑断点保留三档差距（中档沿用原紧凑基准，小/大档分别 9 / 10.5px 封面与徽章）；小档卡片底部动作按钮收为 26×26 纯图标，隐藏 `.sb-btn-t` 文字但保留 `title/aria-label` 与 SVG 图标。
- **胶囊着色**：`shell.ts::paintBackfillCapsule` 为第 3 组切换 `.has-value`（`bfCap.rec > 0`）；第 3 组有值时图标与数字同用确定色 `var(--ssd-success, #1f9d63)`（当前主题实测 `rgb(25,157,102)`），归零恢复胶囊文字色。第 2 组「下载中」图标与数字同步着色：存在下载中任务用主题色 `var(--ssd-acc)`（蓝），仅暂停用 `#e0a516`（黄），无任务时两者均继承胶囊文字色；红/黄点叠加逻辑不变。
- **验证与文档**：`verify-backfill-ui.mjs` 新增空下载模式，断言第 2 组 active/pause/empty 图标+数字颜色、第 3 组有值确定绿与归零去类、桌面与 390 窄屏三档标题/封面徽章/卡片徽章字号与高度递增、小档按钮 26×26 且文字隐藏 / 图标与无障碍标签保留；同步 `BEHAVIOR.md`、`BACKFILL-BADGE-SEMANTICS.md`、`tools/verify/README.md`。format:check / typecheck / build / 前端 381 单测 / Python 102 单测 / 部署 / verify 全 PASS；未改版本号、未 push。施工清单 `docs/dev/110-card-size-capsule-colors.md`（收尾删除）。

### 第一百零九轮：移动端弹窗单滚动条与满高、失败角标改 alert 图标、stalledDL 无进度黄点、补档三档卡片尺寸

- **窄屏移动端弹窗**：修复原版 SceneBackfill 全局 `.sb-modal`（≤640 的 `overflow-y:auto`、边框/背景等）与集成弹窗同名冲突——`.ssd-bf.sb-modal` 基础重置 `width/border/background/box-shadow/max-height/overflow`；≤560px `.ssd-modal.ssd-bf-dialog` 的 `max-height` 改为 `calc(100dvh - 16px)`，上下不再多留 32px；详情 / 下载弹窗仅外层 `.ssd-modal-body` 单一滚动容器并隐藏原生滚动条（触摸仍滚），关闭钮仍完整盖封面。
- **失败角标**：下载子 tab 的 `.is-warn` 不再用 CSS 纯色三角，改为 `BF_ICONS.alert` 红色「三角形 + 感叹号」SVG（15×15 盒，`#e8705f`，原数字保留在 aria-label）。
- **无进度黄点回归原版语义**：胶囊第 2 组只在实时进度中存在 qB `state === "stalledDL"`（原版 SB 统计栏心跳 = 长时间无进度）时显示黄点；暂停任务与 0% 下载不再误触发。仅暂停仍只把数字染黄。
- **补档卡片三档尺寸**：沿用发现页 `data-csize=0/1/2`——≤640px 按 160 / 250 / 300px minmax 自动列数，≤480px 直接映射 3 / 2 / 1 列（桌面 160 / 250 / 300、641–900 小/中档 3 列保持）。
- **验证**：verify mock 增加 `stalled` 模式；覆盖暂停无黄点、stalledDL 黄点、alert 失败图标、窄屏 375×667 上下 8px / 单一滚动容器 / 内层 hidden / 滚动条隐藏 / 关闭钮盖封面、窄屏 3/2/1 列与桌面三档卡片宽度；并在关闭 `--hide-scrollbars` 的诊断浏览器实测真实滚动槽下仍只有一个滚动容器。typecheck / format:check / build / 前端 381 单测 / 部署 / verify 全 PASS；未改版本号、未 push。

### 第一百零八轮：补档角标新口径、胶囊实时下载态、磁铁居中与详情弹窗内滚动

- **磁铁图标居中**：`ICONS.backfill` 的 `viewBox` 由 `-32 -48 512 608` 改为 `64 32 512 608`，按 FA6 magnet 实际字形包围盒（x 96..544 / y 96..576）双向居中，修正主 tab 图标偏下（并兼顾偏右）；`MAGNET_PATH` 不再导出。
- **详情 / 下载弹窗滚动条**：桌面端（≥641px）外层 `.ssd-modal-body` 改 flex 列 + `overflow:hidden`，头部 / 封面 `.sb-modal-head` 固定，仅内容区 `.sb-modal-body` 内部滚动（`scrollbar-width:thin`、6px webkit thumb、`scrollbar-gutter:auto`），去除贯穿整高的原生粗灰滚动条；≤640px 保持原整页滚动。
- **一次取齐补档三份数据**：后端 `do_capsule` 合并 `_wrap_progress`，`backfill_capsule` 一次返回 `{status, history, progress}`（同时触发自动关联）；补档页首刷直接复用 `capsule.progress`，删除无调用者的 `fetchBackfillProgress` 与 `capsuleCounts`（含旧单测）。
- **补档子 tab 数字角标**：订阅 = 该页全部订阅结果数；下载 = 该页除「待关联」外全部结果数，存在失败/任务丢失时用红色三角覆盖数字（`.is-warn`），存在待关联时「下载」标签右上角加蓝点（`.has-dot`）；记录 = 只统计已关联增量，打开记录子 tab 即推进基线并清零（胶囊第 3 组同步）。
- **补档胶囊角标**：第 1 组动态图标与数字同色（待推送绿勾 `#1f9d63` / 待判断黄三角 `#e0a516` / 待搜索中性放大镜），删除图标右上角绿点；第 2 组恢复名称「下载中」，只统计实时 progress 中 `downloading + paused`（有下载中任务数字主题色，仅暂停任务数字黄），图标右上角失败/任务丢失红点且胶囊边框同步变红（最高优先）、否则无进度任务黄点且边框不变；删除胶囊右侧旧 `cap-dot`；第 3 组保持已关联增量并在看记录后归零；主 tab 角标 `active` 同步改为实时 downloading + paused。
- **文档与验证**：重写 `docs/BACKFILL-BADGE-SEMANTICS.md`，同步 `BEHAVIOR.md`、`tools/verify/README.md`；`verify-backfill-ui.mjs` mock 的 `backfill_capsule` 补齐 `progress`，新增磁铁字形包围盒居中、桌面弹窗内滚动（外层不滚 / 头部固定 / 内层细滚动条）、子 tab 角标（数字 / 红三角 / 蓝点 / 记录清零）、胶囊动态色 / 暂停黄数字 / 失败红点与边框 / 黄点无告警等断言。typecheck / format:check / build / 前端 381 单测 / Python 102 单测 / 部署 / verify 全 PASS；未改版本号、未 push。施工清单 `docs/dev/108-backfill-badge-semantics-2.md`（收尾删除）。

### 第一百零七轮：补档角标语义表、封面/标题热区、窄屏记录图标操作与 tab 图标统一

- **主 tab 栏图标统一**：移除 `ICONS.satellite` 的内联 `width/height:1em`，统一由 `.ssd-dp-tab svg` 控制 16/15/14px 盒；磁铁 `viewBox="-32 -48 512 608"`、卫星 `viewBox="-32 -32 576 576"` 增加光学留白，避免实心图标比 24 网格描边图标显大。
- **窄屏连接文案**：下载页 `qBittorrent 已连接` 在 ≤640px 只显示「已连接」（`.sb-conn-full` / `.sb-conn-short` 切换），保留圆形状态点；连接失败仍显示完整错误。
- **封面徽章统一**：记录网格封面 `.sb-shot .sb-pill.is-h-gr` 由草绿 `#a9ba5a` 改为 `var(--bf-gr)`，与列表状态徽章同色。
- **点击热区收窄**：`tile()` / `rowOf()` 不再整卡/整行绑定打开弹窗，只有封面 `.sb-shot` / `.sb-row-shot` 与标题 `.sb-tile-title` / `.sb-row-title` 是可点击触发器（`.is-open-trigger`，支持键盘 Enter/Space，多选态禁用），标题悬停变 `--bf-or`；点正文/徽章/操作区不打开。
- **记录列表操作图标化**：`historyActions` 的「打开场景 / 重新订阅」改为纯图标按钮（外链 `a.sb-icb` / refresh `button.sb-icb`，保留 `title/aria-label`）；`.sb-row--hist` 动作列固定桌面/中屏 30px、≤640px 27px，有/无动作行仍对齐，窄屏内容区不再空出 1/3。`linkBtn` 由 `iconLinkBtn` 取代。
- **导入齿轮对齐**：`.sb-listbar-btns` 垂直居中，齿轮 `.sb-icb` 与 28px 的「+ 导入」同高（28×28）。
- **角标语义**：新增 `docs/BACKFILL-BADGE-SEMANTICS.md`（主 tab 角标优先级/颜色、胶囊三组、子 tab 计数、待推送归属与点色）；胶囊第二组正名「已推送」（`counts.downloading` 实际统计 `status === "pushed"` 的场景数，不是实时下载任务；假数据的 2 即 START-608、OFJE-505，下载页按实时分桶落在失败组）；胶囊第一组「待推送」且 `push > 0` 时图标右上角加绿色小点 `#1f9d63`（`.has-push`），红点仍只表示入库失败告警。
- **验证**：`verify-backfill-ui.mjs` 更新胶囊 tip/绿点、全部 tab SVG 16×16 且无内联尺寸、齿轮与导入同高、正文点击不弹窗 + 标题 hover 变色 + 标题/封面可开弹窗、记录网格与列表绿色一致、列表标题可开正文不弹、窄屏记录列表动作列 ≤28px 且主内容占满、窄屏连接文案「已连接」+ 状态点。typecheck / biome / 单测 / Python / build / 部署 / verify 结果见提交；未改版本号、未 push。施工清单 `docs/dev/107-backfill-badge-interaction-polish.md`（收尾删除）。

### 第一百零六轮：补档磁铁/上传/关联失败图标、记录列表对齐与组头折叠箭头

- **主 tab 磁铁图标**：`ICONS.backfill` 改为原版 SF 导航同款 FontAwesome 实心磁铁（FA6 solid/magnet，448×512 path、`fill="currentColor"`），与描边图标区分开。
- **关联失败徽章**：`dlStatePill` 将 `importError / importFails` 判断提前到分组状态之前（待关联组也适用），图标由红色三角 `alert` 换为红色关联 `link`，文案仍「关联失败」。
- **记录列表对齐**：`historyRow` 行加 `sb-row--hist`；>1100px 桌面动作列固定 104px（与 ≤1100 档一致），641–759 与 ≤640 也固定动作列宽度，避免缺少动作按钮的行（如已关联记录 `sceneId` 为空）`max-content` 变 0 把状态/徽章列整体右推；订阅/下载列表不受影响。
- **推送图标语义**：待推送卡片主按钮、列表行按钮、场景详情弹窗（Whisparr 交给按钮、最佳选择「推送这条」）与多选工具条「推送」均由向下 `download` 改为向上 `upload`；下载中、下载速度、待加片与导入仍用 `download`。
- **分组折叠箭头**：`groupHead` 与详情弹窗 `modalGroup` 的 `.sb-gh-caret` 补上 `sb-ico` 类，恢复 14px 宽高与内部 SVG 100% 约束，原先因缺少 `.sb-ico` 尺寸规则不显示；折叠旋转逻辑不变。
- **胶囊红点含义（确认，不改）**：`capsule.warn = any(scene.importError or scene.importFails)`，即自动入库/手动关联失败提醒；待关联数量（`awaitLink`）不计入下载子 tab 的 `dlTotal`，下载子 tab 统计/红点方案留待讨论后实施。
- **验证**：`verify-backfill-ui.mjs` 新增 mock（待关联失败行 s5、无 sceneId 的历史记录），断言主 tab FA 磁铁 path、所有分组头/弹窗折叠组箭头宽高 >0、关联失败为红色 link pill + 卡片重试关联、待推送卡/弹窗按钮为 upload path、记录列表有/无动作行 `.sb-row-others` 与 `.sb-row-state` 左边界一致（823 / 691）。typecheck / format / 382 前端单测 / 102 Python 单测 / build / 部署 / 全量 verify 全通过；未改版本号、未 push。施工清单 `docs/dev/106-backfill-icons-align.md`（收尾删除）。

### 第一百零五轮：补档待判断动作/徽章、待关联手动关联与间距图标细节

- **详情弹窗首组间距**：`.ssd-bf .sb-modal-body > .sb-group:first-child` 与 `.sb-pick + .sb-group` 补 12px 顶部内边距，修复待判断（`low_confidence`）无最佳选择时首个「缺清单（磁力）」分组贴住弹窗头部间隔条的问题。
- **待搜索徽章去重**：`pendingBadges` 中「待自动搜索 / 待手动搜索」仅在 `attempts === 0` 时显示；已搜过（`attempts > 0`）只显示「第 N 次」，不再同时出现待搜索徽章。
- **待判断动作对齐原版**：原版 SF 待判断卡片（`pendingCard`）没有「确认」按钮（只有立即搜索 / 搁置）；集成版 `subCard` / `subRow` 将「确认」改为「搜索」（复用 `startBackfillSearch` 与搜索中状态），删除仅等同 push 的 `confirmBackfill` API 封装（`backfill_confirm` 不再被前端调用）。
- **待判断徽章口径**：待判断卡片与列表行改走 `pendingBadges`（首位「搜到 N 个候选」，`通过筛选` 为 0 时隐藏）；`verdictBadges` 同样仅在 `pass > 0` 时给出通过筛选徽章；待判断 / 待搜索不再取 `bestCandidate`，卡片不渲染绿色「最佳候选」块，封面回归状态 pill。
- **图标对齐**：`BF_ICONS` 新增 16 网格 `link` 图标；`SMETA.downloaded`、下载页 `awaiting` 分组头、`dlStatePill` awaiting、订阅页工具栏「自动入库」统一改用 `link`；一级 tab「补档」`ICONS.backfill` 改为原版 SF 磁力（magnet，24 网格）。
- **待关联手动关联**：`api/backfill.ts` 新增 `importBackfillScene(sceneId)`（`backfill_import` + `sceneId`，对应后端 `do_import` → `_import_one`）；待关联卡片（主按钮「关联」）、列表行（图标按钮）、下载详情弹窗（脚部主按钮）均补手动关联入口，存在 `importError` 时显示「重试关联」+ refresh 图标，已关联行不显示。
- **验证**：`verify-backfill-ui.mjs` 新增 s5（captured / attempts=2）与断言：待判断弹窗首选分组顶部 12px 间距、待搜索 attempts>0 只显示第 2 次且无待手动/自动徽章、待判断卡无确认且为搜索、待判断徽章首枚候选数且无 0 通过筛选 / 无最佳块、tab 补档与自动入库/待关联组/状态 link 图标、待关联卡与弹窗「关联」按钮点击发送 `backfill_import {sceneId:"s3"}`。typecheck / format / 382 前端单测 / 102 Python 单测 / build / 部署 / 全量 verify 全通过；未改版本号、未 push。施工清单 `docs/dev/105-backfill-judge-links.md`（收尾删除）。

### 第一百零四轮：补档删除二次确认、错误汉化、待判断/待推送清理与搜索进度条

- **详情删除二次确认态**：`openSceneDetail` 维护 `deleteArmed` / 自动复位定时器（4s）与 `showBfModal.onClose` 清理；详情弹窗「删除」首次点击只切到红色确认态（文案「确认删除」、`is-warn is-armed` 实底提示、title 再点一次确认），再次点击才走 `backfill_delete` 并关闭弹窗；不再弹 `confirmDialog`。`fillSceneDetail` 收到 `deleteUi`，渲染期间重绘保留确认态。
- **错误原因汉化**：新增 `bfErrorText` / `bfErrorExact`（支持连接上下文与「搜索失败：…」中文前缀内层原因），映射 `Indexer URL is empty`→「索引器地址未填写」、`qBittorrent/Motrix URL is empty`→连接文案「地址未填写」/ 独立「…地址未填写」、Whisparr 未配置、qB API key / 登录 / add / export HTTP 错误、Motrix RPC / Web 认证、Whisparr 非 JSON、种子下载失败、连接被拒绝 / 超时 / 无法解析主机名 / 无路由 / 网络不可达；未知错误与英文界面保留原文。用于 `scene.error`、卡片/列表 release、下载失败行、连接状态、页面加载错误与 `toastError`。
- **待推送 / 待判断去掉重试**：`subCard` 与 `subRow` 不再无条件追加 refresh「重试」，仅待搜索组保留首次「搜索」或已搜过「重试」；待推送 / 待判断只留主操作（推送 / 确认）与删除。
- **待判断不显示最佳选择**：`fillSceneDetail` 仅当 `scene.status === "matched"` 且不在搜索/取清单进度中才取 `bestCandidate` 并高亮 best；`low_confidence` 待判断弹窗不渲染最佳选择块、不标 best 行。
- **搜索 / 取清单进度条**：`api/backfill.ts` 新增 `fetchBackfillPrefetchStatus`（`backfill_prefetch_status`）与 `BackfillPrefetchJob` 类型；`backfill.ts` 新增 `searchPending`、`prefetchJobs`、`searchProgressOf`、`schedulePrefetchPoll` / `pollPrefetchOnce`（2s 轮询，完成触发 `refreshData`）、`syncPrefetchOnOpen`（进入页面接管仍在 running 的后台 job）与 `sceneSearchBox`。进度块复用 SF `.sb-pick--pf`：搜索请求中显示「搜索中…」不定进度条（`.is-searching` 滑块动画），返回 running prefetch job 后显示「取清单中… + done/total 份」按百分比进度条；CSS 补 `.sb-pick--pf` / `.sb-pick-n` / `.sb-pick-note` / `.sb-pf-bar` 及 reduced-motion 降级。
- **重新搜索立即隐藏最佳**：`startBackfillSearch` 统一承接卡片 / 列表 / 弹窗搜索动作，点击即置 `searchPending`（按钮「搜索中…」禁用）；详情弹窗立即以进度块替换最佳选择并取消候选 best 高亮（即使 matched），取清单完成后恢复最佳选择。
- 验证：`verify-backfill-ui.mjs` mock 增加 `backfill_search` / `backfill_prefetch_status` 可控进度、s3 错误文案；新增断言：待推送/待判断卡无重试、错误中文化（卡片 s3 与下载连接）、详情删除首次只 armed 不删 / 二次走 `backfill_delete`、待判断弹窗无最佳、待搜索弹窗搜索中→取清单→完成消失、重新搜索立即隐藏最佳并显示搜索中/取清单进度且完成后恢复。typecheck / format / 382 前端单测 / 102 Python 单测 / build / 部署 / 全量 verify 全通过；未改版本号、未 push。施工清单 `docs/dev/104-backfill-detail-polish.md`（收尾删除）。

### 第一百零三轮：补档弹窗封面完整显示、删除动作、主题成功绿、移除免比率与搜索词/首次搜索细节

- **弹窗封面**：`.sb-modal-shot` 默认 `aspect-ratio: 4/3`（容器高上限 = 宽 × 3/4），`img` 改 `object-fit: contain` 完整显示不裁切；`modalShot()` 在图片 load 后按自然比例设置：宽图（w/h > 4/3）改为自然宽高比缩短高度，方图 / 竖图保持 4:3 居中留 `--bf-sink` 边；无图占位沿用 4:3。
- **详情动作「搁置」→「删除」**：集成版无搁置功能——详情弹窗按钮改为 `trash` 图标「删除」，点击走确认弹窗并调用 `deleteBackfill([scene.id])`（`backfill_delete`，进记录·已删除，关闭弹窗、toast 已删除）；不再调用 `ignoreBackfill`。订阅批量多选「删除」同步由 `backfill_ignore`（已搁置）改为 `backfill_delete`（已删除），移除「Parked」文案；仅保留旧 ignored 数据的「恢复」分支。
- **确定色采样主题成功绿**：`src/core/theme.ts` 的采样探针补 `.text-success` 前景与 `.btn-success` 背景，新增 `fitSuccess()`（实底 alpha > .5 优先，其次前景，最后回退原版橄榄绿；`fit(..., [ui, bg], 3, dark)`），导出 `--ssd-success`（derive 与 Flexoki 两条分支都产出）；`backfill.css` 的 `--bf-gr` 改为 `var(--ssd-success, light-dark(#66800b, #a9ba5a))`，实际 Stash 主题下解析为 `#199d66`（不再写死草绿 `#a9ba5a`）。
- **移除免比率**：删除 `allFree()`、`releaseBadges()` 的 freeleech 分支与 `hideFree` 参数（含 `modalCandRow` / `modalGroup`），`coverPillOf()` 只保留 tag 分支；结果卡封面不再有免比率 pill，候选与最佳选择块不再显示「免比率」徽章。
- **搜索词徽章与首次搜索**：封面左下角 `sb-shot-code` 在所有订阅卡片表示搜索词（番号查询显示番号，标题查询显示「标题」）；删除待搜索卡片正文的「搜索词：…」重复行；待搜索组从未搜索过（`attempts === 0` 且 captured）的卡片底部显示 `search` 图标「搜索」主按钮、列表行动作显示 `search` 图标按钮，不再显示 refresh「重试」图标；搜过的保持重试。
- **下载弹窗徽章对齐**：`.sb-dl-state` 由 `align-items: baseline` 改 `center`；「下载器里没有这个任务 / Whisparr 里没有这个场景」补 `x` 图标，与同行「任务丢失」等等高且顶部对齐（24px；顶部差 0）。
- **验证**：`verify-backfill-ui.mjs` 新增主题成功绿断言（`#199d66` / 非草绿）、卡片无免比率 + 封面搜索词「ABC-001」/「标题」+ 无正文搜索词行、从未搜索卡显示「搜索」而非重试、详情封面 `object-fit: contain` + 160/90 比例 + 动作含「删除」不含「搁置」、下载丢失任务两徽章对齐、订阅批量删走 `backfill_delete`；mock 的 s1 候选补 `freeleech: true`、s4 改标题查询并加 shot。typecheck / 382 前端单测 / 102 Python 单测 / build / 部署 / 全量 verify 通过。未改版本号、未 push。

### 第一百零二轮：补档徽章、弹窗排版与颜色令牌对齐原版 SF

- **图标补齐**：`src/ui/backfill-icons.ts` 新增 SF 的 `seed` / `folder` / `hourglass` 三枚 16×16 描边图标（做种、来源站、ETA）。
- **颜色令牌对齐 SF**：`src/css/backfill.css` 令牌块改为 `color-scheme: var(--ssd-scheme)` + `light-dark()` 字面值（线 / 软线 / 提亮面 / 下沉面 / hover / 文字 / 强调 / 语义色 gr re ye cy bl pu ma 全部取 SF 明亮档第 1、2 色）；修正 `--bf-cy` 之前误映射到蓝色，补 `.is-h-pu` 与封面 pill 固定亮色 `.is-h-cy/.is-h-pu`；补 `.sb-badge--res`（600 粗体）、无框黄锁 `.sb-lock`（13px）、按钮 `.hv-warn/.hv-acc/.hv-risk/.is-risk/.sb-btn-link`，`.sb-btn-sm` 恢复 SF 的 24px 高 / 3px 10px，`.sb-btn-link` 悬停翻实底强调色。
- **卡片徽章对齐 SF**：`src/ui/views/backfill.ts` 新增 `badgeIco` / `countBadge` / `lockMark` / `rejectBadge` / `resBadgeNode` / `resBadge` / `topupBadge` / `pendingBadges` / `dateBadge` / `fullTime` / `dayShort` / `dlBadgeList`（带 `pct/both/resolution/row` 选项），`BtnVariant` 扩为 `""|primary|danger|risk|warn|acc`。`verdictBadges` 改为 SF 带图标计数（pass 绿 check / pending 青 magnet / unknown 黄 alert / fail 灰 x，附 topup/reject/hold）；`releaseBadges` 分辨率默认中性粗体、命中 `state.ruleRes`（从规则文本 `resolution in [...]` 解析，支持 VR 标题）才绿 + check，做种用 seed 图标、来源站用 folder 图标；`coverPillOf(scene)` 去掉状态 fallback，结果卡封面只显示免比率 / 标签，待搜索卡才显示采集状态 pill；卡片状态列 / 列表行 / 详情弹窗统一走新徽章；详情候选数与通过数改 `countBadge`（有候选即显示，含 0）；下载 / 记录日期改 `dateBadge`（`MM-DD` / 跨年 `YYYY/MM-DD`，title 完整时间）；下载弹窗按钮暂停 `is-risk`（黄描边）、继续 `primary`、移除 `hv-warn`，`dlStatePill` paused 改黄 tone。
- **弹窗排版对齐 SF**：详情弹窗 head flex / gap 14 / padding 14，封面 `flex: 0 0 264px` 圆角 9 / sink 底 / 无边框无渐变，info gap 2 / padding-right 20；番号行恢复 11px 三级灰常规，标题 15px/600/3 行；`.sb-tags` 上距 4、`.sb-tag` 10.5px 无底 + 细边 + max-width 168，perf 标签橙 45% 边 + 10% 底，`.sb-tag-more` 橙边底；details 11.5px/1.55；actions gap 8 / 上距 10。`.sb-cand-title` 等宽 11.5 单行省略；`.sb-pick` margin 12 14 4 / padding 10 12 / 圆角 11 / 绿 45% 边 + 9% 底；name 等宽 11.5 折行；`.sb-cand` 改行式列表（无圆角无卡片底、软线分隔、padding 10 12；is-best 绿 7% 底 + inset 2px 绿竖条；is-off 0.55 透明度 hover 0.85）；理由 chips 改细边 + sink 底 + 0 7 padding / 行高 17。下载弹窗 dl-body padding 14 / gap 4，pct 26px/700，进度条 4px（大号 7px）实色青无边框，dl-name 等宽 11 / sink 底细边，dl-foot padding 12 14 无额外底色；记录弹窗复用同一套头部并显示 dateBadge。响应式断点从 680 收为 640（head 列向、封面 100%、info 取消右内边距、actions 上距 8、候选换行）。
- **弹窗外壳**：overlay `:has(> .ssd-bf-dialog)` padding 24 / 底 `rgba(0,0,0,.66)` / 2px 背景模糊（≤560 仍 8px）；`.ssd-modal.ssd-bf-dialog` 14px 圆角 + 1px `--bf-line` 边 + `0 24px 60px rgba(0,0,0,.55)` 阴影 + `max-height: calc(100dvh - 64px)`；详情宽 `min(900px,100%)`、下载 / 记录宽 `min(720px,100%)`。关闭钮统一为 SF `modal-x`：26×26、`--bf-tx2` 14px 图标、`--bf-sink` 半透明底（暗色 `rgba(0,0,0,.26)`）+ 1px `--bf-line` 边 + 圆角 7，hover `--bf-hi` + `--bf-hover`，≤640 时 top/right 14；修正 `.ssd-bf .sb-modal` 不匹配自身（内层 box 同时有 `.ssd-bf.sb-modal`），改为 `.ssd-bf.sb-modal, .ssd-bf .sb-modal`，保证内层 flex 列 / 12px / padding 0 生效。
- **后端与类型**：`backend/backfill/ops.py::do_list` 补与 `engine.capture_scenes` 同口径派生字段（`hold` / `reject` / `parkedAt` / `nextSearchAt` / `topup`），使锁定、待搜索、待否决、无清单徽章有数据；`src/domain/backfill.ts` 补对应可选字段与 `rules?: {text?: string}|null`。
- 验证：typecheck / format:check / 382 前端单测 / 102 Python 单测 / build 通过；9999 部署后 `verify-backfill-ui.mjs` 全 PASS（新增卡片徽章图标计数、封面无状态 pill、详情弹窗 flex/12px/close 26px sink/pick 圆角 11/候选行式断言）；1280×900 与 390×844 真实假数据截图核对订阅 / 详情 / 下载 / 记录及三个弹窗，假数据保留。未改版本号、未 push。施工清单 `docs/dev/102-backfill-sf-badges-modal-tokens.md`（收尾删除）。

### 第一百零一轮：补档图标对齐原版 SF、详情关闭钮半透明底、假数据保留

- **补档图标体系对齐 SF**：新增 `src/ui/backfill-icons.ts`（移植原版 SceneBackfill `viewBox="0 0 16 16"`、`stroke-width="1.6"`、round cap/join 的描边图标 + 补档需要的 upload/film）；`backfill.ts` 全部补档图标从共享 24 网格 `ICONS` 切换为 `BF_ICONS`。语义同步原版：`SMETA` captured=clock / searching=search / matched=check / low_confidence=alert / no_result=search / pushed=cy download / downloaded=bl download / importing=refresh / imported=check / missing=x / ignored=ban / linked=check / deleted=trash；订阅三组头 push=check / judge=alert / seek=search（放大镜）；`DL_GROUPS` 下载中 cy download / 暂停 or pause / 待关联 bl download / 失败 alert；`dlStatePill` 排队 clock / 取元数据 magnet / 校验 refresh / 无进度 heartbeat；详情弹窗分组通过 check / 缺清单（磁力）magnet / 待确认 alert / 已淘汰 x，顶部候选数 search / 通过数 check / 缺清单数 magnet；卡片与多选动作推送 download、搜索 search、删除/移除 trash；`backfill.css` 补 `.is-h-cy` 语义色。
- **详情关闭钮半透明底**：`.ssd-bf-detail-dialog > .ssd-modal-close` 由纯透明改为 `rgba(0,0,0,.48)` 深色半透明底 + `1px` `rgba(255,255,255,.24)` 细边 + 轻投影，hover 加深到 `rgba(0,0,0,.7)` / 38% 边；保持 26×26、不占头部布局与 ≤680px 盖封面。
- **下载日期时间戳修正**：`dlBadgeList` 增加 `epochMs`，兼容后端 `pushedAt/readyAt` 秒级时间戳，避免显示 1970 日期。
- **假数据填充并保留**：本地 `plugin-data/stashDiscover/backfill/state.json` 保留原真实记录 334，新增 12 条基于真实空场景 ID 的演示记录（待推送 2 / 待判断 2 / 待搜索 4 / 待关联 2 / 关联失败 1 / 任务丢失 1），含候选分组、content 缓存；新增 `history.json` 5 条记录（3 已关联 / 2 已删除，跨今天 / 昨天 / 月份分组）。通过 `holdAt`、远期 `searchedAt` / `nextImportAt`、`content` 缓存保护，守护进程轮询后仍完整保留（13 条 scenes + 5 条 history）；不写入仓库。
- 验证：typecheck / format:check / 382 单测 / Python 102 单测 / build 通过；9999 部署后 `verify-backfill-ui.mjs` 全 PASS（新增 SF 图标网格/线宽/三组头形状断言，更新详情关闭钮半透明底 + 1px 边断言）；1280 实机真实数据截图核对订阅 / 详情 / 下载 / 记录四页，分组头与卡片/弹窗图标均为 16 网格 1.6 描边、待搜索为放大镜、关闭钮可见半透明框，假数据保留。施工清单 `docs/dev/backfill-icons-fake-data-1220.md`。未改版本号、未 push。

### 第一百轮：极窄屏弹窗统一近边自适应、详情关闭钮盖封面

- **极窄屏弹窗高度自适应**：`src/css/dialog.css` ≤560px 不再把 `.ssd-modal` 拉成 `height:100%; border-radius:0`，改为遮罩 `padding:8px`、弹窗 `height:auto; max-height:calc(100dvh - 16px); border-radius:14px`；内容不足时随内容收缩并在遮罩内垂直居中，超长时内部滚动。`.ssd-modal-sm` 保持原 16px 侧边观感（宽度 `calc(100% - 16px)`、`max-height:calc(100dvh - 32px)`），设置页「总览与列表上限 / 总览模块」等普通弹窗同步受益。
- **补档弹窗宽度统一**：`src/css/backfill.css` ≤560px 用 `.ssd-bf-dialog` 与导入 / 详情 / 下载（含历史记录复用）高优先级规则统一 `width:100%; max-width:none`，不再出现“左右留白、上下铺满”；导入弹窗列表区在约束高度内滚动。
- **详情关闭钮重做**：去掉头部右侧 44 / 40px 预留 padding（桌面 18px、≤680px 14px）；关闭钮缩为 26×26、透明底白色叉 + 轻投影（hover 深色半透明底），桌面位于弹窗右上角，≤680px 单列布局下直接盖在封面右上角；详情 / 下载 body 设 `scrollbar-gutter:auto`，消除右侧滚动条空槽，使关闭钮贴齐封面且底部不再露出弹窗底色。
- 验证：typecheck / lint / format:check / 单测 / build 全绿；9999 部署后 `verify-backfill-ui.mjs` 新增窄屏断言（导入 / 详情 / 下载 / 记录的 8px 近边留白、居中、14px 圆角、无底部多余底色，详情关闭钮 26px 透明底且盖在封面、头部右 padding 14px）；390×844 实测设置页两个弹窗分别高 518 / 627px 且上下居中、左右 10px；1280 / 390 截图正常、无控制台异常。施工清单 `docs/dev/modal-narrow-layout-1220.md`。未改版本号、未 push。

### 第九十九轮：导入弹窗页头收紧、宽屏内容区增大

- **页头高度收紧**：`.ssd-bf-import-head` 上下 padding 17/15 → 12/11，徽章块 40 → 34px（图标 19 → 17px），标题行高 1.35 → 1.3、下边距 3 → 1px，状态行高 1.5 → 1.35；桌面页头高约 75 → 62px。移动端 padding 15/12 → 11/10、徽章 34 → 32px。
- **宽屏内容区增大**：弹窗 `width: min(920px, 94vw)` 并显式 `max-width: 920px`（原先被 `.ssd-modal` 的 `max-width: 820px` 卡住，1280 下仍 820；现为 920，卡片 4 → 5 列）；列表区 `max-height` 由 `min(48vh, 460px)` 提到 `min(60vh, 600px)`（900 高视口下 540px），≤560 手机全屏仍 `max-height: none`。
- 验证：typecheck / lint / format:check / 382 前端单测 / build 全绿；9999 部署后 `verify-backfill-ui.mjs` 39 PASS（新增 `dialogW === 920`、页头高 ≤64px、`wrapMaxH >= 520` 断言）；1280 / 390 截图正常、无控制台异常。施工清单 `docs/dev/import-dialog-header-size-1220.md`。未改版本号、未 push。

### 第九十八轮：导入弹窗去扫描条、刷新移至全选右侧、数量替换副标题

- **删除扫描条**：移除 `.ssd-bf-import-scanbar` 及全部 scanbar CSS / 移动端规则；列表区补 `14px` 顶部内边距（窄屏 `12px`），卡片不贴头部边框。
- **数量替换副标题**：头部标题下不再渲染说明文案，动态状态 `.ssd-bf-import-status` 移到原副标题位置（「正在读取… / 共 N 条，可选 M 条 / 读取失败…」）。
- **刷新移位**：刷新按钮移到 `.ssd-bf-import-bar` 左侧、紧跟「全选」右侧（DOM 顺序 `全选 → 刷新 → 导入选中`）；全选去掉 `margin-right: auto`，由提交按钮 `margin-left: auto` 靠右；三者统一 32px 高保持水平对齐。
- **番号徽章更贴边**：`left / bottom` 由 5px 收到 3px，`max-width` 同步改为 `calc(100% - 6px)`。
- 验证：typecheck / lint / format:check / 382 前端单测 / build 全绿；9999 部署后 `verify-backfill-ui.mjs` 39 PASS（新增副标题移除、状态在头部、无扫描条、刷新紧跟全选且底栏三控件同高对齐、番号徽章 ≤3px；刷新缓存用例改为点击底栏刷新）；1280 / 390 截图正常、无控制台异常。施工清单 `docs/dev/import-dialog-compact-1220.md`。未改版本号、未 push。

### 第九十七轮：导入弹窗右缘截断、已订阅排序、封面元素与底栏对齐

- **右侧滚动条槽位截断**：全局 `.ssd-modal-body` 有 `scrollbar-gutter: stable`，导入弹窗虽然 `overflow: hidden` 仍预留滚动条槽；给 `.ssd-bf-import-dialog > .ssd-modal-body` 明确 `scrollbar-gutter: auto`，底栏 / 头部右缘与弹窗齐平（`barRightGap === 0`）。
- **已订阅卡片排末尾**：`paintRows()` 渲染前按 `subscribed` 稳定排序，未订阅保持扫描原顺序，已订阅统一沉底。
- **封面上自绘元素缩小贴边**：勾选框 22px→18px（input 14→11）、番号徽章与已订阅徽章字号 10→9px / 内边距收紧，三者 inset 统一由 7px 收到 5px。
- **底栏水平对齐**：`.ssd-bf-imp-all` 清掉全局 label 的 `margin-bottom: 7px`（改为 `margin: 0 auto 0 0`）并固定 32px 高、`box-sizing: border-box`，与 32px 高的「导入选中」按钮顶 / 底完全对齐。
- 验证：typecheck / lint / format:check / 382 前端单测 / build 全绿；9999 部署后 `verify-backfill-ui.mjs` 39 PASS（mock 把已订阅行放首位验证排序、新增 scrollbar-gutter 与右缘齐平、封面元素尺寸 / inset、底栏同高对齐断言；hover 等待 220→320ms 消除动画时序抖动）；1280 / 390 截图正常、无控制台异常。施工清单 `docs/dev/import-dialog-align-1220.md`。未改版本号、未 push。

### 第九十六轮：导入弹窗减框、番号徽章与扫描缓存

- **文案**：说明去掉「；已订阅的会置灰。」（英文同步），只保留「只列出当前库里没有文件的场景。」。
- **番号降权**：番号不再用强调色、不再占信息区；改为封面左下角中性半透明小徽章（无番号不显示）。无封面占位由大字番号改为中性影片图标。
- **去掉扫描区外框**：删除包住卡片网格的 `.ssd-bf-import-panel`；`扫描结果 / 共 N 条，可选 M 条 / 刷新` 独立成一行带边框的 `.ssd-bf-import-scanbar`，卡片网格直接铺在弹窗内容区，仅 `.ssd-bf-import-listwrap` 滚动。
- **扫描缓存**：新增模块级 `importScanCache`（单次网页生命周期）：首次打开扫描一次，重开导入弹窗直接复用不重复请求；「刷新」传 `force=true` 强扫并更新缓存；导入成功（`runAction` 返回 true）后把缓存中对应行标 `subscribed: true`，重开显示已置灰不可选。
- 验证：typecheck / lint / format:check / 382 前端单测 / build 全绿；9999 部署后 `verify-backfill-ui.mjs` 37 PASS（新增说明文案、无外框、独立扫描条 1px 边框、番号徽章在封面且不在信息区、占位图标、重开缓存不增扫描次数且导入行置灰、刷新强制重扫等断言）；1280 / 390 截图正常、无控制台异常。施工清单 `docs/dev/import-dialog-refine-1220.md`。未改版本号、未 push。

### 第九十五轮：导入弹窗分区美化

- **三分区结构**：`openImportDialog` 重排为「头部 / 内容面板 / 底部操作区」——头部为强调色图标块 + 标题 + 说明（带底部分隔线）；内容面板为带 1px 边框、12px 圆角、内边距的独立框，顶部条显示「扫描结果」+ 数量状态 + 刷新按钮，卡片网格只在该面板内部滚动；底部操作条独立底框与上分隔线，左侧「全选」做成胶囊，右侧「导入选中 (N)」带下载图标。
- **视觉与状态**：面板底色 `--bf-sink` + 细边框，卡片悬停 / 选中态沿用原样式；空态与读取失败在列表区内显示虚线提示块（失败红调）；宽度 `min(820px, 94vw)`，≤560px 全屏时列表区撑满剩余高度，≤520px 保持两列卡片。
- 验证：typecheck / lint / format:check / 46 文件 382 单测 / build 全绿；9999 部署后 `verify-backfill-ui.mjs` 35 PASS（新增头部底边、面板 1px 边框与 18px 内缩、底部上边框、刷新按钮位于面板头等分区断言）；1280×900 与 390×844 截图检查布局正常、无控制台异常。施工清单 `docs/dev/import-dialog-polish-1220.md`。未改版本号、未 push。

### 第九十二轮：忽略图标与已忽略管理对齐、网络状态口径修正

- **忽略图标固定深红**：`ICONS.ban` 换回原版 512 实心禁止符；场景弹窗 `actionButton` / `adoptButton` 按按钮 class 把图标槽包成 `.ssd-dp-banico`（`ssd-dp-banbtn`）或 `.ssd-dp-bico`；关注页统一走 `openSceneDialog` 的 `actions.ignore`，删除 `ignore-btn.ts` 与 `.ssd-ignore-btn` 死代码；设置页「已忽略管理」按钮加 `ssd-set-ignbtn`，图标固定 `var(--ssd-re-d, #af3029)`。
- **已忽略管理行内对齐**：`.ssd-dp-igntabs` 被 `shell.css` 的 `.ssd-dp-tabs.ssd-dp-subtabs`（含窄屏四列 grid / `margin-bottom`）按特异性压过；改为 `.ssd-dp-tabs.ssd-dp-subtabs.ssd-dp-igntabs` 复合规则（`display:flex; width:fit-content; grid-template-columns:none; height:30px; margin-bottom:0`，子 tab `flex:0 0 auto`），宽屏与搜索框/工具行同一水平线、390 窄屏仍为行内分段。
- **已忽略卡片令牌对齐**：场景 / 演员卡背景 `--ssd-ui2 → --ssd-bg2`，缩略图 / 头像 / 国旗 / 封面占位 `--ssd-panel2 → --ssd-ui2`，与 V2 `--sx-bg2` / `--sx-ui2` 同语义。
- **网络状态**：新增 `NETWORK_SHARE_KEYS`（排除按需加载的 `popular`），`networkModuleShares`、`slowest`、占比图例与「最近 N 个模块」徽章均不计累计热门；`lossPct` 更名 `failPct`，卡片「丢包」改「失败率」，副标 `x/y 次失败 · 最多 7 轮`（`rounds` 上限 7，失败/请求只汇总近 7 轮），hint 改为「失败率=近 7 次刷新失败请求占比」；`ensureDatasets()` 固定 `track: false`、`onPollUpdate` 重读 latest 也 `track: false`、设置页首次进入数据页的懒加载 `doRefresh` 传 `track: false`——只更新模块采样与 `side.server`，不再把数据集/服务端查询耗时写进 `rounds`（刷新网页与切页保持历史 rounds 不新增，手动刷新仍按整轮计入）。
- 验证：typecheck / lint / format:check / 382 前端单测 / build 全绿；部署 9999 后新增 `tools/verify/verify-ignore-network.mjs` 18 项 PASS（场景弹窗忽略图标槽/色/512 viewBox、设置页已忽略管理图标红、已忽略管理宽屏搜索/tabs/工具同 top、窄屏 flex 不拉满、卡片/缩略图命令牌、失败率文案/副标/上限、popular 不进图例、徽章计数、刷新与切页 rounds 不增），`verify-backfill-ui.mjs` 32 项 PASS；无头实测手动刷新写 1 轮、刷新网页与 settings→热门 保持该轮不变。未改版本号、未 push。

### 第九十四轮：主动逐项对照原版，修齐已忽略管理 / 弹窗 / 按钮族样式

- **恢复显示 / 关闭按钮 hover（原版口径）**：`views.css` 补 `.ssd-dp-btn.primary:hover`（`--ssd-acc-d` 底/边、`--ssd-acc-tx` 字、`filter:none`，原来走通用 hover 只做 brightness 1.07 变亮）；通用 `.ssd-dp-btn:hover` 加 `background: var(--ssd-ui2)` 去掉 brightness；`solid` / `solid.danger` / `solid.gr` 显式保持各自底色（1.16 / 1.16 / 1.08）；补齐 `ghost.danger`、`tonal`、`tonal.danger` 的 base/hover；`:disabled` 改回 opacity `.38`，补 `.loading { opacity:.6; pointer-events:none }`。
- **已忽略管理样式泄漏清理**：
  - `find.css` 的 `.ssd-dp-btn.sm { padding:5px 10px }` 作用域收到 `.ssd-search-results .ssd-dp-btn.sm`，不再污染已忽略页（原版 4px 9px、卡片恢复按钮约 28 高、无固定高度）；工具行仍由 `.ssd-dp-igntools > * { height:30px }` 保持 30 高。
  - `.ssd-dp-igntrim` 用主题黄令牌 `--ssd-ye-tx` / `--ssd-ye`（原硬编码 `#b45309/#f59e0b`）；`.ssd-dp-btn.solid.gr` 改 `var(--ssd-gr, #879a39)`。
  - `follow.css` `.ssd-dp-mini-sub` 删掉 `color: var(--ssd-tx3)` 覆盖，恢复 `views.css` 的 `--ssd-tx2`（原先后加载把已忽略演员副标压暗）。
- **窄屏布局对齐原版**：
  - 已忽略管理「场景 / 演员」在 ≤760px 改为铺满一行、两段等分（`.ssd-dp-tabs.ssd-dp-subtabs.ssd-dp-igntabs { width:100% }` + tab `flex:1 1 0`），压过自身桌面高优先级 fit-content 规则。
  - 去掉 V3 自加的 ≤700px 两列 50% 拉伸与演员卡换行占位 `.ssd-dp-igperf-br`；卡片恢复原版定宽 170 / 236（窄屏也不被拉伸成 50%）。
  - 已忽略管理底部分页改为原版 `plain`：靠右收尾、`count:false` 不重复显示总数，去掉 `.ssd-ignored-pager` 居中与额外 10px 上边距。
  - `mobile.css` 弹窗窄屏值回归原版：overlay 10 / body 14 / head `12px 36px 12px 12px` / close `top:10px; right:12px`（原 V3 是 4 / 8 / 8px / 8·10）。
- **网络状态图标**：`network-status.ts` 的「关注轮询」侧项图标改用 `ICONS.follow`（关注 tab 同款爱心），不再用循环箭头。
- 验证：typecheck / lint（0 error）/ format:check / 46 文件 382 单测 / build 全绿；部署 9999 后 `verify-ignore-network.mjs` **33 PASS**（含恢复显示 hover=`--ssd-acc-d`、关闭 ghost hover=`--ssd-ui2`、卡片恢复按钮高度<30、窄屏 tab 铺满等宽、窄屏卡片保持 170/236、窄屏弹窗 10/14/10·12、关注轮询爱心 path），`verify-backfill-ui.mjs` 32 项 PASS。未改版本号、未 push。

### 第九十三轮：网络状态副标/累计热门侧项、弹窗底色与关闭叉对齐原版

- **失败率副标去无意义上限文案**：`network-status.ts` 失败率副标由 `x/y 次失败 · 最多 7 轮` 改为 `x/y 次失败`（英文 `x/y failed`）；hint 同步改为「耗时取最近一次加载；失败率=失败请求占比；抖动=相邻刷新耗时差均值。」。`rounds` 仍最多保留 7 轮，`x/y` 汇总这 7 轮内的模块请求与失败数（每轮可含 1~5 个模块请求，因此总数会随刷新增长，但封顶约 7 轮请求量，不会无限增长）。
- **累计热门侧项展示**：`renderBar(shares, side, popular)` 在虚线分隔后的侧项区追加「累计热门」行（`.ssd-net-legend-item.is-side` + 火焰线性图标，仅显示 ms/失败，不参与占比横条、最慢模块与模块徽章），固定排在「服务端」「关注轮询」下面。
- **弹窗关闭叉统一原版粗度**：`icons.ts` 新增 `MODAL_X_ICON`（`viewBox="0 0 14 14"`、`stroke-width="1.9"`，对应 V2 `MODAL_X_SVG / MODAL_X`）；`.ssd-modal-close`、`.ssd-dp-modal-close` 以及导入确认 / 演员导入弹窗的关闭按钮全部改用该图标。
- **已忽略场景卡片弹窗对齐原版**：`views.css` 给 `.ssd-dp-modal-overlay` 加 `backdrop-filter: blur(2px)`；`.ssd-dp-modal` 改为 `width:min(760px,100%)`、`max-height:min(86vh,900px)`（`@supports (height:100dvh)` 覆盖为 `min(86dvh,900px)`）、背景 `var(--ssd-sheet)`、1px `var(--ssd-ui3)` 边框；`.ssd-dp-modal-close` 对齐 V2（30×30、top 10/right 12、z-index 20、flex 居中、默认底 `rgb(20 20 20 / 70%)`、1px `rgb(255 255 255 / 15%)` 边框、hover 底 `var(--ssd-ui3)`、图标 14px）。
- 验证：typecheck / format:check / lint（0 error）/ 46 文件 382 前端单测 / build 全绿；部署 9999 后 `verify-ignore-network.mjs` 更新并 26 项 PASS（副标不含「最多/轮」、hint 新口径、popular 不进占比图例与横条且作为 `.is-side` 行排在 server/followPoll 之后、场景弹窗与忽略弹窗关闭叉 14 视口 stroke 1.9、忽略弹窗 `--ssd-sheet` 底 / `--ssd-ui3` 边 / 关闭钮默认与 hover 底实测一致），`verify-backfill-ui.mjs` 32 项 PASS。未改版本号、未 push。

### 第九十一轮：通信裁剪补齐原版口径（按需首读 / 忽略节流 / 4MB 分批 / 文件头 peek）

- **首屏按需读取**：`entry/index.ts` 不再在任意 Stash 页面无条件 `primeBootstrap()`；只有发现页路径（以及 SPA 切入发现页 `DiscoverPage` 挂载）才调用 `primeDiscoverMeta()`（带忽略节流 / rev 参数）。共享设置与性别偏好只在发现页或演员/工作室详情页首拉，普通页面仅注册同步监听；关注轮询先判 `pollDue`，未到点连 prefs / follow / read 都不读，到点才并行同步 prefs + follow。`bootstrap.ts` 支持 `revs / skip` 参数与 `unchanged / skipped` 快照；`bootstrapMetaGet` 遇到无 data 条目安全回退实时 `meta_get`。
- **忽略名单节流与条件读取**：恢复原版同键 `SSD:ign:syncedAt`（5 分钟 sessionStorage 节流）与 `SSD:ign:rev`；`ignorePrefetchOptions()` 在节流命中时 `skip:["ignore"]`，否则带本机 `rev` 请求 `bootstrap_get`。`bootstrapIgnore()` 消耗快照时支持 `unchanged`（服务端确认 rev 一致，不回 id 集，本机 id 集缺失时回退 `idsOnly`）；成功后写 session 键，merge / stale adopt 后更新 rev；演员/工作室「发现」tab 挂载时同样触发 `bootstrapIgnore()`。
- **服务端条件读**：新增 `meta_peek_rev(name, root)` 只读前 96 字节取 rev 并校验文件尾 `}`；`do_meta_query` 在 `limit=0 && !q && !idsOnly` 走 peek 快速路径（返回 `peek:true, trimmed:0, total:0`，不解析整份 JSON，与 V2 同口径）；`do_bootstrap_get` 支持 `revs`（文件头一致只回 `{rev, unchanged:true}`，不读整份也不回 `data / ids`）与 `skip`（本轮不读不回）。
- **镜像 4MB 预算**：`do_mirror_get` 新增 `maxChunkBytes`，跨口径共享预算、至少放行第一块、超预算标 `more:true`；`pullScopes` 固定传 `4MB`，剩余变化块按 catalog 体积 `batchKeysByBytes` 切批后用 `chunk_get` 补齐（`pull` 复用同一分批函数）。
- **忽略合并分批**：`batchIgnoreOps` 改为按 `key + record` 实际 JSON 的 UTF-8 字节估算 300KB（删除项同样按实际字节），不再固定每条 400 字节。
- **测试与验证**：新增 Python 用例（`bootstrap_get` 条件 rev / skip、`meta_peek_rev` 尾部校验、`mirror_get` 预算与 `more`、`meta_query limit=0 peek`），更新前端单测（简单 800 条合 1 批、超长中文记录多批、`pullScopes` 超 4MB 预算补 `chunk_get`）；ruff、Python 102 单测、前端 46 文件 381 单测、typecheck / lint / format:check / build 全绿；部署 9999 后无头 Chrome 实测：普通首页不发 `bootstrap_get`（首次轮询到点只读 prefs/follow/read），发现页首载 `bootstrap_get` 一次；刷新 5 分钟内 `bootstrap_get.skip=["ignore"]`，清 sessionStorage 后带 `revs:{ignore:22}`；直连 GraphQL 验证 `meta_query limit=0` 返回 `peek:true rev:22`、`bootstrap_get revs ignore:22` 仅回 `rev/unchanged/updatedAt`、`skip:["ignore"]` 不含 ignore；`mirror_get` 实机带 `maxChunkBytes:4194304`；`verify-backfill-ui.mjs` 32 项全 PASS。施工清单 `docs/dev/comm-parity-1220.md` 已清理。未改版本号、未 push。

### 第九十轮：修复已读 meta_patch 写入形状错误导致刷新后未读回滚

- **根因**：前端 `marksOf` 读取 `meta-read.json` 的 `data.marks`，但后端 `do_meta_patch` 把扁平批次直接合到 `data` 顶层，新已读键落在 `data["<endpoint>:<sceneId>"]`，刷新后 `bootstrapRead` 按 `data.marks` 接管时看不到它们，未读回来了。本机实测 `meta-read.json` rev=54 时 `marks` 仅旧 20 条、顶层散落 24 个键。
- **后端修复**（`backend/stashDiscover.py`）：新增 `_split_read_data / _read_payload / _read_data_view`，规范形状统一为 `data={"marks":{key:ts}}`；`do_meta_patch` 合并/裁剪进 `marks` 并落盘规范形状，同时把历史顶层带冒号数值键收拢进 `marks`（非数值杂项保留）；`do_meta_get` 与 `do_bootstrap_get` 读取 `read` 时返回归一化视图，旧散落标记无需写盘即恢复可见。
- **前端兼容**：`src/store/read.ts::marksOf` 兼容读取 `data.marks` 与历史顶层带冒号数值键。
- **测试与验证**：更新 `test_meta_put_rev_guard_and_patch_merge` 为规范形状，新增 `test_meta_patch_repairs_legacy_top_level_marks`（散落键迁移、合并、`cut` 裁剪、旧 rev 守卫）；ruff、Python 99 单测、前端 typecheck / format:check / build、379 单测全绿；部署 9999 后无头 Chrome 实测关注页点“全部标记为已读→全部已读”：`meta_patch` 返回 `ok=true rev=55 added=6`，服务端 `marks=42 topExtra=0`，刷新后未读仍为 `0`；测试前备份并恢复了本机 `meta-read.json`，未污染用户原始已读数据。施工清单 `docs/dev/read-mark-patch-1220.md`。未改版本号、未 push。

### 第八十九轮：发现页跨导航缓存与启动 Python 调用合并

- **跨导航 keep-alive**：`entry/index.ts` 持有模块级页面会话（`.ssd-dp-page` host + `ShellHandle`），路由卸载只把它从 DOM 摘出并 `setActive(false)`，回到发现页原样挂回并 `setActive(true)`，不重新 `mountShell` / `boot()`；收到 `ssd:discover-disabled` 才 `destroy` 并释放。`shell.ts` 新增 `setActive`（暂停/恢复胶囊轮询、URL 巡检、时钟与 Esc；重挂时对齐 URL view、按 15s 间隔刷新胶囊），未激活时忽略 `POLL_EVENT` / resize / backfill-changed。实测 `/scenes` 切走再回 `?view=follow`：DOM 节点同一实例、`opsDelta=[]`。
- **持久化状态首读合并**：后端新增 `bootstrap_get` 一次返回 prefs / gender / follow / read 完整 meta + ignore `{rev, trimmed, ids}`；前端新增 `src/api/bootstrap.ts`（`primeBootstrap()` 入口启动预热、按 name 一次性消费，未预热/失败/已消费回退实时 `meta_get`/`meta_query`）；`shared-prefs.ts`、`gender.ts`、`follow.ts`、`read.ts`、`ignore.ts` 首读接入，stale/重试路径仍走实时接口；`loadFollow` 增加并发 in-flight 去重。
- **启动竞争与补档胶囊**：入口当前已在发现页时跳过 `startFollowPoll()`（发现页自己算未读并同步角标，避免与 shell 并发重复拉 follow/mirror）；补档新增 `backfill_capsule` 一次返回 status + history，shell 胶囊轮询与补档视图首刷改用 `fetchBackfillCapsule`（`verify-backfill-ui.mjs` / `shot-backfill-ui.mjs` mock 同步补 `backfill_capsule`）。
- **镜像批量拉取**：后端新增 `mirror_get`（按传入的各口径本地哈希表一次返回 catalog + 缺失/变更块）；`store/mirror.ts` 新增 `pullScopes`（保留 `pull` 不变），`mirror-data.ts` 的 `load` / `refreshTarget` 与 `view-data.ts` 的 `studios` 改走批量接口，并加 10 秒结果复用避免首屏 `load` 后 `studios` 重复拉；`DiscoverData` 新增 `syncScope`。
- 测试与验证：新增 Python `mirror_get` / `bootstrap_get` / `backfill_capsule` 用例与前端 `pullScopes` 单测；ruff、Python 98 单测、typecheck / lint / format:check / build、前端 46 文件 379 单测全绿；部署 9999 后无头 Chrome 实测冷启动仅 6 个 plugin op（`bootstrap_get` / `backfill_capsule` / `mirror_get` 各 1，另 3 个来自仍启用的原版 SceneBackfill 的 `badge` / `worker` 与 3s 自动守护 `backfill_worker`），热重载同样 6 个，较改前约 16–20 个、9 次 `chunk_get` 明显减少；`verify-backfill-ui.mjs` 32 项全 PASS。施工清单 `docs/dev/keepalive-bootstrap-1220.md`。未改版本号、未 push。

### 第八十八轮：下载器分类统一到补档推送设置

- **删除插件设置页 `Downloader Category`**：`src/plugin/stashDiscover.yml` 删除 `downloaderCategory` 项；`src/core/settings.ts` 从 `Settings` / `STRING_KEYS` / `DEFAULT_SETTINGS` 移除；`conn-test.ts` 与相关单测同步移除；旧 `config.yml` 残留键被 `normalizeSettings` 忽略。
- **补档分类唯一来源**：`backend/backfill/engine.py` 的 `load_settings` 默认 `pushCategory` 改为空串、`save_settings` 原样保存允许留空、`settings_view` 返回原值；补档自己的推送仍在空值时回落 `DEFAULT_CATEGORY`（`SceneBackfill`）。补档设置落盘固定为 `plugin-data/stashDiscover/backfill/settings.json`（注释 `data/settings.json` 歧义改正）；新增用例验证默认空值/保存往返，以及即使磁盘存在 `plugin-data/SceneBackfill/settings.json` 也不读取。
- **发现页「找资源」共用分类**：`find-dialog.ts::pushResult` 并行读取插件设置与 `fetchBackfillSettings()`，把 `pushCategory.trim()` 作为 `downloaderCategory` 发送；为空或读取失败发送空串（保留旧无分类行为）；`backfill_*` 后端分发不检查 `enableDiscoverPage`，发现页关闭后仍可读到值（新增 Python 用例覆盖）。
- 验证：biome format / lint / format:check / typecheck / build 通过；前端 378 单测、ruff、Python 95 单测全绿；部署 9999 后实机 GraphQL 调用确认保存 `movies` 写入 `E:\stashAPP\plugin-data\stashDiscover\backfill\settings.json`、`pushCategory` 读回与清空正常，`E:\stashAPP\plugin-data\SceneBackfill\settings.json` 未被修改；无头 Chrome mock 实测「找资源」推送 1 带 `downloaderCategory="movies"`、配置清空后推送 2 为空串；`verify-backfill-ui.mjs` 32 项全 PASS，无控制台异常。施工清单 `docs/dev/downloader-category-unify-1220.md`。

### 第八十七轮：补档工具行与子 tab 宽屏同行

- **结构**：`paint()` 头部改 `.ssd-dp-headrow.ssd-bf-headrow`；`renderSubs(head)` / `renderDownloads(head)` 将 `listBar(...)` 直接 append 到头部（原放在内容面板顶部），`renderHistory(head)` 筛选段改用 `listBar(seg)` 挂到头部且宽屏下 `.sb-listbar-meta:has(> .sb-seg)` 去掉外层底框避免双框；错误 / 加载态只渲染子 tab 行。
- **样式**：宽屏 `.ssd-dp-headrow.ssd-bf-headrow` 不换行、底部间距 14px，直接子级 `.sb-listbar` `flex:1` 占满余宽且 `margin-bottom:0`——子 tab 在左，左工具紧跟子 tab 右侧（间距 12px），右按钮组贴右对齐；≤760px 恢复换行，工具行 `flex:1 1 100%` 独立占满一行，沿用窄屏单底框；工具行与内容区间距由头部 14px 控制。
- 验证：format / lint / format:check / typecheck / build 通过、378 前端单测全绿；部署 9999 后无头 Chrome mock 实测（订阅 / 下载 / 记录三子 tab 同行几何：中心线差 ≤2px、左间距 12px、右贴齐、与内容间距 14px、记录分段无双重边框；390 窄屏工具行换行占满、单底框、无横向溢出；既有弹窗 / 多选断言全 PASS）；截图 `E:\Temp\inline-subs.png` / `inline-downloads.png` / `inline-history.png` 目检通过。施工清单 `docs/dev/backfill-toolbar-inline-1220.md`。

### 第八十六轮：补档自动化状态药丸化、卡片弹窗移植与设置项合并

- **自动化状态药丸化**：订阅页三个只读状态由 28×28 深底方块改为药丸形（`height:26px`、`padding:0 9px`、`gap:5px`、`border-radius:999px`），结构改为 `.sb-auto-dot` 圆点在前 + `.sb-auto-ico` 语义图标在后，仍无文字、纯 CSS tooltip 悬停显示名称且悬停不变色；未开启由深色 `--bf-sink` 改为 10% 中性灰半透明底（`color-mix(in srgb, var(--bf-tx3) 10%, transparent)` + 70% 边线），开启保持绿色 12% 底。
- **Tab 数字紧凑**：主 tab `.ssd-dp-tab-n`（`backfill.css`）与子 tab `.ssd-dp-subtab-n`（`shell.css`）收紧为 `min-width/height:15px`、`margin-left:3px`、`padding:0 4px`、`font-size:9.5px`，不再把按钮撑宽。
- **补档卡片点击弹窗（移植原版 SceneBackfill）**：`views/backfill.ts` 在 `confirmDialog` 后新增 `showBfModal` + `fillSceneDetail / fillDownloadDetail / fillHistoryDetail`（及 `open*Detail` 入口）：
  - 订阅卡片 / 行点击 → 场景详情弹窗：封面、番号 / 日期·工作室、标题、演员 chips、状态 / 候选统计 / ★评分、标签、详情；动作「重新搜索（Whisparr 改为交给 Whisparr）/ 打开场景 / 搁置（ignored 时恢复）」；最佳选择块（徽章、理由 chips、「推送这条」）；候选分组「通过 / 缺清单（磁力）/ 待确认 / 已淘汰（默认折叠，点头展开）」；每条候选复用 `releaseBadges(...,true)` 显示来源站与理由 chips，失败候选显示「卡在 …」原因。
  - 下载卡片 / 行点击 → 下载详情弹窗：封面、番号 / 标题 / 演员 / release / 状态；大百分比 + 进度条 + `dlBadgeList` 徽章 + 种子名；动作「暂停 / 继续、重试（失败）、移除任务（确认后走 `backfill_torrent("remove")` 并关弹窗）、打开场景」；`imported` 状态按已关联 100% 展示。
  - 记录卡片 / 行点击 → 记录详情弹窗：同一套 SB 弹窗头 + 记录类型 / 日期 / 大小 / 分辨率徽章 + release / 记录时间 + 打开场景（`/scenes/<id>`）/ 已删除且未重复时「重新订阅」。
  - 弹窗经 `activeModalRender` 在 `refreshData` 轮询重绘与 `runAction` busy 后局部重绘并保持滚动位置，关闭时清空；`tile()` 新增 `onOpen`、`RowSpec` 新增 `onOpen`，多选态下 guard 不触发弹窗、卡内按钮 / 链接 / 勾选框不冒泡打开；`BackfillScene` 补 `details?/rating?/tags?/reject?/hold?`；`releaseBadges` / `dlBadgeList` 分别增加第三参 `showIndexer` / `includePct`；`historyActions` 打开场景路径修正为 `/scenes/`。
  - 弹窗 CSS 追加在 `backfill.css`：详情弹窗宽 900px、下载 / 记录弹窗宽 700px、body padding 0、`.ssd-bf` 内复用 SB 弹窗/最佳选择/候选/标签/进度条样式、可点卡片手型 `.is-openable`、≤680px 单列响应式。
- **补档工具行独立底框与间距**：`.ssd-bf .sb-listbar` 增加 `margin-bottom:14px`；宽屏 `.sb-listbar--wide` 改为透明无框 flex，左 `.sb-listbar-meta` 与右 `.sb-listbar-btns` 各自独立 1px 边框 + `--bf-raise` 底 + `6px 11px` 内边距 + 9px 圆角；≤760px 媒体查询恢复单底框并去掉子组自身 padding / border / background。
- **Stash 插件设置页同类型合并**：`stashDiscover.yml` 删除旧 `jackettUrl / jackettApiKey / jackettTimeout`，settings 重排为 recentDays、previewDays → Indexer 组（`indexer` / `indexerUrl` / `indexerApiKey` / `netTimeout`，去 "Backfill:" 前缀并说明同时服务资源搜索与补档）→ Downloader 组（`downloaderType/Url/Username/Password/Category` + `savePath` / `stashPath`，标签改 "Downloader Save Path" / "Stash-side Download Path"）→ Whisparr 组（`pipeline` / `whisparrUrl` / `whisparrApiKey` / `whisparrStashRoot`）→ preferredBox / codeDedupe / enableDiscoverPage / saveBackfillMeta。`settings.ts` 删除 jackett 键但 `normalizeSettings` 在 `indexerUrl/indexerApiKey/netTimeout` 为空时回退旧 jackett 字段、旧 URL 存在且 indexer 为空时推断 `jackett`；`api/push.ts::SearchArgs`、`api/conn-test.ts`、`find-dialog.ts::cacheBuster` 改用新字段；后端 `stashDiscover.py` 新增 `_indexer_arg` 让 `do_search` 与 `_test_jackett` 新字段优先旧字段回退，报错文案改「Indexer 未配置 / 搜索失败 / 请求失败」；`engine.py::_normalize_config` 做同样旧字段回退。
- 测试更新：`version.test.mjs` 期望键删 jackett 三键；`core-logic.test.mjs` 新增旧字段回退 / 新字段优先用例；`conn-test.test.mjs` 入参改新字段；Python `test_search_uses_merged_indexer_fields` 与 `BackfillMergedSettingsTests` 覆盖后端合并与回退。
- 验证：biome format / lint / format:check / typecheck / build 通过；前端 46 文件 378 单测全绿；ruff、Python 92 单测全绿；部署 9999 后 mock 无头 Chrome 实测 32 项全 PASS（自动化状态圆点 + 药丸 999px 及未开启中性灰、tab / 子 tab 数字紧凑、宽屏工具行左右独立底框与 14px 间距、订阅详情弹窗元数据 / 最佳选择 / 已淘汰折叠展开 / 推送最佳、多选态不弹窗、下载弹窗 42% / 进度条 / 暂停、记录弹窗场景链接、窄屏工具行合并与胶囊隐藏、无控制台异常）；截图 `E:\Temp\round86-subs.png` / `round86-detail.png` / `round86-download.png` / `round86-history.png` 目检通过。施工清单 `docs/dev/backfill-ui-round86-1220.md`。

### 第八十五轮：补档图标化、按钮简写与导入卡片

- **胶囊图标化**：发现页补档胶囊三组由文字标签改为语义图标 + 数量（待推送上传 / 待判断眼睛 / 待搜索放大镜 / 下载中下载 / 已关联链接），悬停纯 CSS tooltip 显示文字；三组改为独立可点击 `button`，分别进入订阅 / 下载 / 记录子 tab（`views/backfill.ts` 导出 `openBackfillSubtab`）。图标表补 `search/upload/download/link/eye`。
- **订阅自动化状态**：三个只读状态改成纯图标方形状态块（自动搜索 / 自动推送/自动加片 / 自动入库），悬停 tooltip 显示名称，未开启中性灰、开启绿色；不可点击且悬停不变色。
- **按钮简写**：下载页右侧批量按钮「全部继续 / 全部暂停 / 移除任务丢失」→「启动 / 暂停 / 移除」（功能不变）；订阅多选「推送最佳/交给 Whisparr / 立即搜索 / 搁置」→「推送 / 搜索 / 删除」（行为不变），下载多选继续同步为「启动 / 暂停 / 移除」。
- **导入弹窗卡片化**：`ssd-bf-import-dialog`（宽 800）改为带 16:9 封面卡片的响应式网格（≤520px 两列），右上已订阅角标/置灰禁用、左上勾选框、番号/两行标题/日期·工作室/演员；「全选」移入工具栏左侧，「导入选中 (N)」实时显示已选数量，刷新与提交流程不变。
- 验证：format / lint / format:check / typecheck / build、前端 377 单测、ruff、Python 89 单测全绿；9999 部署后用 mock 无头 Chrome 实测 22 项全 PASS（胶囊三组图标/提示/点击切子 tab/记录清零、自动化纯图标悬停提示且不变色且关闭中性灰、订阅多选简写与行为、导入卡片封面/禁用/全选/提交/窄屏两列、下载三按钮简写与批量/多选动作、窄屏胶囊隐藏、无控制台异常）。施工清单 `docs/dev/backfill-ui-polish-1220b.md`。

### 第八十四轮：补档 UI 对齐原版 SceneBackfill

- **一级 tab 与导航角标**：`VIEWS` 中「补档」移到「设置」左侧；补档 tab 后新增 `.ssd-dp-tab-n` 角标，按原版 `pickBadge` 优先级（`found > ready > active > doneInc(+) > pending`）与 `gr/bl/cy/ye` 色调显示非零数字，99 截断；`domain/backfill.ts` 新增 `pendingCapsule` / `pickBackfillBadge` / `backfillBadgeText` 并补单测 3 项。
- **补档胶囊**：固定显示三组（待推送/待判断/待搜索动态标签、下载中、已关联），零值显示 `0`；已关联继续按 `SSD:backfillHistSeen` 增量，看记录子 tab 后事件触发胶囊立即清零；删除仅下载轮播逻辑。宽度自适应由 JS 实测 tab 与胶囊宽度，放不下只隐藏胶囊；删除中宽压进 tab 文案、窄屏当第 8 格替换 tab 的旧逻辑，窄屏 tab 栏 4 列网格保留「补档」tab。
- **子 tab 计数**：`views/shared.ts::subtabs` 支持可选计数，订阅 = 待处理三组总数、下载 = 下载中 + 暂停、记录 = 已关联总数，非零才显示。
- **订阅页**：删除顶部汇总文案；列表条左侧显示三个自动化只读状态（Whisparr 隐藏自动搜索、自动推送改自动加片）；右侧「+ 导入」与齿轮按钮，齿轮复用 `mountBackfillPanels` 打开补档配置弹窗（自动化 / 筛选规则 / 推送），关闭后刷新。
- **下载页**：删除顶部汇总与速度文案；`engine.do_progress` 补充 `downloader`，前端连接文案改原版短句（`qBittorrent 已连接` / `qBittorrent 连接失败：...`）；右侧增加图标+文字按钮「全部继续 / 全部暂停 / 移除任务丢失」，分别走 `backfill_torrent` 批量 `resume/pause` 与 `remove_missing`（Whisparr 隐藏前两个，移除丢失带确认）。API 新增 `searchBackfill` / `ignoreBackfill` / `torrentBackfill` 包装，图标表补 `gear/play/pause/trash/plus`。
- **补档多选**：工具栏多选在补档页可用（记录子 tab 隐藏），卡片/列表行加勾选与选中态；shell 选中条按子 tab 动态渲染补档动作：订阅（推送最佳/交给 Whisparr、立即搜索、搁置）、下载（继续/暂停/移除）；切子 tab 或动作成功退出多选。
- 验证：biome format / lint / format:check / typecheck / build、前端 377 单测、ruff、Python 89 单测全绿；9999 部署后用页面层 GraphQL mock + 无头 Chrome 实测 23 项全 PASS（tab 顺序与角标、胶囊三组与 0、900px 只隐藏胶囊、390px 窄屏保留 tab、子 tab 计数、自动化只读状态、+ 导入、齿轮弹窗、订阅多选推送、下载短连接失败与三按钮、下载多选暂停、记录页清零与隐藏多选、无控制台异常）。施工清单 `docs/dev/backfill-ui-align-1220.md`。

### 第八十二轮：修复补档配置弹窗窄屏底部空白

- **窄屏底部空白**：`settings.css` 中 `.ssd-sb-modal .ssd-modal-body` 移除固定 `max-height: min(88vh, 860px)`，改为 `flex: 1 1 auto; min-height: 0` 随弹窗高度填满并内部滚动；窄屏（≤760px）body 内边距改为 14px。根因是窄屏 `.ssd-modal` 被撑到 816px 而 body 最高只到 743px，底部露出约 72px 空白。
- 验证：390×844 下 modal `14→830`、body `15→829` 贴合，滚到底「完成」按钮 `802→830` 完整可见；1280×900 下 modal `30→870`、body `31→869`，滚到底按钮完整可见；typecheck / format:check / 374 单测 / build 通过，9999 已部署；施工清单 `docs/dev/fix-sb-modal-narrow-1220.md`。

### 第七十八轮：软底按钮、网络状态侧项耗时与后台更新轮次、宽屏即时生效

- **软底按钮**：`actionButton` 增加 `soft` → `.ssd-set-btn.is-soft`（accent 13% 半透明底 + 38% 描边，hover 20%，非实心）；设置页「从收藏导入关注」「恢复默认布局」均改用软底。
- **网络状态**：
  - `NetworkStats.side` 新增 `server` / `followPoll` 最近耗时；`network-status.ts` 在模块图例末尾追加 `.ssd-net-legend-divider` 虚线，再列「服务端」「关注轮询」两行（仅 ms，失败红标，不参与 `networkModuleShares` 百分比与横条）；仅有侧项时也显示图例。
  - `runPluginOp` 计时调 `recordServerOperation`，把本轮内所有插件服务端操作耗时累加到活动轮次 `serverMs`，落盘时同步 `side.server`；`follow-poll.ts` 真正轮询（匹配源后）记录起止调 `recordNetworkSide("followPoll", ...)`，早退不覆盖。
  - `ensureDatasets()` 的所有后台数据集加载与 `onPollUpdate` 的 latest 重读包成 `background: true` 轮次（`beginNetworkRound({ background })` / `finishBackgroundRound`），全命中缓存不落盘；后台轮次进入 `rounds`，因此「近 7 次刷新总耗时」折线图与「本次耗时（最近一次刷新）」都计入后台更新耗时，折线点悬停带「后台更新」。
  - 网络状态 hint 更新为「耗时取最近一次加载；服务端 / 关注轮询单列，不计入占比；丢包=失败请求占比，抖动=相邻刷新耗时差均值。 最慢：xxx（ms）」。
- **宽屏布局修正**：`renderChrome` 的 `is-wide` 不再排除 settings，设置页切开关即刻改变页头 / tab 栏 / 刷新按钮宽度（设置内容 `.ssd-set` 仍 860 居中）；删除 `syncWideBleed` 负边距与 `--ssd-wide-bleed-*`，保留父容器 `.main.container-fluid` 原生约 15px 左右留白（不再完全贴到视口边），仅去掉页面自身 1600 max-width 与左右 padding。
- 验证：新增 3 项网络单测（合计 373 项全绿）；lint / format:check / typecheck / build 通过；9999 实机 1280 实测：两按钮 `is-soft` 背景 `color(... / 0.13)` 半透明、图例顺序 latest/trending/分隔线/服务端120ms/关注轮询888ms失败、模块占比仍 25%/75%、最近一次刷新与图表最新点 700ms（后台更新轮次）、真实打开总览录得 `background:true` 轮次（5944ms，3 任务，serverMs 340ms）且 `side.server.ms=340`、设置页切宽屏后 tab 栏左移 / 刷新按钮右移到 15px 原生留白边且设置内容仍 860 居中，无控制台异常。施工清单 `docs/dev/settings-wide-polish-network-1219b.md`。

### 第八十轮：导入按钮绿色实心反馈、网络状态文案删减

- **导入按钮原版反馈**：关注页「从收藏导入」与设置页「从收藏导入关注」共用 `followImportFace / followImportLabel` 瞬时状态——点击后 `busy`（文案「导入中…」、爱心图标 `ssd-dp-spin` 旋转、按钮禁用），成功后 `ok` 绿色实心（`var(--ssd-gr)` 底白字 + `ssd-dp-pop` 弹跳；「已导入 N 位」约 1.4s、「均已关注」约 2s 恢复），失败 `err` 红色实心（`var(--ssd-re)` 底白字，「导入失败」约 2.6s 恢复）。`importFollowFavorites` 不再因设置页首屏 `state.follow/latest` 未就绪早退：需要时先 `loadFollow()`，endpoint 取 `currentEndpoint()` 兜底，导入期间与结束后 `render()` 更新两处按钮；已导入时后台 `doRefresh({silent:true})`。`follow.ts` / `settings/common.ts::actionButton` 接入 `face/disabled/className`，设置页按钮加 `ssd-follow-import` 便于定位；`views.css` / `settings.css` 增加 `.busy/.ok/.err` 与 `@keyframes ssd-dp-pop`，reduced-motion 停用。
- **网络状态文案**：删除中英文 hint 中「服务端 / 关注轮询单列，不计入占比；」分句，现为「耗时取最近一次加载；丢包=失败请求占比，抖动=相邻刷新耗时差均值。 最慢：xxx（ms）」。
- 验证：lint / format:check / typecheck / build 通过、374 前端单测全绿；9999 实机 1280 用页面层 fetch mock 验证（不写服务端关注数据）：关注页按钮 busy（图标旋转）→「已导入 1 位」ok 背景 `rgb(135,154,57)` 白字 + `ssd-dp-pop` → 1.4s 后恢复；设置页按钮 busy → 绿色实心 ok → 恢复 → 二次点击「均已关注」绿色实心 → 模拟失败变红色实心「导入失败」；网络模块 hint 已不含删除分句，控制台无异常。施工清单 `docs/dev/press-green-import-hint-1220.md`。

### 第七十九轮：按钮按压动画、网络状态刷新耗时口径与侧项图标

- **按钮按压动画**：`.ssd-dp-btn`（views.css）与 `.ssd-set-btn`（settings.css）transition 增加 `transform 0.12s ease`，`:active:not(:disabled)` 时 `transform: scale(0.97)`；`prefers-reduced-motion: reduce` 下取消过渡与缩放。覆盖关注页「从收藏导入」、设置页「从收藏导入关注」「恢复默认布局」。
- **网络状态刷新耗时口径**：
  - `network-stats.ts`：`NetworkRoundOptions/Token` 新增 `track`（默认 true）；`maybeFinishRound` 仅 `track` 为 true 时追加 `rounds`，`serverMs > 0` 仍更新 `side.server`（首屏 `track:false` 轮次也会单独更新服务端耗时）。
  - `shell.ts`：`doRefresh({ silent, track })` 中静默刷新记 `background:true`、`track` 默认 true；`ensureDatasets({ track })` 默认 `background:true, track:true`；boot 首屏调用改为 `doRefresh({ silent: true, track: false })` 与 `ensureDatasets({ track: false })`，刷新网页不再写入刷新耗时。手动刷新仍为 `background:false` 且计入；设置页离开触发的静默刷新 / 页面内后台数据集更新计入 `background:true` 轮次。
- **侧项改图标**：`network-status.ts` 删除 `SIDE_META.color`，侧项行由 `.ssd-net-dot` 彩色圆点改为 `.ssd-net-sideico` 内联 SVG 线性图标（服务端=服务器机架、关注轮询=循环箭头），中性色 `--ssd-tx2`、失败 `--ssd-danger`；模块项仍保留彩色圆点，分隔线与顺序不变。
- 验证：新增 `track:false` 单测（合计 374 项全绿）；lint / format:check / typecheck / build 通过；9999 实机 1280 实测：首屏与刷新网页 `rounds` 均为 0（服务端耗时仍写 `side.server`）、手动刷新新增 1 轮且非 background、设置页切到发现页的后台更新记 `background:true` 轮次、三按钮 `:active` computed transform 为 `matrix(0.97, ...)` 且松开复位、侧项两行有 SVG 图标无圆点且失败图标转危险色、顺序 latest/trending/分隔线/服务端/关注轮询，控制台无异常。施工清单 `docs/dev/settings-press-network-track-1219c.md`。

### 第七十七轮：界面模块重排、宽屏布局、文案与网络说明简化

- **弹窗文案**：「总览与列表上限」footer 说明删后半句 →「上限只作用于总览、最新与工作室列表。」；「总览模块」删后半句 →「关闭的模块不参与总览渲染。」；「初始化插件？」副标题改「会删除本机全部 SSD:* 偏好与两个浏览器库，并删除服务端的关注 / 忽略 / 性别 / 已读 / 设置五份 meta 与整棵镜像目录。此操作不可撤销。」（英文同步）。
- **界面模块重排**：单个 `.ssd-set-box` 顺序改为：最上「宽屏布局」滑块开关 →「总览与列表上限」→「总览模块」→ 三个角标行 → 底部说明行。删除上一轮的 `.ssd-set-hint-gap`（6px margin-top），改为 `.ssd-set-hint-row` 上方 `1px solid var(--ssd-line)` 间隔线；hint 自身 margin/padding 归零，右侧新增「恢复默认布局」按钮。
- **恢复默认布局**：`applySettingsPatch` 新增 `resetUiLayout`，写回界面默认值（角标 `tl/tr/text`、五项上限 `2/2/2/6/6`、总览默认顺序/全开/默认行数/并排开、`wideLayout=false`），不动排序、每页、源、筛选、通知等设置。
- **宽屏布局**：`PagePrefs.wideLayout`（默认关、仅本机）+ `SettingsPatch.wideLayout`；`renderChrome` 对非设置视图挂 `.ssd-dp-page.is-wide`。CSS 去掉页面 1600px max-width 与左右 padding，并用 `--ssd-wide-bleed-left/right`（挂载/缩放读取父容器 padding）负边距吃掉 Stash `.main.container-fluid` 的 15px 内边距，使页面、tab 栏、子 tab、刷新按钮与卡片网格贴到视口左右边；工具栏 `border-bottom-color: transparent`。设置页不挂 `is-wide`，`.ssd-set` 保持 860px 限宽。
- **网络状态文案**：底部说明简化为「耗时取最近一次加载；丢包=失败请求占比，抖动=相邻刷新耗时差均值。 最慢：xxx（ms）」。
- 验证：lint / format:check / typecheck / build / 370 前端单测全绿；9999 实机 1280/390 验证：界面顺序、说明行分隔线与右侧按钮、两处弹窗文案、初始化副标题、网络 hint、重置回滚且保留 perPage/sort、宽屏 1280 下页面/网格 1280px 且 tabs/subtabs/刷新按钮贴边、工具栏底边透明、设置页仍 860 居中、390 宽屏页面 390px 且设置页无横向溢出，控制台无异常。施工清单 `docs/dev/settings-wide-layout-copy-1219.md`。

### 实机验证记录（摘要）

- TPDB 热门页：无子 tab、无累计热度、19 张卡。
- 容量淘汰：单测覆盖「淘汰后 meta 指纹同步清空」。
- 轮询版本：缓存 `v = 99` 且 `lastAt = now` 仍会重算。
- 轮询错源：给一个不存在的源，不写 poll。
- 忽略一条未读：角标 3 → 2，恢复后 2 → 3。
- 角标位置：默认主题 `left/top 2px`；Sticky 下 `data-nav=more|nav`、`right/top 0`。
- 导航项尺寸：与 9998 逐项一致（67.2×34.4）。
- 首屏转圈：重载后连续 8 次采样 `.spinning = 0`。

### 第一百一十三轮：补档多选按 tab 收敛、标签弹窗外点关闭、下载 / 记录多选、删除联动下载器、窄屏关闭钮

- **多选不跨 tab**：主 tab 切换、补档子 tab 切换、记录分段切换或动作成功后统一退出多选并清空选中；补档多选仍保留「翻页累积」。
- **标签筛选弹窗外点关闭**：`tag-filter.ts` 面板打开时在 document 捕获阶段监听 `pointerdown` 与 `keydown`，点击面板外或按 Esc 关闭并解绑。
- **下载子 tab 多选**：下载中 / 已暂停 / 待关联 / 关联失败 / 任务丢失全部可勾选；始终显示「删除」（无选中置灰）；同组前置组动作（暂停 / 启动 / 关联或重试关联 / 重试），跨组仅保留删除；删除按选中桶生成确认文案并走 `backfill_delete`。全选仍只选第一个未折叠且非空组。
- **记录子 tab 多选**：新增 `historySelectId(entry)` 稳定键，记录卡片 / 列表行可勾选；全选范围为当前分段 + 搜索过滤后的整页结果（标题「全选本页」）；混合或全已关联仅「删除」，仅所选全部为 `deleted` 时追加「重新订阅」；批量删除走 `backfill_history_delete`（只删记录），批量重新订阅走 `backfill_resubscribe`。
- **删除与下载器联动**：`backend/backfill/ops.py` 新增 `_delete_download_tasks`，按选中记录精确匹配 `chosen.hash` / Whisparr `movieId`，不按 tag / category 批量删、不碰其他任务：待关联 / 关联失败只删插件任务与仍在的下载器任务、不删文件；下载中 / 已暂停同时删除下载器任务与磁盘文件；任务丢失只删插件任务、不删文件；`Whisparr.remove` 支持 `deleteFiles`；历史 `deletedFrom` 记实际桶。前端下载详情移除旧的「移除任务」，统一为「删除」确认弹窗，文案按桶区分；删除后任务进记录·已删除，可重新订阅或在导入弹窗重新加入。
- **窄屏详情关闭钮**：≤640px 详情弹窗关闭钮贴弹窗 / 窗口右上角 6px，头部 `padding-top:40px` 让封面从关闭钮下方开始，矩形不相交。
- 验证：biome format / format:check / typecheck、前端 46 文件 384 单测、Python 104 单测、build 全绿；部署 9999 后 `verify-backfill-ui.mjs` 全 PASS、无运行时异常；更新 `BEHAVIOR.md` 与 `tools/verify/README.md`。施工清单 `docs/dev/113-backfill-round.md` 已删除。未改版本号、未 push。

### 第一百一十四轮：补档消除轮询强制刷新、遮罩点击不穿透、工具栏 / 卫星图标对齐、多选工具栏响应式、窄屏关闭钮恢复原版

- **消除补档页周期性强制刷新**：`refreshData()` 记录影响 UI 的数据指纹，15s / 60s 轮询数据未变化时不再 `paint()` 重画整页；本地动作与取清单完成（`refreshData(true)`）在数据未变时仍重绘页面与当前弹窗，保证 busy 置灰恢复与进度条状态及时更新。
- **弹窗外点关闭不穿透**：`openDialog` 遮罩改为 `pointerdown` 记录按下起点、`click` 阶段确认目标仍是遮罩后 `preventDefault + stopPropagation` 再关闭，避免窄屏点击外部关闭时穿透点击下层内容；从弹窗内拖到遮罩不误关。
- **工具栏图标对齐原版**：多选入口改为圆角方框（`box`），标签筛选改为 FA solid 双价签（`tags`，viewBox `0 0 576 512`），移动端「更多工具」折叠按钮改为两横 + 两圈（`sliders`）；移除未使用的旧 `filter` / `edit` 导出。
- **导航卫星图标尺寸**：`entry/index.ts` 导航卫星 `<svg>` 去掉写死的 `width/height:1em` 内联样式，由 Stash / 主题的 `.fa-icon` 规则决定尺寸，与其它导航图标一致（实测 17.5×14），移动端不再缩得更小。
- **多选工具栏响应式退让**：`toolbar.ts` 新增 `syncSelectFit()`（resize、多选态更新、计数变化后调用）与 `.is-select-tight` / `.is-select-wrap`：横向空间不足时先隐藏右侧网格 / 列表视图切换并取消 90px 预留、搜索与多选条保持单行（多选条保自然宽让搜索先缩）；隐藏视图后仍放不下时再把多选条整行换到第二行。≤560px 原「更多」移动布局保留。
- **窄屏详情关闭钮恢复原版**：删除 ≤640px 详情头部 `padding-top:40px`，恢复 14px 头部 padding 与封面原布局；关闭钮固定弹窗右上角 6px，位于封面与弹窗外框之间并轻压封面右上角约 18×18。
- 验证：前端 46 文件 384 单测、typecheck、format:check、build 全绿；部署 9999 后 `verify-backfill-ui.mjs` 全 PASS（新增：卫星图标与其它导航图标同尺寸、三枚工具栏图标、无变化轮询不重建 DOM、遮罩点击不穿透下层、窄屏详情关闭钮压封面 14–22px 且头部 padding 14px、窄屏多选先隐藏视图单行 / 更窄时换行），无运行时异常；更新 `BEHAVIOR.md` 与 `tools/verify/README.md`。施工清单 `docs/dev/114-backfill-toolbar-modal.md` 已删除。未改版本号、未 push。

### 第一百一十五轮：发现页工具栏 / 浮窗 / 详情翻页 / 性别徽章与移动端细节

- **工具栏图标**：多选入口改回原版「笔 + 框」（`ICONS.edit`），全选按钮为空框 / 框 + 勾两态（`ICONS.box` / `ICONS.boxOn`），全选后标题切「取消全选」。
- **关闭钮**：通用弹窗关闭钮保持半透明背景（`color-mix` 72% `--ssd-ui3`），边框与 × 更清晰（`--ssd-hi` 45%、SVG 2.1px）；补档弹窗关闭钮保持 `--bf-sink` 半透明底，边框对比度提升、× 2.1px。
- **移动端多选吸顶**：`syncStickTop()` 只认顶部 `nav.top-nav`，不再把移动端底部 `.navbar` 误算进 `--ssd-stick-top`，滚动时工具条贴顶。
- **标签筛选面板避让**：移植原版 `place()`：`visualViewport`、底部固定导航高度、安全区探针与触屏 20px 余量；下方不足先翻上方 `.is-above`，再不够 `position: fixed` 兜底；列表 / 面板限高并监听 resize / scroll / orientationchange。
- **发现页各 tab 多选动作**：`selectionProfile()` 复刻原版 `selProfile()`（总览关注+订阅、关注已读+订阅、最新已读+订阅、热门仅订阅、发现演员本地有更新关注 / 其他入库、工作室与钻取已读+订阅）。
- **卡片徽章浮窗**：场景卡标签 / 演员徽章复刻原版 hover popover（尖尖箭头、150ms grace、点击不冒泡）；演员浮窗本地演员头像 + 名字排前、非本地排后，本地头像点击跳本地演员详情；重绘时清理孤儿浮窗。
- **场景详情翻页**：补左右箭头（弹窗外侧、窄屏隐藏、边界禁用）、底部按键 / 滑动手势提示与 `n / N` 位置；桌面 ←/→ 键盘，移动端单指横滑 50px + 横向 2 倍纵向阈值并排除封面区域防误触；静默关闭旧弹窗重开相邻场景。
- **演员徽章按性别上色**：场景详情去掉性别小圆点，整颗 `.ssd-pill-performer` 按 `pf-f/m/tf/tm/nb/u` 固色。
- **遮罩防误触**：关闭弹窗的遮罩点击补上起点位移 ≤8px、时长 ≤700ms、忽略键盘点击的守卫。
- 验证：format:check / typecheck / 384 前端单测 / build 全绿；部署 9999 后 `verify-backfill-ui.mjs` 全 PASS（新增：浮窗标签与本地演员头像行、场景详情关闭钮半透明与性别色、桌面箭头 / 提示 / 下一场景不堆叠 / ← 键盘返回、全选空框与勾、各 tab 多选动作、移动端吸顶 / 标签面板底部避让 / 移动端隐藏箭头与横滑防误触），无运行时异常；更新 `BEHAVIOR.md` 与 `tools/verify/README.md`。施工清单 `docs/dev/115-backfill-discover-fixes.md` 已删除。未改版本号、未 push。

### 第一百一十六轮：发现页空闲时停止胶囊轮询（定位控制台请求持续增长）

- **问题定位**：无头 Chrome 抓包对照（`Network.requestWillBeSent` 的 `postData`）确认两路周期请求叠在一起：① 第三方插件 `OCheevsI18n`（O Cheevs I18n，v0.3.0-1）在**任意 Stash 页面**每 30s 发 2 次 `POST /graphql` + 1 次 `GET /plugin/OCheevsI18n/assets/cheevs_data.json`（其 `CHECK_INTERVAL = 30000`；首页 `/` 停留 38s 也复现，与 stashDiscover 无关，NAS 未装或版本不同所以 V2 无此现象）；② `stashDiscover` V3 发现页 `shell.ts::startBackfillCapsulePoll()` 每 15s 固定发 1 次 `backfill_capsule`，叠出截图里的「4 次 POST + 1 次 GET」循环；原版 V2 没有 `backfill_capsule`。另发现 `shell.destroy()` 漏摘 `ssd:backfill-changed` 监听且未置 `active=false`，卸载后旧闭包仍可能响应事件发请求。
- **胶囊按需轮询**：`shell.ts` 去掉固定 `setInterval`，改 `setTimeout` 节流——发现页仅在页面可见、非补档视图且存在活跃下载（`dlActive > 0`）时 15s 轮询；空闲 / 仅暂停不轮询。首次挂载、打开补档开关、页面恢复可见（距上次 ≥15s）、`ssd:backfill-changed` 时刷新；抽出 `applyBackfillCapsuleData()` 并加并发保护；`setView()` 切视图重排定时器；`destroy()` 置 `active=false` 并移除全部兼容 / 可见性监听。
- **补档页回传不重复请求**：`backfill.ts::refreshData()` 成功后派发 `ssd:backfill-changed`（detail 带 capsule），外壳直接应用；删掉 `runAction()` 里多余的重复事件；补档页自身 15s / 60s 轮询不变。
- 验证：format:check / typecheck / 384 前端单测 / build 全绿；部署 9999 后 `verify-backfill-ui.mjs` 全 PASS；新增 `verify-capsule-poll.mjs` 全 PASS（发现页空闲 / 仅暂停 17.5s 内仅 1 次首读，活跃下载 33s 内 3 次，补档页 17.5s 内 capsule 2 次 + list 2 次无外壳重复请求）；实机发现页 40s 抓包首读后再无 `backfill_capsule`，补档页 21s 抓包只有自身 15s 刷新。更新 `BEHAVIOR.md`、`tools/verify/README.md`。施工清单 `docs/dev/116-capsule-poll-quiet.md` 已删除。未改版本号、未 push。

### 第一百一十七轮：发现页 / 场景详情 / 总览多选原版对齐

- **总览标题间距与场景详情分块**：`views.css` 恢复 `.ssd-sec-head` 基线对齐 / `flex-wrap:wrap` / `gap:0.7rem`（actors 行距 1px、计数行高 1.3）、`.ssd-sec-title` inline-flex 基线对齐 / `gap:0.45rem`，总览模块 body 网格 `margin-top:4px`；`dialog.css` 恢复 `.ssd-modal-section` 底部分隔线、`.ssd-modal-acts` 居中、`.ssd-meta-grid` 底部间距、`.ssd-meta-item` / `.ssd-dg-panel` 描边与分组间距（实测动作区到信息标题 33px、描边 1px）。
- **卡片演员浮窗**：`card.css` 恢复演员浮窗纵向布局（头像在上、名称在下）；`shell.ts` 新增 `drillReturn` 与 `openPerformerFromRef()`，本地演员头像点击走发现页演员钻取并记录视图 / 页码 / 滚动位置，`leaveDrill()` 恢复原位置，所有退出钻取路径同步清理或恢复。
- **总览演员小卡多选与动态动作**：`overview.ts` / `performers.ts` 演员小卡开启 `selectable` 并写 `data-perf-rank`；`shell.ts` 新增 `pagePerformerItems()` / `selectAllPerformers()` / `selectAllOverview()` 纳入总览全选；`selectionProfile()` 总览按选中类型动态计算动作（空选显示置灰 订阅 / 忽略；全选混合只给忽略；仅场景 订阅 / 忽略；仅本地更新演员 关注 / 忽略；仅外部演员 入库 / 忽略）。
- **列表模式打勾**：`list.css` 补 `tr.is-selected .ssd-scene-card-check` 背景 / 边框与 `::after` 对勾显示。
- **场景详情演员浮动卡**：新增 `src/ui/cards/performer-card.ts`（96×144 头像框、年龄 / 国籍角标、异步补本地或源站头像、点击新标签打开源站演员页、点击外部 / 滚动 / 关弹窗收起）；`scene-dialog.ts` 传 pill 并阻止冒泡，`shell.ts` 的 `onPerformer` 接线本地 / 源站查询。
- **复选框位置**：`card.css` 场景卡、`views.css` 演员小卡、`backfill.css` 补档卡多选复选框统一移到左上角。
- 验证：format:check / typecheck / 46 文件 384 前端单测 / build 全绿；`verify-backfill-ui.mjs` 全 PASS（新增：总览标题间距 4px 与 baseline、演员浮动卡 96×144 异步头像 / 外点关闭、总览默认动作 / 全选仅忽略 / 场景 / 本地演员 / 外部演员动作、总览演员小卡可全选、场景 / 演员 / 补档复选框左上角、列表模式选中底色与对勾、演员浮窗纵向布局、本地头像进钻取并恢复 scrollY）；`verify-capsule-poll.mjs` 全 PASS；无运行时异常。施工清单 `docs/dev/117-discover-ui-align.md` 已删除。未改版本号、未 push。

### 第一百一十八轮：发现页 / 场景详情 / 补档 / 详情发现 tab 原生对齐（18 项）

- **总览**：模块标题图标居中对齐；「发现演员」共同出演优先（`CoStarBuildOptions.perSource`，总览默认每源 2、按 12 张名额，不足用热门榜补位），共演演员按外部演员归类（仅外部演员 / 入库+忽略）；窗口宽度变化防抖 200ms 重算总览卡片行数（仅宽度 ≥2px 变化，销毁时清理监听）。
- **卡片 / 列表**：演员浮窗名称列等宽；演员小卡复选框 18×18 贴边；全选按钮补 `.ssd-dp-selicon.on` 激活色；列表复选框改左列垂直居中 + 实底 + z-index 10；封面角标先放榜单名次并支持选中避让；预告角标仅总览预告 / 最新-预告显示「N 天后」（新增 `.ssd-overlay-days`），热门与详情 tab 保持「预告」；列表左上角新增字段开关（8 列、localStorage `ssd3:listColumns`、至少一列）；发现页卡片仅封面 / 标题开详情、列表仅封面开详情、标题新标签开源站，多选态任意位置切换。
- **场景详情**：本地演员名字徽章加主题色细描边；演员 / 标签 / 简介去分割线；番号复制补非安全上下文兜底并让值文字变绿；「找资源」/「搜索」搜索时置灰，在 `.ssd-modal-body` 内滚到搜索结果；六张信息值单行截断并带 `title`；新增 `src/ui/dialogs/gallery.ts` 复刻封面轮播 + r18.dev combined JSON / DMM 逐张探测剧照、缓存、进度 / 暂无剧照提示与按钮横滑切换。
- **热门 / 补档**：累计热度英文 `Popular`，范围文案对齐原版；「自某日起…」改成 ▾ 原生下拉叠加 + 日期框 + 日历；补档记录「今天 / 昨天 / 近 7 天」补英文。
- **详情发现 tab**：`src/ui/panel/view.ts` / `panel.css` 工具栏、搜索、标签浮窗、排序、每页、视图、刷新、缩放补 Stash 原生类名并接主题变量；「全部源」移到刷新按钮左侧并统一 34px 高度；状态 / 提示改 `.ssd-panel-state.card` 回退框；场景详情弹窗接入忽略 / 找资源 / 入库；标签与演员浮窗、封面徽章、弹窗复用发现页共享组件。
- 修复首轮回归：总览共演演员卡标记 `rank:0` 保持「外部演员 → 入库 / 忽略」动作；列表复选框 verify 断言同步为新口径（左列垂直居中 + z-index）。
- 验证：format / typecheck / 46 文件 384 前端单测 / build 全绿；部署本地 9999 后 `verify-backfill-ui.mjs` 126 项全 PASS；施工清单已删除，本地 commit。未改版本号、未 push。

### 第一百一十九轮：第 119 轮 UI 复刻与交互修补（12 项；发现 tab 另开）

- **浮窗 / 卡片**：演员浮窗横排 wrap，本地头像在上、名字在下排前，本地与远程名字统一 76px；时长冒号恢复普通数字特性；本地有更新演员头像直接读库内 `/performer/<id>/image`。
- **列表 / 总览**：多选重绘前后恢复滚动位置；列表复选框降到 `z-index:2`，字段栏 / 菜单 / 表头抬高避免透传；字段开关改原生窗格 SVG；总览全选在 rAF 行数裁剪后追算选中态并修正 `selectAll` `on=true`，按钮带色带勾。
- **演员弹窗**：共演 / 热门弹窗去「关注」、恢复头像区底与描边、箭头贴头像两侧、共演 / 热门榜统计文案、三点加载动画；共演仍全列场景。
- **场景详情**：本地演员去细描边、左上角叠半透明关联图标；「找资源」不再把整段搜索区滚到底，只保留 `find-dialog` 最小滚动。
- **热门范围**：新增 `date-range.ts` 移植 V2 自绘范围菜单与日期框 + 月历；`trending.ts` 接入。
- **热区**：发现页卡片空白 / 简介不再手型（简介文本光标），仅封面 / 标题手型；多选态整卡手型。
- **验证**：format / typecheck / 46 文件 384 单测 / build 全绿；部署 9999 后 `verify-backfill-ui.mjs` 全 PASS（新增/同步：演员浮窗同宽横排、列表滚位恢复与 z-index 低于字段栏、共演弹窗无关注 / 有底有边 / 共演统计）；施工清单已删除。发现 tab 工具栏与状态框留待独立任务。未改版本号、未 push。

### 推送前清理：临时文件 / 旧注释 / 死代码（2026-12-22）

- **临时文件**：删除 `docs/dev/` 下 3 份已并入文档的旧施工清单，清掉 `.ruff_cache/`；仓库无未跟踪源码与 `*.orig/*.bak/*.tmp` 残留。
- **死代码**：删除零引用 TS 导出 `fetchBackfillHistory`、`resetBootstrapForTest`、`groupSubscriptionsForDisplay`、`sceneCodeKey`、`uniquePerformerCount`、`computePaged`；清理 `capPerPerformer` / `PerformerSceneGroup` 未用 import，`subscribeSceneById` 去掉多余 `item` 参数。
- **CSS**：删除未使用的 `.sb-hint`、`.hv-risk`、`.sb-empty--sm`、`.ssd-bf-dialog-hint`、`.ssd-perf-pop-follow`、`.ssd-perf-pop`、`.ssd-set-dialog`、`.ssd-set-acts`、`.ssd-studio-group`、旧 `.ssd-dp-range-*` / `.ssd-dp-since-*` 日期控件样式与 `--ssd-radius` / `--ssd-gap`；简化日历头部已无意义的 `:not(...--has-time-select)` 选择器。
- **旧注释**：更新阶段编号、旧日期控件 / 本地演员描边 / 演员浮窗宽度等过时说明；删除 `ssd-set-dialog-box` 无样式挂载类名。
- 验证：`pnpm exec tsc --noEmit --noUnusedLocals --noUnusedParameters` 零告警；CSS 类 / 变量扫描剩余项均为动态拼接类名；`pnpm test`、`verify-backfill-ui` 全绿。

### 第 119 轮补丁：演员浮窗恢复原生流式布局 + 本地演员卡头像修复（2026-12-22）

- **演员浮窗**：删除 `src/css/card.css` 自造的 flex-wrap / 76px 单元格 / 固定名字宽规则，恢复 Stash 原生 `.hover-popover-content`（block、max-width 32rem）与 `.performer-tag-container`（inline-block、margin 5px），头像回归原生 `.image-thumbnail` 100px 高，远程名字与本地名字同基线、间距 10px；消除头像错位、本地名字下方大片空白与无头像名字间距过大。
- **本地有更新演员头像**：`applyCardImage()` 去掉 `!card.isConnected` 提前返回（两处调用都发生在视图挂载前），改为仅判空并补图片失败回退首字；总览「有新发布的演员」6 张与发现演员「本地有更新」24 张头像均直接写库内 `/performer/<localId>/image`，不查源站。
- **验证**：`verify-backfill-ui.mjs` 更新浮窗断言为原生 block / inline-block、头像 100px、本地名底距 ≤12px、远程间距 8–12px；新增总览演员卡与「本地有更新」tab 库内头像断言；门禁全绿、9999 实测多演员混排浮窗与单本地演员浮窗几何/截图核对通过。未改版本号、未 push。

### 第 119 轮补丁 2：列表原生 select-col 表头吸顶 + 多选保留内部滚动（2026-12-22）

- **列表跳到最上面**：列表滚动实际发生在原生 `.table-list.scene-table` 内部（max-height `calc(100dvh - 210px)`），`picker.subscribe` 重绘只恢复 `window.scrollY` 没恢复内部 `scrollTop`；改为同时保存 / 恢复 `.ssd-scene-table` 的 `scrollTop`（实测 420 → 420）与窗口滚动，勾选行不再跳顶。
- **字段行跟随滚动**：`list.css` 的 `.ssd-dp-rows.is-list thead { position: relative }` 覆盖了原生 `.table-list thead { position: sticky; top: 0 }`，改为 `position: sticky; top: 0; z-index: 3`；表头固定在列表滚动容器顶部，行内容在其下滚动。
- **字段开关**：删除表外 `.ssd-list-cols-bar`，按原生 Stash 结构在表头新增首列 `th.select-col`（46px，紧贴「封面图片」左侧）承载 `details` 开关与菜单；图标改原生 `fa-table-columns`（双竖窗格，viewBox `0 0 448 512`）。数据行同步补 `td.select-col`，多选框从封面叠层移入首列垂直居中（20×20，`position:static` 覆盖卡片绝对定位），彻底消除透传与层级问题。
- **验证**：`verify-backfill-ui.mjs` 列表断言改为内部滚动 `scrollTop` 保持 420、窗口 `scrollY` 保持、`thead` sticky 顶差 0、字段开关位于表头 `th.select-col` 且紧贴 `cover_image-head` 左侧、SVG `fa-table-columns` / `0 0 448 512`、多选框在 `td.select-col` 水平垂直居中；全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 3：列表复选框列收窄 + 封面列固定 + 标题字段锁定（2026-12-22）

- **复选框列收窄**：`th/td.select-col` 由 46px 收到 36px（左右 padding 10.5px → 8px，内容宽 20px）；字段开关按钮 25px → 20px，复选框 20px 仍水平垂直居中。
- **封面位置固定**：`th.cover_image-head` / `td.cover_image-data` 显式锁定 `width/min-width/max-width: 160px`；切换其它字段（实测隐藏 tags）时剩余宽度只分给其它列，封面单元格左边界 65px、宽 160px、缩略图 left 79px / 宽 133px 全程不变。
- **标题字段锁定**：菜单中 title 复选框 `disabled` + `.is-locked` 置灰（opacity 0.55、not-allowed），默认勾选、点击无效果；`readListColumns` 与 `writeListColumns` 均强制补回 `title`，旧 / 损坏配置也不会丢标题列。
- **验证**：`verify-backfill-ui.mjs` 新增断言（select-col 宽 30–38；标题 disabled / checked / opacity <0.8 且列仍显示；隐藏 / 恢复 tags 后封面几何与初始完全一致），全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 4：列表复选框右侧空白收窄（2026-12-22）

- `th/td.select-col` 36px → 30px：改为左 padding 8px / 右 padding 2px 的非对称布局，复选框与表头字段开关仍靠左 8px 对齐，右侧只留 2px。
- 封面图从列内居中改为左对齐 + 左 padding 6px（封面列仍锁定 160px）；复选框右边缘到封面图左侧总间距 21.5px → 8px，切换字段时封面几何仍不变。
- `verify-backfill-ui.mjs` 同步断言（select-col=30、复选框左 8 / 右 2、封面间距 8px、切换字段封面几何不变），全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 5：列表封面列恢复居中并自适应完整显示（2026-12-22）

- 封面缩略图恢复在封面列内居中（移除上一版左对齐 + 左 padding）；`td.cover_image-data` padding 0、`text-align:center`，封面 `a` 宽 100%。
- 封面列 160px 宽度全部交给缩略图：列表 `.image-thumbnail` 改为 `width:100%; max-width:100%; height:100px; object-fit:contain; object-position:center`，16:9 / 3:2 原图按比例完整显示不裁切，框内水平垂直居中。
- 仅保留「复选框 / 字段开关」列收窄（`select-col` 30px，左 8 / 右 2）；封面列仍锁定 160px，切换字段时封面几何不变。
- `verify-backfill-ui.mjs` 断言同步为：封面图宽=封面列宽 160、左右边界与列一致、`object-fit:contain`、居中、复选框右到图框 2px；全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 6：场景详情本地演员关联图标内移（2026-12-22）

- `.ssd-pill-link` 定位由 `top:-6px; left:-5px` 改为 `top:-2px; left:2px`，12×12 半透明主题色小关联图标从徽章外移至左上角圆角边框上并向内收（实测相对徽章外框 relL 3px / relT -1px），不再悬在徽章外上方，也不遮挡演员名字。
- `verify-backfill-ui.mjs` 新增场景详情本地演员关联图标探针断言（top/left、相对位置、pointer-events、主题色），全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 7：场景详情本地演员关联图标保持高度左移 4px（2026-12-22）

- 按最新反馈保持 `top:-2px` 高度不变，`.ssd-pill-link` 的 `left:2px` 改为 `left:-2px`（左移 4px）；实测相对徽章外框 `relL -1px / relT -1px`，仍压在左上角圆角边框上。
- `verify-backfill-ui.mjs` 同步断言（`left === "-2px"`、`relL` 允许 -2..0），全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 8：场景详情「找资源」恢复平滑滚动（2026-12-22）

- 修复点击「找资源」仍瞬时跳底：`mountFindSection()` 挂载与重复点击分支的 `input.focus()` 改为 `input.focus({ preventScroll: true })`，不再打断 `revealNode` / `scrollResultsToTop` 的 `behavior:"smooth"` 滚动。
- `verify-backfill-ui.mjs` 新增断言采样弹窗滚动容器 `scrollTop` 帧序列，确认自动聚焦不抢滚动且存在平滑过渡中间帧；全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 9：找资源搜索按钮搜索中状态文案（2026-12-22）

- `find-dialog.ts` 的 `setBusy(next)` 同步切换搜索栏右侧「搜索」按钮文案：搜索中（点击「找资源」自动搜索与手动点击搜索 / 回车）显示「搜索中」，成功 / 空结果 / 失败结束后恢复「搜索」。
- `verify-backfill-ui.mjs` 新增 mock `search` 响应并断言自动与手动搜索的按钮文案切换和恢复，全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 10：累计热度「自某日起…」菜单选中与窗口复用（2026-12-22）

- `date-range.ts`：since 模式下 `openMenu()` 选项补回「自某日起…」，当前项保持 `.on` / `aria-checked="true"`；切到 since 的预填日期按当前相对范围 `days` 计算窗口起点（7/30/365 天前），不再固定取 30 天。
- `shell.ts` `onPopSince()`：比较切换前后 `popularDateAfterFor()`，相同（如近一周 → 同一日「自某日起…」）只 `render()` 保留现有列表与缓存，不触发 `loadDataset("popular", true)`；窗口真有变化才清数据重查。
- 实测 9999：7 天窗口 → since 日期 2026-12-15、30 天 → 2026-11-22，下拉菜单 5 项且「自某日起…」选中，两次切换均未新增请求。verify 全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 11：列表模式空白区域不再显示手型指针（2026-12-22）

- `list.css` 删除 `tbody tr` 全局 `cursor:pointer`，仅保留 `tr.is-selecting` 多选态行手型；非多选态空白处恢复默认箭头，文字处沿用浏览器文本光标，封面与标题链接仍为手型。
- `verify-backfill-ui.mjs` 补充断言（非多选行 / 选择列 / 文本单元格非 `pointer`、封面与标题链接 `pointer`、多选态行 `pointer`），全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 12：总览固定网格与底部分页吸底居中（2026-12-22）

- `toolbar.ts` 新增 `showMode` 能力开关，总览传 `false`：常态与多选态都隐藏「网格 / 列表」切换；`toolbar.css` 在 `.is-no-mode` 下隐藏多选工具栏组并取消 90px 右侧预留，`syncSelectFit` 不再为视图切换计算宽度。
- `pager.ts` 新增 `dock` 选项 → `.ssd-pager.is-dock`；`shared.ts` 场景列表、`performers.ts`、`shell.ts` 演员 / 工作室钻取、`ignored.ts` 与 `panel/view.ts` 详情「发现」tab 的底部分页全部开启；顶部标题行分页保持普通右对齐。
- `pager.css` 复刻吸底条：`position:sticky; bottom:var(--ssd-pager-offset,0px); justify-content:center`，外层 `pointer-events:none`、按钮恢复可点；移动端底部导航高度由新抽出的 `src/ui/sticky-env.ts` 统一写入 `--ssd-pager-offset`（发现页壳与详情「发现」tab 共用；`--ssd-stick-top` 同步迁移）。
- 实测：桌面 / 390 移动端的网格与列表底部分页均居中贴底（移动端位于 49px 底部导航上方），顶部 pager 不动；演员详情「发现」tab 在内容进入视口后同样吸底。`verify-backfill-ui.mjs` 补充对应断言（总览视图切换隐藏 + 桌面/移动网格列表 pager 几何）全量 PASS。未改版本号、未 push。

### 第 119 轮补丁 13：总览常态锁定网格 + 底部分页合并为实心底分段组（2026-12-22）

- `toolbar.ts` 用 `lockMode` 替换上一轮的 `showMode`：总览常态仍显示「网格 / 列表」切换，但网格常亮（`.on` / `aria-pressed=true`），列表不加 `.on`、置灰（`opacity 0.38`、`cursor:not-allowed`）并设 `aria-disabled=true`、`tabIndex=-1`，悬停 `title` / `aria-label` 提示「总览页不支持」（英文 `Not available on Overview`）；锁定态点击直接返回不触发 `onMode`；多选态 `.is-no-mode` 继续隐藏切换并取消 90px 右侧预留。`shell.ts` 给工具栏传 `lockMode: state.view === "overview"`，并在 `onMode` 对总览直接返回，确保不写 `SSD:dp:prefs.mode`；其他页面保持正常持久化。
- `pager.ts` 的 `dock` 模式新增内层 `.ssd-pager-group` 包住首箭头、页码与末页按钮；相邻按钮间插 `.ssd-pg-div`（1px），末页按钮前用 `.ssd-pg-sep`（2px 加粗）；顶部非 dock 分页结构与样式不变。
- `pager.css` 给 `.ssd-pager.is-dock .ssd-pager-group` 单一实心底 `var(--ssd-ui)` + 1px `var(--ssd-line2)` 外框 + 9px 圆角 + 阴影；组内 `.ssd-pagebtn` 统一 34px 高、`border:0; border-radius:0; background:transparent`（当前页保留 24% 主题色高亮）；`.ssd-pg-div` 1×16px，`.ssd-pg-sep` 2×18px `var(--ssd-edge)`。
- `verify-backfill-ui.mjs` 更新总览断言为“网格常亮 / 列表禁用带 title / 点击不写偏好 / 多选隐藏”，底部分页断言覆盖 group 实心底与圆角、按钮无边框、div / sep 数量及 2px 末页分隔线，桌面与移动端均通过。

### 第 119 轮补丁 14：演员卡片跟随工具栏三档 + 演员列表模式（2026-12-22）

- `performers.ts` / `overview.ts`：所有 `.ssd-perf-grid` 写入 `data-csize`，工具栏滑块提示改为「卡片大小」。小档（0）保持现有演员小卡（168px / 移动 140px）；中档（1）沿用演员小卡设计但放大头像 52 / 内边距 12 / 名称 14 / 副文案 12（窄屏收至头像 44），桌面最小列宽 216px 对齐原生最小档；大档（2）改为原生 Stash 演员卡布局 `.is-poster`（2:3 封面 `.ssd-dp-mini-pic` + 底部信息区，圆角 4px，桌面最小列宽 260px，窄屏 `grid-template-columns: 1fr` 一张演员一行）。中档 / 大档复选框 22px（窄屏 26px）与场景卡同大，小档保留 18px。
- 大档卡片元素按我们的关注点重排：封面叠性别图标 + 姓名（最多两行）、副文案（本地 `最新 <日期>` / 共演 `与 某某 +N` / 热门 `N 部作品`）、封面左上角新作 / 共同出演 / 热门榜角标（多选态下移避让复选框）、右上角已关注心标；本地有更新仍直接读库内 `/performer/<id>/image`，共演 / 热门沿用头像补取；`applyCardImage` 兼容小卡头像、大档封面与列表缩略图，点击回传携带当前头像的条目。
- 演员列表模式：发现演员三个子 tab 在 `mode === "list"` 时渲染复刻原生 `.table-list.performer-table` 的 `.ssd-dp-rows.is-list.perf` 表格，首列 select-col 放字段开关与 20px 多选复选框，数据列按子 tab 动态为 图片 / 名称（锁定）/ 性别 / 新作·同场·作品 / 最新 / 共演 / 热门榜；字段开关复用场景列表 `.ssd-list-cols` 与持久化 `ssd3:perfListColumns`；非多选态仅图片 / 名称打开（沿用本地钻取 / 演员弹窗），多选态整行 / 复选框切换，`shell.ts` 的 `pagePerformerItems` 兼容卡片与列表行回读。
- 抽出 `createListColumnsMenu` 共享场景 / 演员列表字段开关逻辑；`verify-backfill-ui.mjs` 新增三档宽度 / 样式 / 复选框 / 封面比例 / 本地头像、演员列表结构 / 字段开关 / 多选、移动端大档单列断言全部通过。

### 第 119 轮补丁 15：演员中档改为大档缩小版 + 演员列表别名（2026-12-22）

- `performers.ts`：中档从 `.ssd-dp-mini.is-md` 改为 `.ssd-dp-mini.is-poster.is-sm`，与 大档共用原生演员卡布局（2:3 封面 `.ssd-dp-mini-pic` + 底部性别图标 / 姓名 / 副文案 + 角标 / 心标 / 复选框），不再渲染旧横排小卡；三档仍按 `ctx.csize`（0 / 1 / 2）切换，本地有更新三档继续读库内 `/performer/<localId>/image`。
- `views.css` / `mobile.css`：`.ssd-perf-grid[data-csize="1"]` 桌面 `minmax(225px, 1fr)` 对齐原生演员卡最小档；`.is-poster.is-sm` 同比收小 padding / 名称 15px / 副文案 12.5px / 角标 / 心标 / 控件内距；删除全部 `.is-md` 旧样式；≤760 中档与大档同样单列（`minmax(0, 1fr)`），保持 26px 复选框、2:3 封面；小档不受影响。
- 演员列表模式新增「别名」列（名称之后、可开关、默认显示），字段键 `aliases`，空值显示 `—`，多个别名 `, ` 拼接、`title` 放全量；`list.css` 表体、列宽与省略规则同步补齐。
- 别名数据零新增请求：`box.ts` 的 `PERFORMER_FIELDS` 追加 `aliases`，热门演员榜首屏原有 `queryPerformers` 一次取回；`SourcePerformer` / `normalizePerformer` / TPDB 转换补 `aliases`；`performerPortraits` 原 `findPerformer` 批查改取 `{images{url} aliases}` 并返回 `{ image, aliases }`，共演列表的补图与别名共用这一条请求；本地库复用已有 `localPerformerRows()` 的 `aliases`，随 `perfLib` 写 IndexedDB；`shell.ts` 新增 `performerAliases` 缓存与 `performerSideInfoFor`（原 `performerImagesFor`），`view-data.ts` / `context.ts` 改为 `performerSideInfo` 并给 `PerformerItem` 加 `aliases`。
- 测试：`source-layer.test.mjs` 断言热门演员仅 1 次请求且 query 含 `aliases`、`performerPortraits` 单请求同时返回头像与别名、TPDB 零请求；`verify-backfill-ui.mjs` 更新演员中档断言（`is-poster is-sm` / 2:3 / 宽度介于小档与大档 / 桌面约最小档）、移动端中档单列、演员列表表头与字段含「别名」、别名单元格非空 / 列宽 / 开关持久化，全部通过。

### 第 119 轮补丁 16：三档尺寸再校准 + 本地演员列表更多详情列（2026-12-22）

- 三档层级重新校准：大档（2）`.is-poster` 采用原生演员卡最小档规模（桌面 `minmax(225px, 1fr)`，实测约 235px；名称 15 / 副文案 12.5 / 信息区 `6px 11px 0` / 控件内距 7px；窄屏单列一张演员一行）；中档（1）`.is-poster.is-sm` 在大档基础上再缩小一档（桌面 `minmax(180px, 1fr)`，实测约 194px；名称 13.5 / 副文案 11.5 / 信息区 `5px 9px 0` / 控件内距 6px；窄屏 `repeat(2, minmax(0, 1fr))` 两列）；小档（0）不变；中 / 大档复选框仍 22px（窄屏 26px），移动端多选角标按 26px 复选框顺延。
- `stash.ts` `localPerformerRows()` 在同一次 `findPerformers(filter:{per_page:-1})` 请求的选择集追加 `gender birthdate country height_cm scene_count`，不新增请求；`LocalPerformerRow` 与 `view-data.ts` 的 `LibraryPerformers.meta`、`LocalPerformerMeta`、`PerformerItem` 字段同步扩展；`shell.ts` 新增 `perfLibMeta` 状态与 `perfLib.meta` 读写（旧缓存无 meta 时回退空并重新校验本地库），`context.ts` 增加 `libMeta`。
- 本地有更新列表新增 出生 / 年龄 / 国家 / 身高 / 作品 五列（国家两位代码本地化显示、年龄按本地出生日期计算周岁、作品取本地库 `scene_count` 区别于「新作」；空值 `—`；全部可由 `ssd3:perfListColumns` 字段开关控制）；`performerTable` 加 `is-local-rich` 类以便本地宽表单独设定 `min-width: 1180px`，并压缩名称 / 别名 / 共演列宽与新增列宽 / 省略 / 居中规则。
- `list.css` 演员列表缩略图由 `object-fit: cover; object-position: top` 改为 `object-fit: contain; object-position: center`，三个 tab 的列表头像均自适应完整显示、不裁切。
- 测试：`verify-backfill-ui.mjs` 断言更新为大档 225 档（实测约 235）/ 中档约 194 / 移动端中档 2 列大档 1 列；本地列表表头与字段列表包含 11 列（图片/名称/别名/性别/出生/年龄/国家/身高/新作/作品/最新）、出生/年龄/国家/身高/作品均有值、图片 `contain` 居中且尺寸撑满容器、别名与 latest 开关持久化仍通过。

### 第 119 轮补丁 17：演员列表头像去盒子 + 国家列居中（2026-12-22）

- `list.css` `.ssd-perf-row-pic` 隐藏封面列盒子底色与圆角（`background: transparent; border-radius: 0`），保留 110×100 容器与 `object-fit: contain` 居中不裁切。
- 演员列表「国家」表头与单元格值水平居中（`th.country-data, td.country-data { text-align: center }`），保留 78px 最大省略宽度。
- 测试：`verify-backfill-ui.mjs` 本地演员列表断言增加封面容器背景透明与国家列 `text-align: center`。

### 第 119 轮补丁 18：关注轮询后台驱动 + 跨设备共享角标（2026-12-22）

- 后端新增共享状态 `follow-badge.json` / `follow-owned.json` 与 `follow_badge_get` 操作：按前端同口径（窗口 / 预告 / 已读 / 忽略 / 已入库 / 多关注累加）计算未读；meta rev、catalog rev 或 owned 缓存变化时即时重算，所有设备 / 浏览器打开页面读到同一份快照。
- 后端新增 `backend/follow_worker.py`（`run_follow_worker`）：跨进程文件锁单实例、按需非阻塞拉起、每 6 小时到点执行源刷新，无关注时写 0 并记计时，失败 5 分钟重试。
- `sync_fetch`（perf 选中源成功）成功后调用 `_follow_handle_sync` 重算并写入 `lastAt=now` / `nextAt=lastAt+6h`，同时返回 `badge`；手动刷新、手动重建、静默后台更新都会重置 6 小时计时。
- 前端 `follow-poll.ts` 移除浏览器本地镜像拉取与 6h 节流，改为 `follow_badge_get` + 应用后端快照；入口任意页面（含发现页）打开都同步一次；`mirror-data.ts` / `doRefresh` 透传并应用 `sync_fetch` 返回的 `badge`；删除 `setDiscoverActive` 与 `pollDue/nextPollState`。
- 测试：新增 `tests/python/test_follow_badge.py` 14 项（未读口径、共享快照、meta 变化即时重算、切源清计时、`sync_fetch` 重置计时并返回 badge、手动刷新顺延 nextAt、worker 6h due 判定、无关注写 0、单实例锁、按需拉起、worker once）；`tests/unit/core/poll.test.mjs` 改为状态/后端快照归一化测试。

### 第 119 轮补丁 19：设置页网络状态「关注轮询」显示真实轮询耗时（2026-12-22）

- 后端 `follow-badge.json` 增加 `lastMs / lastOk / lastPollAt`；worker 的 `_follow_poll_now` 对无关注、无源失败、拉源站失败 / 成功均计时并写入共享角标，`follow_badge_get` 透传给前端；`_follow_recompute` 保留已有计时字段。
- 前端 `BackendBadge` 归一化新增三字段；`applyBackendBadge` 调用 `recordNetworkSide("followPoll", lastMs, lastOk, lastPollAt)`，`at` 使用后端轮询时间而非本机读取时间。
- 设置页「网络状态」关注轮询侧项：无真实记录显示 `—` 且不标失败；有记录显示耗时，悬停 `title` 提示「上次轮询：N 分钟/小时前 · 成功/失败」或「尚未轮询」。
- 测试：Python 补 2 项（成功/失败计时与共享返回，总 120）；前端 `poll` 归一化与 `network-stats` 侧项时间戳断言（总 384）；更新 `docs/BEHAVIOR.md`。

### 第 119 轮补丁 20：共演头像 coAvatar 缓存 + 近期热门原榜缓存 + 三围数字解析（2026-12-22）

- 共演头像对齐原版 `coAvatar`：`box.ts` 的 `performerPortraits` 改为返回 `{ info, failed }`，单条 `findPerformer{images{url} aliases}` 批查（96 位/批）同时补头像与别名；失败分块写入 `failed`，不再冒充「源站无头像」。`shell.ts` 头像缓存改新键 `ssd3:<endpoint>:coAvatar`（family `coAvatar`），只接受 12h 新鲜期内数据，兼容读取旧 `ssd3:<endpoint>:portraits` 迁移；单源最多 200 条淘汰最旧；会话级 `portraitAsked / aliasAsked` 避免源站无头像 / 无别名演员在排序变化或重绘时重复查，失败分块撤销已问标记；同源补图请求串行以免并发重绘重复发批；`view-cache.ts` 增加 `delete(key)`，手动刷新 / 重建镜像成功后作废头像缓存（内存 + IDB）。
- 近期热门对齐原版浏览器 IDB 缓存：确认原版是 `ssdDiscoverCache/cache` 的 `trending` 家族（非服务端分块，12h 新鲜 + 7d 陈旧 SWR），缓存按 host 存源站原榜、偏好本地裁剪。`view-data.ts` 新增 `trendingRaw(host)` 返回未过滤未排名的原始 `SceneItem[]`，并导出 `shapeSceneDataset(dataset, options)`；`domain/rank.ts` 新增 `rankScenePreferences` / `normalizeCodeKey` 按当前性别偏好 + 番号去重本地排名并保留原榜名次；`shell.ts` 将 trending 缓存键改为 `ssd3:<host>:trending`（不带性别 / 去重后缀），写缓存存原始榜，`state.trending` 与预填由原始榜按当前偏好 shape，`applyGenders` 清掉 trending 预填以便用原榜缓存重算而不重查源站。
- 演员入库预览三围：源站 `band_size / waist_size / hip_size` 是数值字段（已用 javstash 实测返回 Int，`cup_size` 为 String），旧 `text()` 只认字符串导致仅剩 `F`。`box.ts` 新增 `scalarText` 用于三围解析（数字 / 字符串都转文本），`measurementsOf` 拼接口径不变，修复后如 `90F-56-88`。
- 测试：`source-layer.test.mjs` 覆盖 `performerPortraits` 新返回结构、失败分块 `failed`、TPDB 零请求、数字三围解析；`rank.test.mjs` 覆盖同一原榜不同性别偏好/番号去重本地裁剪与名次跳号；`view-cache.test.mjs` 覆盖 `delete`。门禁 format/typecheck/lint/unit/build 全过；部署后 `verify-backfill-ui.mjs` 全量 PASS；无头 Chrome 实测 IDB 已生成 `ssd3:<endpoint>:coAvatar`、`ssd3:<endpoint>:performerAliases` 与 `ssd3:javstash.org:trending`（100 条、未排名原始榜）。

### 第 119 轮补丁 21：加载中状态背景补齐 + 宽屏工具栏底框收紧 + 多选视图切换并入居中（2026-12-22）

- 加载态：`shared.ts` `loadingBox()` 默认文案由「正在取数…」统一改为「加载中…」（全仓已无「正在取数」）；`shell.css` `.ssd-dp-state` 恢复原版底框（flex 纵向居中、gap 0.7rem、圆角 12、`--ssd-bg2` 底、`--ssd-line2` 1px 边框、13px 字），热门演员榜 / 共演弹窗 `.ssd-dp-modal-scenes .ssd-dp-state` 补回原版 `padding: 18px 0`，加载三点脉冲动画现在带背景与边框。
- 宽屏布局：`shell.css` `.ssd-dp-page.is-wide .ssd-dp-toolbar` 改为 `align-self: center; width: fit-content; max-width: 100%`，底框紧贴工具内容不再横向铺满；补 `.ssd-dp-searchwrap` 宽度（常态 280px / 多选态 240px）避免 `fit-content` 把搜索框按原生输入宽缩到 193px；保留 `border-bottom-color: transparent`。实测 1440 宽屏下工具栏宽约 741、内容居中 delta 0。
- 多选工具栏：`toolbar.css` 取消 ≥561px 下 `.ssd-dp-tools` 绝对定位靠右与 `padding-right: 90px` 预留，视图切换「网格 / 列表」回到 flex 文档流紧跟动作按钮右侧，整组统一居中；`toolbar.ts` `syncSelectFit` 改为按内联 viewtoggle 宽度 + 左右 padding 计算，空间不足仍先 `.is-select-tight` 隐藏视图切换、再 `.is-select-wrap` 换行；总览 `.is-no-mode` 保持隐藏 tools。
- 测试：`verify-backfill-ui.mjs` 的 iPad mini 多选断言（viewtoggle 紧邻删除按钮右侧 gap 8、整组居中 delta 0、`position: static`、`padding-right: 10px`），680 隐藏视图切换与更窄换行断言保持 PASS，全量回归 PASS；无头 Chrome 实测宽屏工具栏底框 741px 与内容贴合居中、注入 `.ssd-dp-modal-scenes .ssd-dp-state.is-loading` 计算样式为背景 `rgb(40, 54, 64)`、1px 边框、flex 纵向、18px 0 内边距、三点 `ssd-dp-pulse`。

### 第 119 轮补丁 22：多选工具栏按宽屏布局分流 + 移动端宽屏「更多」保持第一行（2026-12-22）

- 多选布局分流：`toolbar.css` 恢复非宽屏多选原版右对齐（≥561px `padding-right: 90px`、`.ssd-dp-tools` 绝对定位 `right: 10px` 垂直居中），仅在 `.ssd-dp-page.is-wide` 且 ≥561px 覆盖为 inline 居中（`padding-right: 10px`、`position: static; transform: none`）；`toolbar.ts` `syncSelectFit` 按 `.ssd-dp-page.is-wide` 分流宽度公式（宽屏按内联视图宽度；非宽屏按原 80px 预留），退让仍为先隐藏视图切换、再换行。
- 移动端宽屏修复：`shell.css` 宽屏搜索框固定宽度（常态 280 / 多选态 240）只作用于 ≥561px 且未 `.is-collapsed` 的工具栏；≤560 收起态不再锁宽，搜索 + 标签 +「更多」回到同一行，多选条仍独占第二行。
- 测试：`verify-backfill-ui.mjs` iPad mini 断言分拆为非宽屏右对齐（`padRight 90px`、`toolsPos absolute`、视图切换右侧 inset 11、左侧居中 delta 0）与宽屏 inline 居中（gap 8、center delta 0、`padRight 10px`、`toolsPos static`）；新增 390 宽屏布局 collapsed 正常 / 多选态「更多」同第一行、多选条第二行断言，全量 PASS；无头 Chrome 实测 390 宽屏正常 `tbH 50`、多选 `tbH 92`，1440 非宽屏多选右对齐、宽屏多选居中与常态工具栏收紧均符合。

### 第 119 轮补丁 23：窄屏宽屏工具栏回落 + 热门子 tab 整行铺满（2026-12-22）

- 窄屏宽屏回落：`shell.css` 将 `.ssd-dp-page.is-wide .ssd-dp-toolbar`（`align-self:center / width:fit-content / border-bottom-color:transparent`）收进 `@media (min-width:561px)`；`<561px` 不命中未限定媒体的宽屏工具栏规则，工具栏恢复默认满宽、可见底边与默认对齐（页面宽屏自身 padding 差异不变，工具栏占满页面内容宽）。收起态搜索框固定宽度规则此前已限定 `min-width:561px`，无需额外 JS。
- 热门子 tab 铺满：`shell.css` 的 `@media (max-width:760px)` 增加 `.ssd-dp-headrow > .ssd-dp-subhead { flex:1 1 100%; width:100%; min-width:0 }`；此前 subhead 作为 `headrow` 的 flex 子项只按内容宽撑开，内部 `width:100%` 的 `subtabs` 相对内容宽而非整行，累计热度追加范围控件后子 tab 仍偏窄。修复后 390 宽下 head / tabs 同宽 352，两个子 tab 各 169 等分，累计热度时范围下拉与更新时间换到第二行，无横向溢出。
- 测试：`verify-backfill-ui.mjs` 新增 390 宽「宽屏 <561 工具栏与未开启宽屏同满宽 / 同底边 / 同对齐」对比断言（多选态重打 is-wide 确保覆盖宽屏多选），新增热门近期 / 累计两档 `subhead == subtabs`、双 tab 等分与累计热度范围控件下移断言；全量回归 PASS。

### 第 119 轮补丁 24：iPad mini 演员卡中档列数增加（2026-12-22）

- 问题：768 宽下发现演员网格宽约 710px，大档 `minmax(225px,1fr)` 为 3 列，中档 `minmax(180px,1fr)` 因 4×180+3×12=756 > 710 也只能排 3 列。
- 修复：`views.css` 增加 `@media (min-width:761px) and (max-width:900px)` 中档覆盖，最小列宽改为 `160px`（大档不动）；768 实测大档 3 列约 228.7px，中档 4 列约 168.5px，900 下大档 3 列 / 中档 4 列，桌面与 390 窄屏规则不受影响。
- 测试：`verify-backfill-ui.mjs` 新增 768×1024 大档 3 列、中档列数比大档多 1~2 列断言；全量回归 PASS。

### 第 119 轮补丁 25：场景弹窗字重 / 卡片默认角标悬停与列表 / 关注页双勾与组距（2026-12-22）

- 场景详情弹窗核对原版 2.10.1 后补齐字重：`dialog.css` `.ssd-meta-value 500`、普通 `.ssd-pill 500`、演员 `.ssd-pill-performer 600`；`.ssd-dg-label` 原已 600，简介保持原版常规 400（不是全部加粗）。
- 卡片悬停隐藏默认角标：`card.css` `.ssd-badges` 加 `opacity .12s` 过渡，`@media (hover:hover)` 下 `.ssd-scene-card:hover .ssd-badges` 淡出，与原生工作室 / 时长角标一致。
- 列表模式默认角标：`scene-card.ts` 导出 `buildBadges`（`SceneBadgeOptions`）供列表复用；`shared.ts::sceneRows` 把含内容的默认角标挂到标题 `td.title-data` 下方 `.ssd-badges.ssd-list-badges`（热门榜 / 最新预告都传 `showRank` / `previewDays`），`card.css` 覆盖为静态横向 `row wrap`、gap 4、margin-top 4、徽章 line-height 15 / padding 0 5 / radius 4（原版 `.ssd-row-badges` 同口径）。
- 关注页：`icons.ts` 新增原版双勾 `checks`，`follow.ts`「全部标记为已读」改用它；`views.css` 把 `.ssd-view-follow` 加入块级流列表，去掉 `.ssd-view` flex gap 与分组 `margin-bottom:12px` 的叠加（组距由约 29.6px 恢复 12px）。
- 验证：`verify-backfill-ui.mjs` 补 4 项断言（弹窗字重 500/500/600/400、卡片悬停默认角标 opacity 1→0→1 与 0.12s、热门榜列表 24 行标题下横向 `#1` 角标、关注页临时 `?ssdUnread=1` 清临时 profile 已读镜像验证双勾路径与 12px 组距）；门禁 + 全量回归 PASS。未改版本号、未发版。

### 第 144 轮：图片查看器半透明遮罩 / 粗环占位 / 按需预取下一张（2026-12-23）

- 遮罩：`.ssd-viewer` 背景由 `0 0 0 / 92%` + `blur(8px)` 最终改为 `rgb(0 0 0 / 65%)` + `blur(6px)`，图片外空白区可透出下层页面。
- 加载占位：每张 `.ssd-viewer-slide` 内新增 `.ssd-viewer-spinner`（52px / 5px 粗环旋转动画）与 `.ssd-viewer-error`（失败文案）；slide 维护 `idle / loading / loaded / error` 状态，加载中图片透明且不可点，加载完 `opacity:1`，失败隐藏转圈并显示「图片加载失败」。
- 按需加载 / 预取：`<img>` 初始不设 `src`；`ensureLoaded(i)` 被当前页调用时才赋 `src`；当前页 load / error 后 `prefetchNext(i)` 只加载 `i + 1` 一张，且要求 `index === i`、非 dragging；不预取上一张；拖动中不预取，吸附结束后由 `activateCurrent()` 补下一张。
- 图片尺寸：`.ssd-viewer-image` 显式 `width:auto; height:auto; max-width:100%; max-height:100%`，小图按实际尺寸展示、大图不超出窗口宽高。
- 验证：`verify-performer-avatar-viewer.mjs` 补充 6 项断言（半透明 65% + blur 6px、仅当前 + 下一张有 `src`、第 3 张显示 52px / 5px 粗环、小图实际尺寸、翻到第 2 张后仅预取第 3 张），共 27 项 PASS；`verify-scene-viewer.mjs` 29 项 PASS；`pnpm lint / format:check / typecheck / test:unit / build` 通过并部署。未改版本号、未发版。

### 第 143 轮：外部演员头像查看器 + 入库预览头像序号（2026-12-23）

- 图片查看器：`ImageViewerOptions` 新增 `onClose(index)`；关闭时按当前 `scrollLeft / clientWidth` 计算最后停留下标（避免平滑滚动中索引滞后），先清理 DOM / 监听 / 焦点再回调。
- 外部演员弹窗（`shell.ts::openPerformerModal`）：记录 `currentAvatarUrl`；点击头像区打开查看器，使用 `avatarUrls` 与当前 `avatarIdx`，关闭回调 `showAvatar(index)` 同步弹窗头像、左右箭头禁用态与 `n/N` 计数；再次打开从当前张开始；`＋ 加入库` 用同步后的 `avatarUrls[avatarIdx]` 并传 `imageIndex / imageCount`；弹窗关闭时兜底 `closeImageViewer()`；`.ssd-dp-pfpic img` 加 `cursor: zoom-in`。
- 演员入库预览：新增 `performerImageFieldText(url, index, count)`，值列显示 `域名 · n / N`（如 `localhost:9999 · 6 / 12`）；`PerformerImportOptions` 增加 `imageIndex / imageCount`，未传时从 `detail.images` 去重反查当前头像下标；`performerCreate / performerUpdate` 写入所选第 6 张头像。
- 验证：新增 `tools/verify/verify-performer-avatar-viewer.mjs`（21 项 PASS，mock 12 张头像与 `performerCreate` 捕获）：共演弹窗 1/12 → 查看器翻到 6/12 → 关闭同步弹窗 6/12 → 重开定位 6/12 → Esc 只关查看器 → 入库预览头像行 `localhost:9999 · 6 / 12` → 提交 `image` 为第 6 张；既有 `verify-scene-viewer.mjs` 29 项 PASS；`pnpm typecheck / test:unit / build` 通过（45 文件 388 测试）并部署。未改版本号、未发版。

### 第 142 轮：场景详情图片查看器（2026-12-23）

- 新增 `src/ui/dialogs/image-viewer.ts`：参考 binge `ImageLightbox` 的全屏图片查看器；横向 scroll-snap 轨道，支持左右箭头、鼠标 / 触屏 pointer 拖动翻页、底部 `n / N` 页码、右上角关闭按钮、点击图片外空白关闭；键盘 Esc / ← / → 挂在 window capture，先于场景弹窗消费，避免误关或误翻下层场景；关闭时清理监听并归还焦点；场景弹窗销毁时兜底关闭当前查看器。
- `src/ui/dialogs/gallery.ts`：场景详情封面 / 剧照 hero 加可点击光标，点击以当前 `state.images` 与 `state.idx` 打开查看器；跳过左右按钮 / 查找剧照按钮点击，触屏横滑切图后 400ms 内屏蔽合成 click，避免误开。
- `src/css/dialog.css`：新增 `.ssd-viewer-*` 全屏深色模糊遮罩、隐藏滚动条、slide contain 居中、图片圆角阴影、左右箭头 / 关闭 / 计数与 ≤720px 尺寸；层级 `100000` 高于场景弹窗 `99999`；轨道 `touch-action: none` 由统一 pointer 拖动处理触屏划动。
- 外部演员弹窗（共同出演 / 热门演员榜）：现状是 `detail.images` 多张头像已在弹窗内提供左右翻页；本轮未接入查看器，待确认是否复用同一查看器给头像放大查看。
- 验证：新增 `tools/verify/verify-scene-viewer.mjs`，无头完成封面打开查看器 / 全屏与层级 / 页码 / 箭头 / 鼠标拖动 / 触屏划动 / 键盘 / 点图片不关 / 点空白关闭 / 右上角关闭 / Esc 仅关查看器，29 项 PASS；`pnpm typecheck / test:unit / build` 通过并部署。未改版本号、未发版。

### 第 132 轮：演员排序文案简化 + 关注演员详情读缓存 + 查看全部（2026-12-22）

- 发现演员排序文案：`shell.ts` `performerSortOptions` 文案精简为「年龄 ↑ / 新作数 ↓ / 最新作品 ↓ / 作品数 ↓」「同场次数 ↓ / 最新作品 ↓ / 共演人数 ↓」，热门演员榜默认项改为「原榜顺序」；排序键与逻辑不变。
- 关注演员「详情」：`views/follow.ts` `openPerformer` 改为 `ctx.onOpenPerformerScenes(performer, group.items.slice())`，复用关注镜像窗口内场景直接开普通本地演员钻取，不再调用 `onOpenPerformer` 触发源站 `performerScenes` 查询（含窗口外作品）。
- 关注分组尾部：展开且过滤后条目数超过 `ctx.perPage` 时追加原版 `.ssd-dp-fgrp-more`（「仅显示前 N 部，还有 M 部・查看全部 →」），点击进入该演员钻取；`css/follow.css` 补原版单行省略与强调色链接样式。
- 验证：`verify-backfill-ui.mjs` 增加关注详情无 `queryScenes` 请求断言、超每页分组尾部「查看全部」文案与点击断言，以及三子 tab 简化文案精确断言；全量回归 PASS。

### 第 141 轮：工具栏排序下拉按视图收敛 / 关注页未读排序（2026-12-23）

- 原版核对：`discover.js` 排序下拉始终生成 7 项，`unreadSortAvailable` 对热门、最新-预告且关闭预告统计返回 false；关注页渲染只对 `unread` 执行 `sortItems(list, "unread", "follow")`，其余选项不改组内顺序，行为上只有默认日期倒序和未读场景两种有效；`hot` 是「保持传入顺序」，只有热门榜单有源站位次语义。
- 排序可用性：`shell.ts` 新增 `sortUnreadAllowed / sortHotAllowed / effectiveSortFor / sceneSortOptionKeys`；热门 tab 仅显示 `hot` 并隐藏 `unread`，其他页面隐藏 `hot`，最新-预告在未开启「预告也计入统计」时隐藏 `unread`；不可用历史值按原版回退（热门 `hot`、预告 `date-asc`、其余 `date-desc`）。`toolbar.ts` 删除 `sortUnreadDisabled` 与禁用 option 逻辑，`sceneSortOptions` 改为按白名单生成。
- 关注页排序：`sortable` 纳入 `follow`，下拉仅给「发布日期 ↓ / 未读场景」，默认 `date-desc`；`onSort` 切换时调用 `rebuildFollow(false)` 重排组内场景并保留 `followSeq` 组顺序；关注页排序不写入 `SSD:dp:prefs.sort`，刷新回 `date-desc`，不影响其他页面。
- 钻取排序隔离：`sortByView.drill` 作为钻取页独立排序槽，进入时继承来源页当前排序、离开 / 切 tab 清除，防止关注页钻取改排序串回关注页。
- 回归脚本：`verify-backfill-ui.mjs` 增加关注页两项排序 / 默认 `date-desc` / 会话内切未读不写偏好 / 刷新回默认断言，更新热门为隐藏 `unread` + 保留 `hot`，钻取断言 `unread` 存在且 `hot` 隐藏；修复 `favorite / not-favorite` 子串判断笔误（`not-favorite` 不会被误判为含 `favorite`）。
- 验证：`pnpm typecheck / test:unit / build` 通过并部署；无头定向核对通过（关注两项默认 date-desc、刷新回默认、未读切换后组内重排且组顺序冻结、偏好 `sort=title` 时关注仍默认日期倒序、关注钻取排序不串回、热门/其他页/钻取/最新预告隐藏项符合）。全量 `verify-backfill-ui.mjs` 走到了演员列表后既有「底部分页居中 `centerDelta=8`」环境断言阻断，未改版本号、未发版。

### 第 140 轮：关注组展开避让顶栏 / 仅本地演员可关注核实 / 颜色全面交主题（2026-12-23）

- 关注页组头贴顶：`shell.ts::stickGroupTop` 复刻原版偏移计算，`--ssd-stick-top`（固定顶栏高度）叠加吸顶工具栏 / 原生 toolbar 的 bottom，再留 8px 后滚动；折叠不滚动，展开手风琴单开时组头不被顶栏压住。
- 仅本地演员可关注：删除 `src/domain/follow-batch.ts` 与单测及未使用的 `context.onToggleFollow` / `togglePerformerFollow`（场景批量关注旧路径）；`batchFollowSelected` 只处理有 `perfLibLocal` 映射的本地演员并写入 `localId`；`togglePerformerFollowCard` 在本地映射缺失时拒绝写入。确认卡片快捷关注、列表关注列、演员钻取关注、收藏导入均只作用于本地演员，外部演员只有入库路径。
- 颜色全交主题：回退第 139 轮封面年龄 / 演员名 `--ssd-hi` 强制色与列表 favorite 红心 `!important`，恢复原生 `performer-card__age` / `performer-name` / `favorite` / `not-favorite` 类名由当前主题上色（主题把 favorite 红心覆盖成粉色即按主题走）。
- 文档：`docs/BEHAVIOR.md` / `CHANGELOG.md` 统一关注资格口径：只有本地演员可关注、外部演员只有入库一个路径。
- 验证：门禁 + 部署后关注组展开贴顶 / 本地关注 / 主题颜色定向核对，回归脚本不再断言年龄色等于名称色或固定红心颜色；未改版本号、未发版。

### 第 139 轮：中/大卡封面年龄跨主题与演员名同色 / 当前主题兼容（2026-12-23，颜色修复已由第 140 轮全部回退）

- 封面年龄 / 演员名：曾统一 `var(--ssd-hi)` 并压过原生 `.performer-card__age`、列表红心补 `!important` 压过主题 `.favorite`；已全部回退，颜色交给原生类名与主题。
- 回归脚本：保留兼容当前主题重写 FontAwesome `data-fx-vb` 及隐藏原生计数徽章时的合成 hover 验证；年龄色 / 红心颜色精确断言已回退。

### 第 138 轮：本地演员直读库内映射 / 关注页头像 / 补充共演中性角标 / 封面年龄色（2026-12-23）

- 本地档案直读：`shell.ts` 删除 `drillLocalCache` 与 `data.performerLocal()` 调用，新增 `libraryLocalInfo()` 直接由 `state.perfLibLocal / perfLibAliases / perfLibMeta` 拼 `PerformerLocalInfo`；库内映射未就绪时 `ensureDrillLocal()` 触发 `ensurePerformerLibrary()`，加载完成在 `.finally` 重绘演员钻取 / 关注页；场景详情弹窗本地演员 `loadInfo` 的年龄/国家改直读 `state.perfLibMeta`；`view-data.ts` 删除 `performerLocal()` 接口实现与 `findPerformerById` 导入。
- 关注页头像：`follow.ts::avatarNode(group, ctx)` 优先用 `group.performer.localId` 或 `ctx.libLocalIds` 拼本地 `/performer/<id>/image`，失败最终回退首字母；`ensurePerformerLibrary().finally` 为 `view === "follow"` 补重绘。
- 补充共演角标：`coBadgeOptions()` 对 `fallback` 返回 `badgeKind: "co-plus"`，`views.css` 增加 `.ssd-dp-mini-badge.co-plus` 中性色样式（中/大卡为中性深底白图标，小卡为中性半透明），沿用双圆相交 SVG + 同场数字；旧「共同出演 / 补充共演」文字徽章无调用点。
- 封面年龄：`.ssd-mini-meta-age` 颜色改为演员名色 `var(--ssd-tx)`。
- 验证：`verify-backfill-ui.mjs` 增加关注页本地头像、补充共演中性角标（有样本时）及旧文字徽章清零断言；门禁 + 部署后全量回归 180 项 PASS。未改版本号、未发版。

### 第 137 轮：演员钻取性别行对齐 / 列表关注可点与亮色 / 共演角标与总览统一 / 封面国旗对齐（2026-12-23）

- 演员钻取：`shell.ts::fillGenderLine` 各段改 span（`.ssd-dp-pfpart` / `.ssd-dp-pfsep`），`views.css` `.ssd-dp-pfgender` 改 flex 垂直居中 + 折行，修复「女」后年龄/生日文字偏下。
- 演员列表：`list.css` `.ssd-perf-strong` 加 `color: var(--ssd-fg)`（名称值色）；关注列爱心改 `<button>`，阻止行点击并调用 `onToggleFollowPerformer`，成功重绘、失败回滚、切红/白心样式，补 button 复位与 disabled/focus/hover；删除已无调用的 `.ssd-perf-row-heart`。
- 共同出演角标：`CO_BADGE_ICON` stroke-width 2.2，`views.css` `.has-ico` gap 2px、SVG 18×11；新增 `coBadgeOptions()` 统一发现演员与总览页的「双圆相交 + 同场数」角标（小/中/大卡均使用），总览页与发现页共用 `ctx.csize` 布局；旧「共同出演 / 补充共演」文字徽章调用点移除。
- 封面国旗：`.ssd-mini-meta-flag .performer-card__country-flag` 重置 `position: static; inset:auto; margin:0`，参与 `.ssd-mini-meta` flex 行，与年龄垂直居中并靠右下角。
- 验证：`verify-backfill-ui.mjs` 增加性别行居中、国旗位置/与年龄中心对齐、列表亮色与关注按钮点击切回、共演角标尺寸/粗细/间距与总览角标断言；门禁 + 部署后全量回归 179 项 PASS。未改版本号、未发版。

### 第 136 轮：演员原生类名 / 共同出演角标 / 列表关注列与加粗 / 标签筛选范围 / 钻取缓存修复（2026-12-23）

- 演员中/大卡：封面年龄加单位「岁」；国旗改用 Stash 自带 `fi fi-<cc>`（`performer-card__country-flag`），不再依赖 flagcdn；卡片根加 `performer-card grid-card card`，封面加 `thumbnail-section`、头像加 `performer-card-image`、主体加 `card-section`、名称加 `card-section-title flex-aligned`、名字文本加 `performer-name`、性别图标加 `gender-icon` + `data-gender`、年龄加 `performer-card__age`、快捷关注加 `favorite-button` / `favorite` / `not-favorite`；`views.css` 覆盖原生 `.performer-card` 固定 280 宽与 5px 外边距，保持网格铺满（中档约 194、大档约 235）。
- 共同出演：中/大卡封面角标改为「两个圆横向摆放相交」SVG 图案 + 同场数字（title「共同出演 · 同场 N 部」），小卡文字徽章不变。
- 演员列表：本地 tab 新增「关注」列（红心 `rgb(229,72,77)` / 白心，已关注 `favorite`、未关注 `not-favorite`，名称内不再重复爱心），本地「新作」、共同出演「同场」、热门演员榜「热门榜」列值 700 加粗；老列偏好首次自动补入 `follow` 且之后尊重手动隐藏。
- 标签筛选：`.ssd-tagf-clear:disabled` 改为默认指针（仍置灰不可点）；`currentItemsRaw()` 对总览/发现演员等无场景数据集视图返回 `[]`，使已选标签保留且仅显示已选标签、计数 0、其他标签消失，切回场景 tab 恢复计数。
- 演员钻取：`renderPerformerDrill` 开头调用 `ensureDrillLocal`，缓存命中时在构建头部前回填 `drill.local`，修复二次打开丢失别名/国旗等详情。
- 验证：`verify-backfill-ui.mjs` 更新并补充原生类名/年龄岁/原生国旗、共同出演双圆角标、关注列红白心与三处加粗、钻取二次打开缓存详情、标签跨 tab 保留/计数 0/清除指针断言；门禁 + 部署后全量回归 PASS。未改版本号、未发版。

### 第 135 轮：补档胶囊 / 演员卡 / 关注页 / 标签筛选细修（2026-12-23）

- 补档胶囊「下载中」状态点统一单点优先级：红（失败/缺失）→ 黄（无进度）→ 蓝（有待关联）；红点改为更鲜明的 `#e5484d`，告警红框不变。
- 演员中/大卡封面新增年龄（左下）与国旗（右下）；已关注爱心放大、去圆形底、加半透明落影；桌面悬停头像隐藏角标/年龄国旗/已关注爱心，并在原爱心位显示中性色快捷爱心，点击一次关注/取关（仅库内演员，移动端不启用）；「共同出演」徽章在中/大卡改为高对比蓝底白字。
- 关注页演员组右侧取消关注按钮改为「实心爱心 + 斜杠」；关注 tab 未读圆点统一为未读红框同款 `--ssd-re` 粉红。
- 标签筛选弹窗：「必须有全部」下加分割线、提示文案改灰、未选标签时「清除」置灰不可点；标签计数改为按当前 tab 数据集统计（最新发布/预告、热门/累计、关注分组、工作室分组、钻取页）。
- 验证：`verify-backfill-ui.mjs` 增加蓝点/优先级、标签弹窗、关注取消斜杠/粉红点、演员卡信息与悬停快捷关注断言；前端全套检查 + 部署后全量回归通过。未改版本号、未发版。

### 第 134 轮：共享镜像新鲜期统一为 12 小时（2026-12-23）

- `store/mirror.ts` 导出共享常量 `MIRROR_FRESH_MS = 12h`；`view-data.ts` 删除独立的 `STUDIO_REFRESH_MS = 6h`，`studios` 过期判断改用 `MIRROR_FRESH_MS`；`shell.ts` `latest` 过期判断也改用同一常量，移除裸 `12 * 3600 * 1000`。
- 口径：发现页加载时 `perf` / `studios` 均超过 12 小时才触发服务端增量刷新；收藏工作室指纹变化或窗口变大仍走 `full`，手动刷新仍立即执行；原版工作室镜像单独的 6 小时阈值不再保留。
- 验证：`mirror.test.mjs` 增加共享 12 小时阈值断言；`pnpm lint/format:check/typecheck/build/test:unit`、ruff + Python 128 项、部署后全量 `verify-backfill-ui.mjs` PASS。未改版本号、未发版。

### 第 133 轮：关注轮询轻量查询 + knownSet 早停 + 7 天全窗口对账（2026-12-23）

- 关注轮询范围：`_follow_poll_now` 只把选中源未忽略的关注演员 id（`_follow_target_ids`）传给 `sync_fetch`，不再查全部本地关联演员；`do_sync_fetch` 支持 `performerIds + endpoint` 精确限定，带目标 id 时不查 `_linked_ids`、按 `partial=true` 局部回填共享镜像。
- 新作回填：`ingest(partial=true)` 合并同周已有场景（保留其他演员）、不删未出现块、不裁剪窗口、不改 `windowDays/spillDays/generatedAt/fullAt`（空库 `generatedAt=0` 触发发现页全量刷新），仅递增 `rev` 并写 `partialAt`；catalog 新增 `fullAt`。
- 省查询：新增 `_known_scene_ids`；stash-box 与 TPDB 增量翻页整页 id 都在共享镜像已知集合时停止翻页（`full` 不使用）；关注轮询新增 `follow-poll.json` 独立水位（`watermark`）按 `wm - 1 天` 增量。
- 7 天对账：非局部 `incr` 且目录 `fullAt` 超过 7 天（或旧 catalog 无 `fullAt`）自动升级 `full` 全窗口对账并刷新 `fullAt`；关注轮询首次 / 无水位 / 窗口扩大 / 距 `follow-poll.fullAt` 满 7 天走全窗口局部回填，独立更新关注 `fullAt`，不覆盖全镜像 `fullAt`。
- 测试：新增后端单测覆盖 partial 合并与元信息保留、knownSet 整页早停（全已知 1 页停 / 混合页继续到已知页停 / sync_fetch 集成仅 1 次请求）、7 天到期自动 full 与 7 天内保持 incr、关注轮询仅查关注演员并回填共享镜像 / 首次与 7 天全窗口；全量 Python 单测 128 项 PASS。

### 第 131 轮：发现页对齐（工作室源站按钮、总览每页锁定、订书针图标、演员专属排序）（2026-12-22）

- 工作室钻取：`core/endpoints.ts` 新增 `boxStudioUrl(endpoint, studioId)`；`shell.ts` `renderStudioDrill` 动作区补「源站打开」外链按钮（品牌名 + 外链图标、`target="_blank"`、`rel="noopener noreferrer"`、title「在 stash-box 打开」），与本地收藏工作室的「工作室主页」并存。
- 总览每页锁定：`toolbar.ts` 增加 `ToolbarState.lockPerPage`，只保留当前 `perPage` 一项、`disabled`、title/aria「总览页不支持」，并补 `select:disabled` 置灰与 `not-allowed` 光标；`shell.ts` 仅总览传 `lockPerPage: true`，离开总览恢复 24/48/96 完整选项。
- 场景详情本地演员标记：`icons.ts` 新增 `paperclip`（订书针/回形针）；`scene-dialog.ts` 本地演员 pill 改用 `ICONS.paperclip`；`dialog.css` `.ssd-pill-link` 改为 `top:-4px; left:-5px`（保持 16×16 不透明主题色）。
- 发现演员专属排序：`domain/performers.ts` 增加 `PerformerSortKey`、`PERFORMER_SORT_KEYS`、`normalizePerformerSort`；`toolbar.ts` 支持 `sortOptions` 自定义选项，隐藏全部场景排序；`shell.ts` 为 `performers` 主视图按子 tab 提供专属选项并各自记忆（本地：默认/名字/年龄/新作数/最新作品/作品数；共同出演：默认/名字/同场次数/最新作品/共演人数；热门榜：默认/名字/作品数），钻取页仍用场景排序；`views/context.ts` 增加 `perfSort`，`views/performers.ts` 在分页前按完整列表排序（年龄按本地生日计算，缺失排后）。
- 验证：`verify-backfill-ui.mjs` 更新总览每页锁定、工作室钻取源站按钮、订书针图标与位置、发现演员三个子 tab 排序选项与名字排序 / 切换记忆断言；门禁与全量回归 PASS。未改版本号、未发版。

### 第 130 轮：工作室钻取封面模糊铺底 + 钻取返回按钮悬停（2026-12-22）

- 工作室封面：`views.css` `.ssd-dp-studiopic` 增加 `position: relative; isolation: isolate` 与 `::before` 同图铺底（`inset:-14%`、`cover`、`blur(18px) saturate(1.2) brightness(0.46)`、`z-index:-1`）；新增 `.ssd-dp-studiopic .ssd-dp-pfavatar--studio` 100% 尺寸、`object-fit: contain`、无圆角背景，避免横版 logo 被裁切；`shell.ts` 渲染时写 `--ssd-studio-bg`，回退首字母时清除。
- 返回按钮悬停：`views.css` `.ssd-dp-extbtn` 加 `border: 1px solid var(--ssd-ui3)` 与 `transition: color 0.15s, border-color 0.15s`，`:hover` 文字与边框同步变为 `--ssd-accent-text`，演员 / 工作室钻取共用。
- 验证：`verify-backfill-ui.mjs` 新增工作室封面 contain + 模糊变量 / 滤镜断言与返回按钮 hover 样式断言；顺带修正两处依赖实时源数据的既有浮窗测试（浮窗底部间距按实际内容底边计算、演员浮窗优先选本地演员）。门禁与全量回归 PASS。未改版本号、未发版。

### 第 129 轮：发现页细节对齐（未读置灰、链接图标、弹窗留白、列表左对齐、工作室封面）（2026-12-22）

- 未读排序置灰：`toolbar.css` 禁用 `option` 改 `color: GrayText; opacity: 1`，对齐全原生 `<option disabled>` 的明显灰态。
- 本地演员链接图标：`dialog.css` `.ssd-pill-link` 从 12×12 半透明改为 16×16、不透明 `var(--ssd-accent)`，定位保持 `top/left:-2px`。
- 弹窗右侧留白：删除 `.ssd-modal-title` 的 `padding-right: 40px`；`.ssd-modal-body` `scrollbar-gutter: stable → auto`；核对 sections / 面板左右内边距对称。
- 列表对齐：`list.css` 表头与单元格默认左对齐，保留选择列、场景封面列 `cover_image-head/data`、演员头像列 `image-head/data` 居中；删除演员 `country / age / height / works / count / latest / rank` 居中覆盖，保留 `tabular-nums`。
- 工作室钻取封面：`stash.ts` 两处工作室查询补 `image_path`，`LocalStudioRow` 增加 `imagePath`；`view-data.ts` 收藏工作室映射改为 `favoriteStudioMeta`（name / image / localId），`StudioGroup` 增加 `image` / `localId`；`shell.ts` studio `Drill` 带 `image` / `localId`，`renderStudioDrill` 用封面或本地 id 拼图加载并支持名字首字母兜底，「工作室主页」按 `localId` 显示；`views.css` `.ssd-dp-studiopic` 加居中字母兜底样式。
- 验证：`verify-backfill-ui.mjs` 更新链接图标断言并新增弹窗右留白、场景 / 演员列表左对齐、工作室钻取封面与首页链接、禁用 option 颜色断言；门禁与全量回归 PASS。未改版本号、未发版。

### 第 128 轮：工作室列表与排序、原版未读样式、钻取页排序与未读（2026-12-22）

- 工作室 tab：`studios.ts` 合并后按当前排序 `sortItems(merged, ctx.sort, unreadSortFor(ctx))`，`ctx.mode === "list"` 渲染 `sceneRows(..., { unread: true })`，网格渲染 `cardGrid(..., { unread: true })`；修复工作室 tab 点击列表模式无效、排序不生效。
- 钻取页排序与未读：`shell.ts` 演员 / 工作室钻取过滤后按 `sortItems(..., { mode: "all", isUnread: item => !ctx.isReadScene(item) })` 排序再分页，网格与列表统一传 `{ unread: true }`；`sortable` 加入钻取态与 `performers`，新增 `sortUnreadAllowed()` / `effectiveSortFor()`（unread 不可用时回退），`openDrill` / `leaveDrill` 刷新工具栏；`toolbar.ts` 新增 `sortUnreadDisabled` 与 `syncUnreadOption()`，把 `option[value="unread"]` 置灰并写中英文提示，热门 / 发现演员保持下拉可用且历史 unread 自动回退；`toolbar.css` 补 `select option:disabled` 置灰。
- 未读样式：`badge.css` 删除卡片根 `box-shadow` 外框与 `.ssd-dp-row.is-unread` 左侧红条，新增原版 `isolation: isolate` + `::before` 9% `--ssd-re` 背景（`z-index:-1`）+ `::after` 2px `--ssd-re` 内描边（`inset:0; z-index:12; pointer-events:none`）；`list.css` 未读 `td` 背景改为 14% `--ssd-re`，封面改 `outline: 2px solid var(--ssd-re); outline-offset:-2px`。
- 验证：`verify-backfill-ui.mjs` 新增第 128 轮断言（卡片未读 `--ssd-re` 内框与 9% 滤镜、工作室列表模式与 14% 行背景 / 2px 封面描边、工作室列表与网格排序、工作室钻取初始 title 排序与 date-asc 变更后未读卡、演员钻取排序与默认未读、热门 / 发现演员 unread 选项禁用及提示、无运行时错误）；门禁与全量回归 PASS。未改版本号、未发版。

## 四、兼容性与数据迁移

- 插件 id、路由、`plugin-data/stashDiscover/` 路径、五份 meta 文件名、IndexedDB 库名与键名
  全部沿用原版：**换装不需要迁移**。
- 本地已读记录在服务端为空时用 `meta_put` 一次性上传（`SSD:dp:read.seeded.v1` 防重复）。
- 页面源站数据集缓存复用原版 `ssdDiscoverCache` 库名 / store / 索引结构（记录键 `ssd3:` 前缀）。
- 已废弃：运行期脚本注入与 `?v=` 绕缓存、`assets: /: .` 全目录映射。
- 后端 `server_connection` 只认 `Scheme/Host/Port/SessionCookie/Dir/PluginDir`，不依赖
  `Endpoint/ApiKey`；本地调试才允许传 `Endpoint`。

## 五、已知未修

| 项 | 原因 |
|---|---|
| `docs/dev/architecture.md` 陈旧 | 仍提页面缓存与 `store/cache` |
| 原版 `mergeErr` | 3.0「发现演员」模块只吃 `performers` 单数据集，无落点 |
| 后端信封多 `error` / `version` | 3.0 统一信封的附加键，前端不读 |
| `whisparr_status` 回报真实 `mode` | 原版硬写 `"whisparr"`；前端只读 `configured` |

> 原「跨进程 meta 锁 / TPDB 截断保护 / `markRead` 崩溃窗口」三条已于第四十三轮实现，见 §三。

## 六、后续可选方向（尚未被要求）

1. 设备偏好接 `meta-prefs` 做跨设备同步（原版轮询前会同步一次）。
2. 截断保护阈值（`SYNC_TRUNC_RATIO = 0.5`）目前是保守值，等有真实截断样本再校准。


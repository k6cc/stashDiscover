# 详细口径文档

> 目的：把「这个功能到底怎么算」写死，改代码前先对照，评审时可直接引用。
> 顺序约定：**原版 v2.10.1 的实际行为 > 本文 > 代码注释**。三者不一致时先修代码，
> 再把结论补回本文；本文没写到的，以代码 + 单测为准，并补一条。
> 交接与开发说明见本地 `docs/dev/architecture.md`（仅本地保留，不进仓库）。

## 0. 口径速查

| 项 | 值 | 位置 |
|---|---|---|
| 镜像默认窗口 | 30 天 | `domain/window.ts` |
| 窗口上限 | 3650 天；0 = 不限 | 同上 |
| tab 回看窗口默认 | 180 天（0 = 不限，空 = 默认） | 同上 |
| tab 预告窗口默认 | 7 天（-1 隐藏，0 全部未来） | 同上 |
| 发现页回看窗口默认 | 30 天（0 = 不限） | `domain/settings-prefs.ts` |
| 镜像新鲜期 | 12 小时 | `api/mirror-data.ts` |
| 角标轮询间隔 | 6 小时（后端 worker；手动刷新 / 静默后台更新重置计时） | `backend/stashDiscover.py` |
| 已读 TTL | max(7 天, 窗口 + 7 天)；窗口 0 → 10 年 | `store/read.ts` |
| 已读本机落盘 | `markRead` 立即写（`markReadAll` 整批一次） | 同上 |
| 已读服务端合并提交 | 1500 ms | 同上 |
| 忽略合并提交 | 500 ms / 单批 300 KB | `store/ignore.ts` |
| 每类忽略上限 | 10000 条（按 `at` 淘汰） | `backend/stashDiscover.py` |
| 共享 meta 单文件上限 | 8 MB | 同上 |
| `meta_query` 默认/上限 | 96 / 200 行 | 同上 |
| 找资源结果上限 | 200 条 | 同上 |
| 每页条数 | 24 / 48 / 96（默认 24） | `domain/list.ts` |
| 五项显示上限默认 | 2 / 2 / 2 / 6 / 6（范围 1–10） | `domain/settings-prefs.ts` |
| 发现页超时 | 20 s / 重查询 35 s | `core/timeouts.ts` |
| tab 超时 | 单页 15 s / 总预算 45 s / 单源 50 页 | `core/scan-budget.ts` |
| 单次调用总预算 | 45 s | `core/timeouts.ts` |
| 端点探测 | 单次 8 s；坏端点 10 分钟不再试 | 同上 |
| 浏览器直连源站 | 已取消：stash-box / TPDB 全走插件后端统一查询网关 | `api/source-op.ts` |
| 后端统一查询重试 | 最多 3 次；429 等 `Retry-After`（缺省 5 s / TPDB 10 s，限制 1–30 s）；5xx/网络 1.5 s / 3 s；4xx 与非 429 <500 不重试；TPDB 404 视为无记录 | `backend/stashDiscover.py` |
| 后端按源限额 | 读 Stash `max_requests_per_minute`（0/缺失按 240）；保留 300 ms 地板（约 200 次/分）；StashDB 官方主机硬上限 60 次/分（1 s）；TPDB 1.1 s/条（约 54 次/分）；跨进程队列存 `plugin-data/stashDiscover/request-pacer.json` | 同上 |
| 429 惩罚 | 该源 5 分钟内排队间隔取至少 1 s 与当前间隔的 2 倍；同时记录最近 429 / 累计次数供设置页排查 | 同上 |
| 镜像容量 | max(96 MB, 配额 × 50%)，上限 512 MB；超限淘汰到 85% | `store/capacity.ts` |
| 导航角标缓存 | `SSD:dp:unread.v1`，口径版本 `UNREAD_VERSION = 1` | `ui/nav-badge.ts` |
| 角标封顶文案 | > 99 显示 `99+` | 同上 |

## 1. 术语

- **源 / box**：Stash 里配置的 stash-box 实例。`endpoint` 是完整 URL，`host` 是去协议去路径的主机名
  （`core/endpoints.ts`）。所有本地键都用 `host` 或 `endpoint`，两者不混用。
- **镜像**：服务端从源站取回、按块落盘的那份场景数据。前端只读镜像，不直接查源站来渲染列表。
- **元数据（meta）**：关注、忽略、性别偏好、已读、共享偏好五份，服务端 JSON + 本地副本。
- **设备偏好**：只影响这台机器显示方式的设置，存 `localStorage`。
- **已发布 / 预告**：`releaseDate > today` 即预告；日期为空不算预告。
- **在库 / 未入库**：Stash 本地库是否已有该场景；主要判据是 stash-box id（可选番号）；发现页与发现 tab 默认剔除此类场景（热门 / 累计热度保留已入库）。
- **按标题认领（K7）**：在演员 / 工作室钻取页与发现 tab 内，用该实体自己的本地场景集按标题匹配库里副本（去演员名 → 归一化 → 完全相同；或整词包含 / 词重合 ≥60% 且时长差 ≤90s 或日期差 ≤14 天；含数字词不同直接拒绝）。本地场景集按 `findScenes.count` 全量翻页（无页数上限）。命中项默认隐藏，可临时显示并给本地场景补写当前源编号（同源只留一条，保留其他源）；TPDB 不提供补编号。

## 2. 时间与窗口（三套，不许互相顶替）

### 2.1 三套窗口

| 窗口 | 谁在用 | 默认 | 0 的语义 | 调小 | 调大 |
|---|---|---|---|---|---|
| `windowDays`（镜像窗口） | 服务端 `sync_fetch`、已读 TTL、发现页 | 30 | 不限 | 只影响显示层 `since` 过滤，不重取 | 触发 `full` 重取 |
| `recentDays`（tab 回看） | 演员/工作室详情页 tab | 180 | 不限 | 立即生效 | 立即生效 |
| `previewDays`（tab 预告） | 同上 | 7 | 显示全部未来条目 | -1 = 完全不显示 | 扩大预告上界 |

发现页自己的回看窗口（`lookbackDays`）与镜像窗口共用同一套归一化，但**与 tab 的
`recentDays` 是两份设置**：改一个不会改另一个。

### 2.2 归一化

```text
normalizeWindowDays(v, fallback):
  v 为空 / 非数字 → fallback
  v <= 0        → 0（不限）
  其余          → clamp(trunc(v), 1, 3650)
```

`windowStart(days, today)`：0 → `null`；否则 `today - days`（ISO 日期）。

**「覆盖即够」**：

```text
windowCovers(cachedDays, wantedDays):
  cached = 0            → true      // 已缓存不限，永远够
  wanted = 0            → false     // 想要不限但缓存有限
  其余                  → wanted <= cached
needsFullRefetch = !windowCovers
```

即：**只有调大窗口才整份重取**，调小只做显示层过滤。

### 2.3 预告判据

- `isPreviewDate(date, today)`：日期可解析且 `date > today`。
- `previewUntil(previewDays, today)`：`< 0` → `null`（隐藏）；`= 0` → `null`（不设上界）；`N` → `today + N`。
- tab 窗口 = `{ since, previewUntilDate, hidePreview }`；`recentDays` 非法时回落 180，
  `previewDays` 非法时回落 7。
- 日期缺失的条目在窗口判定中**放行**（证明不了它在窗口外）。

## 3. 数据源与取数

### 3.1 源列表

- 来源：Stash GraphQL `configuration.general.stashBoxes`（`name / endpoint / api_key`）。
- 过滤：`endpoint` 为空的行丢弃；`name` 为空时用 host 顶替；API Key 只有配置面能拿到，
  取 trending / performers 时要用。
- 发现页未指定源时：取本机镜像里已存在的 host，排序后取第一个（`host#studios` 归一化回 host）。
- 详情页 tab 的 `preferredBox`：endpoint 子串匹配，命中就优先，空则全查。

### 3.2 取数路径

- 列表渲染：**只读镜像**，打开页面默认零源站请求；镜像超过 12 小时、当前源收藏工作室指纹变化或手动刷新时才让服务端补一轮。`perf` 与 `studios` 统一使用共享新鲜期 `MIRROR_FRESH_MS = 12h`（不再给工作室单独设 6 小时）；手动刷新强制走一轮 `sync_fetch`。
- 补档胶囊与演员卡片等交互细则统一见 §9.4、§9.6、§22.4 与 §22.8。
- 服务端 `sync_fetch`：`incr` 增量、`full` 整份、按 scope 分 `perf` / `studios`。
- 前端 `pull`：比对 catalog 指纹，只拉变化块，单批不超过 4 MB；`removed` 的块直接删本地。
- `rebuild`：先 `maintenance_reset` 删服务端整棵 sync，再强制 `full`，最后整份重拉。
- 同一源的 `refresh` 串行：同参复用同一个 promise；参数不同（窗口变了 / 强制）先等上一轮落地，
  再按新参数重跑 —— 不允许两个 `sync_fetch` 同时读改写 catalog。

### 3.3 合并与去重

- **多源合并只发生在 tab 页**（详情页「发现」tab：演员 / 工作室）：多个源的结果拼成一份，先到先得。
- **发现页是单源设计**：一个视图只认一个源，不做跨源合并。
- `codeDedupe` 默认**关**（欧美站番号不可靠），JAV 源才建议开；它决定番号能否作为判重键：
  - 关闭：只认 stash-box 身份（`endpoint + stash_id`）；同番号不隐藏、不合并、不去重。
  - 打开：番号参与库内已拥有判定、列表去重与发现 tab 多源合并；入库时番号必填并参与判重。
- 热门榜保留源站位次，不在前端重编号；排序 `hot` 即「保持传入顺序」。
- 工作室按 `studio id` 分组（不是按名字），母厂牌层级由 box 的 studio 树补。

### 3.4 能力探测

`core/capabilities.ts` 按 endpoint 判定：

- TPDB：无热门场景、无热门演员、无工作室树；性別字段缺失。
- 能力不足时不报错，返回 `degraded`，由视图给专门文案（如「这个源不提供热度榜」）。

## 4. 镜像与本地缓存

### 4.1 命名空间与键

| 概念 | 值 |
|---|---|
| 库 | IndexedDB `ssdDiscoverSync`（版本 1） |
| 块 store | `chunks`，主键 `${ns}|${ck}`，索引 `host`、`at` |
| 元 store | `meta`，主键 `ns` |
| 演员维度 ns | `host` |
| 工作室维度 ns | `host#studios` |
| 格式版本 | `SYNC_FMT = 1`（不符直接报错，不猜） |

块内字段：`key / hash / rows / fm / at / bytes / gz / payload`；`payload` 优先 gzip，
浏览器不支持 `CompressionStream` 时存原文。

### 4.2 拼装（`assemble`）

1. 按 `ck` 字典序读块并解压。
2. 每块的局部 `tagDict` 重映射到全局字典。
3. `perfIndex` 按 id 首次出现合并。
4. 场景按 id 去重，排序：`releaseDate` 倒序，同日保持块内源站原始顺序（不按 id 重排）。
5. 没有任何块 → `null`（调用方回退到别的源或空态）。

### 4.3 新鲜度与容量

- `generatedAt` 来自 catalog（服务端给秒，前端统一换毫秒）。
- 12 小时内视为新鲜；页头显示 `max(镜像 generatedAt, poll.genAt)`，两个来源不互相顶替。
- 容量：`max(96 MB, 配额 × 50%)`，上限 512 MB；超过上限按 `at` 从旧到新删，删到 85% 停。
- **淘汰必须同步 meta 指纹**：删块后把对应 `ck` 从 `meta.chunks` 去掉，否则下次 `pull`
  认为「无变化」，缺块永远不会补回来。
- **页面源站数据集缓存**：复用原版库 `ssdDiscoverCache`（版本 1，store `cache`，索引
  `host` / `at`）；3.0 写入的记录键统一用 `ssd3:` 前缀，不与旧版 `SSD:dp:` 键冲突。
  覆盖 `trending` / `popular` / `performers` / `latest` / `studios`、外部演员侧信息（头像 + 别名统一
  `ssd3:<endpoint>:performerSide`，兼容迁移上一版 `coAvatar` / `portraits` / `performerAliases`）
  与库内关联演员锚点（`ssd3:<host>:perfLib`）；`popular` / `performers` / `studios` 的缓存键包含会影响本地筛选的偏好维度
  （性别、番号去重、累计热度日期条件），`trending` 只按源 host 存源站原榜。
  - 新鲜期 12h：直接命中，不请求源站；`latest` / `studios` 仍校验一次本机镜像数据，但不显示加载占位；
  - 陈旧但不超过 7d：先渲染缓存内容，后台静默刷新并回写；刷新失败保留缓存画面，不把模块打成错误框；
  - 超过 7d 或坏记录：按未命中处理并物理删除记录；启动打开缓存时执行一次 `sweep()`，写入路径距上次清理满 1 小时再节流清理一次（按 `fetchedAt` / `at`，坏数据一并删除）；
  - 手动刷新 / 重试：强制跳过缓存并重新请求；成功后覆盖缓存；
  - 首次渲染前先按 `SSD:dp:viewHint.v1`（`{host, endpoint, codeDedupe}`）异步预填 IDB 缓存，
    同时在渲染前同步垫入本机关注镜像与库内演员锚点缓存，使刷新总览首屏直接呈现缓存内容；
  - **近期热门原榜缓存**：`trending` 存源站原始列表（未按性别过滤、未排名 `SceneItem[]`），读取时由
    `shapeSceneDataset` 按当前性别偏好与番号去重本地筛选并保留原榜名次；换偏好只重算缓存内容，不重查源站
    （对齐原版 `discover.js` 的 `trending` 家族 12h / 7d SWR 口径）。
  - **共演服务端缓存（3.0 起）**：共演名单与演员资料由后端 `costars_sync` 统一计算。后端按场景镜像与权威状态（回看窗口、性别、已拥有、忽略、番号去重、预告计入、关注 / 库内关联锚点）选出默认排名前 96 位；库内关联锚点实时读取当前 Stash 的已关联演员，GraphQL 不可用时退回镜像 catalog；浏览器渲染前再按当前库内 / 关注锚点过滤一次兜底。浏览器只保存这 96 位的名单与资料（IDB 键 `costars:<host>`），排序仍由视图层在 96 位内本地完成；缓存格式 `fm=3`，旧 `fm=2` 缓存作废并重新同步一次。后端单源用单个 `actor-cache-<host>.json`（原子写，不分块）缓存最多 1024 位资料，按最近使用 / 时间淘汰；头像只存 URL（保存全部头像 URL 列表 `images`，`image` 为首张）。浏览器在首次无缓存、距上次健康核对满 12h、手动刷新 / 重建镜像、本地权威状态变化时发起核对；后端无主动定时任务。增量只返回新增 / 资料变化的条目、被淘汰 id，默认名单变化时才附带完整 `ranks`；资料仅当前前 96 位缺失或过期时回源批量补查（每批 96 位），其余候选不强制补查。TPDB 等不提供演员资料的源写空资料并记已查，源站失败保留旧缓存。主榜不足 12 位时用补充共演（`fallback`）补足到最多 24 位，同一第一共演源头最多 4 位；补充共演在界面用中性色角标区分。
  - 镜像无块时返回可重试失败、不缓存空榜；本地签名包含镜像 `generatedAt` 与忽略 / 已拥有 / 关联演员等集合内容指纹，忽略名单先落盘再核对；`perf_fill_new` 更新镜像后主动标脏重算；catalog 缺 `linkedIds` 时用当前库内关联演员重建基线（不追溯旧片）。
  - 服务端已拥有扫描 / 配置 / box / 演员资料查询失败或部分失败时返回 `degraded` 标记且不推进对应演员校验时间；浏览器合并可用数据但不推进 12h 新鲜时间，按退避自动重试。同步在途按 host+endpoint 区分并保留待处理强制刷新；IDB 写盘失败仍保留内存结果并重绘。
  - 总览「发现演员」与演员页「共同出演」区分共演榜单未缓存、同步中、就绪空榜、同步失败；失败提供重试，展示旧缓存时保留列表并在列表上方显示徽章提示，失败带重试按钮。缓存仍在 12 小时有效期内且本地权威状态未变时，普通刷新网页不触发同步；启动时等已拥有场景与库内关联演员就绪后再判断签名，同步成功或失败清理在途标记后自动刷新状态提示，不依赖切 tab 消失。
  - **外部演员侧信息 `performerSide`（头像 + 别名）**：演员详情弹窗等场景仍按需查外部演员头像 / 别名的入口；两者来自同一次 `findPerformer{images{url} aliases}`
    批查（每批 96 位），统一单源最多 200 条上限、12h 新鲜期（按条记 `at`，超限按 `at` 淘汰最旧）。
    12h 内直接命中不查源站；超过 12h 先用旧 IDB 缓存显示，只对当前可见 id 后台复核：内容无变化只推进
    校验时间不替换旧值，空头像 / 空别名不覆盖旧值，未出现在本次请求里的旧条目保留；首次无数据也落一条
    12h 负缓存。失败分块不写、不动旧条目，下次重绘重试；同一源批查串行执行，并发重绘共享在途请求，
    首屏缺失等本次批查返回，陈旧缓存不等请求（回调再回填）。旧 `coAvatar` / `portraits` /
    `performerAliases` 首次读取合并迁移到新键后删除；手动刷新 / 重建镜像成功后整体作废（内存 + IDB +
    旧键，并用 epoch 丢弃在途回写）。
  - **场景详情剧照 / 预告片**：改为后端 `backend/media/` 规则探测 + 服务端台账/文件缓存（见 §23）；旧的浏览器会话内 `galleryCache` 已移除。
  - `ssdDiscoverSync` 镜像的新鲜度与容量规则不变。
- **批量拉取也受 4MB 预算约束**：发现页 `load / refresh / studios` 走 `mirror_get`，一次 op 同时取多口径 catalog 与变化块，但响应内变化块合计不超过 `maxChunkBytes = 4MB`（至少放行第一块并标记 `more`）；余下变化块由前端按 catalog 体积继续切批，用 `chunk_get` 每批 ≤4MB 补齐。老 `pull` 同样按 4MB 分批。

### 4.4 缓存失效清单

| 变更 | 失效方式 |
|---|---|
| 窗口调大 | `needsFullRefetch` → `sync_fetch full` |
| 手动刷新 | `refresh(host, { force: true })` → full |
| 重建镜像 | `maintenance_reset` + full |
| 源切换 | 页面代次（epoch）自增，旧请求结果丢弃，不写新源状态；清空 `perfLib*` 与演员钻取页源站短缓存 |
| 本地演员库变更（单演员 / 场景 / 批量入库） | 成功后重读库内关联演员锚点 `perfLib`（失败保留旧映射、不写 endpoint、15s 冷却重试）；同时作废演员钻取页源站短缓存 |
| 手动主刷新 / 超 12 小时静默后台更新 | 两者成功后都重读本地已拥有场景集合 `state.owned` 并重算关注；手动刷新还重读 `perfLib` 并作废演员钻取页源站短缓存 |
| 性别 / 番号去重 / 累计热度条件变化 | `popular` / `performers` / `studios` 缓存键变化，按新键未命中重取（旧键保留供切回命中）；`trending` 原榜缓存键不变，读取时按新偏好本地裁剪重算 |
| 场景刷新（手动 / 重建镜像） | 外部演员侧信息 `performerSide`（头像 + 别名）整体作废（内存 + IDB + 旧键；在途回写按 epoch 丢弃），下次重算；服务端共演缓存由浏览器通知核对（手动刷新带 `force` 刷新当前前 96 位资料），重建镜像 / 初始化插件时清掉对应源 `actor-cache-*.json` |
| 缓存刷新动作（主刷新 / 页面驱动的后台更新） | 前端 `runMediaCacheRefreshAction` 调 `media_prefetch_prepare`；后端先 `store.sweep(refresh_action=true)`（短时模式清预告片文件；持久模式按 TTL / 容量淘汰），再读/建预取名单，名单有待处理且未暂停时拉起服务端短命预取 worker |
| 服务端媒体配置变更（持久缓存 / 容量 / 预取参数） | 台账 `cache.json` 内 `config` 更新，下一次 op 即生效；关闭持久缓存后按短时 TTL 收紧旧条目 |
| 关闭查询预告片 / 查询剧照（yml） | 仅关闭其中一项时，下一次打开弹窗不探测对应项，已有缓存保留到过期 / 清理；两项都关闭时自动关闭持久缓存与预取并清空全部媒体缓存 |
| 角标元数据/镜像变化 | 服务端 `follow_badge_get` 按 signature（meta rev + catalog rev + owned 缓存）即时重算 |
| 初始化插件 | 清本机 `SSD:*`、两个 IDB 库、服务端五份 meta 与 sync 目录 |

### 4.5 后端写入的并发与删除保护（3.0 加固，原版没有）

| 项 | 做法 |
|---|---|
| 进程内并发 | `_META_LOCK` / `_SYNC_LOCK`（`threading.RLock`）串住「读 rev → 校验 → 写」 |
| 跨进程并发 | plugin-data 下 `.meta.lock` / `.sync.lock` 一个字节的排他锁（POSIX `flock` / Windows `msvcrt.locking`）；50 ms 轮询、10 s 超时后按普通错误回报「另一个插件进程正在写这份数据」 |
| 写盘原子性 | `_write_atomic`：同目录 `.tmp` + `fsync` + `os.replace` |
| 坏文件 | `meta_load` 解析失败改名 `.bad-<ts>` 留现场，再当空文件处理 |

- 为什么要文件锁：Stash 每个插件操作都可能起一个新进程，进程内线程锁跨不过去；两个进程同时通过 rev 校验会互相覆盖。
- `full` 的语义是「这一次就是该窗口的全貌」，所以没出现的块会被整块删掉（= 源站已删）。**例外**：本轮条数 `rows < 上一轮 rows × 0.5` 且上一轮 `rows ≥ 20` 时判为截断（TPDB 深度翻页上限、反代 body 上限），保留旧块：返回值 `truncationSuspected: true` + `keptStale: [keys]`，catalog 打 `truncated: true`。下一轮条数恢复后照常清理。
- **局部回填（`ingest(partial=true)`）**：关注轮询只查关注演员时使用；保留现有 `windowDays / spillDays / generatedAt / fullAt`（空库 `generatedAt=0` 让发现页立即触发全量刷新），把新场景合并进同周块、不删未出现块、不裁剪窗口，仅递增 `rev` 并写 `partialAt`。
- **增量早停与 7 天对账**：`incr` 取数若整页（stash-box 500 条 / TPDB 每页条数）场景 id 都已在共享镜像中则停止翻页；共享镜像 `fullAt` 超过 7 天（或旧 catalog 无 `fullAt`）时，下一轮非局部 `incr` 自动升级为 `full` 全窗口对账并刷新 `fullAt`；`full` 不使用早停。
- `dropped` 只记真正删掉的键；`keptStale` 是「本该删、因为疑似截断而留着」的键，两者不重叠。

### 4.6 关联演员与镜像生命周期

| 场景 | 口径 |
|---|---|
| 本地演员删除 / 解绑当前源 `stash_id` | 成功重读 `perfLib` 后，按当前源清理对应关注记录（服务端优先 `meta_put`，stale 时重读服务端名单重算一次；失败不改本地缓存；期间名单被改写则放弃本次清理结果） |
| 所有已关联演员都被删除 | 保留磁盘分块缓存与 catalog 基线，不清理镜像、不清空 `linkedIds`；`sync_fetch` 返回跳过原因 `no-linked-performers`，发现页列表为空并显示「当前没有已关联演员」空态，页头提示需先给演员添加该源 stash-box 关联；重新关联后下一次刷新恢复 |
| 增量同步检测演员新增 | catalog 保存 `linkedIds` 基线（首次升级无基线只记录、不追溯增删）；`incr` 下新增演员按完整回看窗口另抓一轮，按场景 id 去重合并进现有镜像 |
| 增量同步检测演员删除 | 扫描分块：场景演员集合与被删演员有交集、且与当前仍关联 / 关注演员无交集时才移除（共演或其他仍关联演员支撑的场景保留）；只重建实际变化的周块并更新 catalog |
| 新增演员抓取失败 | 整轮返回失败，不写半截数据、不推进 `linkedIds` 基线，保留原缓存 |
| 发现页补新关联演员旧片 | 进入发现页且镜像已就绪时，按当前源把库内关联演员与 catalog `linkedIds` 做差集（catalog 缺 `linkedIds` 时先以当前库内关联演员重建基线，不追溯旧片）；有新增才按完整回看窗口定向补抓，合并进受影响周块并成功后并入 `linkedIds`（失败不写）；单次页面会话每个源只检查一次，不挂常驻轮询，其他 Stash 页面不触发 |
| 收藏工作室新增 | 与演员同一套 `linkedIds` 基线：`incr` 下把新增收藏工作室按完整回看窗口另抓一轮并合并进现有镜像；`full` 本身按全部收藏工作室取数；首次升级无基线只记录、不追溯增删 |
| 收藏工作室取消 | `sync_fetch(scope=studios)` 发现 `linkedIds` 减少后，扫描工作室镜像分块，移除 `studio.id` 命中被取消工作室且不属于当前收藏工作室的场景；只重建实际变化的周块并更新 catalog。与演员增删一样在下一轮 `sync_fetch` 生效 |
| 收藏工作室增删的触发 | 进入工作室 tab / 手动刷新时，用当前源（端点别名匹配）的收藏工作室列表计算 `favSig`（与后端 `_fav_sig` 同算法），与本地 meta 里的 catalog 指纹比较；指纹变化或回看窗口变大触发 `full`，否则按新鲜期 / `force` 决定是否 `incr`。本地有 catalog 块却拼不出场景时强制全量重拉一次 |

## 5. 已读

### 5.1 键与过期

- 键：`<endpoint>:<sceneId>`，两段都转小写（`readSceneKey`）。
- 端点别名等价：查询 / 写已读时按 `sameBoxEndpoint` 兼容 `javstash` ↔ `https://javstash.org/graphql`；旧别名键仍可读，已有等价键时复用原键不重复写，删除按等价键一并清理。
- TTL：`readTtlMs(windowDays)` = `max(7 天, (windowDays + 7) 天)`；`windowDays = 0` 时给 10 年。
- **清理必须挂在读路径上**（`bootstrapRead`、`submit`、服务端接管前），否则过期记录
  会把未读一直算成已读。

### 5.2 写入

| 阶段 | 时机 | 失败处理 |
|---|---|---|
| 内存 | `markRead` 同步生效 | 不会失败 |
| 本机磁盘 | `markRead` 返回前立即写一次（`markReadAll` 整批只写一次） | 静默 |
| 服务端 | 1500 ms 合并 `meta_patch` | 静默，本批放回队列等下次触发 |

- 本机镜像不留合并写窗口：崩溃 / 关标签也丢不掉刚看过的场景。
- `submit` 会带上 `cut = now - TTL`，服务端按 `cut` 裁掉过期项，避免「本机刚裁掉、服务端又写回」。
- 服务端 `meta-read.json` 的 `data` 规范形状固定为 `{ "marks": { "<endpoint>:<sceneId>": timestamp } }`；`meta_patch` 只合并 / 裁剪进 `marks` 并写回规范形状。读取时兼容历史错误顶层散落键（带冒号的数值键并入 `marks`）。
- 服务端返回 `stale`：拉服务端全量、与本机并集（取更大时间戳）、带新 rev 重发**一次**。
- `bootstrapRead`：
  - 服务端有记录 → **整份接管**（本机多出来的不合并），接管前先按当前窗口 TTL 裁一遍。
  - 服务端为空 + 本机有旧记录 + 未迁移过 → `meta_put` 一次性上传，并写 `SSD:dp:read.seeded.v1 = "1"`。
  - 通道不可用 → 保留本机，不抛错。
- 发现页首帧由 `bootstrap_get` 一并带回 `read`；非发现页的轮询到点才单独 `meta_get`，未预热时行为不依赖入口预热。

## 6. 未读与角标

### 6.1 单条未读判据

```text
未读 = 在回看窗口内
     且（已发布 或 previewCounted）
     且 未读记录里没有它
```

- 窗口：`releaseDate >= windowStart`；日期为空放行。
- 预告默认**不计入**未读；`notifyPreviewScenes = true` 时等同已发布。
- 未关注演员的未读不参与角标与关注页，但点开仍照常记已读。

### 6.2 分组与排序（关注页）

- 每个关注演员一组；组内条目 = 窗口内且该演员参演。
- 组内分块：已发布块 + 预告块；「已发布 ↓」无论是否开启 `previewCounted` 都保持已发布在前、预告沉底（预告块内按档期升序）；「未读场景」开启 `previewCounted` 时两块钱合在一起排。
- 块内排序三档：**已发布 ↓**（已发布按发布日期倒序在前、预告按档期升序沉底，不受预告统计开关影响）、**未读场景**（未读优先 → 发布日期倒序 → id 升序；关闭预告统计时预告仍沉底）、**发布日期 ↓**（纯按发布日期倒序，预告不沉底）。
- 关注页排序下拉只保留「已发布 ↓ / 发布日期 ↓ / 未读场景」三项，顺序固定；关闭「预告计入统计」默认「已发布 ↓」，开启后默认「发布日期 ↓」；会话内可切换，不写 `SSD:dp:prefs.sort`，刷新网页恢复当前开关对应的默认排序，切换该开关时也回到默认；切换组内排序时 `followSeq` 组顺序保持冻结。
- 组排序：有未读（tier 0）→ 有已发布（tier 1）→ 其余（tier 2）；同 tier 按演员名
- 组内展开只显示前「每页」条（`perPage`），超过时尾部显示原版「仅显示前 N 部，还有 M 部・查看全部 →」，点击与组头「详情」一样进入演员钻取。
- 组头「详情」与尾部「查看全部」都直接复用关注镜像窗口内 `group.items` 进入普通本地演员钻取（`onOpenPerformerScenes`，fresh），不再向源站查 `performerScenes`，也不会拉取窗口外作品。
  `localeCompare("ja", { numeric: true })`。

### 6.3 两个数字，两个口径

| 用途 | 算法 | 是否去重 |
|---|---|---|
| 导航角标 / 关注页计数 | 各组 `unread` 累加 | **否**：同一部片有两位关注演员算两次 |
| 卡片红框 | `followUnreadKeys` 收集 `host:sceneId` | **是** |

两者不能互相顶替：角标大、红框少是正常现象。

### 6.4 角标缓存与显示

- 缓存 `SSD:dp:unread.v1` = `{ n, at, v }`；`v !== UNREAD_VERSION` 时读出 0 并视为过期。
- `> 99` 显示 `99+`。
- 「关注新作提醒」关闭（`SSD:dp:notify = "0"`）：角标本机隐藏，**但后台仍按 6 小时维护共享快照**，已读照写。
- 角标位置：默认主题左上（`left/top: 2px`）；Sticky 主题由主题规则接管到右上，
  组件只负责打 `data-nav="tab|more|nav"` 标记，不硬编码主题判断。

## 7. 关注轮询（后台驱动，每 6 小时）

轮询已从浏览器迁到后端，所有设备 / 浏览器共用同一份共享快照：

- **共享状态**：`plugin-data/stashDiscover/follow-badge.json`（`unread / lastAt / nextAt / genAt / host / endpoint / source / signature / updatedAt / lastMs / lastOk / lastPollAt`），写入统一走 `follow` 跨进程锁；`lastMs / lastOk / lastPollAt` 记录 worker 最近一次实际回源轮询的源站回源耗时（取该轮 `sync_fetch` 行的 `fetchMs`）、成败与时间；无关注 / 未配置源时不写新耗时（保留上一次真实值），拉源站失败也记失败与 `fetchMs` 且不重置 `lastAt`；`follow_badge_get` 原样返回给设置页网络状态；`follow-owned.json` 缓存最近一次从本地 Stash 读到的已入库键集合（仅首读/刷新时查一次 `findScenes`）；`codeDedupe` 关闭时不读全库番号，打开时同时缓存已入库番号 `codes` 并参与未读排除；`follow-poll.json` 保存关注轮询独立的 `{host, endpoint, watermark, fullAt, at}`。
- **后端计算口径**：与前端 `groupFollowedScenes` / `totalUnread` 完全一致——回看窗口、预告是否计入、已读、忽略演员 / 忽略场景、已入库排除（`codeDedupe` 打开时同番号也算已入库），同一部片有两位关注演员按组累加两次。
- **页面读取**：任意页面（包括发现页）打开时，入口调用 `startFollowPoll()` → `follow_badge_get`。后端在 meta rev / catalog rev / owned 缓存变化时即时重算（不拉源站），否则直接返回缓存快照；前端写 `poll.v1` 并 `publishUnread`，所以不同设备打开就是同一个数字。首次无 owned 缓存时后端顺带查一次本地库（正常情况后续走缓存）。`follow_badge_get` 还会按需非阻塞拉起 worker（文件锁单实例）。
- **后台 worker**：`backend/follow_worker.py` → `run_follow_worker`，持有 `follow-worker` 跨进程锁常驻，每 60 秒醒来检查计时：
  - `now - lastAt < 6h` → 不拉源站（`FOLLOW_POLL_MS = 6h`）；
  - 到点：选源（偏好 `prefs.source` 为空取第一个，指定但匹配不上则跳过）→ 只取该源未忽略的关注演员 `performerIds` 调用局部 `sync_fetch`（`partial=true`，不查全部关联演员）→ 增量按 `follow-poll.json` 水位（`watermark - 1 天`）并启用 knownSet 整页早停；首次 / 水位为空 / 窗口扩大 / 距 `poll.fullAt` 满 7 天走全窗口查询；查到的新作合并回填共享镜像周块 → 成功由 `sync_fetch` 内部写新角标并重置计时；发现页后台 / 手动全量刷新仍按全部已关联演员 / 收藏工作室的 `incr`（knownSet 早停）或 7 天到期自动 `full` 执行；
  - 无关注：不拉源站，写 `unread=0` 并记 `lastAt=now`，下一次 6 小时后再检查；
  - 网络/源站失败：不写 `lastAt`，5 分钟后重试（`FOLLOW_RETRY_MS`）。
- **计时重置**：任何 `sync_fetch`（手动刷新、手动重建、静默后台更新）在 perf 选中源成功后，后端 `_follow_handle_sync` 重算未读并写 `lastAt=now`（`nextAt = lastAt + 6h`），同时把 `badge` 放进返回值；发现页 `doRefresh` 用后端快照校正角标并写回本机缓存。切换源会清空旧源的 `lastAt`（`0`），worker 尽快为新源轮询。同步前 `_linked_ids` 只收集 UUID 格式合法的 stash-box 关联 ID；遇到非法 `stash_id` 跳过并在跳过集合变化时记一次 warn 日志（同内容只提示一次，修复后清除记录），单个脏关联不再拖垮整轮 `sync_fetch`。
- **失败降级**：`follow_badge_get` 失败只 `warn`，保留本机缓存角标；worker 异常只落日志并退出，下次任意页面打开会被重新拉起。`follow-worker.log` 超过 256KB 时轮转到 `.1` 再写新日志；worker 的启动 / 退出 / 异常只写该日志文件，不重复进 Stash 日志。

`poll.genAt` 与角标数字仍是两个口径：前者给页头时间，后者给数字，不互相顶替。

## 8. 列表、排序与分页

### 8.1 过滤顺序

```text
items
  → 按源过滤（host；null = 全部）
  → 搜索
  → 标签规则
  → 排序
  → 分页
```

`ListResult` 同时返回 `all`（页头计数）、`searched`（标签面板计数基础）、
`filtered`（整份结果）、`pageItems`（当前页）。

### 8.2 排序规则

| 排序 | 规则 |
|---|---|
| `published` | 已发布场景在前（发布日期倒序）、预告沉底（档期近的在前）；开启「预告计入统计」时预告等同已发布，整体按发布日期倒序 |
| `date-desc` | 纯按发布日期倒序（同日前置顺序不变，不受预告影响） |
| `date-asc` | 发布日期升序 |
| `title` | `title || code`，`localeCompare` 默认（大小写敏感，与原版同口径） |
| `perf-asc` / `perf-desc` | 演员数升/降；**没有演员的恒沉底**，与方向无关 |
| `hot` | 保持传入顺序（源站位次，不重编号） |
| `unread` | 未读优先，同档发布日期倒序；**只排序不过滤**（已读保留、沉底）；未注入已读判据时等同 `date-desc` |

未读排序分三档（原版 `sortItems(list, sort, unreadMode)` 同口径）：

| 档 | 分层 | 用在哪 |
|---|---|---|
| `all` | 未读 → 已读 | 工作室新发布、工作室列表、单参数调用（关注页按 `unread` 重排组内时） |
| `follow` | 关注且未读 → 其余未读 → 已读 | 发现页其余视图、总览「即将发布」（档内仍按档期升序） |
| `follow3` | 关注且未读 → 未关注未读 → 已读 | 总览「最新发布」、最新视图的「已发布」tab |

「关注且未读」= 关注演员的未读（与卡片红框同一集合）。

排序下拉选项按视图收敛：带场景排序的页面中，关注 / 工作室 / 热门 / 钻取提供 `published`「已发布 ↓」并排第一，`date-desc`「发布日期 ↓」排第二，其余按 `date-asc / title / perf-asc / perf-desc / hot / unread` 顺延；总览（非钻取）与最新两个子 tab 不提供 `published`；关注页仅显示「已发布 ↓ / 发布日期 ↓ / 未读场景」三项且顺序固定。`hot`「原榜顺序」只在热门 tab（含热门钻取）显示，其他页面不提供该选项；历史值不可用时回退日期序。`unread` 按原版 `unreadSortAvailable` 的页面可用性显示，不可用页面（热门；最新-预告且关闭「预告也计入统计」）直接隐藏该选项。排序语义与「预告计入统计」解耦：`published`「已发布 ↓」始终已发布在前、未来预告沉底且档期由近到远；`date-desc`「发布日期 ↓」始终纯日期倒序（未来日期在前）。
- 演员钻取页统一排序：总览、关注页「详情」、发现演员「本地有更新」三种入口不继承来源页排序，独立钻取槽默认随「预告计入统计」开关取「已发布 ↓」或「发布日期 ↓」；钻取内可切换，离开清除，刷新后重新进入恢复对应默认。三种入口的钻取场景集统一包含镜像窗口内的预告；总览与本地有更新的新作数 / 最新日期仍按开关只算已发布。
- 工作室 tab 列表：关闭「预告计入统计」时使用独立会话排序，默认「已发布 ↓」，可切换但不持久化，刷新回默认；开启后排序即时跟随总览 / 最新-已发布共享的 `prefs.sort`（不提供「已发布 ↓」），在工作室 tab 改排序也会写回共享并同步这两页。
- 工作室钻取页：进入时继承工作室 tab 当前有效排序，钻取内可切换，返回不影响工作室 tab 与共享排序。
- 总览（非钻取）与 最新→已发布 共用设备偏好 `prefs.sort`：默认 `date-desc`（发布日期 ↓），两处都不提供「已发布 ↓」，旧的 `published` 持久值按 `date-desc` 生效；任一视图改排序立即联动并写盘，刷新保留。
- 最新→预告 使用独立会话排序：初始 `date-asc`，不提供「已发布 ↓」，会话内可切换并记住，切走再回保留；不写 `prefs.sort`，浏览器刷新 / 重开页面回到 `date-asc`；页内刷新按钮不重置。

搜索字段（子串匹配，全部小写；不做分词）：

| 位置 | 段数 | 字段 |
|---|---|---|
| 发现页 | 7 | 标题 / 番号 / 简介 / 工作室 / 演员 / 标签 / **源名**（缺显示名时退回域名） |
| tab 页（演员、工作室的「发现」） | 8 | 上述 7 段 + **导演** |

### 8.3 总览模块的排序矩阵

| 模块 | 是否跟随全局排序 |
|---|---|
| 最新发布 / 工作室新发布 | 跟随 |
| 即将发布 | 全为预告：「已发布 ↓」按档期近的在前（预告块升序）；「发布日期 ↓」沿用档期升序（「发布日期 ↑」同口径）；标题/演员数照选；选未读时未读优先（`follow` 档）、档内按档期升序 |
| 热门 / 有新发布的演员 / 发现演员 | 不跟随（榜单序或演员维度没有场景字段可排） |

### 8.4 分页

- 每页 24 / 48 / 96，默认 24。
- 总览固定每页：下拉只显示当前用户偏好一项、置灰禁用并提示「总览页不支持」，不改写偏好；离开总览恢复全部选项。
- 页数 = `max(1, ceil(total / perPage))`；请求页夹到 `1..pages`。
- 越界不报错，直接夹取；空列表也有第 1 页。
- 发现页（含钻取页、发现 tab）带搜索词时不分页，一次显示全部命中并截断到前 192 条（`SEARCH_LIMIT`）；超过时列表下方提示命中总数。翻页后回到列表顶部。
- 翻页条位置：场景列表**顶部**翻页条始终随文档流，不吸顶；只有**底部**翻页条（`.ssd-pager.is-dock`）吸底；原生发现 tab 面板（`.ssd-tab-pane`）内自带的分页仍吸底，该吸底规则只作用于该容器。
- 多选上限 192（`SEL_MAX`）：继续勾选或全选超出时拒绝并提示先取消部分。

### 8.5 列表模式（列表视图的 DOM 与尺寸）

列表模式渲染原版那套 Stash 原生表格，不再用自造的行：

| 项 | 口径 |
|---|---|
| 容器 | `div.table-list.scene-table.ssd-scene-table` > `table.table.table-striped.table-bordered` |
| 表头 | 8 列：封面图片 / 标题 / 日期 / 工作室代码 / 时长 / 工作室 / 演员 / 标签，再加一行 `th.border-row[colspan=100]`；`14px/700`、居中、padding `10.5px` |
| 行 | `tr`（多选要用的 `ssd-dp-row` 类保留在行上）；未读行补 `ssd-row-new`（淡红底 + 封面 2px 描边） |
| 单元格 | class 与原版同名：`cover_image-data` / `title-data` / `date-data` / `scene_code-data` / `duration-data` / `studio-data` / `performers-data` / `tags-data`；`td` padding `3.5px 10.5px`（封面格 0） |
| 尺寸 | 封面 133×100、行高 100；列最小宽 160/211/90/95/67/197/211/211，表格 `min-width: 1240px`（窄屏横向滚动） |
| 链接 | 标题格跳源站场景页（`target=_blank`）；封面格 `javascript:void(0)` |
| 默认角标 | 列表没有封面角标位，默认角标（榜单名次 / 已忽略 / 在库中 / 预告或 N 天后 / 源名）挂到 `td.title-data` 标题下方 `.ssd-badges.ssd-list-badges`，静态 `row wrap`、`gap:4px`、`margin-top:4px`、徽章 `line-height:15px / padding:0 5px / border-radius:4px`（原版 `.ssd-row-badges` 同口径）；按标题认领的链环「关联」纯图标按钮跟在「在库中」后面，高 15px、主题色、无背景；无徽章不建容器 |
| 多选 | 勾画在封面左上，进多选态才显示；点击行=打开（多选态=切换选中） |

## 9. 视图口径

### 9.1 总览

- 六个模块：有新发布的演员 `actors`、最新发布 `latest`、热门 `trending`、即将发布 `preview`、
  工作室新发布 `studios`、发现演员 `performers`。
- 默认顺序以 `OVERVIEW_MODULES` 为准；旧默认顺序（没有 `actors`）命中时自动升级到新默认。
- 开关 / 顺序 / 行数（1–3）/ 并排（热门 ∥ 即将发布）都是设备偏好。
- 并排打开时：两块强制相邻、行数一致；上移/下移整对一起动。
- 行数默认：`actors 1 / latest 2 / trending 1 / preview 1 / studios 1 / performers 1`。
- 刷新首屏：启动最早阶段预填持久缓存（见 §4.3），各模块直接用缓存内容渲染，不显示「加载中…」等加载占位；随后在后台静默校验/刷新，命中新鲜期不请求源站。加载态统一由 `loadingBox()` 输出三点脉冲动画 +「加载中…」，`.ssd-dp-state` 复刻原版带 `--ssd-bg2` 底、`--ssd-line2` 1px 边框与纵向居中的状态框；热门演员榜弹窗内 `.ssd-dp-modal-scenes .ssd-dp-state` 沿用紧凑 `18px 0` 内边距。
- 模块标题图标按原版色相着色，变量 `--ssd-mod-c` 与主 tab 同一套色并混入 `--ssd-tx1b` 自适应深浅主题：`actors` 粉 `#f472b6`、`latest` 绿 `#34d399`、`trending` 橙 `#fb923c`、`preview` 蓝 `#60a5fa`、`studios` 青 `#22d3ee`、`performers` 紫 `#a78bfa`（均按 78% 混色）。
- 模块刷新态：仅当模块依赖的数据集处于「尚无数据的加载态」（`state.loading`），或手动刷新（`state.refreshing`）时，模块带 `.is-busy`：原图标淡出，同位置显示模块色的发散条纹旋转圈（`repeating-conic-gradient` + 环形 mask，0.8s 旋转），模块内容降为半透明（0.5）。陈旧缓存先出后的 SWR 后台刷新不标忙碌（与原版 `syncBusyMarks` 一致），避免缓存命中时模块常驻转圈、卡片被压暗发黑；后台刷新超时也会清理 `inFlight` 并保留旧画面，迟到响应丢弃。`prefers-reduced-motion` 下停用旋转动画。
- 排序：总览工具栏默认「发布日期 ↓」，不提供「已发布 ↓」，选择写入全局 `sort` 偏好并持久保存到本机浏览器；选「未读场景」时最新发布按 `follow3` 三档排，工作室新发布先从全量筛未读再排序、按工作室上限截断，即将发布未读优先且档内仍按档期升序。工具栏「每页个数」在总览只显示当前用户偏好一项并置灰、提示「总览页不支持」，不改写全局偏好。
- 未读红框按模块区分：最新发布默认只标关注演员未读，选「未读场景」时标所有未读；即将发布仅在开启「预告也计入统计」后标关注演员未读，否则不标且点开不写已读；工作室新发布标所有未读；热门不标红框且点开不写已读。
- 模块「查看更多」：最新发布 → 最新-已发布；即将发布 → 最新-预告；有新发布的演员 → 发现演员-本地有更新；发现演员 → 发现演员-共同出演；热门 → 热门-近期热门；工作室新发布 → 工作室。
- 工作室新发布按工作室 tab 列表的 chips 顺序（可见条数降序 → 最新日期降序）依次取每个工作室的前 N 个场景（N 为总览单个工作室上限）。

### 9.2 最新

- 两个子 tab：已发布 / 预告，两个子 tab 都不提供「已发布 ↓」；已发布默认跟随共享排序「发布日期 ↓」，预告默认按日期升序。
- 子 tab 带计数；已发布计数按已发布排序（共用全局排序）、预告计数按预告会话排序，分别套演员上限后再计数，切换子 tab 或切换另一 tab 的排序不会改变当前 tab 数字；预告子 tab 的计数与 `previewDays` 一致。
- 红框：已发布 tab 只在「未读场景」排序下按所有未读标，其余按关注演员未读；预告 tab 按关注演员未读（关闭「预告也计入统计」时不标，点开也不写已读）。

### 9.3 热门

- 两个子 tab：近期热门 `recent` / 累计热度 `popular`；选择持久化（`trendSub`）。
- 累计热度的时间范围：近一周 / 近一个月 / 近一年 / 不限时间 / 自某日起（`popSince`）。
- 显示「更新时间」。
- TPDB：不渲染子 tab（能力不足），直接给「这个源不提供热度榜」；页面仍用全站最新兜底并保留位次。
- 名次角标语义：源站位次，前端不重排、不重编号。
- 热门列表不标未读红框（与原版 `unread: false` 同口径）；点开仍按普通场景记已读。
- 热门 / 累计热度保留已入库场景（仍隐藏已忽略场景）。

### 9.4 发现演员

- 三个子源：本地有更新 `local` / 共同出演 `co` / 热门榜 `hot`。
- 子源选择持久化（`perfSrc`）。
- 工具栏排序为演员专属选项（隐藏全部场景排序，按子 tab 各自记忆）：本地有更新 = 新作数 ↓（默认，无独立「默认」项）/ 名字 A→Z / 年龄 ↑（本地生日计算，缺失排后）/ 最新作品 ↓ / 作品数 ↓（本地库总数）；共同出演 = 默认 / 名字 / 同场次数 ↓ / 最新作品 ↓ / 共演人数 ↓；热门演员榜 = 原榜顺序 / 名字 / 作品数 ↓。排序在分页前作用于完整列表。
- 演员中/大卡复用原生 `performer-card` / `performer-name` / `performer-card__age` 等类名，演员名与封面年龄颜色完全交给原生组件与第三方主题；国旗用原生 `performer-card__country-flag fi fi-<cc>`（重置原生绝对定位，与年龄同行走 flex 居中并靠右下角）；共同出演封面角标统一为两圆横向相交 SVG（18×11、stroke 2.2）+ 同场数字，图标与数字间距 2px，title 写明共同出演 / 补充共演 · 同场 N 部；补充共演用中性色 `co-plus` 徽章，旧文字徽章不再使用。总览页发现演员共用同一套角标与 `ctx.csize` 小/中/大卡布局。
- 演员列表模式：本地有更新 tab 增加「关注」列，爱心按钮应用原生 `favorite` / `not-favorite` 类名与原生颜色（未选中白色由插件样式兜底），主题可覆盖已关注颜色；爱心是可点击 `<button>`，点击切换关注/取关（不触发行钻取/弹窗）；共同出演与热门演员榜列表补「年龄、国籍」列；本地「新作」、共同出演「同场」、热门演员榜「热门榜」列值 700 加粗并使用名称值色 `var(--ssd-fg)`；列开关按子 tab 独立持久化 `ssd3:perfListColumns:<local|co|hot>`（旧共享键 `ssd3:perfListColumns` 在各 tab 首次使用时分别迁移一次），老偏好首次升级自动补入「关注」列一次（本地）、「年龄」「国籍」列一次（共演 / 热门榜）。
- 共同出演：名单与头像 / 别名 / 生日 / 国籍由服务端 `costars_sync` 下发的固定前 96 位缓存提供，浏览器只在这 96 位内本地排序；网格封面显示年龄与国旗，列表显示年龄、国籍列，不再在渲染后批量查头像 / 别名。打开共演演员弹窗时头像 / 多图翻页 / 别名 / 性别年龄 / 国籍国旗全部直接来自共演缓存，零等待且不向源站查演员详情；只有点击「＋ 加入库」打开预览时才按需调 `performerDetail` 取完整字段（旧版缺 `images` 的缓存会在下次同步补查当前 96 位）。总览「发现演员」仍在这 96 位内按每源名额本地过滤后与热门榜补位。
- 演员中/大卡封面默认叠加年龄（带单位「岁」）与国旗；桌面端悬停（`hover:hover`）时隐藏封面角标与信息，在原本关注爱心的位置显示中性色爱心，点击一次直接关注/取关（仅本地库内演员，阻止打开卡片）；移动端无悬停逻辑不显示该快捷位。共同出演角标在中/大卡用高对比设计，保证封面可辨认。
- 关注资格：**只有本地演员才能关注**（演员卡快捷关注、列表关注列、演员钻取关注、库内收藏导入）；外部演员只有入库一个路径，不提供关注入口，批量关注也只处理带本地档映射的选中演员并写入其 `localId`。
- 演员钻取页：性别行 `.ssd-dp-pfgender` 用 flex 垂直居中，性别 / 年龄 / 生日各段（`.ssd-dp-pfpart`）与分隔点（`.ssd-dp-pfsep`）水平对齐不再基线偏移；本地演员档案在 `ensurePerformerLibrary()` 完成后直接读 `state.perfLibLocal / perfLibAliases / perfLibMeta` 拼装，不再按需二次 `findPerformerById`；库内映射未就绪时触发库内演员表加载并在完成后重绘钻取页。本地镜像 / 关注窗口内没有条目时回退源站查询：与镜像同口径（当前回看窗口 `since`、性别偏好、番号去重），结果进内存短缓存（非空 10 分钟、空结果 3 分钟、上限 96 条 LRU、同 key 并发去重）；手动主刷新、切源、本地演员库变更时清空缓存。
- 关注页演员组头像：优先记录 `localId` 或库内映射拼本地 `/performer/<id>/image`，失败最终回退首字母；库内映射加载完成后重绘关注页以补上头像。
- 关注页展开演员组：组头贴到窗口上方并避让固定顶栏 / 吸顶工具栏（`--ssd-stick-top` + 吸顶条底部，再留 8px，复刻原版 `stickGroupTop`）；折叠不滚动。
- 性别偏好默认 `FEMALE + TRANSGENDER_FEMALE`（偏好列表为空时回这套默认）：
  - 设置页性别按钮选中态用彩色底 + 白色图标（压过原生 `.gender-icon[data-gender]` 性别色），底色与详情弹窗演员名 pill 共用 `tokens.css` 的 `--ssd-gender-*-bg`：女 `#ff69b4`（淡粉）、男 `#4169e1`、跨性别 `#dda0dd`（淡紫）、非二元 `#20c997`（青绿）、未知 `#6c757d`；未选中非二元图标走 `var(--ssd-tx2)` 中性色。
  - 场景层：至少一位演员符合；无演员的条目不拦。
  - 热门演员榜：按源返回的宽页（`perPage×3`，最少 90 条）过滤，性别未知**一律剔除**，
    没有「不够数就把未知补回来」的兜底；保留条数 `>= min(perPage, 12)` 就按性别分桶交错，
    否则按性别逐个再查（20 s 超时）并标 `degraded`。
  - TPDB 不允许未知（否则整源清空），但热门榜直接返回空。
- 名次跳号保留（剔除后不重编号）。

热门榜的「补位」口径（原版 `trendingPerfMinis`）：

| 项 | 口径 |
|---|---|
| 榜位条数 | 取数只要 30 位（`TRENDING_POOL`，取数层仍 `×3` 请求、本地过滤后交错） |
| 剔除 | 已在库演员（`ctx.libIds`）与已忽略演员（`ctx.isIgnoredPerformer`）从榜上摘掉，**后面的顶上来** |
| 角标 | 用**原始榜位**，不重编号（所以会跳号：缺的就是被摘掉的名次） |
| 展示 | 一屏 24 张（`TRENDING_SHOW`），不分页；总览「发现演员」模块同池子、按行数截断 |
| 卡副标 | `N 部作品`（原版 `trendingPerfMini` 只留作品数；不带性别前缀） |

标签筛选按钮出现的位置（原版 `TAG_VIEWS`）：关注 / 最新 / 热门 / 工作室 / 演员钻取 / 工作室钻取；
总览与设置页不挂（规则仍生效时不藏，否则取消入口找不到）。切到总览 / 发现演员这类不承载场景数据集的视图时，已选标签保留、只显示已选标签且计数为 0、其他标签消失；切回场景视图恢复当前 tab 统计。标签数字只统计当前 tab 数据集。未选标签时「清除」置灰不可点但保持默认指针（不改禁用指针），悬停不改变边框 / 背景；已有选择后可点；弹窗内「全部满足」下方有分割线（悬停说明：关＝满足任意一个标签即可，开＝同时满足全部标签），「点击标签切换」提示为提亮后的灰色（~78% 不透明度）。关注分组默认全折叠，展开态由用户点击决定。标签筛选弹窗打开时，点击面板外部（document 捕获阶段 `pointerdown`）或按 `Esc` 会关闭面板；关闭或组件销毁时解绑监听。面板定位按原版 `place()` 口径读取 `visualViewport` 与底部固定导航高度（另用探针量 `env(safe-area-inset-bottom)`，纯触屏且无底栏时留 20px 余量），下方装不下先翻到按钮上方 `.is-above`，仍不够再 `position: fixed` 兜底并按剩余空间收紧标签列表高度（60–320px）；打开期间监听 window / visualViewport 的 resize、scroll、orientationchange 重新摆放，面板底边不压到底部导航 / 安全区。

### 9.5 工作室

- 合并多源同厂牌；按 `studio id` 分组，不按名字。
- 母厂牌层级来自 box studio 树；TPDB 无树。
- 列表有硬上限（`studioListCapPerStudio`）。
- 工作室筛选 chip 对齐原版 V2：工作室名加粗、独立数量段用次要色；未读圆点按统计口径排除预告（「预告计入统计」关闭时预告不算未读）；title 始终显示「名称 · 数量」；窄屏（≤760px）chip 条收进最多 7 行高的独立纵向滚动框，chip 单行省略、名称超长省略。
- 工作室合并列表按通用分页渲染（顶部计数分页 + 底部吸底分页）；桌面端 chips 与顶部分页同行，分页贴右不收缩；窄屏（≤760px）顶部分页落到 chip 滚动框下方另起一行右对齐，不占用 chips 横向空间。
- 红框：卡片与 chip 圆点都按「所有未读」标（`unread: true`，原版同口径），不再只限关注演员。
- 工作室钻取页动作区：本地收藏工作室显示「工作室主页」，并新增「源站打开」外链按钮（`boxStudioUrl` → `源站/studios/<sourceId>`，品牌名 + 外链图标，新标签 `noopener noreferrer`，title「在 stash-box 打开」）。
- 空态区分三种：没有收藏工作室时按 V2 文案提示「还没有收藏工作室：在 Stash 里点 ♥ 收藏后，新作品会出现在这里。」并提供「去 Stash 查看」按钮跳 `/studios`；有收藏但当前源无关联时提示「当前源没有关联的收藏工作室」；当前源有关联但窗口内无符合条件场景时提示「没有符合条件的工作室场景」。总览工作室模块同步区分这三种原因。

### 9.6 关注

- 按演员分组，未读组置顶，组可展开。
- 「全部已读」= 把所有组内条目写已读并立即 `flushRead`。
- 排序按 §6.2；红框按去重集合。工具栏排序给「已发布 ↓ / 发布日期 ↓ / 未读场景」三项，默认随「预告计入统计」开关切「已发布 ↓」或「发布日期 ↓」，刷新回默认且不改写全局偏好。
- 演员组右侧「取消关注」为爱心加斜杠图标；关注 tab 右上角未读点、全站未读红框（卡片描边与淡红底、列表行封面描边与淡红底）及工作室未读圆点统一使用提醒粉红 `--ssd-re`（由粉红源 `#E8705F` 按非文字对比度 3.5 拟合，默认深色与 Flexoki 均为 `#E8705F`）；分组副文案「N 部新作品 · N 部预告 · N 部未读」使用同源文字粉红 `--ssd-re-tx`（默认深色 `#EE9285`）。组副文案桌面单行省略；窄屏（≤760px）自动换行、最多两行，每个统计短句整段不拆字，换行优先落在「·」之后（`26 部未读` 作为整体换到下一行）。
- 组头「详情」直接打开关注镜像窗口内的普通本地演员钻取页，不查源站、不拉窗口外作品；组内条数超过「每页个数」时尾部显示 `.ssd-dp-fgrp-more`「仅显示前 N 部，还有 M 部・查看全部 →」，点击进入同一份缓存数据的本地演员钻取。展开组时组头贴到窗口上方并避让固定顶栏 / 吸顶工具栏（§9.4）。

## 10. 五项显示上限

| 设置 | 默认 | 作用 |
|---|---|---|
| `overviewCapPerActor` | 2 | 总览「有新发布的演员」每位演员几部 |
| `overviewCoStarPerSource` | 2 | 总览共演每位演员几部 |
| `overviewCapPerStudio` | 2 | 总览工作室模块每家几部 |
| `latestCapPerActor` | 6 | 最新视图每位演员几部 |
| `studioListCapPerStudio` | 6 | 工作室列表每家几部 |

范围 1–10；越界夹住。旧键 `capPerActor` / `capPerStudio` 只作读取兜底。

## 11. 详情页「发现」tab

- 注入点：演员页与工作室页各一个 tab；内容懒加载（切到才取数）。
- 取数：在当前配置的全部 box 上扫该演员/工作室**未拥有**的场景；`preferredBox` 命中优先。
- 窗口：`recentDays` + `previewDays`（§2.1）；预告单独成块。
- 预算：
  - 单页 15 s；
  - 一次扫描总 45 s（多源共用同一截止时间）；
  - 单源最多 50 页。
  - 到预算不是错误：已取到的照常展示，状态行说明「已到上限」。
- 编号查找：演员没有 stash_id 时可按名字在源站查找；二次确认后把 stash_id 写回库。
- 按标题认领（K7，与演员 / 工作室钻取页同口径）：只在该实体本地场景集内按标题匹配；默认隐藏并显示「N 个已在库中 · 已隐藏」徽章 +「显示」按钮；显示后卡片带「在库中」蓝标（可点开本地副本），卡片标签 / 演员图标行末尾显示主题色链环「关联」纯图标按钮（列表模式放在标题下方徽章区「在库中」后），点击原生确认后给本地场景补写当前源编号，成功图标变勾；场景详情弹窗的主按钮为「关联」、「找资源」为「打开场景」（新窗口打开本地场景页），普通未入库场景弹窗保持原样。刷新 / 切页后消失；失败恢复可重试。当前源已有同源编号则跳过写入。
- 标签面板底部可搜索当前查询源站上的其他标签，仅在开启「把必须有标签交给源站」（`askTags`）时提供；优先 stashdb.org，否则首个参与查询的非 TPDB 源，仅有 TPDB 或 `askTags` 关闭时不显示。输入 ≥2 字符去抖查询；点结果加为「必须有」并清空搜索；关闭面板或销毁时取消未完成的查询。
- 翻页后回到列表顶部。
- 工作室含子厂牌与 box 母厂牌层级；源不支持工作室树时状态行说明。
- 失败文案区分：源未支持 / 源上没有该演员或工作室 / 网络失败 / 鉴权失败。

## 12. 入库

### 12.1 场景入库

- 字段预览：标题、番号、工作室、日期、演员、标签、封面。
- 演员三态：新建 / 关联已有 / 跳过。
- 标签：按名字查，没有就建。
- 判重：默认按 stash-box id；`codeDedupe` 打开时番号相同也算同一部（在库判定、列表去重与发现 tab 多源合并同一口径）。
- 批量：选中多个后统一进度，失败逐条报告不中断整批。
- 入库成功后该条从发现列表摘掉（本机 `owned` 索引同步补入源站 id 与番号）。

### 12.2 演员入库

- 预览弹窗支持头像翻页、别名、生日、国籍、性别。
- 入库策略走 `domain/import-actor-policy.ts`（已有则补字段，不覆盖用户手改）。
- 默认字段偏好保存在 `store/import-prefs.ts`（场景 / 演员分开）。
- `stash_ids` 写入统一取本机 stash-box 配置的完整 `endpoint`（`canonicalEndpointFor`），不再回退写 bare host；本地演员查重 / 三态判定 / 关注导入 / 合并 `stash_ids` 均按等价 endpoint 匹配（`sameBoxEndpoint`，如 `javstash` ↔ `https://javstash.org/graphql`）。`javstashAutofill+` 的演员反查与 API Key 匹配遵循同一口径，写回时规范为配置 endpoint 并去重。

## 13. 忽略

| 项 | 口径 |
|---|---|
| 本地存什么 | 只有 id 集（`SSD:dp:ignore.v3`，按 endpoint 分组），约 400 KB 量级；查询 / 写入 / 取消忽略与已读同口径兼容端点别名（旧别名键可读，已有等价键复用不重复写） |
| 服务端存什么 | `meta-ignore.json`：带标题/番号/工作室/日期/前 4 位演员/总数/封面；演员带别名/头像/生日/国籍/性别 |
| 为什么分开 | 完整快照约 4.7 MB，`localStorage` 装不下；列表过滤每帧都要问本地 id 集 |
| 写路径 | 立即改内存与本地 → 500 ms 合并 → `meta_merge` 增量（单批 300 KB，按每条实际 JSON 的 UTF-8 字节估算切批） |
| stale | adopt 服务端 id 集后重放本批与当前 `pending` 新操作，保留新 rev |
| 淘汰 | 每类上限 10000，服务端按 `at` 淘汰并回传 `droppedKeys`，本地照着删 |
| 首读对齐 | 发现页走 `bootstrap_get`；同标签页 5 分钟内 `sessionStorage.SSD:ign:syncedAt` 节流直接 `skip:["ignore"]`，否则带本地 `rev` 条件读（服务端 `meta_peek_rev` 文件头一致只回 `{rev, unchanged:true}`，不回 ids）；演员/工作室「发现」tab 挂载时才 `bootstrapIgnore`，无快照回退 `meta_query limit=0` 文件头快读；adopt 服务端 ids 后回放当前 `pending`，拉取期间新做的忽略/恢复不被覆盖 |
| 管理页取数 | `meta_query` 分块，一屏 96 行，上限 200；`limit=0 && !q && !idsOnly` 只读文件头 rev（`peek:true`，不解析整份 JSON） |
| 导出 | 只带键 `endpoint:id` |
| 导入 | 只补本地没有的键，不覆盖已有记录与忽略时间；展示字段缺省时管理页显示「已忽略的记录」 |
| 恢复全部 | 本地一次删完 + 服务端一次批量删（不逐条 unignore） |
| 忽略图标 / 管理页 | 忽略图标沿用 V2 的 512 实心禁止符，按钮图标槽 `.ssd-dp-banico`（场景弹窗 / 演员动作）与设置页「已忽略管理」`.ssd-set-ignbtn` 均固定深红 `var(--ssd-re-d, #af3029)`（不随 hover 才变色）；已忽略管理「场景 / 演员」为分段胶囊（`.ssd-dp-tabs.ssd-dp-subtabs.ssd-dp-igntabs`：高度 30、`margin-bottom:0`、`display:flex`、桌面 `width:fit-content`，窄屏 ≤760px 铺满一行且两段等分）；卡片令牌对齐原版：场景 / 演员卡背景 `--ssd-bg2`，缩略图 / 头像 / 国旗 / 封面占位 `--ssd-ui2`，卡片保持定宽 170 / 236（窄屏不拉伸成 50%），「恢复显示」小按钮按原版 `.ssd-dp-btn.sm`（4px 9px、无固定高，约 28px；`find.css` 的 5px 10px 只作用于 `.ssd-search-results`）；淘汰提示条用主题黄令牌（`--ssd-ye-tx` / `--ssd-ye`）；演员卡副标 `--ssd-tx2`；底部分页按原版 `plain` 口径靠右、不重复显示总数；已忽略场景卡片弹窗 `.ssd-dp-modal.ssd-dp-igmodal` 对齐原版：overlay `backdrop-filter: blur(2px)`，弹窗 `--ssd-sheet` 底、1px `--ssd-ui3` 边框、宽 `min(760px,100%)`、高 `min(86vh/min(86dvh), 900px)`，关闭钮 30×30、`top:10px; right:12px; z-index:20`、默认底 `rgb(20 20 20 / 70%)` + 1px `rgb(255 255 255 / 15%)` 边框、hover 底 `--ssd-ui3`；全站弹窗关闭叉统一 `MODAL_X_ICON`（14 视口、`stroke-width="1.9"`，复刻原版粗度）。按钮族 hover / disabled 对齐 V2：普通与 ghost hover 换 `--ssd-ui2` 底；primary hover 用 `--ssd-acc-d` 底/边（无 brightness）；solid / solid.danger / solid.gr 各自保持底色并加 brightness（1.16 / 1.16 / 1.08）；tonal hover 22% 主色底，ghost.danger / tonal.danger 有对应红字 hover；`:disabled` opacity 0.38，`.loading` opacity 0.6 且不可点 |

- 首屏 `bootstrap_get` 只在发现页路径（含 SPA 切入发现页时）预热；普通 Stash 页面不预热、不读五份 meta，只调一次 `follow_badge_get` 读后端共享角标（元数据或镜像有变化时后端才自行重算）。演员 / 工作室详情页仅首拉 prefs / gender；打开「发现」tab 时才对忽略名单做节流对齐。
- `bootstrap_get` 支持 `revs`（本机已知版本表）：服务端 `meta_peek_rev` 与客户端 rev 一致时只回 `{rev, unchanged:true}`，不 `meta_load` 整份也不回 `data / ids`；`skip` 列表中的名字本轮直接不读取、不回传。

## 14. 找资源与推送

- 搜索词推断优先级：番号 → 片商 + 演员 → 日期 + 演员 → 标题。
- 结果上限 200 条；超出标记 `truncated`。
- 客户端按匹配度重排，低匹配折叠；可复制磁力。
- 推送：
  - qBittorrent：URL + 用户名 + 密码（或 5.2+ `qbt_` API Key）；分类可选，连接测试会校验分类存在。
  - Motrix：桌面 RPC 或 Server 2.4+；用户名可空，密码位放 RPC Secret / 登录 key。
  - Whisparr v3：**仅 stashdb 源**；可指定质量档案，空则自动（Any / 最小 id）；根目录、监控、添加后立即搜索与标签按设置页 Whisparr 设置弹窗保存值发送；弹窗还可为每个 Whisparr 根目录填一条 Stash 侧路径映射（最长前缀匹配；推送时记录本次映射，导入匹配不到当前配置时回退任务记录），未单独保存的映射默认预填设置页 `stashPath` 并可从 Stash 库扫描路径下拉选择或手动修改。每个路径映射可单独打开「探测」：自检时在对应 Stash 侧目录写 `.sd-probe-*.txt`，通过 Whisparr `/api/v3/filesystem` 反查该根目录是否可见，完毕清理临时文件；默认关闭。
- 所有源站与下载器请求都走后端，前端不直连。

### 14.1 连接测试（底层能力 / 原生设置页「测试」按钮）

V3 设置页内部不单独展示「连接测试」模块（与「自检」重复）；同等检查由设置页底部「自检」调用后端 `backfill_selftest` 承接，以下为底层判据。Stash 原生「设置 → 插件 → stashDiscover」卡片头部还注入一个「测试」按钮（不受发现页总闸影响），点击后弹 Bootstrap Modal 逐项显示结果（可「重新测试」）；测试前强制重读当前保存的插件设置，避免读到 10 秒设置缓存旧值。

一次全测，逐项回报，四态渲染：`ok` ✓ / `bad` ✗ / `skip` –（可选集成没配）/ `unknown` ?（无法从本机判断）。

| 项 | 谁测 | 判据 |
|---|---|---|
| Jackett | 后端 | `t=caps` 可达 + API Key 通过；200 但回 `<error>` 也算失败；解析不出 XML 时提示「确认地址指向 Torznab」 |
| qBittorrent | 后端 | API Key（`qbt_`）或登录 → 版本查询；`save_path` 与分类存在性只作 hint（分类不存在不算失败） |
| Motrix | 后端 | aria2 RPC / Server Web 可达 |
| Downloader Save Path | 后端 | 下载器侧路径（`savePath`，空 = `/downloads`）是否被下载器支持：qBittorrent 本机查目录存在且可写，远程显示 `unknown` 提示确认下载器侧目录；Motrix Server 查 `listAllowedSaveDirs` 白名单根目录（不在范围 / 版本过旧为 `bad`），Motrix 本机查目录，远程 `unknown` |
| Stash-side Download Path | 后端 | Stash 侧路径（`stashPath`，空跟随 `savePath`）目录存在且可读，并用 Stash GraphQL 读库路径确认已在某个库路径内；读不到 Stash 库路径时 `unknown`，未配置库路径或不在库内为 `bad` |
| 路径一致性 | 后端 | 比较两侧生效路径与 qB 可用空间：路径相同为 `ok` 并提示「两侧路径相同」；路径不同时（Docker 容器内路径名可不同）若 qB 与 Stash 侧可用空间差超过 `max(2GiB, 8%)` 判 `bad`，提示可用空间不一致、可能不是同一份文件；可用空间一致或无法读取（非 qB / 未配置 / 取不到）保留 `unknown` 显示 `?`，并提示确认挂载 |
| Whisparr | 后端 | 未配置 → `skip`；通了读版本 + 根目录（没有根目录时提示发送会失败） |
| Trailer Proxy | 后端 | 未配置 → `skip`；格式非法（含 `socks5://`、非法端口）→ `bad`；已配置时只经该代理探测 `https://r18.dev/`（不回退直连），任何非 407 的 HTTP 响应都说明代理可达，407 提示需要认证 |
| stash-box | 前端（直连 Stash） | **不发任何 stash-box 请求**：读 `configuration.general.stashBoxes` + 统计本地演员 `stash_ids`，`ok = 有 api_key 且有本地演员带该 box 的 ID` |

全部只读，不发源站查询；整体 `ok = 所有项 ok`（`skip` / `unknown` 也按 ok 计，不把无法判断算失败）。

下载器项的类型空值按 `qbittorrent` 兜底（原版从插件配置读，缺省即 qBittorrent），
项名恒为 `qBittorrent`，类型只出现在 detail（「暂不支持 X」）。stash-box 项没有
`name` 时 label 回落到源站主机名（去协议与 `/graphql`）。

## 15. 网络口径

### 15.1 超时

| 场景 | 值 |
|---|---|
| 发现页常规 | 20 s |
| 发现页重查询（演员批次、带头像批量） | 35 s |
| tab 单页 | 15 s |
| tab 一次扫描 | 45 s |
| 单次调用总预算（含等待与重试） | 45 s |
| 端点探测 | 8 s |
| 坏端点冷却 | 10 分钟 |

后端统一网关按 `budgetMs` 控制单次调用总预算；预算耗尽可能不再派发下一次尝试。

### 15.2 统一查询网关（插件后端）

- 浏览器不再直连 stash-box / TPDB；`box.ts` / `tpdb.ts` 只把参数交给后端 `box_gql` / `tpdb_get`，由后端限流、重试、UA 与耗时统计。`context.ts` 只负责端点改写、坏端点冷却、`per_page` 学习值与后端调用入口，`transport.ts` 只保留 `RequestMeter`。
- 所有 stash-box GraphQL 与 TPDB REST 共用同一个跨进程队列（`request-pacer.json` + 文件锁），镜像同步、共演补查、列表/热门/演员查询互不叠加，按源总预算计算。
- 同一查询跨进程单飞并复用短 TTL 响应缓存：`box_gql` 45 秒、`tpdb_get` 60 秒；只缓存成功响应，`mutation`/`subscription`、失败与预检错误不缓存；`bypassCache` 可跳过缓存，`cacheTtlMs` 可覆盖 0–300 秒；缓存文件在 `plugin-data/stashDiscover/query-cache/`，键包含 API Key 哈希，不保存明文密钥；命中时返回 `cached: true` 且 `fetchMs / waitMs / requests` 为 0。`box_gql` / `tpdb_get` 返回同时带 `attempts` 与 `sourceKey`（失败也带），用于排查重试次数与命中的源。
- 同步取 TPDB 演员/工作室时，UUID→整型 ID 缓存在 `plugin-data/stashDiscover/tpdb-ids.json`：命中 30 天、负结果（404 / 非父级）6 小时（不续期）、最多 20000 条；正缓存命中满 12 小时后续期，单次同步整批合并写一次；跨进程锁 + 原子写，缓存读写失败不阻断同步。
- UA 使用真实版本号（`stashDiscover/<version>`），同时发 `User-Agent` 与 Api-User-Agent。
- 429 与 5xx/网络自动退避重试（最多 3 次）；429 记该源 5 分钟惩罚并把排队间隔提高到至少 1 s 与当前间隔的 2 倍；4xx 与非 429 <500 立即失败；TPDB 404 返回空记录；GraphQL `errors` 在同步路径重试、浏览器出口返回给前端按 `graphql` 归类。
- 前端 `box.ts` 保留端点等价自愈（`unreachable` 时改写并记住）、`tpdb.ts` 保留 422 学 `per_page=25` 与 401 等 600 ms 重试一次；网络状态按后端返回的 `fetchMs / waitMs / requests` 累计模块耗时与失败（无计时字段的预检失败不记账）。`fetchMs` 只含源站 HTTP 尝试耗时，`waitMs` 单独记录跨进程排队与重试退避。
- 演员详情三围在 stash-box 是数值字段（`cup_size` 是字符串），解析时按标量转字符串再交给 `performerFieldValues` 拼接（如 `90F-56-88`），不能只用字符串判断导致只剩罩杯字母。

### 15.3 端点自愈与分类

- 同一源的等价写法（`/graphql`、带尾斜杠、大小写 host）共用同一条队列与限额。
- 探测失败的候选端点记 10 分钟坏标记，期间不再试。
- 403/401 归 `auth`，429 归 `rate-limit`，连不上归 `unreachable`，其余归 `source`。

### 15.4 限额读取与查询频率排查

- 其他源读取 Stash `configuration.general.stashBoxes.max_requests_per_minute`；用户手动调低时按用户值，0/缺失按 240，并保留 300 ms 地板（有效约 200 次/分）。
- 官方 `stashdb.org` 硬上限 60 次/分，不因 Stash 设置 240 放宽；用户调低时取更低值。
- TPDB 单独按约 1.1 秒一条（上限约 54 次/分），同一 API 共用队列；同步里的演员 UUID→数字 ID、翻页与浏览器出口都走这条队列。
- 设置页「网络状态」第 4 张卡由「最慢模块」改为「查询频率」，调用后端 `box_stats` 只返回当前查询源（请求带当前源 endpoint 与最新刷新轮次 id，后端只读取并计算这一源）的最近一轮刷新请求次数与每分钟峰值：统计该轮（手动主刷新或超 12 小时自动更新，`round.track === true` 时生成并随刷新请求传 `statsRound`）实际向源站发起的 HTTP 请求次数（含重试，缓存命中不计，后台预取/共演/非刷新操作不计）及任意 60 秒窗口最大请求数；后端按源保存最近 12 轮事件时间戳（每轮最多 1000 条），超过 1 分钟仍可查。悬停补充预计排队、源站硬上限 / Stash 设置 / 限流剩余 / 最近 429 / 累计 429；生效惩罚中或 5 分钟内有 429 时标红；停留在设置页时主刷新完成会自动刷新该卡；无轮次记录显示 `—`；重置按钮同时清空本地网络状态与当前源的查询频率轮次事件（保留当前惩罚）。

### 15.5 文案分工

| 类型 | 文案方向 |
|---|---|
| 连不上服务端 | 说「连不上」，不说 `Failed to fetch` |
| 源站取数失败 | 说哪个源、哪一步失败 |
| 限流 | 带 `Retry-After` 秒数 |
| 鉴权 | 说 API Key / 权限 |
| 能力不足 | 说这个源不提供该榜单 / 工作室树 |

### 15.6 错误分类

`ErrorKind` 九类，`classifyError` 在传输层归类（原版 `discover.js:3827` / `stashDiscover.js:733` 同口径）：

| kind | 触发 |
|---|---|
| `auth` | 401 / 403 |
| `rate-limit` | 429（带 `Retry-After`） |
| `blocked` | 其它非 2xx（如 404 / 500 / 502） |
| `graphql` | 响应 200 但带 `errors` |
| `parse` | 响应不是 JSON / JSON 解析失败 |
| `timeout` | 超时 / 主动中断 |
| `unreachable` | 网络层失败（CORS、DNS、离线） |
| `source` | 源站业务错误（兜底） |
| `unknown` | 其它 |

只有 `timeout` / `unreachable` / `rate-limit` 走重试；`blocked` / `graphql` / `parse` 不重试
（重试不会变好，只会多打三次源站）。

## 16. 主题、样式与导航

- 颜色只用主题令牌（`--sx-*` / 原生变量）；角标底色是历史例外，沿用旧值。
- 图标一律渲染 `<svg>` 本体，**不要套 `<span class="fa-icon">`**：Sticky 主题用
  `.btn > span ~ *` 抓「span 之后的节点」当角标，套 span 会把标签文字也吸进去。
- 导航项角标：
  - 默认主题：左上（`left/top: 2px`）；
  - Sticky：主题把角标挪到右上，组件通过 `data-nav="tab|more|nav"` 告诉主题当前挂载点；
  - 检测方式：`closest('.sticky-tab')` / `closest('.sticky-more')` / 存在 `nav.top-nav .sticky-probe`；
  - 不要用 `getComputedStyle(dot).right !== "auto"` 判断接管（绝对定位的 used value 也是 px）。
- 样式必须覆盖：默认、Sticky 与其余四套主题、340–480 窄屏。
- 窄屏（≤760px / ≤480px）布局：页面两侧内边距 6px / `max(4px, env(safe-area-inset-*))`；≤480 卡片档位直接映射列数 3 / 2 / 1（`data-csize=0/1/2`，排除忽略页 `.ssd-dp-iggrid`）；关注分组网格用 `--ssd-grid-pad`（桌面 14 / 窄屏 6）负 margin 贴齐分组卡内沿；外部演员弹窗窄屏（≤760px）按原版 720 档：overlay padding 10 / body padding 14 / head `padding:12px 36px 12px 12px` / close `top:10px; right:12px`，弹窗内网格 `column-gap:6px; row-gap:10px`。
- 卡片三档（`data-csize`）：小档正文走窄卡压缩（标题 12px/1.3/1 行、简介 11px/1.35/2 行、日期 11px、计数 10px、分隔线 4px、`.card-section` padding `6px 6px 0`）；发现页小 / 中档的默认徽章、工作室、时长按档位缩字号并靠边（桌面小档 9px、中档 9.5px，大档默认徽章 10.5px；工作室 / 时长字号随档位缩小，大档工作室跟随 Stash 原生与启用主题；小 / 中档水平内缩桌面 4px、移动端 ≤760px 2px，工作室垂直上移（桌面 top 2px、窄屏 top 1px；`bl` 位置为 bottom 6px / 3px）、时长下移（桌面 bottom 2px、窄屏 bottom 1px），大档默认徽章保持 6px / 窄屏 3px 不额外内缩，大档时长 `bottom:10px`，窄屏小档 9px、中档 9.5px、大档默认徽章 10.5px）；小 / 中档工作室 `max-width:50%` 且改 `height:auto` + 两行截断、时长钉右下并保持落在封面内（`.scene-card-preview` 的 5px 间距移到 `.video-section` 底部，卡片整体排版不变）；中档桌面标题保留 `min-height: 2lh` 两行占位；大档工作室跟随 Stash 原生样式（字号、内缩与窄屏响应式沿用原生及启用主题；无标题占位、无大档专属自定义角标定位）；列表模式默认角标不参与档位字号缩放。设置页仍可调整工作室位置（tr / tl / bl / none）与时长样式（text / badge / none）。卡片简介统一 `white-space: normal` 折叠源站文本里的 `\n` / `\n\n`，避免 clamp 把空白行算入行数导致省略号独占一行或简介与图标间多出空行。场景网格 `.ssd-card-grid` 使用 `align-items: stretch`，同一行卡片等高；卡片 `hr` 恢复原生 `margin-top: auto`（底边距 5px），简介到图标间距稳定为 20px。
- 页面纵向间距按原版三档复刻：`.ssd-dp-page` gap 桌面 `1.1rem`（14px 根字号下 15.4px）/ `≤768px` 10px / `≤720px` 8px；`.ssd-dp-headrow` 与独立 `.ssd-dp-subhead` gap + margin 桌面 `12px / 4px 0 12px`、`≤768px` `10px / 2px 0 10px`、`≤720px` `8px / 2px 0 8px`；独立 `.ssd-dp-subtabs` 下边距 14 / 10 / 8px，嵌在 headrow 内归 0；`.ssd-dp-toolbar` gap 桌面 `0.6rem` / `≤720px` 8px。总览模块 flex gap `0.6rem`、模块下边距 `2.1rem`（末块 0），`.ssd-dp-duo` 下边距 `2.1rem`、内部模块 0、`≤900px` 堆叠 row-gap `2.1rem`；最新/热门/演员/工作室/关注视图采用块级流，避免父级 flex gap 与 headrow 下边距叠加（关注页演员分组间距保持原版 `.ssd-dp-fgrp` 的 12px）；补档 `.ssd-bf` gap 归 0，子 tab 到内容间距统一走 headrow 12/10/8px。
- `svg { margin: 0 }` 在五个根容器上统一清零，避免 FontAwesome 运行时写内联 `margin`。

## 17. 双语与文案

- 所有面向用户的文案走 `tc(中文, English)`，不许把中文直接拼进 DOM。
- 日期一律 `YYYY-MM-DD`；相对时间（「3 小时前」）由 `status.ts` 统一算。
- 数字角标为 0 时不显示节点，不显示 `0`。
- 二次确认：清空 / 重置 / 忽略 / 删除 / 重建必须二次确认（二次确认态、自绘弹窗、浏览器 confirm 三选一）。

## 18. 设置与偏好键

### 18.1 插件设置（`src/plugin/stashDiscover.yml`）

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `recentDays` | string | 空 = 180 | tab 回看窗口；0 = 不限 |
| `previewDays` | string | 空 = 7 | tab 预告窗口；-1 隐藏，0 全部 |
| `indexer` / `indexerUrl` / `indexerApiKey` / `netTimeout` | string | 空（旧配置有 URL 推断 `jackett`）/ 空 / 空 / 120 s | Indexer（资源搜索与补档共用；`jackett` / `prowlarr`）；旧 `jackettUrl` / `jackettApiKey` / `jackettTimeout` 自动回退 |
| `downloaderType` | string | 空 = qb | `qb` / `motrix` |
| `downloaderUrl` / `downloaderUsername` / `downloaderPassword` | string | 空 | 下载器；qB 推送分类改由补档「推送」模块 `pushCategory` 统一提供（旧 `downloaderCategory` 已删除，不再读取） |
| `whisparrUrl` / `whisparrApiKey` | string | 空 | 空则不显示 Whisparr 按钮 |
| `preferredBox` | string | 空 | tab 首选源（endpoint 子串） |
| `codeDedupe` | boolean | false | 番号参与判重（已拥有、列表去重、多源合并、入库必填）；关时只按 stash-box id；刷新后生效 |
| `enableDiscoverPage` | boolean | true | 总闸 |
| `sceneTrailerEnabled` | boolean | false | 场景详情弹窗第 2 张预告位：显示 + 打开即探测预告片；发现页与发现 Tab 共用 |
| `sceneShotsEnabled` | boolean | false | 场景详情弹窗剧照轮播：显示 + 探测剧照（与预告片独立）；发现页与发现 Tab 共用 |
| `trailerProxy` | string | 空 = 直连 | 预告片代理（HTTP/HTTPS，如 `http://127.0.0.1:7890`；无 scheme 自动补 `http://`，不接受 `socks5://`）；预告片探测与下载先走代理、短超时连接失败回退直连；发现页与发现 Tab 共用 |

布尔读取要兼容 `true` / `"true"` / `1`：Stash 有的版本把 BOOLEAN 映射成字符串。
「用户没动过」读出来是 `undefined`，必须按 yml 默认语义兜住。

### 18.2 设备偏好（`SSD:dp:prefs`）

排序 `sort`、每页 `perPage`、视图 `mode`、卡片大小 `csize`、源 `source`（存 endpoint）、
演员子源 `perfSrc`、标签按钮 `tagButton`、问源站标签 `askTags`、累计热度范围 `popRange` /
`popSince`、热门子 tab `trendSub`、性别偏好 `genderFilter`、预告计入 `notifyPreviewScenes`、
Whisparr 档案 `whisparrProfile`、回看窗口 `lookbackDays`、场景卡角标 `badgePos`、
工作室角标 `studioBadge`、时长角标 `durationBadge`、五项上限、总览模块开关/顺序/行数/并排。

写入策略：逐键合并后整份写回；失败返回 `false`。写失败时由页面会话统一 toast 一次（8 秒，中文「设置未能保存：浏览器存储写不进去（可能已满），这次修改刷新后会丢失」/ 英文同义），后续失败不再重复；`silent` 服务端→本地镜像回写不弹。

**跨设备同步**（`plugin-data/stashDiscover/meta-prefs.json`，原版同口径）：上面这些键里只有下面几项
会同步，其余都是「这台设备的看法」，不搬：

| 段 | 字段 |
|---|---|
| 通用 | `source` / `recentDays`（文档键名与原版一致；本地字段叫 `lookbackDays`）/ 通知总闸（`SSD:dp:notify`）/ `notifyPreviewScenes` |
| 筛选 | `tagButton` / `askTags` |
| 推送 | `whisparrProfile` |
| 入库 | 入库默认字段整份，**原版结构** `{scene:{…}, performer:{…}}` |

- 文档键名一律用原版那套：本地 `lookbackDays` ↔ 文档 `recentDays` 在 `PREFS_DOC_KEYS` 里映射，
  读的时候两种都认（老文档写过 `lookbackDays` 也不会丢）。

- 读：启动时拉一次，字段级覆盖本地，本地独有的键保留，白名单外的键一律不认；服务器还没有这份
  文件就用本机当前值建基线。有变化时广播 `ssd:prefs-changed`，页面按新值重画。
- 写：本地先落（即时反馈）+ 200 ms 合并后整份上传；只改了白名单外的键就**完全不传**（否则 rev
  会为一次「本机看法」白白 +1）。rev 落后 → 拉服务器那份、把本次字段盖回去再写一次；仍失败才
  提示一次「已在本机生效但没能同步」。
- 性别偏好走独立通道 `meta-gender.json`（`{ filter: string[] }`，`store/gender.ts`）：启动时服务端优先并回写本地 `genderFilter` 镜像；服务端为空才把本地当前值上传做一次性迁移；设置页改动先 `meta_put` 成功后再落本地并重载数据集，`stale` 时回拉服务端最新值提示重试。角标 / 上限 / 总览模块 / 每页 / 排序 / 视图模式仍为纯本地。

### 18.3 其他本机键

| 键 | 用途 |
|---|---|
| `SSD:dp:read.v1` | 已读时间戳 |
| `SSD:dp:read.seeded.v1` | 已做过一次旧记录迁移 |
| `SSD:dp:ignore.v3` | 忽略 id 集 + 本地 rev |
| `SSD:dp:poll.v1` | 后端共享角标同步到本机的状态（页头时间） |
| `SSD:dp:unread.v1` | 角标缓存（含口径版本） |
| `SSD:dp:notify` | 提醒开关（`"0"` = 关） |
| `SSD:dp:import.v1` | 入库默认字段，**原版结构** `{scene:{…}, performer:{…}}`；读到 3.0 开发版的平铺数据时折叠进 `scene`，下一次写入收敛 |

### 18.4 设置页视觉（对齐原版 2.10.1）

- 分组卡片 `.ssd-set-box` 为 flex column；设置行之间用 `1px solid var(--ssd-line)` 淡分隔线，规则为 `.ssd-set-row + .ssd-set-row` 与 `.ssd-set-hint + .ssd-set-row`（提示行归属上一条设置，分隔线落在下一条前）。
- 回看窗口值按钮（`.ssd-set-valbtn`）：宽 88px、高约 31px，`justify-content:center` + `text-align:center`，数字等宽；日历图标 `.ssd-set-valico` 13×13、颜色 `--ssd-tx2`，与文字 gap 6px 紧贴在右侧、整组居中。
- 总览模块行：左侧 `label.ssd-set-toggle` 内顺序为原生复选框（16×16，accent 主色）→ 模块图标（14×14）→ 文字，整块可点；右侧 `.ssd-set-ctl` 只放「行数」标签（12px / tx3 / nowrap）+ 行数下拉（1–3）+ ↑ / ↓，不再放滑块开关。图标未勾选为 `--ssd-tx2`，勾选后取该模块 `--ssd-mod-c`（色相 78% 混 `--ssd-tx1b`），文字保持正文色；窄屏（≤720px）行改竖排，控件组靠左。
- **设置页自绘下拉**：主设置页所有 `selectControl` / `numberSelect` 改为「隐藏原生 select 作值来源 + 按钮 `.ssd-set-nsel-btn`（CSS 三角，按最长 option 文本 canvas 量宽 `max(44, ceil+31)`）+ body 挂 fixed 面板 `.ssd-set-nsel-panel`」，与原版 `enhanceSettingSelects` 一致：下方剩余 <140px 且上方更宽裕时向上翻，高度上限 340px，横纵 clamp 进视口（edge 8px），面板内部滚动；支持外部 mousedown / window scroll / resize / Esc / 方向键 / Enter/Space，设置页重绘前关闭旧面板。`z-index:30000`，颜色取 `:root` 的 `--ssd-ui2/ui3/tx/accent`。弹窗里的「关联处理」三态下拉保持原生 select（原版弹窗未增强）。
- **入库字段弹窗**：场景 / 演员入口统一走 `openImportFieldsDialog(kind)` 结构：`.ssd-set-fields-modal` 宽 `min(520px,100%)`、14px 圆角、1px `--ssd-ui3` 边框、18px 内边距（≤760px 14px）、30×30 深色半透明关闭按钮；标题「场景入库字段 / 演员入库字段」+ 副标题 + 保存失败提示。三张分组卡：必填（场景：番号按 `codeDedupe` 决定是否锁定、源编号锁定；演员：名字 / 源编号锁定；锁定行 `.ssd-set-cbx` 自绘 13×13 accent 框 + 「必需」标签）、其他字段（两列复选框 + `已选 N / M`，场景 7 项、演员 15 项；≤520px 单列）、关联处理（仅场景：演员 / 标签 / 工作室三态 native select + 说明）。底部左侧「全选 / 全不选 / 恢复默认」、右侧「完成」；批量动作写 `writeSceneImportPrefs` / `writePerformerImportPrefs`（场景全选/全不选同步三态与番号锁定；恢复默认写默认值）。
- **界面分组**：「界面」标题下只有一个 `.ssd-set-box`，顺序为：「宽屏布局」滑块开关 →「总览与列表上限」→「总览模块」→ 默认角标位置 / 显示工作室角标 / 显示时长角标 → 底部说明行（左侧「只影响发现页和演员弹层的场景卡，演员详情「发现」标签不变。」，右侧「恢复默认布局」按钮）。底部说明行不额外加宽/加空行，改为上方 `1px solid var(--ssd-line)` 间隔线（`.ssd-set-hint-row`），hint 自身 margin/padding 归零；窄屏允许换行且按钮保持可见。上限与总览模块分别打开对应配置弹窗。设置页「从收藏导入关注」与「恢复默认布局」两个按钮统一为半透明底非实心样式（`.ssd-set-btn.is-soft`：accent 13% 半透明底 + 38% 描边，hover 20%）。原版按压反馈：关注页「从收藏导入」（`.ssd-dp-btn`）与设置页两按钮（`.ssd-set-btn`）`:active:not(:disabled)` 时 `transform: scale(0.97)`（0.12s 过渡；`prefers-reduced-motion` 停用）。「从收藏导入 / 从收藏导入关注」复刻原版点击反馈：点击进入 `busy`（文案「导入中…」、爱心图标旋转、禁用）→ 成功变 `ok` 绿色实心（`var(--ssd-gr)` 底白字 + `ssd-dp-pop` 弹跳；「已导入 N 位」约 1.4s、「均已关注」约 2s 后恢复 ghost）→ 失败 `err` 红色实心（`var(--ssd-danger)` 底白字，「导入失败」约 2.6s 后恢复）；关注页工具栏/空态与设置页两处入口共享同一反馈状态，设置页直接打开也能导入。反馈状态只就地更新 `.ssd-follow-import` 按钮本身（文案 / face 类 / disabled / aria / title），不触发整页 `render()`；关注页导入成功且新增关注演员时只替换 `.ssd-follow-body` 主体并更新计数，设置页其他模块与关注页顶栏不重建。「恢复默认布局」点击后进入 `ok` 绿色实心「已恢复」 + `ssd-dp-pop` 弹跳，约 1.4s 后恢复 ghost；期间忽略重复点击。
- **恢复默认布局**：仅回滚界面布局相关本地偏好——角标 `badgePos=tl / studioBadge=tr / durationBadge=text`、五项上限回默认 `2/2/2/6/6`、总览顺序/全开/行数/并排回默认、`wideLayout=false`；不动排序、每页、源、筛选、通知等其他设置。点击重置与 1.4s 反馈恢复都只就地替换设置页「界面」模块容器（`.ssd-set-ui-module`），不整页重绘；其他模块 DOM 与异步状态保持原样（避免「持久缓存」等开关重建时先关后开）。
- **宽屏布局**：默认关，仅本机 `SSD:dp:prefs.wideLayout`。开启后 `.ssd-dp-page` 挂 `is-wide`（设置页也挂，切开关立刻生效：页头 / tab 栏 / 刷新按钮即时拉开；设置内容 `.ssd-set` 仍保持 860px 限宽居中）：去掉 1600px max-width 与页面左右 padding，但**不**负向吃掉父容器 `.main.container-fluid` 的 15px 左右 padding——左右各保留原生 Stash 页面同款约 15px 留白，页面/ tab 栏 / 子 tab / 刷新按钮 / 卡片网格在留白内侧铺满；工具栏底框在 ≥561px 改为 `width: fit-content; max-width: 100%; align-self: center` 紧贴工具内容并水平居中（未收起时搜索框保持常态 280px / 多选态 240px 原宽；≤560 窄屏收起态不锁搜索宽度，避免把「更多」挤出第一行），不再横向铺满，同时保留底边框透明。关闭后恢复原限宽布局。
- **配置弹窗**：「总览与列表上限 / 总览模块 / 补档」三个分组分别是一行模块入口（显示上限摘要 `当前 x / x / x / x / x`、总览启用数 `已启用 n/m`、补档「自动化开关与筛选 / 配置」按钮），按钮打开 `.ssd-set-panel-modal`（复用入库字段弹窗的 520 宽 / 14 圆角 / 18 内边距 / 30×30 关闭按钮，底部「完成」）；补档弹窗由 `openBackfillConfigDialog()` 统一创建，设置页与补档页共用同一弹窗，不渲染底部「完成」按钮（通过右上角关闭或遮罩关闭）；宽度 `min(820px, calc(100vw - 28px))`，内容区由弹窗高度约束、body `flex:1; min-height:0` 填满并纵向滚动，窄屏四面板保持单列且不横向溢出。上限与总览弹窗内每次 `onSettings` 后同步局部快照并重建内容，保证连续修改不互相覆盖；补档弹窗四面板各走独立异步加载与保存；输入与开关只改草稿，只有点击各自「保存 / 保存规则」按钮才落盘（关闭弹窗不保存，回车也不隐式保存；推送标签输入回车仅创建缺失的 qB 标签，不写插件设置）。上限与总览弹窗的说明放在底部 footer 左侧、与「完成」同一行（`.ssd-set-panel-foot` / `.ssd-set-panel-foot-hint`）：上限说明「上限只作用于总览、最新与工作室列表。」，总览说明「关闭的模块不参与总览渲染。」；窄屏说明可换行但按钮不缩且保持同一行。极窄屏（≤560px）弹窗高度随内容收缩并在遮罩内垂直居中（overlay padding 10px / 补档弹窗 14px），内容超长时受 `max-height: calc(100dvh - 16px)` 约束后内部滚动。
- **补档模块总开关与配置弹窗**：第一行「启用补档功能」开关，第二行「自动化开关与筛选 / 配置」。开关读写服务端 `control.enabled`，本地缓存 `SSD:backfillEnabled` 并广播 `ssd:backfill-enabled`；关闭即停自动 tick / worker，并隐藏补档 tab 与胶囊，重新打开恢复。说明只保留「关闭后隐藏补档页与胶囊，并停止后台自动搜索、自动推送与自动关联。」。「配置」打开 `src/ui/settings/backfill-panels.ts` 挂载的补档弹窗（`.ssd-sb-settings`，脚本、样式均为 3.0 自研 TS/CSS，不加载 SceneBackfill 资源），副标题「配置自动化、筛选规则与推送。」，纵向排列四个强调色面板（自动化 / 筛选规则 / 推送 / 关联后保存；`.ssd-sb-panel` 顶边渐变、顶部底色、图标块与状态胶囊按面板取主题色相令牌：自动化 `--ssd-or`、筛选规则 `--ssd-bl`、推送 `--ssd-gr`、关联后保存 `--ssd-ma`；弹窗内主保存按钮、勾选框、输入框聚焦边框、chips 选中态、排名行悬停与数字、开关悬停边框、标签选择层高亮统一跟随主题主色 `--ssd-accent`（`--sb-or` 映射 `--ssd-accent`，`--sb-gr` 映射 `--ssd-success`）：
  - **自动化**（`backfill_control` / `backfill_worker`）：守护自动管理，不提供「启动守护 / 停止守护」按钮；标题右侧只读状态胶囊（自动补档中 · N 前 / 正在停止 / 自动补档未运行）。「捕获 → 搜索」「筛选 → 推送」「下载 → 入库」三开关行；总量上限 GB、每日条数、搜索间隔 秒、每小时搜索四个数字框；底部占用与限额、本小时搜索、最近动作与 `保存`（脏态启用，只提交 7 项自动开关与限额，不带 `enabled`）。判定 `enabled && (autoSearch || autoPush || autoImport)`：保存后自动清 stop、置 want、未存活且锁空闲时拉起守护，启动失败在返回里带 `daemonError` 并用 toast 提示但不推翻已保存设置；总开关关闭停守护并清 want；总开关开着但三个自动化全关时不新拉守护、清 want（在跑的按空闲 30 分钟退出）；总开关重新打开且自动化已有开启时自动恢复守护。`backfill_worker` 的 `auto` 动作直接按服务端 control 判断：自动化开启且守护未存活（如 Stash 重启后）时自动拉起；`src/entry/index.ts` 在任意 Stash 页面加载约 3 秒后调用一次 `worker auto` 自愈。Whisparr 模式下隐藏搜索开关与两个搜索限额，文案对齐原版（捕获 → 加片、Whisparr 导入后自动扫描合并）。
  - **筛选规则**（`backfill_rules`）：最低做种、最多文件数、视频最少体积 MB；分辨率 chips、视频格式 chips；标题必须包含、标题排除、整包拉黑关键词；下载哪些文件、样片目录、小文件门槛、规则无法判定四个下拉；「其他规则（高级）」折叠含排序加分表、补档后缀偏好与词表、站址文件偏好与词表、取清单强度、磁力补取开关与每轮颗数、规则原文 textarea；行错误列表；`保存规则` 把表单拼回规则 DSL 并提交数组字段，`恢复默认` 只填回草稿不落盘。默认规则文本不预填整包拉黑关键词、默认 `suffixList` 与 `adFileList` 为空（发版默认不填值，输入框保留 placeholder 示例提示）；后缀 / 站址文件两个词表输入时实时更新对应偏好标题与「怎么选出『最佳』」两行说明，空词表回退为通用标题；未勾选时输入框禁用且不接收指针事件（不显示输入光标）。
  - **推送**（`backfill_settings` / `backfill_settings_update` / `backfill_qb_tags` / `backfill_qb_tag_create`）：Whisparr 模式显示质量档案下拉（读不到 profiles 显示提示）；Motrix 显示「下载器不支持」且无保存；qB 模式显示下载器分类输入 + 推送标签开关、输入框、已选胶囊与 fixed 悬浮多选层（`z-index:100100`，输入过滤、回车选择或新建缺失标签、上下键、Esc 只关浮层不关弹窗、点击外部关闭）；保存走 `values` 批量结构；qB 标签列表读取失败时字段下方显示错误且保留已保存选择。
  - 「初始化插件？」弹窗副标题为「会删除本机全部 SSD:* 偏好与两个浏览器库，并删除服务端的关注 / 忽略 / 性别 / 已读 / 设置五份 meta 与整棵镜像目录。此操作不可撤销。」，主按钮「初始化」为红底白字（`.ssd-dp-btn-danger`）。
- **设置页危险按钮取色**：初始态「重建本源镜像」「初始化插件」「清理全部缓存」用提醒粉红 tonal（`.ssd-set-btn.is-danger`：文字 `--ssd-re-tx`，底 11% / 边 38% / hover 20% + 实边 `--ssd-re`）；二次确认 `.ssd-set-confirm.is-armed` 与初始化弹窗主按钮「初始化」用正红 `--ssd-danger`（`#f03e3e`）；armed 二次确认态 hover 保持正红实心底、白字、边框与底色同色并轻微提亮 `filter: brightness(1.08)`（不落入半透明底或额外描边）；初始化确认弹窗主按钮 hover 边框同样与底色同色；`--ssd-danger` 统一承载危险 / 报错语义，`--ssd-danger-soft`（`#ee9285`）保留给软错误提示（预告失败 X、预取错误段 / 错误点等）。
- **网络状态模块**：设置页「补档」下方、自检上方；面板与自检同款视觉——蓝色强调渐变底（8% → transparent 46%）+ 顶部 2px 渐变条 + 13px 圆角 + 1px 柔边框。用于排查网络问题，数据存 `SSD:dp:network.v1`（只存本机），底部提示文案同一行右侧有「重置」按钮（提示文案占左侧可换行、按钮右对齐；清空记录、作废在途采样并记录关注轮询基线）；切换「查询源」时也会自动重置并重绘该模块。`modules` 记录各条网络链路最近一次源站查询耗时与成败：`latest` 取服务端 `sync_fetch(scope=perf)` 返回的 `fetchMs`（源站 HTTP 耗时）与 `waitMs`（后端排队/退避，仅悬停补充显示；仅浏览器触发的手动刷新 / 超 12 小时后台更新实际源站查询时记录，不含镜像拉块、本地拼装与入库）；`studios` 取 `sync_fetch(scope=studios)` 的 `fetchMs / waitMs`（仅镜像缺失 / 过期 / 强制查询时记录）；`trending / popular / performers` 由插件后端统一查询层返回同样的 `fetchMs / waitMs`（`fetchMs` 只含源站 HTTP 尝试，`waitMs` 是跨进程排队与重试退避；不含过滤、排序、拼装与写缓存）；超时 / 失败同样按后端返回的计时记账并标失败（无计时字段的预检失败不记）；镜像读取或新鲜缓存不再产生模块采样。`rounds` 仍记录最近 7 次「整轮刷新」作为指标卡与折线图口径：手动 `doRefresh` 从刷新开始计时，镜像刷新计为 `latest` 请求，其余数据集作为任务，全部落定或失败后成一截，换源取消旧轮次；每轮生成唯一 `id`（落盘归一化去空白并截断 80 字符，旧版无 `id` 仍可读）并在落盘时派发 `ssd:network-round`，`round.track === true` 时把该 `id` 作为 `statsRound` 随刷新请求传给后端计数（缓存命中不经过限流槽位不计数；后台预取/共演等不带 `statsRound` 的操作不计）；打开页面时超过 12 小时（或镜像缺失）触发的后台静默全量更新也写入同一 `rounds`（`background: true` 且 `autoUpdate: true`，与紧随其后的 `ensureDatasets()` 合并成同一轮；旧版遗留的无 `autoUpdate` 后台轮次读取时丢弃）。改回看窗口、导入关注、切源、轮询重读等辅助静默刷新、首屏按需加载与 `onPollUpdate` 一律 `track: false`：不写 `rounds`、不进「本次耗时」与折线图，只在发生真实源站查询时更新模块采样。`side.server` 记录浏览器 ↔ Stash 服务端的轻量 GraphQL ping 往返延迟（打开设置页网络状态时触发，30 秒内不重复；失败也记录；不再累计 `sync_fetch`）；`side.followPoll` 记录后端 worker 最近一次真实回源轮询的 `fetchMs`（由 `follow_badge_get` 的 `lastMs / lastOk / lastPollAt` 同步，不取前端读取快照的往返耗时；无关注 / 无源不写新耗时）；`side.costars` 记录服务端共演同步最近一次实际向源站补查演员资料的耗时（`costars_sync` 返回的 `profileMs / profileOk`；TPDB 空资料、无源、无需补查不返回，按“最近一次同步”口径本次没补查会清掉旧值显示 `—`）。重置后 `followPollAfter` / `followPollBaselinePending` 作为关注轮询基线：旧共享快照的 `lastPollAt` 不复活，只有更新时间的真实轮询才写入；重置后刷新页面只有真实新的源站查询 / 轮询或服务端新 ping 才会出现。`NETWORK_SHARE_KEYS` 排除按需加载的 `popular`（累计热门）：`networkModuleShares` 占比横条、占比图例、「最近 N 个模块」徽章都不含累计热门（`modules.popular` 仍保留采样）。UI：顶部一行 4 张指标卡（本次耗时、平均耗时、网络抖动、查询频率；前 3 张为整轮刷新口径，抖动 = 相邻且模块集合相同的两轮刷新总耗时差均值；「查询频率」调后端 `box_stats` 只显示当前查询源（源名以右上角小号圆角徽章展示，数值与其余指标卡同样左对齐）的最近一轮刷新请求次数与每分钟峰值（如 `N 次 · 峰值 M/分`，不列出其他源，后端也只算当前源），以最新轮次 `id` 为缓存键加载并监听 `ssd:network-round` 在主刷新完成后自动刷新，超过 1 分钟仍可查，无轮次记录显示 `—`；悬停以「记录最近一轮刷新」说明口径，只补充预计排队 / 源站硬上限 / Stash 设置 / 限流剩余 / 最近 429 / 累计 429（卡片上已显示的请求次数、峰值、上限不重复），限流中或 5 分钟内出现 429 标红；重置时同时清空当前源的后端轮次事件）；下方 `.ssd-net-layout` 两栏面板：左「模块网络耗时占比」（分块横条 + 双列图例，图例带 ms/百分比，失败红标，各模块与侧项悬停 `title` 说明对应口径；图例末尾用 `.ssd-net-legend-divider` 虚线隔开四行侧项：「服务端」「关注轮询」「共同出演」「累计热门」，侧项改用线性图标 `.ssd-net-sideico`（服务端=服务器机架、关注轮询=与关注 tab 同一条 `ICONS.follow` 爱心、共同出演=与共同出演角标同款的双圆相交线性图标、累计热门=火焰），中性色失败转危险色，仅显示 ms/失败，无百分比、不计入占比分母与横条；「关注轮询」尚无真实轮询记录时显示 `—` 且不标失败，悬停 `title` 提示「服务端查询源站耗时 · 上次轮询：N 分钟/小时前 · 成功/失败」或「尚未轮询」；「共同出演」重置后或从未产生记录时不显示整行，第一次共演同步记录后才常显，同步过但本次无需补查演员资料时显示 `—`，悬停 `title` 提示「服务端向源站补查演员资料的耗时 · 上次同步：N 分钟/小时前 · 成功/失败」或「最近一次同步无需补查演员资料」；累计热门固定排在服务端 / 关注轮询 / 共同出演之后），右「近 7 次刷新总耗时」（压缩版 SVG 网格折线图，横向 5 条 + 每个数据点纵向网格，最多 7 个点，失败点红色，后台自动更新点为空心蓝圈，末点标注本次耗时，说明提示带「后台自动更新」）；hint 文案为「模块取各链路最近一次源站查询耗时；服务端=浏览器与服务端通信延迟；抖动=相邻同模块刷新耗时差均值。」，不再重复最慢模块。无记录显示空态文案（仅有侧项时仍显示侧项图例）。≤720px 指标卡 2×2、两栏改单列。
- **自检模块**：设置页最底部（初始化页脚上方），标题只叫「自检」（英文 `Self-check`），不写「SB」。`src/api/backfill.ts::runBackfillSelfTest()` 调 `runPluginOp({ mode: "backfill_selftest" })`，设置页打开自动跑一次并有「重新检测」按钮；结果只缓存在前端模块内存 60 秒（无持久化），避免设置弹窗引发页面重绘时重复探测。面板参考原版 checks panel：`.ssd-set-self` 带绿色顶边渐变、图标块标题、状态胶囊（通过绿 / 无法判断黄 / 需处理红 / 检测中中性）、说明行；检查项 `selfCheckRowNode()` 为左侧色条卡片，含 `OK / ! / ? / –` 胶囊 + 固定宽名称列（桌面 196px）+ 说明/建议一段（非 ok 带 ` — hint`）；≤640px 收成 `36px + 1fr` 两列，值列在名称下方；加载/失败/无项目为虚线空态块。
- **设置页底部顺序与页脚间距**：固定顺序：… 界面 → 预告和剧照 → 补档（总开关 + 弹窗入口）→ 网络状态 → 自检 → 初始化页脚；不展示「连接测试」模块。`.ssd-set-foot` `margin-top:0` + `padding-top:14px`，自检到分隔线（14px flex gap）与分隔线到「初始化插件」按钮（14px）上下对称。
- **设置存储归属**：
  - 仅浏览器本地：界面（宽屏布局 / 角标 / 五项上限 / 总览模块）、工具栏（排序 / 每页 / 网格列表 / 卡片大小）、网络状态（`SSD:dp:network.v1`）、自检（仅内存 60s 缓存）、补档总开关首帧缓存 `SSD:backfillEnabled`。
  - 服务端跨设备：`meta-prefs.json` 内的白名单（查询源、回看窗口、通知总闸、预告计入提醒、标签按钮、问源标签、Whisparr 档案、场景/演员入库默认字段）；已忽略 `meta-ignore.json`；关注 `meta-follow.json`；已读 `meta-read.json`；性别偏好 `meta-gender.json`；补档 `backfill/state.json` 的 `control`（总开关 + 自动三开关 + 限额）。

## 19. 初始化与重置

- **初始化插件**：清本机 `SSD:*`、两个浏览器库（`ssdDiscoverSync`、`ssdDiscoverCache`）、
  V2 遗留的三个无前缀旧键（localStorage 的 `ssd.tpdb.intIds`、`ssd.box.epAlt`、`ssdDisplayMode`）、
  服务端五份 meta 与 `sync/` 目录；完成后停在设置页，**不发起源站查询**。
- **重建本源镜像**：只删该源的服务端 sync，再 full 重取 + 整份重拉本机块；其他源不动。
- **清空已读 / 忽略**：走 `meta_reset`，只能清当前类型，不误删其他 meta。

## 20. 验收与对拍

1. 改完先 `pnpm test`（lint + format + typecheck + build + vitest + python）。
2. `pnpm dev:install` 装进 9999，再打开 9998 原版，同一数据同一视口对比
   （默认 1440×900，窄屏 390；视口用 DevTools 的 `emulate`，不要依赖 `resize_page`）。
3. 文案 / 计数 / 顺序逐条比；能写成断言的写进单测，不靠目测。
4. 纯逻辑改动必须补单测；UI 改动至少截默认主题 + Sticky + 窄屏三张。
3. 每次收口记录：做了什么、遗留什么、与基线的差异、产物大小。

## 21. 已知偏差与遗留

| 项 | 说明 |
|---|---|
| 多源错误择优合并（原版 `mergeErr`） | 不搬：原版只用于「发现演员」模块同时缺 `latest` 与 `trendingPerf`；3.0 该模块只吃 `performers` 单数据集，自带报错 + 重试 |
| 后端返回信封 | 3.0 每个 op 多带 `error` / `version` 两键（原版只在出错时给 `error`），前端不读，属附加字段 |
| `whisparr_status` 的 `mode` | 3.0 回报真实 `mode`，原版硬写 `"whisparr"`；前端只读 `configured` |
| 页头 N 个场景里的工作室并集 | 实现路径不同：3.0 工作室数据集未在数据层剪掉已拥有场景，页头事后过滤（最终口径一致） |
| 历史对齐项 | 页头计数 / 每演员上限 / 总览副标 / 演员卡与工作室 chips 排序 / 工作室钻取头 / 刷新时机等已对齐，具体口径见 §5、§9 与代码单测；历史验收数不再留在本文，需要时查 `git log` |
| 设备级显示偏好不同步 | **有意设计**：排序 / 每页 / 模式 / 卡片大小 / 角标位置 / 总览布局 / 各项上限只存本机；跨设备仅同步 `meta-prefs` 白名单及性别 / 关注 / 忽略 / 已读 |
| TPDB 截断保护（搁置） | `SYNC_TRUNC_RATIO = 0.5` / `SYNC_TRUNC_MIN_ROWS = 20` 为保守阈值；暂不优化，等真实截断样本再校准 |
| Safari 未验证（搁置） | 当前只支持 Chrome/Chromium 系浏览器；Safari 无测试条件，搁置 |


## 22. 补档（订阅 / 下载 / 记录）

### 22.1 定位与数据目录

- SceneBackfill（SB 1.3.2）并入 3.0，**默认 SB 不存在**、不迁 9999 旧数据、不做跨插件层。
- 服务端数据目录：`plugin-data/stashDiscover/backfill/`（`state.json`、`history.json`、`settings.json`、`locks/`）；配置目录优先采用 `server_connection.Dir`，缺失时再向上查找 `config.yml`；引擎设 `PLUGIN_ID="stashDiscover"`、`DATA_SUBDIR="backfill"`，**不读原版 `plugin-data/SceneBackfill/`**（旧独立插件即使仍安装也当不存在）。
- 设置唯一来源为 3.0 yml：`pipeline`、`indexer`、`indexerUrl`、`indexerApiKey`、`netTimeout`、`savePath`、`stashPath`、`pathProbe`、`saveBackfillMeta`；原 SB 的 `downloader` / `downloaderKey` 映射到 3.0 的 `downloaderType` / `downloaderPassword`；`whisparrUrl` / `whisparrApiKey`、`downloaderUrl` / `downloaderUsername` 共用；`downloaderCategory` 已从 Stash 插件设置页删除（`downloaderCategory` 键不再存在于 yml / 前端 Settings）。Stash 原生插件设置页按 Indexer / Downloader / Whisparr 同类字段相邻成组，删除重复的 `jackettUrl` / `jackettApiKey` / `jackettTimeout`；前端 `normalizeSettings` 与后端 `_normalize_config` 对旧配置回退：`indexerUrl←jackettUrl`、`indexerApiKey←jackettApiKey`、`netTimeout←jackettTimeout`，新 `indexer` 为空且旧 URL 存在时推断 `indexer="jackett"`。
- 路径默认口径：`savePath` 空 = `/downloads`，`stashPath` 空 = 同 `savePath`；推送、入库路径映射、qB 临时目录检查与自检统一使用 `download_paths` 生效值，自检不再把空值报「未填写」。自检的「下载器写入路径」「Stash 读取路径」「路径一致性」与设置页测试共用同一套核查：下载器侧是否支持（qB 本机查目录、远程未知；Motrix Server 查可写根目录白名单），Stash 侧是否可读且在 Stash 库路径内，两侧路径相同为通过、不同则显示 `?`（qB 可用空间明显不一致则判失败并提示可能不是同一份文件）。可选开关 `pathProbe`（默认关）打开且两侧路径不同、下载器为 qB 时，在 Stash 侧目录写 `.sd-probe-*.txt` 并通过 qB `getDirectoryContent` 反查，可见判通过、不可见判失败、不支持目录列举或无法连接归 unknown 并说明跳过原因；Motrix 自动跳过探测。
- 下载器分类唯一来源：补档配置弹窗「推送」模块 `pushCategory`（存 `backfill/settings.json`，允许留空原样保存）。有值时补档推送与发现页 / 发现 tab 场景弹窗「找资源」推送共用；发现页「找资源」每次推送前经 `backfill_settings` 读取（不受 `enableDiscoverPage=false` 影响），有值传该值、为空或读取失败传空串（保留旧找资源无分类行为）；补档自身推送空值时回落默认 `stashDiscover`。原版 `SceneBackfill` 的 `settings.json` 不参与读取。
- 自动化开关与筛选存服务端 control（`backfill_control`）：总开关 `enabled`（默认开启）、`autoSearch` / `autoPush` / `autoImport`（默认全关）、`maxTotalGB` / `maxPerDay` / `searchGap` / `searchPerHour`；筛选规则存 `state.json` 的 `rules`（`backfill_rules`，含 DSL `text`、范围/门槛/未知策略、排序偏好与高级项）；推送设置存 `backfill/settings.json`（`backfill_settings` / `backfill_settings_update`：`whisparrProfile` / `whisparrRoot` / `whisparrMonitored` / `whisparrSearchOnAdd` / `whisparrTags` / `pushCategory` / `pushTagsOn` / `pushTags`；`pushCategory` 默认空串且原样保存）。三个 task：`BackfillTick` / `BackfillSearch` / `BackfillImport`（缩略至同一 tick 分发）。
- 补档总开关关闭（`enabled=false`）：`do_tick` 直接返回 `disabled` idle 不执行任何动作，`ticker` 视作 idle；保存关闭时会写 stop 标记并通知在跑 worker 退出（仅在本次确实带 `enabled` 参数时处理停标记）；前端隐藏补档 tab 与胶囊、停止胶囊轮询，当前在补档页则回总览，`?view=backfill` 深链落到总览；已有订阅、下载、记录数据保留，重新开启恢复。

### 22.2 两类订阅与状态机

- **A 型**（库内无文件场景）：主键为 Stash `sceneId`，沿用 SB merge 链路写 `sb_merge_to` / `sb_merge_at`；存量无文件场景不自动进订阅，需在补档「订阅」页点「导入」手动勾选（`backfill_import_scan` / `backfill_import`），仅扫描、不自动全库 capture。
- **B 型**（源站订阅，发现页开启时详情弹窗/批量「订阅」产生）：主键 `src:<host>:<remoteId>`，`state["subs"]` 存快照（含 `studioId` / `performerIds` 源编号），同一份工作记录落 `state["scenes"]` 复用引擎链路；下载完成后按番号/标题在 Stash 查新场景并 `sceneUpdate` 回填 title/date/code/studio/performers/urls 与场景 `stash_ids`（源完整 endpoint + remoteId），复用的工作室 / 演员缺关联时同步补写源 `stash_ids`，新建时直接带源 `stash_ids`，**不 merge、不写 `sb_merge_to`**；封面图不写入 Stash；历史记录保存 `sceneId / studioId / performerIds`（旧历史缺源编号时只补场景 `stash_ids`）。
- 状态机：
  - 订阅：待搜索（`captured`/`no_result`）→ 搜索中 → 待判断（`low_confidence`）→ 待推送（`matched`）→ 移入下载；
  - 下载：下载中（`pushed`/`importing`）→ 待关联（`downloaded`）→ 关联成功 → 记录·已关联；
  - 待关联（`downloaded`）发现原 Stash 场景已被删除：不再反复合并，直接把补档记录迁移到新扫描场景（记录键与 `sceneId` 一起改绑，多个新场景时先合并到第一个再记入该场景），后续按新场景完成导入；已导入（`imported`）记录保留历史不改绑；
  - 待推送（`matched`）推送前先校验 Stash 场景存在且没有文件（不扩大检查到搜索前）：已删或已有文件则清理待推送任务与关联种子，并写入记录·已删除（原因「场景不存在 / 已有文件」）而非静默移除；查询异常保守保留记录。捕获轮转清理与其他自动推送清理走同一口径；
  - 新导入 / 订阅场景时，同源 + 同 `stash_id` 的旧补档任务移入记录·已删除（原因「同源同 ID」）；`codeDedupe` 打开时同番号的旧任务也按此清理（原因「同番号去重」）；已导入记录不参与清理；
  - 任意活动态删除（`backfill_delete`）→ 记录·已删除；删除与下载器联动按桶精确匹配本任务（不按 tag / category 批量删，不碰其他任务）：待关联 / 关联失败只删插件任务与仍在的下载器任务、不删磁盘文件；下载中 / 已暂停同时删除下载器任务与磁盘文件；下载器里已无该任务（任务丢失）只删插件任务、不删文件。Whisparr `remove` 传 `deleteFiles` 开关，qB / aria2 / Motrix 仅对选中记录的 `chosen.hash` 调 `delete(hash, delete_files=...)`；历史 `deletedFrom` 写实际桶（下载中 / 已暂停 / 待关联 / 关联失败 / 任务丢失）；
  - 取消/搁置（parked）不写入记录。
- 发现页与补档总开关对按钮的影响：发现页开启且补档总开关开启 →「订阅」（默认只入内嵌队列，悬停「订阅到补档，默认只入补档队列」；全局 `saveBackfillMeta` 开启时悬停「订阅到补档，同时创建库场景」，点击先走现有入库预览建无文件场景再按 A 型订阅）；发现页关闭或补档总开关关闭 →「加入库」，点击走原入库预览只创建无文件场景元数据，不查订阅状态；工具栏场景批量同理改「订阅 / 批量订阅」。

### 22.3 限额、退避与关联

- 限额由引擎 tick 消耗 `maxTotalGB` / `maxPerDay` / `searchGap` / `searchPerHour`；失败任务按引擎既有退避重试。下载失败 / 任务丢失 / 关联失败只作告警（下载子 tab 用红色三角+感叹号 alert 图标覆盖数字、胶囊第 2 组图标红点 + 胶囊红边框），不计入胶囊「下载中」数字，也不混入待推送等其它数字。
- 下载完成后由 `backfill_progress` / tick 调 `subs.link_ready()` 扫新场景回填；未找到保持「待关联」等待下次重试，不主动触发 Stash 扫描。
- 记录只收终态：`history.json` 由 `history.append_history` 追加、`trim` 到最多 1000 条循环删最旧、原子写；字段含 kind（linked/deleted）、title/code/studio/performers/size/resolution/release、at、sceneId 或 host+remoteId、deletedFrom、torrentRemoved、reason（自动清理原因）等；**不存「待关联」**。删除行「重新订阅」经 `backfill_resubscribe` 做防重（B 型按 `src:host:remoteId`，A 型按 `sceneId`）。

### 22.4 胶囊、导航角标与响应式布局

- 一级 tab 顺序：`总览 / 关注 / 最新 / 热门 / 发现演员 / 工作室 / 补档 / 设置`（「补档」在「设置」左侧）。
- 「补档」tab 后的导航数字角标沿用原 SB `pickBadge` 优先级：`found > ready > active > doneInc(+) > pending`，全部为 0 不显示；tone 色 `gr/bl/cy/ye`，`>99` 截断为 `99+`，已关联增量带 `+`。数据由按需刷新的 `backfill_capsule`（一次返回 `status + history + progress`）计算：`found = counts.push`（Whisparr 模式恒 0）、`ready = counts.awaitLink`、`active = 实时 progress 中 downloading + paused`（与胶囊第 2 组同口径）、`doneInc = 已关联增量`、`pending = counts.judge + counts.seek`。刷新时机：首次挂载、切换补档总开关、页面从隐藏恢复可见（距上次 ≥15s）、`ssd:backfill-changed`（补档页动作 / 打开记录）；发现页仅存在活跃下载（`dlActive > 0`）且可见时 15s 轮询，空闲 / 仅暂停不轮询；补档视图由自身 `refreshData` 轮询取回 capsule 后经事件回传，外壳不再重复请求；卸载时清理定时器与全部事件监听。
- 胶囊按原版统计栏口径固定显示三组，零值也显示 `0`，每组只显示语义图标 + 数量（不显示文字标签；悬停显示文字 tooltip）：第一组动态（`push`→待推送，绿色勾 + 绿色数字 `#1f9d63`，`.is-gr`；`judge`→待判断，黄色三角 + 黄色数字 `#e0a516`，`.is-ye`；`seek`→待搜索，中性放大镜 + 中性数字 `var(--ssd-tx2)`，`.is-mut`；全 0 默认「待搜索」；不再加图标绿点）；第二组「下载中」取实时 `progress.torrents` 中 `downloading + paused`（不含 `awaiting`、`failed`/`missing`）——图标与数字同色：有下载中任务用主题色 `var(--ssd-acc)`（`.is-active`，当前主题为蓝），只有暂停任务用黄色 `#e0a516`（`.is-pause`），无任务继承胶囊文字色；图标右上角：存在失败/任务丢失（`failed`/`missing` 或 `capsule.warn`）时红点 `var(--ssd-danger)`（`.has-fail`）且胶囊边框同步变为淡红（`.has-warn`，使用 `--ssd-danger-soft`，与正红 `--ssd-danger` 红点区分），否则存在无进度任务（qB `state === "stalledDL"`，对应原版 SB 统计栏心跳图标的「长时间没动静」语义；暂停或 0% 下载不算）时黄点 `#e0a516`（`.has-noprogress`）且边框不变，失败红点优先；第三组「已关联」取上次看过「记录」子 tab 后新增的已关联条数（基线 `SSD:backfillHistSeen` 存最新已关联 `at`，打开记录子 tab 即推进并触发胶囊刷新归零）——有值时图标与数字同用确定色 `var(--ssd-success)`（跟随主题成功绿），归零恢复继承文字色。待关联（`awaiting`）不计入第二组数字，只在第二组图标右上角加蓝点 `#3b82f6`（`.has-awaitlink`）；状态点同一时刻只显示一个，优先级红 `#e5484d` → 黄 `#e0a516` → 蓝 `#3b82f6`，告警红框只跟随失败 / 任务丢失；三组数字均 `>99` 截断为 `99+`。
- 「补档」主 tab 角标只显示一枚，按优先级 `待推送(found) > 待关联(ready) > 下载中(active) > 新增已关联(doneInc，带 +) > 待判断+待搜索(pending)` 命中即停，全 0 隐藏；颜色档为绿 `#1f9d63` / 蓝 `#3b82f6` / 青 `#0ea5c6` / 黄 `#e0a516`，`>99` 截断为 `99+`（增量为 `+99`）。
- 补档子 tab 计数（非零才显示，`>99` → `99+`）：订阅 = `push + judge + seek`；下载 = `progress` 中除「待关联」外全部结果（`downloading + paused + failed/missing`），存在失败 / 任务丢失时数字徽章改为红色 alert「三角 + 感叹号」图标 `#e8705f`（数字保留在 `aria-label`），存在待关联时「下载」标签右上角加蓝点 `#3b82f6`；记录 = 新增已关联增量，打开记录子 tab 即清零（记录页内筛选分段仍按全部历史计数）。
- 布局：宽屏下补档 tab 与胶囊同时显示；宽度不足以并排时只隐藏胶囊，不再把数值压进 tab 文案；窄屏（≤760px）tab 栏 4 列网格，胶囊隐藏，「补档」tab 正常占格。胶囊三组均可单独点击，分别直接进入补档的「订阅 / 下载 / 记录」子 tab（不在补档页时同时切到补档页）；不再统一落到上次子 tab。
- 尺寸：桌面端（≥761px）一级 tab 栏（含分段胶囊容器）高度 44px，tab 按钮高 34px；宽屏主 tab（>840px）字号 13.5px、图标 16px、内边距 0 14px，761–840px 收为字号 13px、图标 15px、内边距 0 11px；宽屏补档胶囊高 34px；子 tab 与窄屏四列 tab 保持紧凑高度。一级 tab 栏所有 SVG 图标统一渲染盒尺寸（由 `.ssd-dp-tab svg` 控制，禁止内联尺寸覆盖；磁铁 `viewBox="64 32 512 608"` 按实际字形包围盒（x 96..544 / y 96..576）双向居中；卫星使用 Stash 内置 FontAwesome solid/satellite-dish 路径与 `viewBox="0 0 512 512"`，导航栏和发现页页头一致，不额外留白）。主 tab `.ssd-dp-tab-n` 与子 tab `.ssd-dp-subtab-n` 数字角标收紧为 `margin-left:3px`、`min-width/height:15px`、`padding:0 4px`、`font-size:9.5px`，不撑宽按钮。

### 22.5 前端轮询与记录页展示

- 补档视图可见时 15s 刷新（`refreshData` 并行 `backfill_list` + `backfill_capsule`；一次 `backfill_capsule` 同时返回 `status / history / progress`，补档页首刷直接复用其中的 `progress`，不再单独请求 `backfill_progress`），页面隐藏停轮询，结果连续相同两次降到 60s；每轮 `refreshData` 通过 `ssd:backfill-changed` detail 把 capsule 数据回传给发现页外壳直接同步，外壳不额外发 `backfill_capsule`。轮询数据与上次渲染的 UI 指纹一致时跳过整页 `paint()`（不重建 DOM，避免周期性强制刷新）；本地动作与取清单结束走强制刷新分支，数据未变也重绘页面与当前弹窗以恢复按钮状态 / 清理进度条。
- 子 tab 使用与发现页同款分段胶囊（`.ssd-dp-tabs.ssd-dp-subtabs`），后挂计数（非零才显示）：订阅 = 该页待处理三组全部结果数（push + judge + seek）；下载 = 该页 `progress` 中除「待关联」（awaiting）以外全部结果数（downloading + paused + failed/missing），存在失败/任务丢失时数字徽章改用补档 `BF_ICONS.alert` 红色「三角形 + 感叹号」图标覆盖（`is-warn`，数字移到 aria-label），存在待关联时「下载」标签右上角加蓝点；记录 = 仅已关联增量（`linked` 且 `at > SSD:backfillHistSeen`），打开记录子 tab 即推进基线并归零。页面上方显示发现页同款工具栏：搜索 + 网格/列表 + 卡片大小 + 多选；排序 / 每页 / 标签筛选 / 数据源仍隐藏。订阅页工具栏额外显示「索引器 / 分辨率」两个下拉筛选：选项取自全部待推送（`matched`）场景最佳候选的 `indexer` / `resolution` 去重排序，只过滤待推送组（其余组与搜索词独立），改动即时重绘且不持久化。
- 补档图标体系：`src/ui/backfill-icons.ts` 移植原版 SceneBackfill 的 16×16 / `stroke-width:1.6` / round cap-join 描边图标集（页面内显示 14px），补档内统一使用该图标集，不复用 3.0 的 24 网格图标；分组头、卡片、列表与弹窗图标语义对齐原版：待推送 `check`、待判断 `alert`、待搜索/无结果 `search`（放大镜）、初始待搜索状态 `clock`、待确认 `alert`、缺清单（磁力）`magnet`、已通过 `check`、已淘汰/任务丢失 `x`、下载中 `download`、推送 `upload`、待关联 `link` 与自动入库 `link`、暂停 `pause`、失败 `alert`、关联失败 `link`（红色）、已搁置 `ban`、已删除/移除/删除任务 `trash`、记录日期组 `calendar`；含 `seed`（做种）、`folder`（来源站）、`hourglass`（ETA）三枚；按钮同步改用 SF 网格（推送 upload / 搜索 search / 删除与移除 trash）；一级 tab「补档」图标为原版 SF 导航同款 FontAwesome 实心磁铁（FA6 solid/magnet，448×512，fill=currentColor）。分组头（页面与详情弹窗折叠组）右侧统一显示折叠箭头（`.sb-gh-caret.sb-ico`，14px，折叠时旋转）；记录列表动作改为纯图标按钮（打开场景为外链图标 `<a class="sb-icb" href="/scenes/<id>">`，重新订阅为 refresh 图标，带 `title/aria-label` 且无文字），桌面/中屏动作列固定 30px、≤640px 固定 27px，有/无动作按钮的行状态与徽章列保持对齐，窄屏内容区不再空出右侧约 1/3。记录网格封面「已关联」pill 与列表同色，取 `var(--bf-gr)`（不再使用草绿 `#a9ba5a`）。`.is-h-cy` 语义色修正为青（`#24837b/#5abdac`），补齐 `pu`、固定亮色封面 pill。
- 徽章口径对齐 SF：结果卡（待推送）状态列只显示带图标计数徽章——通过 `check`（确定绿）/ 等待筛选 `magnet`（青）/ 待确认 `alert`（黄）/ 淘汰 `x`（灰），`通过筛选` 为 0 时隐藏，附锁（黄锁无框 13px）与搁置（旧数据）、否决提示；待搜索与待判断卡沿用 `pendingBadges`：`搜到 N 个候选`（`search` 图标）放首位，通过筛选 / 缺清单 / 待确认 / 淘汰仅在计数 > 0 时显示，`待自动搜索 / 待手动搜索` 仅在 `attempts === 0` 时显示，已搜过只保留「第 N 次」；候选徽章按 `resBadge`（分辨率默认中性粗体，命中规则分辨率或 VR 才绿 + check）、做种 `seed` + 数字、来源站 `folder`，不带「免比率」徽章，详情 / 下载 / 记录日期徽章统一为 `calendar` + `MM-DD`（跨年 `YYYY/MM-DD`，title 完整时间）。封面 pill：结果卡只显示标签（不显示免比率、不再叠状态 pill）；待搜索卡保留采集状态 pill；封面左下角 `sb-shot-code` 统一表示搜索词（番号显示番号，标题查询显示「标题」两字），待搜索卡片正文不再重复「搜索词：…」。待推送 / 待判断卡片与列表行只保留主操作（推送 / 搜索）与删除，不再显示 refresh「重试」，待判断不含「确认」按钮（对齐原版 SF 的立即搜索，集成版无搁置）；待搜索组中从未搜索过（`attempts === 0` 且 captured）的卡片 / 列表行底部显示带放大镜图标的「搜索」主按钮，不再显示 refresh「重试」；搜过的保持重试。待判断 / 待搜索卡片不渲染绿色「最佳候选」块，仅待推送（`matched`）取 `bestCandidate`。已知后端英文错误（`Indexer URL is empty` → 「索引器地址未填写」、`qBittorrent / Motrix URL is empty`、Whisparr 未配置、qB API key / 登录 / add / export HTTP、Motrix RPC / Web 认证、`Whisparr returned non-JSON`、`torrent fetch HTTP`、连接被拒绝 / 超时 / DNS / 无路由 / 网络不可达等）由 `bfErrorText` 映射为中文，覆盖 `scene.error`、连接失败原因、下载失败行、加载失败与 toast；中文前缀（如「搜索失败：…」）只翻译内层原因，未知错误保留原文，已知错误在英文界面使用对应英文文案。
- 补档颜色令牌块按 SF 原值使用 `color-scheme: var(--ssd-scheme)` + `light-dark()` 字面值（不走 `--ssd-*` 派生）：线 `rgba(0,0,0,.15)/rgba(255,255,255,.13)`、软线 `.08/.07`、提亮面 `rgba(255,255,255,.68)/.05`、下沉面 `rgba(0,0,0,.055)/.26`、hover `.05/.08`、文字 `#45433e/#c9c7c0`、强调 `#131110/#f6f4ed`、次级 `#78766f/#97958d`、三级 `#a3a199/#6d6b63`、高亮 `#100f0f/#eceae1`、语义色取 SF 明亮档（re `#af3029/#e8705f`、ye `#ad8301/#dfb431`、cy `#24837b/#5abdac`、bl `#205ea6/#66a0c8`、pu `#5e409d/#a699d0`、ma `#a02f6f/#e47da8`）；「确定色」`--bf-gr` 使用 `var(--ssd-success, light-dark(#66800b, #a9ba5a))`——`theme.ts` 采样 Stash 的 `.btn-success` 实底 / `.text-success` 前景（alpha > .5 优先，否则前景，最后回退橄榄绿）并按原版 `fit(gr,[ui,bg],3,dark)` 拟合出 `--ssd-success`。按钮族补 `.hv-warn`（悬停红）、`.hv-acc`（悬停橙）、`.is-risk`（黄描边）、`.sb-btn-link`（链接按钮）；`.sb-btn-sm` 恢复 SF 的 24px 高 / 上下 3 左右 10。补 `.sb-badge--res`（font-weight 600）与 `.sb-lock`。
- 订阅页列表条：左侧只读展示三个自动化状态（自动搜索(放大镜) / 自动推送(上传) / 自动入库(关联)，Whisparr 隐藏自动搜索、自动推送改「自动加片」仍用上传图标）；状态块为药丸形（高 26px、内边距 0 9px、圆角 999px，圆点在前 + 语义图标在后），只显示圆点与图标、不显示文字，悬停用纯 CSS tooltip 显示名称，不可点击且悬停不变色；未开启为 10% 中性灰半透明底、开启为绿色 12% 底。删除顶部汇总文案；右侧「+ 导入」与齿轮按钮，齿轮与 28px 的「+ 导入」同高并垂直居中（`.sb-listbar-btns .sb-icb { height:28px; min-width:28px; padding:0 }`），打开同一套补档配置弹窗（自动化 / 筛选规则 / 推送），关闭后刷新补档数据。
- 补档工具行布局：工具行与子 tab 同处 `.ssd-dp-headrow.ssd-bf-headrow`，头部与下方内容统一留 `14px`；宽屏（>760px）不换行，子 tab 在左，工具行 `flex:1` 紧跟其后（左工具与子 tab 间距 12px），左 `.sb-listbar-meta` 与右 `.sb-listbar-btns` 各自独立底框（1px 边框、`--bf-raise` 底、`6px 11px` 内边距、9px 圆角），右组靠右对齐；订阅 / 下载右侧为操作按钮，记录页左侧为筛选分段（宽屏不再给分段套额外底框）。≤760px 子 tab 一行、工具行换行占满整行并恢复单底框：容器本身带边框底色，左右子组去框透明，视觉合并为一个底框。
- 补档卡片 / 列表行点击弹窗（移植原版 SceneBackfill：只有封面与标题是点击热区，`.is-open-trigger`，标题悬停变 `--bf-or`；多选模式下点击只勾选、不弹窗；弹窗内按钮/链接点击不触发打开；内容区 / 徽章 / 操作区不打开）：
  - 订阅 → 场景详情弹窗（宽 `min(900px, 100%)`）：封面（flex 0 0 264px、圆角 9、sink 底、`object-fit: contain` 完整显示、容器上限 4:3——宽图加载后按自然比例缩短，方图/竖图封顶 4:3 居中留 sink 边）、番号 / 日期 · 工作室（11px 三级灰常规）、标题（15px/600/3 行）、演员 chips、状态 / 候选统计 / ★评分、标签 chips（10.5px 无底 + 细边，perf 标签橙 45% 边 + 10% 底）、详情文本（11.5px/1.55）；动作「重新搜索（主按钮）/ 打开场景 / 删除（悬停红，二次确认态：首次点击变「确认删除」红底红边并 4s 自动复位，再次点击才 `backfill_delete` 并进入记录·已删除、关闭弹窗）」（Whisparr 改为「交给 Whisparr」；不再有「搁置」）；最佳选择块（margin 12 14 4 / padding 10 12 / 圆角 11 / 绿 45% 边 + 9% 底；等宽候选名、徽章、理由 chips、「推送这条」）只在待推送（`matched`）且不在搜索 / 取清单进度时显示，待判断（`low_confidence`）不显示最佳选择也不高亮 best 候选；点击「重新搜索」后立即隐藏最佳选择与 best 高亮，显示 `.sb-pick--pf` 进度块——搜索请求中为「搜索中…」不定进度条（`.is-searching` 滑块动画、按钮「搜索中…」禁用），返回 running prefetch job 后为「取清单中… + done/total 份」百分比进度条并每 2s 轮询 `backfill_prefetch_status`，完成后刷新数据并恢复最佳选择；进入补档页会接管后台仍在运行的取清单任务；候选分组「通过 / 缺清单（磁力）/ 待确认 / 已淘汰（默认折叠，点击分组头展开）」；弹窗正文首个候选分组（如待判断无最佳选择时直接以「缺清单（磁力）」开头）与进度块/最佳选择块之后的首组均留 12px 顶部内边距，不贴头部间隔条；候选改为行式列表（无圆角无卡片底、相邻软线分隔、padding 10 12；最佳行绿 7% 底 + inset 2px 绿竖条；淘汰行降透明度）；每条候选带来源站与理由 chips（细边 + sink 底），失败候选显示卡住原因。
  - 下载 → 下载详情弹窗（宽 `min(720px, 100%)`）：封面（同上完整显示 + 4:3 上限）、番号 / 日期 · 工作室、标题、演员、release、状态；大百分比（26px/700）+ 实色青进度条（4px 高，大号 7px）+ 大小/速度/ETA/日期/百分比/做种徽章 + 种子名（等宽、sink 底细边）；状态行 `.sb-dl-state` 居中排齐，状态徽章与「下载器里没有这个任务 / Whisparr 里没有这个场景」均带图标、等高对齐；动作「暂停（黄描边）/ 继续（主按钮）、重试（失败）、关联（待关联主按钮，有 `importError` 时为「重试关联」+ refresh 图标，走 `backfill_import` + `sceneId` 单场景手动关联）、删除（下载中 / 已暂停 / 待关联 / 关联失败 / 任务丢失均提供，统一走 `downloadDelete` 确认：实时任务提示同时删除下载器任务与磁盘文件，其余提示只删插件任务和仍在的下载器任务、不删文件，确认后 `backfill_delete` 并关闭弹窗，移入「记录 · 已删除」；不再有「移除任务」）、打开场景（链接按钮）」；待关联对象自动入库失败时状态胶囊为红色「关联失败」并使用红色 `link` 图标（不再用三角）；关联入口在有待关联对象的下载卡片 / 列表行 / 弹窗补全为「关联 / 重试关联」。待推送所有「推送」动作（卡片、列表行、详情弹窗最佳选择、Whisparr 按钮、多选工具条）使用向上 `upload` 图标，仅下载中/下载速度/导入等下载语义继续用 `download`。已关联场景不再出现在下载列表，只进「记录」子 tab。
  - 记录 → 记录详情弹窗（同一套 SB 弹窗头）：类型 / 日期 / 大小 / 分辨率等徽章（分辨率走 `resBadgeNode`、日期 `calendar` + `MM-DD`）、release、记录时间；动作「打开场景（`/scenes/<id>`）、重新订阅（已删除且未重复订阅时）、删除记录（确认后走 `backfill_history_delete`，后端按 `kind/at/host/remoteId/sceneId/code` 精确匹配只删 `history.json` 一条，不删场景 / 订阅 / 磁盘文件）」。记录卡片 / 列表行 / 弹窗均提供「删除记录」按钮。
  - 弹窗外壳与关闭钮对齐 SF：overlay `padding:24px` + `rgba(0,0,0,.66)` 底 + 2px 背景模糊（≤560px 8px）；`.ssd-modal.ssd-bf-dialog` 14px 圆角 + 1px `--bf-line` 边 + `0 24px 60px rgba(0,0,0,.55)` 阴影 + `max-height: calc(100dvh - 64px)`（≤560px 改 `calc(100dvh - 16px)` 用满高度）；确认弹窗（`.ssd-bf-confirm-dialog`）宽 `min(420px,100%)`、body `padding:18px`，边框不再压字；弹窗内层 `.ssd-bf.sb-modal` 为 flex 列、12px 字号，并重置 `width:100%/max-width:none/max-height:none/border:0/border-radius:0/background:transparent/box-shadow:none/overflow:hidden/overscroll-behavior:auto`，隔离同页原版 SceneBackfill 全局 `.sb-modal` 样式（其窄屏 `overflow-y:auto` 会叠出第二条滚动条或带入边框背景）。关闭钮统一为 SF `modal-x`：26×26、`--bf-tx2` 图标（14px svg）、`--bf-sink` 半透明底（暗色 `rgba(0,0,0,.26)`）、1px `--bf-line` 细边、圆角 7、无阴影，悬停 `--bf-hi` + `--bf-hover` 底，桌面端盖在封面 / 右上角且不占头部布局；≤640px 单列头部 padding 14、通用关闭钮 `top/right 14px`，动作行与候选自动换行；≤640px 详情弹窗关闭钮固定弹窗 / 窗口右上角 `top/right 6px`，位于封面与弹窗外框之间并轻压封面右上角约 18×18，不改封面布局（头部保持原 14px padding）。
  - 弹窗数据随 15s 轮询与操作 busy 局部重绘并保持滚动位置，关闭时清空当前弹窗渲染器；样式作用域 `.ssd-bf-dialog` + 弹窗根 `.ssd-bf` 复用 SB 样式。桌面端（≥641px）详情 / 下载弹窗按原版 SF 结构滚动：外层 `.ssd-modal-body` 为 flex 列且 `overflow:hidden`（不再出现贯穿头部的整高外层原生滚动条），头部 / 封面 `.sb-modal-head` 固定不滚，仅内容区 `.sb-modal-body` 内部滚动，细滚动条（`scrollbar-width:thin` + 6px webkit thumb，颜色 `var(--bf-line)`，`scrollbar-gutter:auto`）；窄屏（≤640px）仅外层 `.ssd-modal-body` 一个滚动容器（内层 `.sb-modal` `overflow:hidden`），≤560px 隐藏其原生滚动条（`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`），触摸/滚轮仍正常整页滚动。窄屏布局：极窄屏（≤560px）补档详情 / 下载 / 记录 / 导入 / 确认弹窗与全局 `.ssd-modal` 统一四周 8px 留边、圆角 14px，高度随内容收缩并在遮罩内垂直居中，超长时受 `max-height: calc(100dvh - 16px)` 约束内部滚动（补档弹窗上下仅 8px，用满可用高度）；详情 / 下载弹窗 body 不预留滚动条槽（`scrollbar-gutter: auto`）。
- 导入弹窗：`ssd-bf-import-dialog`（宽 `min(920px, 94vw)` 且 `max-width: 920px` 覆盖 `.ssd-modal` 默认 820 上限，1280 宽下卡片 5 列）结构：
  - 头部 `.ssd-bf-import-head`：强调色图标块（34px）+ 标题「导入库内无文件场景」（16px / 行高 1.3），标题下方不再有说明副标题，而是直接显示动态状态「正在读取… / 共 N 条，可选 M 条 / 读取失败…」（`.ssd-bf-import-status`，12px / 行高 1.35）；上下 padding 12/11（移动端 11/10、徽章 32px），整行高约 62px；底部 1px 分隔线，右侧给关闭按钮留位。
  - 无独立扫描条：`.ssd-bf-import-list` 卡片网格直接放在弹窗内容区（`repeat(auto-fill, minmax(160px, 1fr))`，≤520px 两列），默认排序把已订阅卡片放到末尾（稳定排序，其余保持扫描顺序）；列表区顶部留 14px（窄屏 12px）内边距，滚动只发生在 `.ssd-bf-import-listwrap`（桌面 `max-height: min(60vh, 600px)`，≤560px 不再全屏拉满，与全局弹窗一致 8px 留边、高度随内容收缩并垂直居中，超过 `calc(100dvh - 16px)` 时列表区内部滚动）；`.ssd-modal-body` 明确 `scrollbar-gutter: auto` 避免右侧预留滚动条空槽；空态 / 读取失败显示虚线条。
  - 底部操作条 `.ssd-bf-import-bar`：独立底框 + 上分隔线；左侧依次为「全选」胶囊与「刷新」按钮，两者相邻（「导入选中 (N)」由 `margin-left: auto` 推到最右）；三个控件统一 32px 高、上下对齐；保留 `scanBackfillImport(1, 200)` 与 `pickBackfillImport(ids)`。导入提交按后端真实结果提示已导入 / 跳过 / 已失效数量并重扫列表，弹窗保持打开。
  - 卡片：封面 16:9，无图时显示中性影片图标占位；番号不做强调色、不占信息区，只在封面左下角显示中性小徽章（无番号不显示，inset 3px）；左上勾选框 18px、已订阅徽章 9px 字号（inset 5px 贴近封面边缘）；下方显示标题（两行截断）/ 日期 · 工作室 / 演员。
  - 扫描缓存：`importScanCache` 为模块级状态，单次网页内首次打开扫描一次，关闭重开直接复用不重复请求；「刷新」强制重新扫描并更新缓存；导入成功后在缓存里把对应行标为已订阅，避免重开仍可选。网页刷新后缓存清空。
- 下载页列表条：删除顶部汇总文案；左侧连接文案对齐原版（`qBittorrent 已连接` / `qBittorrent 连接失败：...`，名称取 `backfill_progress.downloader`，失败为短句，已知英文原因走中文映射如 `qBittorrent URL is empty` →「地址未填写」）；窄屏 ≤640px 且已连接时只显示「已连接」（保留前面的圆形状态点，失败文案仍完整）；右侧为图标+文字按钮「启动 / 暂停 / 移除」（对应原「全部继续 / 全部暂停 / 移除任务丢失」，功能不变：Whisparr 隐藏前两个；无实时任务或无丢失时置灰；移除丢失先确认）。`backfill_torrent` 支持 `ids` 批量继续/暂停/移除与 `bulk=1` 移除丢失。下载卡片日期（进入下载 / 进入待关联）兼容后端秒级时间戳，展示前统一换算为毫秒。待关联组头 / 状态胶囊改用 `link` 图标，待关联卡片、列表行与下载弹窗均提供手动「关联」按钮（`importBackfillScene(sceneId)`，`backfill_import` 只传 `sceneId`，已关联行不显示）。
- 补档页多选：订阅 / 下载 / 记录三个子 tab 都支持多选；卡片 / 列表行出现勾选框，始终保留「删除」按钮（无选中时置灰不可点）；多选不跨 tab，切换主 tab、补档子 tab、记录分段或执行成功后自动退出多选。多选进入 / 退出与勾选变化原地同步节点状态（延迟挂载 / 移除 `.sb-selcheck`），不重建补档内容区；复选框统一场景卡规格（桌面 18×18 / 1.5px 边框 / 4px 圆角 / 9×5 勾号 1.8px，选中底色 `--bf-or`、勾号 `--bf-on`，窄屏 ≤480px 16×16）；选中态只用单层 2px 内描边伪元素（不再改 border-color + 外扩 box-shadow）；多选态禁用悬停隐藏封面徽章，卡片左上角 `.sb-shot .sb-pill` 向下避让复选框（保持原左距，桌面 top 29px、≤640px top 27px）；列表行封面 `.sb-row-shot` 固定 3:2 比例。
  - 订阅：全匹配「推送」+「删除」、全非匹配「搜索」+「删除」、混合仅「删除」；全选只选第一个未折叠且非空组（「全选本组」，再次点击清空）。
  - 下载：所有桶（下载中 / 已暂停 / 待关联 / 关联失败 / 任务丢失）都可勾选；选中行属于同一桶时前置该桶动作（下载中「暂停」、已暂停「启动」、待关联「关联 / 重试关联」、失败 / 任务丢失「重试」），跨组只保留「删除」；全选只选第一个未折叠且非空组；删除确认按选中桶生成文案（全实时提示同时删文件，全非实时提示不删文件，混合各自说明），确认后走 `backfill_delete`。
  - 记录：全选范围为当前分段（全部 / 已关联 / 已删除）+ 搜索过滤后的整页结果（标题「全选本页」）；选中混合或全部为已关联时动作只有「删除」；只有所选条目全部为 `kind==="deleted"` 时才追加「重新订阅」（已在订阅中的跳过，全部已订阅时置灰）。记录选择键 `bf:hist:<historySelectId(entry)>`（按 `kind|at|host|remoteId|sceneId|code` 稳定编码），批量删除逐条 `backfill_history_delete`，仅移除记录、不删场景 / 订阅 / 磁盘文件；批量重新订阅逐条 `backfill_resubscribe`。
  - 订阅 / 下载删除确认后走 `backfill_delete`，被删任务移入「记录 · 已删除」；可在记录里「重新订阅」，也可在导入弹窗中重新加入。「已选 N · 本页 M 项」计数仍按整页。
- 订阅与下载子 tab 使用 SB 分组头（可折叠，仅显示非空分组）；组内按当前模式渲染 SB 卡片（封面状态 pill、番号/搜索方式、日期或进度、判定徽章、最佳候选凹块、操作）或 SB 列表行（封面+进度条 | 详情 | 状态 | 其他徽章 | 操作，含 1100 / 759 / 640 响应式断点）。记录子 tab 使用同一套 tile / row 外壳与日期分组头。
- 卡片与列表样式沿用原 SB 设计，配色改用 SF 的 `light-dark()` 字面令牌块（随 3.0 `color-scheme` 切亮/暗），作用域限定 `.ssd-bf` / `.ssd-bf-dialog`；卡片大小三档复用发现页 `csize` 偏好：桌面/中屏 160 / 250 / 300px minmax（641–900 中屏小/中档改 3 列），≤640px 按 160 / 250 / 300px 自动列数，≤480px 与发现页同款直接映射 3 / 2 / 1 列（`data-csize=0/1/2`）。卡片排版按三档缩放且中档为默认基准：中档标题 13px、封面徽章 10.5px、卡片徽章 10.5px / 高 19px；小档标题 12px、封面徽章 9.5px、卡片徽章 9.5px / 高 17px，底部动作按钮收为 26×26 纯图标（文字包在 `.sb-btn-t` 内隐藏，保留 `title/aria-label` 与图标）；大档标题 15px、封面徽章 12px、卡片徽章 12px / 高 22px；≤1100 / ≤640 紧凑断点下中档沿用原紧凑尺寸（9.5px 基准），小/大档继续按 9 / 10.5px 拉开档差。卡片内容限行截断：标题最多 2 行（ellipsis）、演员行最多 1 行不换行、卡片徽章区按三档徽章高度最多两行（`max-height: calc(var(--bf-tile-badge-h)*2 + 6px)`，超出裁切不显示）；最佳结果标题单行 ellipsis、徽章行单行 nowrap 且超出裁切。小档卡片正文 / 底部横向内边距收紧为 6px（中/大档保持原值），小档最佳结果块 padding 收为 `7px 7px 6px`。≤640 紧凑断点封面徽章更贴边：状态 pill left/top 2px，搜索词 code left 2px / bottom 1px，日期 right 2px / bottom 1px，带进度条时 code/date bottom 6px。悬停卡片时（仅 `hover:hover` 设备）封面上的 `.sb-pill` / `.sb-shot-code` / `.sb-shot-date` / `.sb-shot-pct` 淡出透明（0.12s），露出完整封面；移开恢复；多选态（`.is-selecting`）禁用悬停隐藏，左上角 `.sb-pill` 同时向下避让复选框（保持原左距）。补档页多选态工具栏响应式：关闭宽屏布局时沿用原版右对齐——≥561px 工具栏右侧预留 90px，视图切换「网格 / 列表」绝对定位在 `right: 10px` 垂直居中，左侧搜索 / 标签 / 多选条在剩余区域居中；开启宽屏布局（`.ssd-dp-page.is-wide`）时视图切换改为回到 flex 文档流，紧接动作按钮右侧，与搜索框 / 标签 / 多选条一起由工具栏统一居中（`padding-right: 10px`，不再绝对定位靠右）；两种布局横向空间不足时都先隐藏视图切换按钮（`.is-select-tight`，搜索与多选条保持单行，多选条保自然宽让搜索框先缩），隐藏后仍放不下时再把多选条整行换到第二行（`.is-select-wrap`）；≤560px 沿用「更多」移动布局（宽屏布局开启时「更多」仍留在搜索 + 标签同一行，多选条独占第二行）；补档三个子 tab 在 ≤560px 均强制收起工具组（列表模式隐藏卡片大小滑块也会收起），第一行固定「搜索 + 更多工具」，多选 / 网格列表 / 卡片大小滑块全部进入更多面板。
- 弹窗遮罩由 `pointerdown` 关闭改为 `click` 关闭：按下起点必须在遮罩本身且点击目标仍是遮罩时才 `preventDefault + stopPropagation` 并关闭，防止关闭后 click 穿透到下层内容；弹窗内拖到遮罩不误关。
- 补档工具栏图标对齐原版：多选入口为「笔 + 框」（原版 `SSD_ICON_EDIT`），全选按钮为空框 / 框 + 勾两态切换；标签筛选为双价签（FA solid tags），移动端「更多工具」折叠按钮为两横 + 两圈；工具栏模块保留未用导出已清理。主导航卫星图标不再写内联 `width/height:1em`，与其它导航图标共用 `.fa-icon` 尺寸（移动端不再更小）。
- 记录页参照 Downloads Toolkit History：分段筛选（全部/已关联/已删除+计数）、日期分组（今天/昨天/近 7 天/月份）、每页 50 + 显示更多；已关联行打开 Stash 场景，已删除行「重新订阅」（已在订阅中则置灰提示）；卡片 / 列表行 / 详情弹窗均提供「删除记录」（确认后只删 `history.json` 条目，列表随之刷新）。

### 22.6 跨导航缓存与启动调用合并

- 发现页采用手写 DOM keep-alive：`entry/index.ts` 持有模块级会话，React 路由卸载只暂停并从 DOM 摘出 `.ssd-dp-page`，不销毁状态、数据集或 DOM；返回发现页直接挂回并恢复轮询/巡检，不重新 `boot()`。关闭发现页总闸（`ssd:discover-disabled`）时才销毁会话。
- 首屏持久化状态（prefs / gender / follow / read / ignore id 集）由一次 `bootstrap_get` 预热，`src/api/bootstrap.ts` 按 name 一次性消费；未预热或已消费后回退 `meta_get`/`meta_query`，写冲突/重试不读快照。
- 镜像按口径由 `mirror_get` 一次取 catalog + 变化块（`store/mirror.ts::pullScopes`），首屏 `load` 结果在 10 秒内供 `studios` 复用；补档胶囊由 `backfill_capsule` 一次返回 `status + history + progress`（同时触发自动关联并减少 Python 进程启动）；入口在任意页面（含发现页）都调用 `follow_badge_get` 读取后端共享角标。

### 22.7 与 SB 原版的已知有意差异

- SB 原「搁置 / parked」tab 删除；库里无文件场景改由「订阅」页「导入」手动导入；原「待处理」更名「订阅」；「记录」为新增（仅终态）；发现页胶囊对齐原统计栏口径并压缩为三组（第 1 组动态待推送/待判断/待搜索，第 2 组「下载中」只计实时 downloading + paused，第 3 组已关联增量），已关联沿用看记录后清零，详细口径见 §22.4；「记录」子 tab 原版没有对应批量动作，集成版提供「删除记录 / 重新订阅」多选且全选按当前分段 + 搜索后的整页结果。
- 补档子 tab 改用发现页同款分段胶囊与子 tab 计数；补档页显示发现页工具栏（搜索 / 网格列表 / 卡片大小 / 多选）；补档卡片、列表与点击弹窗沿用 SB 设计，主题变量改为 SF 同款 `light-dark()` 字面颜色令牌（不引入 SB 的 `--sb-*` 采样脚本），作用域限定 `.ssd-bf` / `.ssd-bf-dialog`，可与独立 SB 插件互不干扰。
- 订阅详情 / 下载 / 记录弹窗按 SB 原版重建；下载待关联对象补齐手动「关联」按钮（走 `backfill_import` + `sceneId`，对应后端 `_import_one`，不与导入弹窗 `ids` 冲突）；记录弹窗为同一套 SB 弹窗头简化版而非独立 done modal。
- 订阅三组与下载四组仅在有条目时显示分组头；记录子 tab 为 3.0 新增，使用与订阅/下载相同的 tile / row 外壳与日期分组头。
- 设置页承载补档总开关与「自动化开关与筛选」弹窗（自动化 / 筛选规则 / 推送三模块，筛选规则与推送之间保持与其余面板相同的纵向间距）；连接/路径等 yml 项由 Stash 原生插件设置页显示。

### 22.8 交互与视觉细节（现行口径）

#### 通用工具栏、选择与弹窗

- 多选入口为「笔 + 框」，全选按钮用空框 / 框 + 勾两态并同步 title。选中动作按视图 `selectionProfile()` 分工：总览=关注+订阅（混合选演员时只留忽略）；关注=已读+订阅；最新已发布=已读+订阅（预告子 tab 取决于 `previewCounted`）；热门=仅订阅；发现演员本地有更新=关注，其他子源=仅入库；工作室 / 钻取=已读+订阅；其余默认关注+订阅。演员钻取与工作室钻取一样支持全选当前页场景卡 / 行并批量已读、忽略、订阅、入库。
- 多选工具条吸顶只把 `position !== static` 且贴顶的 `.top-nav` 高度写入 `--ssd-stick-top`；移动端底部 `.navbar` 不算顶栏。总览网格 / 列表切换固定网格常亮、列表置灰（`aria-disabled=true`、`cursor:not-allowed`、提示「总览页不支持」），不改写 `SSD:dp:prefs.mode`；多选态隐藏切换。
- 通用弹窗关闭钮：`.ssd-modal-close` 半透明底、`--ssd-hi` 45% 描边、× `stroke-width:2.1px`；补档弹窗关闭钮走 `--bf-sink` 底 + `--bf-hi` 38%/55% 描边。遮罩关闭需从遮罩 `pointerdown` 起手、位移 ≤8px、时长 ≤700ms 且非键盘触发（`detail===0`）的 `click` 才生效，防止拖拽误关和 click 穿透。场景 / 补档弹窗均按此口径。
- 场景详情弹窗：恢复 `.ssd-modal-section` 分隔线、`.ssd-modal-acts` 居中；标题右侧不再预留 40px，`.ssd-modal-body` `scrollbar-gutter:auto`；六项信息单行省略并带全文 `title`；番号点击复制（Clipboard API + `execCommand` 兜底）并染绿；「找资源」展开搜索区时按钮置灰，仅 `find-dialog` 状态 / 结果最小平滑滚动，搜索中按钮文案切「搜索中」；「忽略」采用两次点击确认：首次点击整颗转红、文案变「确认忽略？」，4 秒无操作复位，第二次点击才执行忽略；本地演员名前用订书针（回形针）关联图标 `ICONS.paperclip`（16×16 不透明主题色，`top:-4px; left:-5px`，`pointer-events:none`）。
- 插件弹窗返回键栈（`ui/dialogs/back-stack.ts`）：所有弹窗共享一条 history 哨兵，手机 / 浏览器返回键逐层只关最上层弹窗且不退出页面；覆盖 `openDialog` 全部弹窗（场景详情、设置、预取、补档、关注 / 忽略等）以及图片查看器、入库预览、演员入库预览、忽略记录弹窗、演员详情弹窗。手动关闭时释放对应层；替换打开（如演员弹窗内再开演员）复用哨兵不产生重复历史记录。
- 演员 / 工作室详情「发现」tab 工具栏与控件挂 Stash 原生类名（`.filtered-list-toolbar.btn-toolbar`、`.clearable-input-group.search-term-input`、`.form-control`、`.btn.btn-secondary`、`.btn-group`、`.page-size-selector`、`.sort-by-select`、`.zoom-slider-container`），「全部源」放刷新按钮左侧并统一 34px 高；状态用 `.ssd-panel-state.card`；标签 / 演员浮窗、封面徽章、详情弹窗复用发现页共享组件。

#### 卡片、列表、演员与总览

- 点击热区：卡片仅封面 / 标题打开详情，列表仅封面打开详情、标题新标签打开源站；多选态卡片 / 列表任意位置切换选中（列表标题拦默认跳转）。列表沿用原生 `.table-list.scene-table` 内部滚动并记忆 / 恢复 `scrollTop` 与 `window.scrollY`；表头吸顶，首列 `select-col` 放字段开关（`fa-table-columns`，`z-index:60`）与行复选框；字段开关 8 列写 `ssd3:listColumns`，标题列锁定必须保留；封面列锁 160px、缩略图 `object-fit:contain` 完整居中；表头与字段值左对齐（选择框 / 封面 / 演员头像除外）。
- 卡片悬停封面时默认角标（名次 / 在库 / 预告等）、源名角标与工作室 / 时长角标淡出（仅 `hover:hover`；发现页与发现 tab 共用卡片同一口径）；多选态禁用悬停隐藏（`is-selecting` 下上述封面徽章保持可见）；多选复选框在卡片左上角（桌面 18×18 / 1.5px 边框 / 4px 圆角 / 9×5 勾号 1.8px 线宽，窄屏 ≤480px 统一 16×16），选中态 `.ssd-scene-card-check` 显示主题色底与对勾；发现 tab 选中态复选框 / 描边同样走 `--ssd-accent`（`.ssd-tab-pane` 的 `--ssd-sel-acc: var(--ssd-accent)`），不写死固定蓝色；演员中 / 大档多选选中的主题色描边改为卡内 `::after` 2px 内描边，悬停阴影 / 底色不再盖掉选中环。列表未读行 `td` 14% `--ssd-re` 底、封面 2px `--ssd-re` 内描边；卡片未读用 `::before` 9% `--ssd-re` 底 + `::after` 2px `--ssd-re` 内描边（`z-index:12`，`pointer-events:none`），不再用卡片根 `box-shadow`。多选状态变化（进入 / 退出、勾选 / 取消、全选 / 取消全选）原地同步卡片与行的 `.is-selecting` / `.is-selected` / `aria-checked` 及选择栏，不重建内容区（发现页、发现 tab、补档共用此口径；卡片与行事件读节点自身 class，不读渲染时快照）。
- 演员浮窗对齐 Stash 原生：`.hover-popover-content` block 居中限宽 32rem，`.performer-tag-container.row` inline-block（头像在上、名字在下），头像高 100px；本地演员排前、头像点击进入发现页演员钻取，非本地名字排后；同一时刻只保留一个浮窗，重绘清理 body 孤儿；标签 / 演员浮窗 150ms 离开宽限、可悬停、点击不打开弹窗。本地有更新演员卡在视图挂载前直接写 `/performer/<localId>/image`，失败回退首字，不查源站。
- 演员卡三档：小档现有演员小卡（44 头像，桌面最小列宽 168 / 窄屏 140）；中档 `.is-poster.is-sm`（桌面最小列宽 180px、761–900px 收紧 160px、窄屏两列）；大档 `.is-poster`（原生最小档 2:3 封面、桌面最小列宽 225px、窄屏一张一行）。中 / 大档挂原生 `performer-card` / `thumbnail-section` / `performer-card-image` / `card-section` / `card-section-title` / `performer-name` / `gender-icon` / `performer-card__age` / `performer-card__country-flag fi fi-<cc>` 等类名，颜色交给原生组件与主题；国旗重置绝对定位，与年龄同一行靠右下角；桌面悬停隐藏封面角标 / 信息并显示中性色快捷爱心（仅本地演员，点击切换关注）；移动端无悬停逻辑。共同出演角标用两圆横向相交 SVG（18×11、stroke 2.2）+ 同场数字，距数字 2px，补充共演用中性色 `co-plus`。复选框桌面 18×18（1.5px 边框 / 4px 圆角 / 9×5 勾号 1.8px）、窄屏 ≤480px 16×16，中 / 大档与场景卡统一。
- 演员列表模式：动态生成列，头像 `object-fit:contain` 透明容器 110×100；本地有更新含关注（可点击 `<button>` 原生 `favorite`/`not-favorite` 类名）、出生 / 年龄 / 国家（居中）/ 身高 / 作品等列；别名多个以 `, ` 拼接并 `title` 全量；本地「新作」、共同出演「同场」、热门演员榜「热门榜」值 700 加粗并使用 `var(--ssd-fg)`；列开关按子 tab 独立持久化 `ssd3:perfListColumns:<local|co|hot>`（旧共享键 `ssd3:perfListColumns` 在各 tab 首次使用时分别迁移一次），老偏好自动补「关注」列一次（本地），标题列锁定。
- 总览：模块标题图标按色相混色，仅 `state.loading` 或手动刷新 `state.refreshing` 时模块带 `.is-busy`（图标替换成同色发散条纹旋转圈，内容 0.5 透明度），SWR 后台刷新不标忙碌；窗口宽度变化 ≥2px 防抖 200ms 重算卡片行数（忽略高度变化）；每行按最多 14 列准备候选（宽屏最小档单行 14 张），按设置的行数（1–3）裁到实际列数 × 行数；预取名单的「最新发布 / 热门 / 即将发布 / 工作室」来源分别按各自模块同口径取候选；「有新发布的演员」按 `statItems().length` → 最新日期 → 插入序排序；全选按钮带色带勾、rAF 后刷新选中计数。

#### 钻取、关注、热门与响应式

- 工作室钻取头 `.ssd-dp-studiopic` 1:1 方框：主体 `object-fit:contain`，背景 `::before` 用同一张图 cover + `blur(18px) saturate(1.2) brightness(0.46)` 铺满并压暗，封面通过 `--ssd-studio-bg` 传入；无图 / 失败回退首字并清除变量。工作室钻取统计行按「 · 」分段渲染，窄屏自动折行不截断：优先整段折行，单段超宽时在段内自然换行，避免逐字拆开。演员 / 工作室钻取右上角返回按钮 `.ssd-dp-extbtn` 有 1px `--ssd-ui3` 边框，悬停文字与边框同步到 `--ssd-accent-text`；工作室钻取动作区含「工作室主页」与「源站打开」外链（`boxStudioUrl`，新标签 `noopener noreferrer`）。
- 发现演员排序按子 tab 专属并记忆（§9.4 / §8.2）；热门 `since` 模式用 `date-range.ts` 的 `[▾][日期框][日历]` 三格连体与自绘月历（自动补 `-`、700ms/失焦/回车生效），等价窗口仅重绘不重查 `popular`；热门子 tab 在 ≤760px 撑满整行两等分。宽屏布局开启但视口 `<561px` 时工具栏回退整行满宽、可见底边框、默认对齐。
- 关注页：组头展开贴顶并避让固定顶栏 / 吸顶工具栏；组内超过「每页个数」显示尾部 `.ssd-dp-fgrp-more`「查看全部 →」；「详情」和「查看全部」都直接进关注镜像内的本地演员钻取（不查源站）；「全部标记为已读」用原版双勾图标，分组间距 12px，未读点 / 红框用提醒粉红 `--ssd-re`（组副标题用 `--ssd-re-tx`）。
- 场景详情翻页：按打开锚点所在容器（`.ssd-scene-card` / `.ssd-scene-row` / `tr`）收集序列，桌面弹窗外侧左右箭头（窄屏隐藏、不循环、边界禁用），底部提示与等宽 `n / N`；键盘 ←/→ 翻页（忽略输入框 / 选区 / 导入预览），触屏单指横滑阈值 50px、横向 ≥ 纵向 2 倍、起点排除封面；翻页静默关闭旧弹窗重开新场景。场景演员 pill 按性别整颗着色（`pf-f` / `pf-m` / `pf-tf` / `pf-tm` / `pf-nb` / `pf-u`），点击本地演员弹原版浮动卡（96×144 头像 + 左下年龄 / 右下国旗，点卡片新标签开源站演员页，点击外部 / 滚动 / 切弹窗 / 再点同 pill 收起）。
- 关注轮询与共享角标：`follow-badge.json` 是唯一共享权威，`follow_badge_get` 按签名（meta rev / catalog rev / owned 缓存）即时重算并返回同一快照；`backend/follow_worker.py` 持文件锁单实例，每 6 小时轮询；手动刷新 / 静默后台更新 perf 成功后重算角标并重置 `lastAt`，返回值带 `badge`；前端不再做 6h 本地节流，任意页面入口只调用一次 `follow_badge_get`。

#### 图片查看器

- 场景详情弹窗封面 / 剧照与外部演员弹窗头像（共演 / 热门演员榜）点击打开同一全屏查看器 `src/ui/dialogs/image-viewer.ts`（层级 `100000`，高于弹窗 `99999`）：横向 scroll-snap 轨道、左右箭头、鼠标 / 触屏 pointer 拖动、底部 `n / N` 页码、右上角关闭、点击图片外空白关闭；键盘 Esc / ←/→ 只作用于查看器并 `stopImmediatePropagation`，不关闭或翻动下层场景；打开锁 body 滚动，关闭归还焦点；场景弹窗 / 演员弹窗销毁时兜底关闭。场景弹窗预告位不进入查看器。
- 遮罩 `rgb(0 0 0 / 65%)` + `blur(6px)`；每张 slide 有粗环加载动画（52px / 5px 边框），加载中隐藏图片、失败显示「图片加载失败」；`<img>` 初始不设 `src`，当前页立即加载，当前页 load / error 后最多预取 `index + 1` 一张，不预取上一张，拖动期间不预取、吸附结束后补下一张；图片 `width/height:auto` + `max-width/max-height:100%`，按实际尺寸显示且不超过窗口。
- 外部演员弹窗查看器关闭时按当前滚动位置回传最后下标，弹窗头像 / 箭头禁用态 / `n/N` 同步；再次打开从该张开始，「＋ 加入库」也用该张。入库预览「头像」字段显示 `源域名 · 当前张/总张数`（如 `example.com · 6 / 12`，`domain/performer-import.ts::performerImageFieldText`，缺省从 `detail.images` 去重反查；单图只显域名），提交仍写选中的 `avatar`。
- 入库预览：场景详情 / 外部演员弹窗主按钮中文保持「＋ 加入库」，英文只显示「Add to library」不带加号；源站为空的文本字段（标题 / 日期 / 简介 / 导演）输入框显示占位「空」且默认取消勾选，手动输入会自动勾上；任意未锁定行的空白位置（含带输入框 / 下拉的行内非交互区域）点击都切换该行勾选状态。每次打开场景 / 演员入库预览都重新读取发现页设置里的「入库默认字段」（`SSD:dp:import.v1`，服务端 meta-prefs 镜像；发现页关闭时演员页仍会同步）并恢复初始勾选；弹窗内临时调整只作用本次，不回写本地默认字段也不上传服务端。

### 22.9 关联后保存（linkCover / linkShots / linkGallery / linkGroup）

- 补档配置弹窗（`backfill-panels.ts`）在「推送」模块下方提供独立模块「关联后保存」（自带保存按钮，只提交 `linkCover/linkShots/linkGallery/linkGroup/linkShotDir/linkShotLimit`，不影响自动化与推送设置）：四个默认关闭的开关海报（`linkCover`）、剧照（`linkShots`）、图库（`linkGallery`）、合集（`linkGroup`）宽屏一行四个、窄屏两列；下方「剧照文件夹」（`linkShotDir`，默认 `extrafanart`）与「最大剧照数」（`linkShotLimit`，默认 `30`，范围 `1–100`）两列一行；Whisparr 也显示。旧单开关 `linkMedia` 已移除，不迁移旧状态。
- 联动：图库必须至少有海报或剧照作为素材；海报/剧照都关闭时图库不可勾选，关闭最后一个海报/剧照时图库自动取消；服务端 `get_control` / 任务选项归一同样按 `linkGallery && (linkCover || linkShots)` 兜底。`linkShotDir` 只接受场景目录下的相对单层目录名（拒绝 `/ \ : ..` 等），空值/非法回退 `extrafanart`；`linkShotLimit` 只收整数，`0`/非法回退 `30`，超过 `100` 按 `100`。
- 触发：只在补档触发关联那一刻读取控制项；至少一个有效保存开关开启时，A 型（`engine._link_scanned_files` 成功分支）与 B 型（`subs.link_ready` 成功分支）都会调 `link_media.on_linked`：在任务里快照本次开关、剧照文件夹与上限，写场景自定义字段 `ssd_link_media = "1"`（JavShotsAuto 读到后整体跳过同一场景的剧照/封面/图库/合集流程），并在 `backfill/link_media.json` 入队 `queued`，必要时临时拉起 worker；「关联」结果本身仍立即成功，媒体失败只改媒体状态。已入队任务按快照跑完；全关时不写标记、不入队；只服务补档「关联」成功的新场景，不回溯已入库老场景；**不保存预告片**。A 型关联成功同时补写一条 `linked` 历史记录（进「记录」子 tab）；下载列表（`collect_progress` / `collect_progress_whisparr`）不再返回 `imported` 行。
- 队列与重试：`backend/backfill/link_media.py` 维护 `link_media.json`（跨进程文件锁、上限 1000 条），`run_jobs` 每轮 tick 最多消费 1 条；失败按 30s / 120s 退避最多 3 次，之后终态 `failed`；`running` 超过 15 分钟视为卡死可重新认领。`do_tick` / `ticker` 把 `link_media.pending` 视作忙碌（沿用 12s 短轮询），不要求打开任何自动化开关；支持 qBittorrent 与 Whisparr 两条流水线。
- 分项执行：关闭的项不下载、不扫描、不报失败；`hard_fail` 只统计本次开启且失败项。场景已有图库只跳过图库，不再让整条任务退出；场景已有合集只跳过合集。没有开启图库时不跑 `findImages` / `metadataScan`。
- 取数顺序：先 `media.rules.discover(scene.urls)` 多源取 `shots / cover / series`，只补齐本次开启项所需的资源；系列只读站点明确提供的值，优先日文原文（`series.lang == "ja"`），不从番号 / 标题 / URL slug 拼 id 或名称，站点没有系列就不写；媒体缓存（12h 内、`shotsStatus=="ok"`、本地文件有效）优先复用剧照 URL 与本地字节；缺失项用标准番号 / r18 URL 规整出的 content id 走 r18 `combined=<cid>/json` 兜底（不覆盖已命中源的剧照）。r18 / 1pondo 规则有 `cover`（`portrait` / `landscape` / `candidates`）与 `series`（id/name），r18 规则带 `id_pad: 5`；data18 从场景页 `Serie` 链接标题取系列名，mgstage 从详情表 `シリーズ` 行取系列名，kink 场景页无结构化系列字段不配置规则；data18 / mgstage 只提供名称，不拼系列 id。
- 落盘（与 JavShotsAuto 同规则）：剧照写入 `<场景目录>/<剧照文件夹>/<去多碟后缀 base>-<NN>.<ext>`，最多按 `linkShotLimit` 张（默认 30）；目标文件夹已有合格剧照则整目录跳过、不按上限补齐；单张 ≥20KB、尺寸 ≥300×200、≤12MB。海报写 `<场景目录>/<原 base>-poster.jpg`（竖版 / 横版双封面裁右半，需宽 ≥600 才算大封面，≥300 才采用）与 `<原 base>-fanart.jpg`（横版优先，宽 ≥1600 算大横版，最小宽 ≥300）；已有文件满足大图门槛不覆盖，小图会被升级；关闭海报时不写/不升级封面文件。
- 图库与合集：图库开启时只扫描本次落盘与场景目录已有合格文件（剧照目录里的合格剧照 + 已有/本次 `-poster.jpg` / `-fanart.jpg`）建库；没有任何合格文件记「跳过」，`metadataScan` 扫描场景目录并轮询 `jobQueue`（单个任务受 tick 剩余时间约束），按 `findImages` 结果加进图库并把 poster 设为封面；场景已带 `galleries` 只跳过图库；场景无演员且 `ImageMetaSync` 启用时图库跳过（不重试）。图库标题按 JSA 同源的候选（剥标题后缀 → 原 base → 标准番号首段）先按 title EQUALS 复用，再按 code EQUALS 兜底；合集独立执行：仅场景无 `groups` 且站点提供了系列名称时创建/复用同名 Group（有站点 id 用 `custom_fields.ssd_series_id` 区分，无 id 仅按名称复用，不写伪造 id），再 `sceneUpdate` 绑定；Group 封面优先用本地 poster/fanart（若已落盘或目录已有合格文件），否则用取数得到的 cover URL，都没有则无封面。
- 记录展示：只有 `kind=="linked"` 的记录带 `media`（`do_history` 按 `sceneId` 从 `link_media.json` 附加，并带本次 `options` 快照），徽章只挂在「记录」子 tab 的卡片 / 列表行与记录详情弹窗：`queued` 青 `clock`「媒体排队」、`running` 青 `refresh`「媒体保存中」、`done` 绿 `check`「媒体已保存」、`skipped` 灰无图标「无可保存媒体」、`failed` 红 `alert`「媒体保存失败」（tooltip 原因）；详情弹窗只展示本次开启的项（剧照张数、海报、图库、合集与失败原因），旧记录无 `options` 时按四项全开展示。下载详情 / 下载列表 / 场景详情弹窗不显示媒体徽章。

### 22.10 Whisparr 直发、空场景自动导入与记录清理

- 补档模式（`self` / `whisparr`）存于发现页设置 → 补档的 `backfill/settings.json`，按模式独立保存；总开关与关联后保存为共享设置。发现页主按钮按模式与源站映射：stashdb + Whisparr 为直接发送到 Whisparr；其他源 + Whisparr 为加入库；下载器模式均为订阅（stashdb 场景额外提供 Whisparr 发送）；补档关闭时以加入库兜底。Whisparr 直接发送会建立补档任务并发送，后续下载、入库与记录在补档页统一管理；Whisparr 设置仅保留适用的自动化与关联后保存项，自检与设置测试按当前模式检查 Whisparr 版本与根目录。
- 设置页 Whisparr 模块未在 Stash 插件设置里配置 Whisparr 时也始终显示：隐藏「推送质量档案」下拉，改为提示「未在插件页面配置」，「Whisparr 设置」按钮置灰禁用且悬停不变鼠标指针；配置后显示质量档案下拉与独立「Whisparr 设置」行，弹窗配置根目录、监控、添加后立即搜索、推送标签四项（`whisparrRoot` / `whisparrMonitored` / `whisparrSearchOnAdd` / `whisparrTags`，默认自动根目录、监控开、添加后立即搜索开、推送标签空），每个路径映射另带「探测」勾选（默认关）；弹窗内标题下方、表单各行之间与底部操作区上方用主题边框色分割线分隔；根目录从 Whisparr `rootfolder` 下拉选择，也可输入路径经 `backfill_whisparr_root_create` 调用 `POST /api/v3/rootfolder` 新建并回填；标签可读时用多选下拉展示（读取失败回退复选框），也可经 `backfill_whisparr_tag_create` 调用 `POST /api/v3/tag` 新建并自动勾选（仅允许小写字母、数字和连字符；读取失败保留已保存选择）；路径映射左侧 Whisparr 根目录显示为直角底色路径值，右侧输入框默认预填 `stashPath`、可手动修改或从 Stash 库扫描路径（`do_settings.stashRoots`）下拉选择，窄屏自动换行；发现页直接发送与补档/自动化发送都按这些设置构造影片请求，路径映射按所选根目录生效（`whisparrStashRoot` 已删除，不做旧配置兼容）。
- 「空场景自动导入订阅」为共享总控开关：开启时后台轮询抓取最近 300 个空文件场景（手动刷新全库分页补齐）；下载器与 Whisparr 模式均生效。自动导入/手动刷新同时轮转抽查最多 50 条本地未完成任务：Stash 已不存在的归档至「记录 · 已删除」并注明「场景不存在」，已有文件的非下载中任务归档为「已有文件」；查询异常不清理任何记录。
- 「记录 · 已删除」兼作自动导入的阻断标记：被删除的本地空场景不会被自动导入重新加入；手动导入该场景会清除标记并恢复。删除已删除记录时若其原因为「场景不存在」则不再加锁；其它情况在自动导入重新加入时写入锁（跳过自动推送），手动重新导入/订阅会清除待加锁标记。

## 23. 场景详情预告片与剧照

### 23.1 弹窗轮播

- 打开场景详情弹窗自动读 yml 两个开关（`sceneTrailerEnabled` / `sceneShotsEnabled`，默认都关；未显式开启时不显示对应位置也不探测）：
  - 第 1 张固定是纯封面（点击打开图片查看器，包含封面 + 剧照）；第 2 张是预告位（封面做背景占位，独立 `.ssd-carousel-trailer-backdrop` 占位层带轻微高斯模糊 `filter: blur(4px)`，不模糊视频与控件）；第 3 张起依次是探测到的剧照。
  - 打开弹窗即探测预告片，右翻到第 2 张自动播放；失败原因可读化，`HTTP 403` 映射为「HTTP 403（源站地区限制，请使用日本节点）」（英文对应）后仍附重试。
  - 图片查看器关闭时通过 `onClose(finalIndex)` 将场景弹窗轮播定位到最后停留的封面 / 剧照（跳过预告位）；若当前在播预告片先暂停；弹窗已销毁时不操作。
  - 有预告的预告位（`trailerState="ready"` 且视频显示）隐藏右下角「预告徽章 + 页码」，避免遮挡视频原生控件与进度条；无预告 / 探测 / 下载中 / 失败仍显示徽章与页码。
  - 开启剧照查询且探测进行中时，右下角页码徽章用转圈图案代替数字（`.ssd-carousel-counter.is-loading`，title / aria-label「正在查询剧照」），查询结束或失败后恢复页码数字；未开启剧照查询时不转圈；预告片状态徽章仍独立显示。预告片徽章与页码/转圈徽章统一固定高度 24px，页码徽章用 inline-flex 垂直居中、宽度随文字或转圈内容变化，两处转圈共用同一 14px / 2px 描边样式。
  - 场景存在已落库剧照时，所有页码（封面、预告位、剧照）`.ssd-carousel-counter.is-cached` 文字都用主题色 `var(--ssd-accent-text)`；没有本地剧照时保持白色。
  - 剧照与预告探测拆成两个独立的 `media_probe` 并行请求：剧照请求只探测剧照，结果到达即重绘剧照列表、总页数、页码上色与翻页按钮，不被预告片探测或代理超时阻塞；预告请求只探测预告片，独立维护预告位状态、下载与重试。
  - 弹窗挂载后立即补画封面 / 徽章 / 页码 / 翻页按钮，不等 `readSettings` 查询返回；设置读取完成后延迟约 250ms 发起媒体探测。弹窗关闭时清理定时器并中止未完成的探测/预告确保请求，连续快速切换场景时中间场景不发起探测，只探测最后停留的场景。
  - 场景详情关闭按钮（仅 `.ssd-scene-dialog > .ssd-modal-close`）为 30×30、8px 圆角、深中性底 `rgb(20 20 20 / 70%)`、无边框、X `rgb(255 255 255 / 72%)`，hover 红底白叉；其他 `openDialog` 弹窗保持原样。
  - 预告开：打开弹窗后在设置读取完成并延迟约 250ms 发起 `media_probe`（右下角圆形徽章旋转圆圈）→ 有预告则 `media_trailer_ensure` 并后台任务下载到 plugin-data 媒体目录，经插件目录的运行时目录链接提供同源访问，右翻到第 2 张自动静音播放（原生 controls）；无预告提示「没有预告片」；探测 / 加载失败提示具体原因并可重试（重试重新确保 / 探测）。点预告位不打开查看器。
  - 右下角状态组固定显示「圆形预告状态徽章 + `n / N` 页码」：探测 / 下载中为中性旋转圆圈；可用为主题色播放三角；无预告为置灰播放三角；失败为中性播放三角 + 中性 X（继承徽章中性白，不再用淡红），`title/aria-label` 带状态或失败原因。
  - 预告关：预告位整张隐藏（不探测预告片）；剧照关：不探测剧照；两个都关：只剩静态封面，不发起媒体探测。
- 发现 Tab（演员 / 工作室钻取里的发现 tab 弹窗）传 `surface="tab"`：允许命中已有缓存与 24h 短时缓存，但不写 30 天持久缓存、不参与预取；发现页 `surface="page"`。
- 封面多候选（V2 口径）：首图是动图（gif/webp）或与后备图不同域时，先显示静态后备并后台探测首图，成功后替换；失败按候选依次回退，全部失败显示 `ssd-card-cover-empty` 占位。失败写入会话级负缓存 `sessionStorage.SSD:imgfail.v1`（12 小时有效，10 分钟内跳过重试；探测超时不记失败）；手动刷新清空负缓存。详情弹窗首张封面共用同一口径，不改预告 / 剧照轮播结构。
- 图片查看器遮罩 / 模糊 / 加载圈 / 仅预取下一张 / 按实际尺寸展示的口径见上方「图片查看器」。

### 23.2 服务端缓存与探测

- 探测与下载均由 Python 后端完成：`backend/media/rules.py` 与 `backend/media/rule_data/*.json` 负责 5 条源站规则（r18 / data18 / kink / 1pondo / mgstage）；`media_probe` 支持通过 `enable_trailer` / `enable_shots` 只探测对应部分，返回预告 URL、剧照 URL 及逐张 `shotsLocal`（是否本地落库），两侧结果按 linkHash 合并到同一缓存条目；剧照本地化按 `force_local` 判断：`持久缓存开启 && (手动查看 || 预取时下载文件开启)` 时所有源站剧照强制下载保存（含 r18 / 1pondo / mgstage）；持久缓存关闭时能远程就远程，仅规则要求 `cache:"always"` / 带 headers 的仍走短时 TTL。缓存命中但 `force_local` 且缺少本地文件时失效重下。
- 规则与缓存失效：规则 JSON 的签名（`rule_data/*.json` 的 sha256 前 16 位，`ruleSig`）参与缓存校验；规则签名变化时旧台账不复用，下次探测重写。r18 剧照规则会把 `-N.jpg` 占位图 URL 改写为 `jp-N.jpg` 大图（如 `41hodv22150-1.jpg` → `41hodv22150jp-1.jpg`）；data18 剧照兼容懒加载 `data-src` 的 `imb.dt18.com/.../th8/` 并改为去掉 `/th8/` 的全图地址；r18 预告片 `sample_url` 为 DMM litevideo 页面时，继续解析页面 iframe 播放器中的 mp4 直链；同一场景匹配多条规则 URL 时分别探测并合并封面 / 系列候选。
- 探测失败不毒化缓存：规则请求异常在 `find()` 结果中记为 `errors`（如 `r18 probe: ...`）；`media_probe` 对应项状态为 `error` 时不会把 `probed.trailer / probed.shots` 置为 `true`，同 linkHash 且同 `ruleSig` 时保留缓存中已有的成功剧照 / 预告字段（不用空结果覆盖），并返回本次失败状态。
- 台账在 `plugin-data/stashDiscover/media/cache.json`，下载文件在 `plugin-data/stashDiscover/media/files/{trailers,shots}/`（跨进程锁 + 原子写）；插件目录只保留代码，`assets/cache/media` 是运行时目录链接，旧版插件目录里的媒体文件首次访问时迁移到 plugin-data（跨挂载卷用移动 / 复制兜底）。插件目录只读或文件系统不支持目录链接时不写插件目录，错误记入 `media.log`；媒体配置 / 台账 / 清理等操作继续可用，剧照与预告 ensure 回退源 URL，跳过本地下载与预取并不拉起预取 worker。探测结果短时模式 12h 新鲜；持久模式下与文件缓存同寿命（`cacheTtlDays` 天），失败结果仍最多缓存 12h；清理动作按同一寿命清理探测台账。
- **短时模式（持久缓存关闭，默认）**：TTL 24h，默认容量 512MB；每次缓存刷新动作清理预告片文件（跳过 downloading 与删不掉的文件）；仅按需短时缓存。
- **持久模式（持久缓存开启）**：TTL 由服务端配置 `cacheTtlDays` 控制（默认 30 天，范围 1–365 天），默认容量 4GB；可预取；关闭持久缓存后旧台账按短时 TTL 收紧。台账读取时实际到期时间取「写入时 `expiresAt`」与「当前模式 / 时效 TTL」的较小值，因此调小时效后旧条目会按新值提前过期。
- 剧照从服务端缓存 / 规则结果返回；预告片必须由后端下载到 plugin-data 媒体目录后经同源目录链接播放（`Media: Trailer` 任务入口执行前同样确保目录链接，建立失败直接记入 `media.log` 并返回失败不下载；任务支持 Range 续传、进度上报、失败记录）。下载任务不向 Stash 日志页写例行 Info，失败时也不把顶层 `error` 抛回 Stash（前端从媒体台账读取失败状态并显示 403 等文案）；失败原因写入插件数据目录 `media.log`（含时间、来源、场景、URL 与错误，256KB 轮转为 `media.log.1`）。
- 预告片代理（yml `trailerProxy`，HTTP/HTTPS）：所有预告片请求（预取与详情弹窗的规则探测、回退 HEAD、预告片下载）先走代理；代理连接阶段用短超时（探测 8s、下载连接 10s），连接失败/超时回退直连并恢复正常超时（规则 25s、下载 60s）；目标返回的 HTTP 错误不重试直连；剧照图片下载不走代理。

### 23.3 预取

- 仅持久缓存开启且至少开启一项查询时可用；「查询预告片」「查询剧照」两项都关闭时，设置页持久缓存开关置灰并显示关闭、预取按钮禁用，页面初始化 / 刷新与设置页打开时自动关闭 `persistent / prefetchEnabled` 并清空全部媒体缓存（下载文件 / 探测台账 / 预取名单）；仅关闭其中一项保持原状。设置页「预告和剧照」分组的「预取设置与状态」弹窗：
  - 开启预取；来源拆为 5 行「最新发布 / 即将发布 / 关注名单 / 热门 / 工作室」，名称可点击切换开关，每行前面是开关、行尾是数量输入框（各来源独立默认 24，原「每个来源数量上限」行已移除）；关注范围默认「仅未读」（`followScope="unread"`，下拉顺序为 仅未读 → 全部），工作室范围单独设置 `studioScope`（默认 `unread`，下拉顺序为 仅未读 → 全部 → 工作室列表；`list` 取工作室 tab 列表全部收藏工作室、每室按 `studioListCapPerStudio` 截断，不受总览行数限制）；旧配置的 `prefetchSourceOverview` / `prefetchLimit` 作为 4 个总览来源开关与 5 个来源上限的回退值；后端单份名单总量兜底 1000（5 × 200）；探测间隔默认 5s；「缓存时效」按钮显示当前天数（默认 30 天），点击弹出 7 / 15 / 30 / 60 / 90 天预设并写入 `cacheTtlDays`；短时 / 持久容量可在同一弹窗调整；状态区模块化卡片展示当前模式与缓存时效、总已用 / 上限与叠层占用条、预告片 / 剧照分项卡片（本地已缓存数量 / 体积 / 「源站可用 N 条」（探测台账 `ok` 条目数）/ 占比条；缓存占用卡片图例为「已探测 M 条」（台账总条目数））、预取状态与分段统计（成功 / 无数据 / 失败 / 跳过）。「预取状态」标题放在卡片外上方左对齐，同一行右侧是「暂停 / 继续预取」「重写名单」两个纯图标按钮（带 `title` / `aria-label`）；「暂停 / 继续预取」按服务端暂停标记和名单待处理状态显示（未暂停且名单已跑完时禁用，暂停态可点击继续以清除暂停标记）；卡片内「生成…」「有效至…」各带独立底色标签，「本份名单已跑完 / 正在处理…」用深蓝黑底（`#1A2329`）、无边框（正在处理时始终独占一行换到下一行）；具体条目区上方有分割线、限定最大高度可滚动，顺序为「正在处理 → 最新标记（后端 `prefetch_payload.markedOrder` 逆序）→ 其余条目」，随处理推进自动刷新并回到最新进度（状态未变时保留用户滚动位置）。「重写名单」按当前总览/关注来源与预取设置重新 prepare：设置页直接打开时会先按需补拉所需数据集与关注名单；名单签名（5 个来源开关与各自上限、关注 / 工作室范围、下载开关、场景键）未变且已跑完时只续跑不重复查询，签名变化时重建名单并逐条对照现有探测台账 / 本地文件缓存（开启「预取时下载文件」还校验预告片与剧照文件存在且未过期），仍有效的场景直接沿用状态不重复预取，只有未命中缓存的条目进入待处理。点击后立即禁用按钮并在名单 prepare 完成后按实际结果显示在预取标题行、「暂停 / 继续预取」按钮左侧的临时提示（成功类 3.5s、失败 5s）：名单签名未变沿用原名单为「名单未变化，无需重写」，重建且有待处理条目为「已重写名单：待处理 N 条」，重建且全部命中缓存为「已重写名单：无新增」，预取未开启提示「预取未开启」，失败提示「重写名单失败」；等待名单 prepare 不阻塞后续服务端预取进度刷新。底部保留「清理全部缓存」按钮（淡红 `.ssd-set-btn.is-danger`，点击先弹二次确认「清理全部缓存？」；确认后清空全部下载文件 / 探测台账 / 预取名单并清除暂停标记，保留预取设置）。
  - 「预取时下载文件」开关（`prefetchDownload`，默认关）：关闭时预取只探测地址、不下载文件；开启时逐条探测后等待预告片下载完成 / 失败（并本地化剧照）再处理下一条，状态按结果标记。
  - 弹窗右上角关闭按钮与「入库默认字段」弹窗一致：30×30 半透明深底圆角方块 + 白叉 + 同款 hover / 14px 图标。
- 预取默认只做 URL 探测 + 确保（不主动批量下载 mp4；开启「预取时下载文件」后才逐条下载）；一次缓存刷新动作（主刷新按钮 / 页面驱动的后台更新）先 sweep 再 prepare：名单快照 12h 有效，同一签名续跑，签名变化或过期重建（重建时比对现有探测/文件缓存，仍有效的场景不重复预取）。名单有待处理且未暂停时由服务端拉起短命 worker（`backend/media_prefetch_worker.py`，单实例文件锁、脱离页面进程）逐条 probe + mark +（按设置）下载预告片，命中探测缓存的条目不等待探测间隔，跑完名单 / 遇到暂停 / 名单失效即退出，不常驻；浏览器只负责 prepare / pause / resume / ensure 触发与轮询展示，关闭浏览器后已启动的预取仍继续跑，页面启动 / 打开预取弹窗时会补 ensure 恢复 pending worker。暂停标记存在服务端 `cache.json` 的 `prefetchPaused`，不随名单重建 / 刷新动作自动恢复；页面刷新 / 重开后仍保持暂停且按钮显示「继续预取」，点一次即可续跑；清理全部缓存 / 关闭预取时清除暂停标记；≤560px 窄屏下预取弹窗铺满遮罩内除 8px 留边外的宽高（`max-height: calc(100dvh - 16px)`）。
- 插件静态资源映射为 `ui.assets: /: ./assets`（与 Lite 一致），媒体文件地址 `/plugin/stashDiscover/assets/cache/media/...` 可直接命中（`HTTP 403` 文本已映射成地区限制提示）。
- 来源候选：总览当前可见模块的场景 + 关注名单（去重后按各源上限截断）；排序按总览 / 关注页当前有效排序。

### 23.4 设置页分组

- 「预告和剧照」分组位于「界面」下方、「补档」上方：
  - 「查询预告片」「查询剧照」只读展示 yml 当前值，各自带说明；下方 yml 说明「以上两项由插件 yml 设置控制…」单独成矮行，上方 `1px solid var(--ssd-line)` 分割线（`.ssd-set-hint.ssd-set-yml-note`）。
  - 「查询预告片」与「查询剧照」都关闭时，「持久缓存」开关禁用并显示关闭，副标题提示「查询预告片与剧照都已关闭，缓存已关闭并清理。」并自动清空媒体缓存；设置读取完成前开关与预取按钮保持禁用。正常时开启态副标题「开启：预告片/剧照 持久保存到服务端 plugin-data 目录，可开启预取。」；写入后端 `media_config_set`，关闭时「预取设置与状态」按钮置灰不可点。
  - 「预取设置与状态」按钮：设置页同款灰色实心 `.ssd-set-btn`，左侧云描边图标（`ICONS.cloud`），文案不带省略号；打开上节弹窗；弹窗宽 `min(620px, 100vw - 24px)`，内容区 `padding: 16px 18px 18px`（窄屏 14px），外框与内框留距不叠边。
- 服务端配置（持久缓存、容量、预取参数）存在 `media/cache.json` 的 `config`，前端只读写该配置，不另造本地覆盖开关。
- 窄屏设置行：短标题 + 开关 / 短下拉 / 短只读值（查询源、回看窗口、角标位置 / 工作室角标 / 时长角标、宽屏布局、启用补档功能、查询预告片 / 查询剧照、持久缓存）使用共用 `ssd-set-inline`，≤720px 保持「标题左、控件右」单行（标题放不下时自身换行、不截断）；预取弹窗设置行沿用同类规则。inline 行与预取来源行的开关取消继承的 7px 下边距并垂直居中，避免开关比文字偏高。

- 发现 tab 与发现页共用场景列表 `sceneRows`（字段开关 / 列持久化 / 多选）与详情弹窗动作接线：弹窗传入源站打开地址、本地演员判定（回形针）与演员头像卡；弹窗外主按钮中文「加入库」（保留加号）、英文「Add to library」（不带加号；多选工具栏简化为「入库」；英文不变），发现 tab 详情弹窗点击「加入库」走单条入库预览 → 确认 → 新建空文件场景。左上角唯一有意差异仍是动作按钮（发现 tab 始终「入库」，发现页有补档开关时「订阅」否则「入库」）。时间范围选「自某日起…」时预填当前窗口起点，窗口起点未变只重绘不重扫源站；标签筛选「清除」始终显示、数字角标用主题色；搜索框有词时显示清除按钮（FA xmark，可点击清空），搜索后标签筛选的选项与数字只统计搜索结果；搜索与标签筛选只重渲染工具栏以下内容，保留搜索输入框与标签面板本身（搜索输入不被重建打断、光标不丢；窄屏选标签时面板不重挂、页面不跳顶）。
- 发现 tab 只有「本页切原生 tab」之外的跨页会话快照：`loadPanel` 全局只保留最近一位实体的结果，TTL 10 分钟（原版 v2.7.10 `_tabSnap`）；快照签名包含实体、窗口、排序、首选源、源端点 / 源编号与标签规则，命中时按当前在库键重新过滤并重算排序，不发起源站查询；换到另一位实体后旧快照被替换，再回原实体会重新查询；主刷新 / 手动重试传 `force` 清掉并忽略快照；空结果与查询失败不写快照。

- 优先源 `preferredBox`（endpoint 子串，忽略首尾空白）：演员 / 工作室发现 tab 有首选源编号时只查首选源并隐藏封面源徽章；首选源无编号则回退其他有编号源，空态 / 无匹配说明与结果提示条注明回退。多选态选择框优先于未读框：卡片隐藏未读 `::after` 红框只留主题选择框，列表未读封面红描边改主题色；简介不超过 5 行不显示「展开简介」；「展开简介 / 折叠简介」按钮保持轻量文字按钮样式（不照搬原版通栏按钮），文字右侧带向下 / 向上箭头（展开态图标旋转 180°）；「找资源」搜索区仅在点击后挂载。
- 发现 tab 详情弹窗翻页通过 `onNavigate` 静默关闭旧弹窗后按新场景重建接线（动作、源站地址、演员回形针与头像回调都绑定当前场景），与发现页 `openFor` 口径一致。
- 在库场景（发现页与发现 tab，无论本地是否有文件）一律剔除；订阅只入补档队列，仅开启「订阅时同时保存场景」时建无文件场景。发现页卡片（网格）与列表视图中，存在补档订阅记录的未入库场景显示「已订阅」徽章（源站键 `src:host:id` 或已入库本地场景 id 同 `markIfSubscribed` 口径）；订阅成功即时出现，取消 / 删除订阅后消失；已订阅索引从服务端补档列表异步加载并缓存，补档变化事件触发刷新；详情弹窗翻页与关闭后重绘沿用同一角标。
- 发现 tab 未来日期场景补齐「预告」徽章：网格保留在封面徽章区（源名独立左下角），列表在标题下方显示「预告」；发现页多选态下演员中 / 大档不隐藏头像徽章 / 爱心 / 年龄国旗。
- 手动刷新失败降暗只作用于发现页列表区（内容区按 `data-view` 区分），不影响补档页与设置页。
- 发现页与发现 tab 的多选选中态、补档多选、未读框与主题令牌（`--ssd-re` 提醒粉红 / `--ssd-re-tx` 文字粉红 / `--ssd-danger` 危险正红 / `--ssd-danger-soft` 软错误浅红 / `--ssd-gender-*-bg`）按当前最终口径执行。

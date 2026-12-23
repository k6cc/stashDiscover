# 详细口径文档

> 目的：把「这个功能到底怎么算」写死，改代码前先对照，评审时可直接引用。
> 顺序约定：**原版 v2.10.1 的实际行为 > 本文 > 代码注释**。三者不一致时先修代码，
> 再把结论补回本文；本文没写到的，以代码 + 单测为准，并补一条。
> 交接背景见本地 `docs/HANDOVER.md`（仅本地保留，不进仓库）。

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
| 已读本机合并写 | 300 ms | 同上 |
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
| 429 重试（浏览器直连） | 最多 2 次（单次调用最多 3 个请求） | `core/ratelimit.ts` |
| 退避（浏览器直连） | 2 s / 4 s；`Retry-After` 上限 15 s | 同上 |
| 限流惩罚（浏览器直连） | 该源 5 分钟内间隔 1 s | 同上 |
| 后端回源重试 | 3 次；1.5 s / 3 s；4xx（含 429）不重试 | `backend/stashDiscover.py` §15.4 |
| TPDB 串行节流 | 每次请求前 0.4 s | 同上 |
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
- **在库 / 未入库**：Stash 本地库是否已有该场景；判据是 stash-box id（可选番号）。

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

- 列表渲染：**只读镜像**，打开页面默认零源站请求；仅当镜像超过 12 小时才让服务端补一轮。`perf` 与 `studios` 统一使用共享新鲜期 `MIRROR_FRESH_MS = 12h`（不再给工作室单独设 6 小时）。
- 第 135 轮细修：补档胶囊下载组仅显示一个状态点，优先级 红（失败/缺失，`#e5484d`）→ 黄（stalledDL 无进度）→ 蓝（有待关联），告警红框只跟随失败；演员中/大卡封面叠加年龄与国旗，桌面悬停隐藏封面角标/信息并显示中性色快捷关注爱心（仅库内演员，点击一次关注/取关），共同出演徽章在中/大卡改高对比蓝底白字；关注页演员组取关图标为爱心加斜杠，tab 未读点统一 `--ssd-re`；标签筛选弹窗加分割线、灰色提示、未选禁用清除，标签数字只统计当前 tab 数据集。
- 第 136 轮细修：演员中/大卡年龄带「岁」、国旗改用 Stash 原生 `fi fi-<cc>`（不再依赖 flagcdn），卡片/封面/名称/演员名/性别图标/年龄/国旗同步挂原生类名（`performer-card` / `thumbnail-section` / `performer-card-image` / `card-section` / `card-section-title` / `performer-name` / `gender-icon`）；共同出演中/大卡封面角标改为「两圆横向相交」图案 + 同场数字；演员列表本地 tab 增加「关注」列（红心/白心，参考原生 favorite 状态），本地「新作」、共同出演「同场」、热门演员榜「热门榜」列值加粗；未选标签时清除置灰但保持默认指针，切总览/发现演员 tab 保留已选标签且仅显示已选标签、计数为 0、其他标签消失，切回场景 tab 恢复统计；演员钻取缓存命中时在构建头部前回填本地档案，修复二次打开丢失别名/国旗等详情。
- 第 137 轮细修：演员钻取性别行（性别 · 年龄 · 生日）改 flex 垂直居中；演员列表三处加粗数值改名称值色 `var(--ssd-fg)`，关注列爱心改为可点击按钮（阻止行点击，点击关注/取关并切红白心）；共同出演封面角标 SVG 放大加粗（18×11、stroke 2.2、距数字 2px），发现演员与总览页统一使用该角标（总览页同样跟随小/中/大卡布局），旧「共同出演 / 补充共演」文字徽章不再有调用点；中/大卡封面国旗重置原生绝对定位，与年龄同一 flex 行水平对齐并靠右下角。
- 第 138 轮细修：演员钻取本地档案改为直接从已加载的 `state.perfLibLocal / perfLibAliases / perfLibMeta` 拼装（删除 `drillLocalCache` 会话缓存与 `ViewData.performerLocal` 二次查库，库内映射未就绪时才触发 `ensurePerformerLibrary()` 并在完成后重绘），场景详情弹窗本地演员年龄/国家同样直读 `perfLibMeta`；关注页演员组头像优先用记录 `localId` 或库内映射拼本地 `/performer/<id>/image`，失败最终回退首字母，库内映射加载完成后也会重绘关注页；补充共演（`fallback`）角标改为中性色双圆相交图标 + 同场数（`co-plus`），旧文字徽章调用点保持清零。
- 服务端 `sync_fetch`：`incr` 增量、`full` 整份、按 scope 分 `perf` / `studios`。
- 前端 `pull`：比对 catalog 指纹，只拉变化块，单批不超过 4 MB；`removed` 的块直接删本地。
- `rebuild`：先 `maintenance_reset` 删服务端整棵 sync，再强制 `full`，最后整份重拉。
- 同一源的 `refresh` 串行：同参复用同一个 promise；参数不同（窗口变了 / 强制）先等上一轮落地，
  再按新参数重跑 —— 不允许两个 `sync_fetch` 同时读改写 catalog。

### 3.3 合并与去重

- **多源合并只发生在 tab 页**（详情页「发现」tab：演员 / 工作室）：多个源的结果拼成一份，
  恒按番号（`code`，小写去空白）去重、先到先得，与原版 `cachedMissing` 合并同口径。
- **发现页是单源设计**：一个视图只认一个源，不做跨源合并。
- `codeDedupe` 默认**关**（欧美站番号不可靠），JAV 源才建议开；它只影响「是否算在库」
  （`isSceneOwned`），与 tab 内按番号合并不是一回事。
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
4. 场景按 id 去重，排序：`releaseDate` 倒序，同日按 id 倒序。
5. 没有任何块 → `null`（调用方回退到别的源或空态）。

### 4.3 新鲜度与容量

- `generatedAt` 来自 catalog（服务端给秒，前端统一换毫秒）。
- 12 小时内视为新鲜；页头显示 `max(镜像 generatedAt, poll.genAt)`，两个来源不互相顶替。
- 容量：`max(96 MB, 配额 × 50%)`，上限 512 MB；超过上限按 `at` 从旧到新删，删到 85% 停。
- **淘汰必须同步 meta 指纹**：删块后把对应 `ck` 从 `meta.chunks` 去掉，否则下次 `pull`
  认为「无变化」，缺块永远不会补回来。
- **页面源站数据集缓存**：复用原版库 `ssdDiscoverCache`（版本 1，store `cache`，索引
  `host` / `at`）；3.0 写入的记录键统一用 `ssd3:` 前缀，不与旧版 `SSD:dp:` 键冲突。
  覆盖 `trending` / `popular` / `performers` / `latest` / `studios`、演员头像（`ssd3:<endpoint>:coAvatar`，
  兼容读取上一版 `ssd3:<endpoint>:portraits` 键迁移）与别名（`ssd3:<endpoint>:performerAliases`）
  与库内关联演员锚点（`ssd3:<host>:perfLib`）；`popular` / `performers` / `studios` 的缓存键包含会影响本地筛选的偏好维度
  （性别、番号去重、累计热度日期条件），`trending` 只按源 host 存源站原榜。
  - 新鲜期 12h：直接命中，不请求源站；`latest` / `studios` 仍校验一次本机镜像数据，但不显示加载占位；
  - 陈旧但不超过 7d：先渲染缓存内容，后台静默刷新并回写；刷新失败保留缓存画面，不把模块打成错误框；
  - 手动刷新 / 重试：强制跳过缓存并重新请求；成功后覆盖缓存；
  - 首次渲染前先按 `SSD:dp:viewHint.v1`（`{host, endpoint, codeDedupe}`）异步预填 IDB 缓存，
    同时在渲染前同步垫入本机关注镜像与库内演员锚点缓存，使刷新总览首屏直接呈现缓存内容；
  - **近期热门原榜缓存**：`trending` 存源站原始列表（未按性别过滤、未排名 `SceneItem[]`），读取时由
    `shapeSceneDataset` 按当前性别偏好与番号去重本地筛选并保留原榜名次；换偏好只重算缓存内容，不重查源站
    （对齐原版 `discover.js` 的 `trending` 家族 12h / 7d SWR 口径）。
  - **共演头像 `coAvatar`**：独立于别名缓存，只存非空头像 URL，只接受 12h 新鲜期内数据，单源最多 200 条
    （超限淘汰最旧）；`performerPortraits` 用一条 `findPerformer{images{url} aliases}` 批查同时补头像与别名
    （每批 96 位）；同一源补图串行执行，会话内记录已问过的 id，源站无头像 / 无别名的演员在排序或重绘时
    不重复查；失败分块进入 `failed` 并撤销已问标记允许下次重试；不写负缓存；手动刷新 / 重建镜像成功后
    头像缓存作废（内存 + IDB）。
  - `ssdDiscoverSync` 镜像的新鲜度与容量规则不变。
- **批量拉取也受 4MB 预算约束**：发现页 `load / refresh / studios` 走 `mirror_get`，一次 op 同时取多口径 catalog 与变化块，但响应内变化块合计不超过 `maxChunkBytes = 4MB`（至少放行第一块并标记 `more`）；余下变化块由前端按 catalog 体积继续切批，用 `chunk_get` 每批 ≤4MB 补齐。老 `pull` 同样按 4MB 分批。

### 4.4 缓存失效清单

| 变更 | 失效方式 |
|---|---|
| 窗口调大 | `needsFullRefetch` → `sync_fetch full` |
| 手动刷新 | `refresh(host, { force: true })` → full |
| 重建镜像 | `maintenance_reset` + full |
| 源切换 | 页面代次（epoch）自增，旧请求结果丢弃，不写新源状态 |
| 性别 / 番号去重 / 累计热度条件变化 | `popular` / `performers` / `studios` 缓存键变化，按新键未命中重取（旧键保留供切回命中）；`trending` 原榜缓存键不变，读取时按新偏好本地裁剪重算 |
| 场景刷新（手动 / 重建镜像） | 共演头像 `coAvatar` 缓存作废（内存 + IDB），下次重算 |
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

## 5. 已读

### 5.1 键与过期

- 键：`<endpoint>:<sceneId>`，两段都转小写（`readSceneKey`）。
- TTL：`readTtlMs(windowDays)` = `max(7 天, (windowDays + 7) 天)`；`windowDays = 0` 时给 10 年。
- **清理必须挂在读路径上**（`bootstrapRead`、`submit`、服务端接管前），否则过期记录
  会把未读一直算成已读。

### 5.2 写入

| 阶段 | 时机 | 失败处理 |
|---|---|---|
| 内存 | `markRead` 同步生效 | 不会失败 |
| 本机磁盘 | `markRead` 返回前立即写一次（`markReadAll` 整批只写一次） | 静默 |
| 服务端 | 1500 ms 合并 `meta_patch` | 静默，本批放回队列等下次触发 |

- 本机镜像不留合并写窗口：崩溃 / 关标签也丢不掉刚看过的场景（旧实现 300 ms 去抖期间的记录只活在内存里）。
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
- 组内分块：已发布块 + 预告块。
  - `previewCounted` 时两块钱合在一起排。
  - 否则已发布在前，预告沉底，预告块内按档期**升序**（近的在前）。
- 块内排序：**默认保持取数顺序**（源查询日期倒序），只有关注页排序选「未读」时才
  未读优先 → 发布日期倒序 → id 升序（原版 `discover.js:7587`：恒「未读优先」会把用户
  正看的分组整页重排）。预告块内部恒按档期升序。
- 关注页排序下拉只保留「发布日期 ↓ / 未读场景」两项（原版下拉 DOM 仍有全局 7 项，但关注页实际只有这两项有效）；默认 `date-desc`，只活在本次页面会话、不写 `SSD:dp:prefs.sort`，刷新网页回 `date-desc`，不影响其他页面；切换组内排序时 `followSeq` 组顺序保持冻结。
- 组排序：有未读（tier 0）→ 有已发布（tier 1）→ 其余（tier 2）；同 tier 按演员名
- 组内展开只显示前「每页」条（`perPage`），超过时尾部显示原版「仅显示前 N 部，还有 M 部・查看全部 →」，点击与组头「详情」一样进入演员钻取。
- 组头「详情」与尾部「查看全部」都直接复用关注镜像窗口内 `group.items` 进入普通本地演员钻取（`onOpenPerformerScenes`，fresh），不再向源站查 `performerScenes`，也不会拉取窗口外作品。
  `localeCompare("ja", { numeric: true })`。

### 6.3 两个数字，两个口径

| 用途 | 算法 | 是否去重 |
|---|---|---|
| 导航角标 / 关注页计数 | 各组 `unread` 累加 | **否**：同一部片有两位关注演员算两次（旧口径） |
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

- **共享状态**：`plugin-data/stashDiscover/follow-badge.json`（`unread / lastAt / nextAt / genAt / host / endpoint / source / signature / updatedAt / lastMs / lastOk / lastPollAt`），写入统一走 `follow` 跨进程锁；`lastMs / lastOk / lastPollAt` 记录 worker 最近一轮真实轮询耗时、成败与时间（无关注 / 无源失败 / 拉源站失败 / 成功均计时，失败不重置 `lastAt`），`follow_badge_get` 原样返回给设置页网络状态；`follow-owned.json` 缓存最近一次从本地 Stash 读到的已入库键集合（仅首读/刷新时查一次 `findScenes`）；`follow-poll.json` 保存关注轮询独立的 `{host, endpoint, watermark, fullAt, at}`。
- **后端计算口径**：与前端 `groupFollowedScenes` / `totalUnread` 完全一致——回看窗口、预告是否计入、已读、忽略演员 / 忽略场景、已入库排除，同一部片有两位关注演员按组累加两次。
- **页面读取**：任意页面（包括发现页）打开时，入口调用 `startFollowPoll()` → `follow_badge_get`。后端在 meta rev / catalog rev / owned 缓存变化时即时重算（不拉源站），否则直接返回缓存快照；前端写 `poll.v1` 并 `publishUnread`，所以不同设备打开就是同一个数字。首次无 owned 缓存时后端顺带查一次本地库（正常情况后续走缓存）。`follow_badge_get` 还会按需非阻塞拉起 worker（文件锁单实例）。
- **后台 worker**：`backend/follow_worker.py` → `run_follow_worker`，持有 `follow-worker` 跨进程锁常驻，每 60 秒醒来检查计时：
  - `now - lastAt < 6h` → 不拉源站（`FOLLOW_POLL_MS = 6h`）；
  - 到点：选源（偏好 `prefs.source` 为空取第一个，指定但匹配不上则跳过）→ 只取该源未忽略的关注演员 `performerIds` 调用局部 `sync_fetch`（`partial=true`，不查全部关联演员）→ 增量按 `follow-poll.json` 水位（`watermark - 1 天`）并启用 knownSet 整页早停；首次 / 水位为空 / 窗口扩大 / 距 `poll.fullAt` 满 7 天走全窗口查询；查到的新作合并回填共享镜像周块 → 成功由 `sync_fetch` 内部写新角标并重置计时；发现页后台 / 手动全量刷新仍按全部已关联演员 / 收藏工作室的 `incr`（knownSet 早停）或 7 天到期自动 `full` 执行；
  - 无关注：不拉源站，写 `unread=0` 并记 `lastAt=now`，下一次 6 小时后再检查；
  - 网络/源站失败：不写 `lastAt`，5 分钟后重试（`FOLLOW_RETRY_MS`）。
- **计时重置**：任何 `sync_fetch`（手动刷新、手动重建、静默后台更新）在 perf 选中源成功后，后端 `_follow_handle_sync` 重算未读并写 `lastAt=now`（`nextAt = lastAt + 6h`），同时把 `badge` 放进返回值；发现页 `doRefresh` 用后端快照校正角标并写回本机缓存。切换源会清空旧源的 `lastAt`（`0`），worker 尽快为新源轮询。
- **失败降级**：`follow_badge_get` 失败只 `warn`，保留本机缓存角标；worker 异常只落日志并退出，下次任意页面打开会被重新拉起。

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
| `date-desc` | 发布日期倒序（同日前置顺序不变） |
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

排序下拉选项按视图收敛（第 141 轮）：`hot`「原榜顺序」只在热门 tab（含热门钻取）显示，其他页面不再提供该选项；历史值不可用时回退日期序。`unread` 按原版 `unreadSortAvailable` 的页面可用性显示，不可用页面（热门；最新-预告且关闭「预告也计入统计」）直接隐藏该选项，不再保留置灰项。关注页仅显示 `date-desc` / `unread`；总览 / 最新-已发布 / 工作室 / 两类钻取保留常规场景排序（不含 `hot`）。所有钻取页使用独立排序槽，进入时继承来源页当前排序，离开清除，避免把钻取选择写回关注页等来源页。

搜索字段（子串匹配，全部小写；不做分词）：

| 位置 | 段数 | 字段 |
|---|---|---|
| 发现页 | 7 | 标题 / 番号 / 简介 / 工作室 / 演员 / 标签 / **源名**（缺显示名时退回域名） |
| tab 页（演员、工作室的「发现」） | 8 | 上述 7 段 + **导演** |

### 8.3 总览模块的排序矩阵

| 模块 | 是否跟随全局排序 |
|---|---|
| 最新发布 / 工作室新发布 | 跟随 |
| 即将发布 | 日期方向恒为「档期近的在前」；标题/演员数照选；选未读时未读优先（`follow` 档）、档内仍升序 |
| 热门 / 有新发布的演员 / 发现演员 | 不跟随（榜单序或演员维度没有场景字段可排） |

### 8.4 分页

- 每页 24 / 48 / 96，默认 24。
- 总览固定每页：下拉只显示当前用户偏好一项、置灰禁用并提示「总览页不支持」，不改写偏好；离开总览恢复全部选项。
- 页数 = `max(1, ceil(total / perPage))`；请求页夹到 `1..pages`。
- 越界不报错，直接夹取；空列表也有第 1 页。

### 8.5 列表模式（列表视图的 DOM 与尺寸）

第四十八轮起，列表模式渲染原版那套 Stash 原生表格，不再用自造的行：

| 项 | 口径 |
|---|---|
| 容器 | `div.table-list.scene-table.ssd-scene-table` > `table.table.table-striped.table-bordered` |
| 表头 | 8 列：封面图片 / 标题 / 日期 / 工作室代码 / 时长 / 工作室 / 演员 / 标签，再加一行 `th.border-row[colspan=100]`；`14px/700`、居中、padding `10.5px` |
| 行 | `tr`（多选要用的 `ssd-dp-row` 类保留在行上）；未读行补 `ssd-row-new`（淡红底 + 封面 2px 描边） |
| 单元格 | class 与原版同名：`cover_image-data` / `title-data` / `date-data` / `scene_code-data` / `duration-data` / `studio-data` / `performers-data` / `tags-data`；`td` padding `3.5px 10.5px`（封面格 0） |
| 尺寸 | 封面 133×100、行高 100；列最小宽 160/211/90/95/67/197/211/211，表格 `min-width: 1240px`（窄屏横向滚动） |
| 链接 | 标题格跳源站场景页（`target=_blank`）；封面格 `javascript:void(0)` |
| 默认角标 | 列表没有封面角标位，默认角标（榜单名次 / 已忽略 / 在库中 / 预告或 N 天后 / 源名）挂到 `td.title-data` 标题下方 `.ssd-badges.ssd-list-badges`，静态 `row wrap`、`gap:4px`、`margin-top:4px`、徽章 `line-height:15px / padding:0 5px / border-radius:4px`（原版 `.ssd-row-badges` 同口径）；无徽章不建容器 |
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
- 排序：总览工具栏的排序下拉可用，选择写入全局 `sort` 偏好（原版同口径）；选「未读场景」时最新发布按 `follow3` 三档排，工作室新发布先从全量筛未读再排序、按工作室上限截断，即将发布未读优先且档内仍按档期升序。工具栏「每页个数」在总览只显示当前用户偏好一项并置灰、提示「总览页不支持」，不改写全局偏好。
- 未读红框按模块区分：最新发布默认只标关注演员未读，选「未读场景」时标所有未读；即将发布仅在开启「预告也计入统计」后标关注演员未读，否则不标且点开不写已读；工作室新发布标所有未读；热门不标红框且点开不写已读。

### 9.2 最新

- 两个子 tab：已发布 / 预告；默认按日期升序。
- 子 tab 带计数；预告子 tab 的计数与 `previewDays` 一致。
- 红框：已发布 tab 只在「未读场景」排序下按所有未读标，其余按关注演员未读；预告 tab 按关注演员未读（关闭「预告也计入统计」时不标，点开也不写已读）。

### 9.3 热门

- 两个子 tab：近期热门 `recent` / 累计热度 `popular`；选择持久化（`trendSub`）。
- 累计热度的时间范围：近一周 / 近一个月 / 近一年 / 不限时间 / 自某日起（`popSince`）。
- 显示「更新时间」。
- TPDB：不渲染子 tab（能力不足），直接给「这个源不提供热度榜」；页面仍用全站最新兜底并保留位次。
- 名次角标语义：源站位次，前端不重排、不重编号。
- 热门列表不标未读红框（与原版 `unread: false` 同口径）；点开仍按普通场景记已读。

### 9.4 发现演员

- 三个子源：本地有更新 `local` / 共同出演 `co` / 热门榜 `hot`。
- 子源选择持久化（`perfSrc`）。
- 工具栏排序为演员专属选项（隐藏全部场景排序，按子 tab 各自记忆）：本地有更新 = 默认 / 名字 A→Z / 年龄 ↑（本地生日计算，缺失排后）/ 新作数 ↓ / 最新作品 ↓ / 作品数 ↓（本地库总数）；共同出演 = 默认 / 名字 / 同场次数 ↓ / 最新作品 ↓ / 共演人数 ↓；热门演员榜 = 原榜顺序 / 名字 / 作品数 ↓。排序在分页前作用于完整列表。
- 演员中/大卡复用原生 `performer-card` / `performer-name` / `performer-card__age` 等类名，演员名与封面年龄颜色完全交给原生组件与第三方主题；国旗用原生 `performer-card__country-flag fi fi-<cc>`（重置原生绝对定位，与年龄同行走 flex 居中并靠右下角）；共同出演封面角标统一为两圆横向相交 SVG（18×11、stroke 2.2）+ 同场数字，图标与数字间距 2px，title 写明共同出演 / 补充共演 · 同场 N 部；补充共演用中性色 `co-plus` 徽章，旧文字徽章不再使用。总览页发现演员共用同一套角标与 `ctx.csize` 小/中/大卡布局。
- 演员列表模式：本地有更新 tab 增加「关注」列，爱心按钮应用原生 `favorite` / `not-favorite` 类名与原生颜色（未选中白色由插件样式兜底），主题可覆盖已关注颜色；爱心是可点击 `<button>`，点击切换关注/取关（不触发行钻取/弹窗）；本地「新作」、共同出演「同场」、热门演员榜「热门榜」列值 700 加粗并使用名称值色 `var(--ssd-fg)`；列开关持久化键仍为 `ssd3:perfListColumns`，老偏好首次升级自动补入「关注」列一次。
- 关注资格：**只有本地演员才能关注**（演员卡快捷关注、列表关注列、演员钻取关注、库内收藏导入）；外部演员只有入库一个路径，不提供关注入口，批量关注也只处理带本地档映射的选中演员并写入其 `localId`。
- 演员钻取页：性别行 `.ssd-dp-pfgender` 用 flex 垂直居中，性别 / 年龄 / 生日各段（`.ssd-dp-pfpart`）与分隔点（`.ssd-dp-pfsep`）水平对齐不再基线偏移；本地演员档案在 `ensurePerformerLibrary()` 完成后直接读 `state.perfLibLocal / perfLibAliases / perfLibMeta` 拼装，不再按需二次 `findPerformerById`；库内映射未就绪时触发库内演员表加载并在完成后重绘钻取页。
- 关注页演员组头像：优先记录 `localId` 或库内映射拼本地 `/performer/<id>/image`，失败最终回退首字母；库内映射加载完成后重绘关注页以补上头像。
- 关注页展开演员组：组头贴到窗口上方并避让固定顶栏 / 吸顶工具栏（`--ssd-stick-top` + 吸顶条底部，再留 8px，复刻原版 `stickGroupTop`）；折叠不滚动。
- 性别偏好默认 `FEMALE + TRANSGENDER_FEMALE`（偏好列表为空时回这套默认）：
  - 场景层：至少一位演员符合；无演员的条目不拦。
  - 热门演员榜：按源返回的宽页（`perPage×3`，最少 90 条）过滤，性别未知**一律剔除**，
    没有「不够数就把未知补回来」的兜底；保留条数 `>= min(perPage, 12)` 就按性别分桶交错，
    否则按性别逐个再查（20 s 超时）并标 `degraded`。
  - TPDB 不允许未知（否则整源清空），但热门榜直接返回空。
- 名次跳号保留（剔除后不重编号）。

热门榜的「补位」口径（原版 `trendingPerfMinis`，第四十九轮对齐）：

| 项 | 口径 |
|---|---|
| 榜位条数 | 取数只要 30 位（`TRENDING_POOL`，取数层仍 `×3` 请求、本地过滤后交错） |
| 剔除 | 已在库演员（`ctx.libIds`）与已忽略演员（`ctx.isIgnoredPerformer`）从榜上摘掉，**后面的顶上来** |
| 角标 | 用**原始榜位**，不重编号（所以会跳号：缺的就是被摘掉的名次） |
| 展示 | 一屏 24 张（`TRENDING_SHOW`），不分页；总览「发现演员」模块同池子、按行数截断 |
| 卡副标 | `N 部作品`（原版 `trendingPerfMini` 只留作品数；不带性别前缀） |

标签筛选按钮出现的位置（原版 `TAG_VIEWS`）：关注 / 最新 / 热门 / 工作室 / 演员钻取 / 工作室钻取；
总览与设置页不挂（规则仍生效时不藏，否则取消入口找不到）。切到总览 / 发现演员这类不承载场景数据集的视图时，已选标签保留、只显示已选标签且计数为 0、其他标签消失；切回场景视图恢复当前 tab 统计。未选标签时「清除」置灰不可点但保持默认指针（不改禁用指针），已有选择后可点。关注分组默认全折叠，展开态由用户点击决定。标签筛选弹窗打开时，点击面板外部（document 捕获阶段 `pointerdown`）或按 `Esc` 会关闭面板；关闭或组件销毁时解绑监听。面板定位按原版 `place()` 口径读取 `visualViewport` 与底部固定导航高度（另用探针量 `env(safe-area-inset-bottom)`，纯触屏且无底栏时留 20px 余量），下方装不下先翻到按钮上方 `.is-above`，仍不够再 `position: fixed` 兜底并按剩余空间收紧标签列表高度（60–320px）；打开期间监听 window / visualViewport 的 resize、scroll、orientationchange 重新摆放，面板底边不压到底部导航 / 安全区。

### 9.5 工作室

- 合并多源同厂牌；按 `studio id` 分组，不按名字。
- 母厂牌层级来自 box studio 树；TPDB 无树。
- 列表有硬上限（`studioListCapPerStudio`）。
- 红框：卡片与 chip 圆点都按「所有未读」标（`unread: true`，原版同口径），不再只限关注演员。
- 工作室钻取页动作区：本地收藏工作室显示「工作室主页」，并新增「源站打开」外链按钮（`boxStudioUrl` → `源站/studios/<sourceId>`，品牌名 + 外链图标，新标签 `noopener noreferrer`，title「在 stash-box 打开」）。

### 9.6 关注

- 按演员分组，未读组置顶，组可展开。
- 「全部已读」= 把所有组内条目写已读并立即 `flushRead`。
- 排序按 §6.2；红框按去重集合。工具栏排序只给「发布日期 ↓ / 未读场景」两项，默认 `date-desc`，刷新回默认且不改写全局偏好。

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
- 工作室含子厂牌与 box 母厂牌层级；源不支持工作室树时状态行说明。
- 失败文案区分：源未支持 / 源上没有该演员或工作室 / 网络失败 / 鉴权失败。

## 12. 入库

### 12.1 场景入库

- 字段预览：标题、番号、工作室、日期、演员、标签、封面。
- 演员三态：新建 / 关联已有 / 跳过。
- 标签：按名字查，没有就建。
- 判重：默认按 stash-box id；`codeDedupe` 打开时番号相同也算同一部。
- 批量：选中多个后统一进度，失败逐条报告不中断整批。
- 入库成功后该条从发现列表摘掉（本机 `owned` 集合）。

### 12.2 演员入库

- 预览弹窗支持头像翻页、别名、生日、国籍、性别。
- 入库策略走 `domain/import-actor-policy.ts`（已有则补字段，不覆盖用户手改）。
- 默认字段偏好保存在 `store/import-prefs.ts`（场景 / 演员分开）。

## 13. 忽略

| 项 | 口径 |
|---|---|
| 本地存什么 | 只有 id 集（`SSD:dp:ignore.v3`，按 endpoint 分组），约 400 KB 量级 |
| 服务端存什么 | `meta-ignore.json`：带标题/番号/工作室/日期/前 4 位演员/总数/封面；演员带别名/头像/生日/国籍/性别 |
| 为什么分开 | 完整快照约 4.7 MB，`localStorage` 装不下；列表过滤每帧都要问本地 id 集 |
| 写路径 | 立即改内存与本地 → 500 ms 合并 → `meta_merge` 增量（单批 300 KB，按每条实际 JSON 的 UTF-8 字节估算切批） |
| stale | adopt 服务端 id 集后重放本批 |
| 淘汰 | 每类上限 10000，服务端按 `at` 淘汰并回传 `droppedKeys`，本地照着删 |
| 首读对齐 | 发现页走 `bootstrap_get`；同标签页 5 分钟内 `sessionStorage.SSD:ign:syncedAt` 节流直接 `skip:["ignore"]`，否则带本地 `rev` 条件读（服务端 `meta_peek_rev` 文件头一致只回 `{rev, unchanged:true}`，不回 ids）；演员/工作室「发现」tab 挂载时才 `bootstrapIgnore`，无快照回退 `meta_query limit=0` 文件头快读 |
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
  - Whisparr v3：**仅 stashdb 源**；可指定质量档案，空则自动（Any / 最小 id）。
- 所有源站与下载器请求都走后端，前端不直连。

### 14.1 连接测试（底层能力 / 自检承接）

设置页不再单独展示「连接测试」模块（与「自检」重复，第七十四轮删除）；同等检查由设置页底部「自检」调用后端 `backfill_selftest` 承接，以下为底层判据。

一次全测，逐项回报，三态渲染：`ok` ✓ / `bad` ✗ / `skip` –（可选集成没配）。

| 项 | 谁测 | 判据 |
|---|---|---|
| Jackett | 后端 | `t=caps` 可达 + API Key 通过；200 但回 `<error>` 也算失败；解析不出 XML 时提示「确认地址指向 Torznab」 |
| qBittorrent | 后端 | API Key（`qbt_`）或登录 → 版本查询；`save_path` 与分类存在性只作 hint（分类不存在不算失败） |
| Motrix | 后端 | aria2 RPC / Server Web（服务端还会核默认保存目录是否在白名单根目录下） |
| Whisparr | 后端 | 未配置 → `skip`；通了读版本 + 根目录（没有根目录时提示发送会失败） |
| stash-box | 前端（直连 Stash） | **不发任何 stash-box 请求**：读 `configuration.general.stashBoxes` + 统计本地演员 `stash_ids`，`ok = 有 api_key 且有本地演员带该 box 的 ID` |

全部只读，不发源站查询；整体 `ok = 所有项 ok`（`skip` 也按 ok 计）。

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

`attemptOnce` 会把单次尝试压到「总预算剩余」以内；预算耗尽直接 `timeout`，不再发请求。

### 15.2 重试（浏览器直连）

- **常驻频率闸**（`RequestLimiter`，原版 `_boxRateLimiter = createRateLimiter(3, 300)`）：
  最多 3 个 stash-box 请求在飞、两次派发间隔 ≥300 ms；一次调用（含内部重试）只占一个槽位。
  只挂在三条重路径上：批量场景取数（`sceneList`，含演员/工作室 tab 与关注页）、演员搜索
  （`findPerformer`）、演员详情（`performerDetail`）。TPDB 走 REST、不占这道闸；
  标签、工作室树等轻查询也不占。演员详情选择集里的 `band_size / waist_size / hip_size` 在 stash-box 是数值字段
  （`cup_size` 是字符串），解析时按标量转字符串再交给 `performerFieldValues` 拼接三围（如 `90F-56-88`），
  不能只用字符串判断导致只剩罩杯字母。
- 关注页轮询在 3.0 改为读后端镜像（`mirror.refresh`），不再直连源站，因此没有原版那条
  独立的轮询过闸点。
- 只重试两类：`rate-limit`（429）与网络层偶发（断连 / 超时 / 坏响应）。
- 鉴权失败、其他 4xx/5xx、GraphQL 报错一律不重试。
- 429：最多 2 次重试；等待 `Retry-After` 或 2 s/4 s；源要求超过 15 s 则直接报错。
- 网络偶发：只重试一次，等 1.5 s；TPDB 被掐断可传 `softWaitMs`（约 9.7 s）并保留至少 5 s 尝试时间。
- 退避 + 完整一次尝试放不下就放弃，不硬等。

### 15.3 端点自愈（浏览器直连）

- 同一源的等价写法（`/graphql`、带尾斜杠、大小写 host）共用一条 `SourceGate` 队列。
- 探测失败的候选端点记 10 分钟坏标记，期间不再试。
- 403/401 归 `auth`，429 归 `rate-limit`，连不上归 `unreachable`，其余归 `source`。

### 15.4 后端回源（镜像同步）

`sync_fetch` 由后端直连源站，口径**照原版 v2.10.1 的 Python 实现**，不复制浏览器那套：

| 项 | 后端做法 |
|---|---|
| 重试次数 | 3 次（含首次） |
| 退避 | 1.5 s / 3 s（`1.5 × 第几次`） |
| 4xx（含 429） | **立即抛出，不重试** |
| 404（TPDB） | 视为「记录不存在」，返 `None`，不算失败 |
| GraphQL `errors` | 当普通异常处理，走同样的 3 次重试 |
| TPDB 节流 | 每次尝试前 `time.sleep(0.4)` |
| 按源排队 / 429 惩罚 | **没有**；这套只在浏览器直连侧 |

### 15.5 文案分工

| 类型 | 文案方向 |
|---|---|
| 连不上服务端 | 说「连不上」，不说 `Failed to fetch` |
| 源站取数失败 | 说哪个源、哪一步失败 |
| 限流 | 带 `Retry-After` 秒数 |
| 鉴权 | 说 API Key / 权限 |
| 能力不足 | 说这个源不提供该榜单 / 工作室树 |

### 15.6 错误分类与严重度

`ErrorKind` 九类，`classifyError` 在传输层归类（原版 `discover.js:3827` / `stashDiscover.js:733` 同口径）：

| kind | 触发 | 严重度 |
|---|---|---|
| `auth` | 401 / 403 | 6 |
| `rate-limit` | 429（带 `Retry-After`） | 5 |
| `blocked` | 其它非 2xx（如 404 / 500 / 502） | 4 |
| `graphql` | 响应 200 但带 `errors` | 3 |
| `parse` | 响应不是 JSON / JSON 解析失败 | 2 |
| `timeout` | 超时 / 主动中断 | 2 |
| `unreachable` | 网络层失败（CORS、DNS、离线） | 1 |
| `source` | 源站业务错误（兜底） | 0 |
| `unknown` | 其它 | 0 |

只有 `timeout` / `unreachable` / `rate-limit` 走重试；`blocked` / `graphql` / `parse` 不重试
（重试不会变好，只会多打三次源站）。`errorSeverity()` 供「多数据集同屏、只显示最严重那条」时择优。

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
- 卡片三档（`data-csize`）：小档正文走窄卡压缩（标题 12px/1.3/1 行、简介 11px/1.35/2 行、日期 11px、计数 10px、分隔线 4px、`.card-section` padding `6px 6px 0`）；标准档保持原生；大档封面浮层/徽章放大（工作室 12px、时长 14px、自定义徽章 12px，内缩 8px），正文仍为原生；窄屏封面浮层整体按档位下移为 9 / 9.5 / 10.5px，贴边/gap 3px、徽章 padding `0 4px`。卡片简介统一 `white-space: normal` 折叠源站文本里的 `\n` / `\n\n`，避免 clamp 把空白行算入行数导致省略号独占一行或简介与图标间多出空行。场景网格 `.ssd-card-grid` 使用 `align-items: stretch`，同一行卡片等高；卡片 `hr` 恢复原生 `margin-top: auto`（底边距 5px），桌面标准/大档标题块预留两行（`min-height: 2lh`），使简介到图标间距稳定为 20px、同行日期/简介/图标对齐。
- 页面纵向间距按原版三档复刻：`.ssd-dp-page` gap 桌面 `1.1rem`（14px 根字号下 15.4px）/ `≤768px` 10px / `≤720px` 8px；`.ssd-dp-headrow` 与独立 `.ssd-dp-subhead` gap + margin 桌面 `12px / 4px 0 12px`、`≤768px` `10px / 2px 0 10px`、`≤720px` `8px / 2px 0 8px`；独立 `.ssd-dp-subtabs` 下边距 14 / 10 / 8px，嵌在 headrow 内归 0；`.ssd-dp-toolbar` gap 桌面 `0.6rem` / `≤720px` 8px。总览模块 flex gap `0.6rem`、模块下边距 `2.1rem`（末块 0），`.ssd-dp-duo` 下边距 `2.1rem`、内部模块 0、`≤900px` 堆叠 row-gap `2.1rem`；最新/热门/演员/工作室/关注视图改回块级流，避免父级 flex gap 与 headrow 下边距叠加（关注页演员分组间距恢复原版 `.ssd-dp-fgrp` 的 12px）；补档 `.ssd-bf` gap 归 0，子 tab 到内容间距统一走 headrow 12/10/8px。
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
| `codeDedupe` | boolean | false | 番号去重；刷新后生效 |
| `enableDiscoverPage` | boolean | true | 总闸 |

布尔读取要兼容 `true` / `"true"` / `1`：Stash 有的版本把 BOOLEAN 映射成字符串。
「用户没动过」读出来是 `undefined`，必须按 yml 默认语义兜住。

### 18.2 设备偏好（`SSD:dp:prefs`）

排序 `sort`、每页 `perPage`、视图 `mode`、卡片大小 `csize`、源 `source`（存 endpoint）、
演员子源 `perfSrc`、标签按钮 `tagButton`、问源站标签 `askTags`、累计热度范围 `popRange` /
`popSince`、热门子 tab `trendSub`、性别偏好 `genderFilter`、预告计入 `notifyPreviewScenes`、
Whisparr 档案 `whisparrProfile`、回看窗口 `lookbackDays`、场景卡角标 `badgePos`、
工作室角标 `studioBadge`、时长角标 `durationBadge`、五项上限、总览模块开关/顺序/行数/并排。

写入策略：逐键合并后整份写回；失败返回 `false`，配额满时只提示一次。

**跨设备同步**（`plugin-data/stashDiscover/meta-prefs.json`，原版同口径）：上面这些键里只有下面几项
会同步，其余都是「这台设备的看法」，不搬：

| 段 | 字段 |
|---|---|
| 通用 | `source` / `recentDays`（文档键名与原版一致；本地字段叫 `lookbackDays`）/ 通知总闸（`SSD:dp:notify`）/ `notifyPreviewScenes` |
| 筛选 | `tagButton` / `askTags` |
| 推送 | `whisparrProfile` |
| 入库 | 入库默认字段整份，**原版结构** `{scene:{…}, performer:{…}}`（2026-12-15 双实例实测校正） |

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
- **界面分组**：「界面」标题下只有一个 `.ssd-set-box`，顺序为：「宽屏布局」滑块开关 →「总览与列表上限」→「总览模块」→ 默认角标位置 / 显示工作室角标 / 显示时长角标 → 底部说明行（左侧「只影响发现页和演员弹层的场景卡，演员详情「发现」标签不变。」，右侧「恢复默认布局」按钮）。底部说明行不额外加宽/加空行，改为上方 `1px solid var(--ssd-line)` 间隔线（`.ssd-set-hint-row`），hint 自身 margin/padding 归零；窄屏允许换行且按钮保持可见。上限与总览模块分别打开对应配置弹窗。设置页「从收藏导入关注」与「恢复默认布局」两个按钮统一为半透明底非实心样式（`.ssd-set-btn.is-soft`：accent 13% 半透明底 + 38% 描边，hover 20%）。原版按压反馈：关注页「从收藏导入」（`.ssd-dp-btn`）与设置页两按钮（`.ssd-set-btn`）`:active:not(:disabled)` 时 `transform: scale(0.97)`（0.12s 过渡；`prefers-reduced-motion` 停用）。「从收藏导入 / 从收藏导入关注」复刻原版点击反馈：点击进入 `busy`（文案「导入中…」、爱心图标旋转、禁用）→ 成功变 `ok` 绿色实心（`var(--ssd-gr)` 底白字 + `ssd-dp-pop` 弹跳；「已导入 N 位」约 1.4s、「均已关注」约 2s 后恢复 ghost）→ 失败 `err` 红色实心（`var(--ssd-re)` 底白字，「导入失败」约 2.6s 后恢复）；关注页工具栏/空态与设置页两处入口共享同一反馈状态，设置页直接打开也能导入。「恢复默认布局」点击后进入 `ok` 绿色实心「已恢复」 + `ssd-dp-pop` 弹跳，约 1.4s 后恢复 ghost；期间忽略重复点击。
- **恢复默认布局**：仅回滚界面布局相关本地偏好——角标 `badgePos=tl / studioBadge=tr / durationBadge=text`、五项上限回默认 `2/2/2/6/6`、总览顺序/全开/行数/并排回默认、`wideLayout=false`；不动排序、每页、源、筛选、通知等其他设置。
- **宽屏布局**：默认关，仅本机 `SSD:dp:prefs.wideLayout`。开启后 `.ssd-dp-page` 挂 `is-wide`（设置页也挂，切开关立刻生效：页头 / tab 栏 / 刷新按钮即时拉开；设置内容 `.ssd-set` 仍保持 860px 限宽居中）：去掉 1600px max-width 与页面左右 padding，但**不**负向吃掉父容器 `.main.container-fluid` 的 15px 左右 padding——左右各保留原生 Stash 页面同款约 15px 留白，页面/ tab 栏 / 子 tab / 刷新按钮 / 卡片网格在留白内侧铺满；工具栏底框在 ≥561px 改为 `width: fit-content; max-width: 100%; align-self: center` 紧贴工具内容并水平居中（未收起时搜索框保持常态 280px / 多选态 240px 原宽；≤560 窄屏收起态不锁搜索宽度，避免把「更多」挤出第一行），不再横向铺满，同时保留底边框透明。关闭后恢复原限宽布局。
- **配置弹窗**：「总览与列表上限 / 总览模块 / 补档」三个分组不再整页展开，分别是一行模块入口（显示上限摘要 `当前 x / x / x / x / x`、总览启用数 `已启用 n/m`、补档「自动化开关与筛选 / 配置」按钮），按钮打开 `.ssd-set-panel-modal`（复用入库字段弹窗的 520 宽 / 14 圆角 / 18 内边距 / 30×30 关闭按钮，底部「完成」）；补档弹窗额外挂 `.ssd-sb-modal`，宽度 `min(820px, calc(100vw - 28px))`，内容区由弹窗高度约束、body `flex:1; min-height:0` 填满并纵向滚动，窄屏三面板保持单列且不横向溢出。上限与总览弹窗内每次 `onSettings` 后同步局部快照并重建内容，保证连续修改不互相覆盖；补档弹窗三面板各走独立异步加载与保存。上限与总览弹窗的说明不放框内，放在底部 footer 左侧、与「完成」同一行（`.ssd-set-panel-foot` / `.ssd-set-panel-foot-hint`）：上限说明「上限只作用于总览、最新与工作室列表。」，总览说明「关闭的模块不参与总览渲染。」；窄屏说明可换行但按钮不缩且保持同一行。极窄屏（≤560px）不再强制铺满上下：弹窗高度随内容收缩并在遮罩内垂直居中（overlay padding 10px / 补档弹窗 14px），内容超长时受 `max-height: calc(100dvh - 16px)` 约束后内部滚动。
- **补档模块总开关与配置弹窗**：第一行「启用补档功能」开关，第二行「自动化开关与筛选 / 配置」。开关读写服务端 `control.enabled`，本地缓存 `SSD:backfillEnabled` 并广播 `ssd:backfill-enabled`；关闭即停自动 tick / worker，并隐藏补档 tab 与胶囊，重新打开恢复。说明只保留「关闭后隐藏补档页与胶囊，并停止后台自动搜索、自动推送与自动关联。」。「配置」打开 `src/ui/settings/backfill-panels.ts` 挂载的补档弹窗（`.ssd-sb-settings`，脚本、样式均为 3.0 自研 TS/CSS，不加载 SceneBackfill 资源），副标题「配置自动化、筛选规则与推送。」，纵向排列三个强调色面板（自动化橙 / 筛选规则蓝 / 推送绿，`.ssd-sb-panel` 顶边渐变 + 图标块 + 状态胶囊映射 `--ssd-*` 令牌）：
  - **自动化**（`backfill_control` / `backfill_worker`）：守护自动管理，不提供「启动守护 / 停止守护」按钮；标题右侧只读状态胶囊（守护中 · N 前 / 正在停止 / 守护未运行）。「捕获 → 搜索」「筛选 → 推送」「下载 → 入库」三开关行；总量上限 GB、每日条数、搜索间隔 秒、每小时搜索四个数字框；底部占用与限额、本小时搜索、最近动作与 `保存`（脏态启用，只提交 7 项自动开关与限额，不带 `enabled`）。判定 `enabled && (autoSearch || autoPush || autoImport)`：保存后自动清 stop、置 want、未存活且锁空闲时拉起守护，启动失败在返回里带 `daemonError` 并用 toast 提示但不推翻已保存设置；总开关关闭停守护并清 want；总开关开着但三个自动化全关时不新拉守护、清 want（在跑的按空闲 30 分钟退出）；总开关重新打开且自动化已有开启时自动恢复守护。`backfill_worker` 的 `auto` 动作直接按服务端 control 判断：自动化开启且守护未存活（如 Stash 重启后）时自动拉起；`src/entry/index.ts` 在任意 Stash 页面加载约 3 秒后调用一次 `worker auto` 自愈。Whisparr 模式下隐藏搜索开关与两个搜索限额，文案对齐原版（捕获 → 加片、Whisparr 导入后自动扫描合并）。
  - **筛选规则**（`backfill_rules`）：最低做种、最多文件数、视频最少体积 MB；分辨率 chips、视频格式 chips；标题必须包含、标题排除、整包拉黑关键词；下载哪些文件、样片目录、小文件门槛、规则无法判定四个下拉；「其他规则（高级）」折叠含排序加分表、补档后缀偏好与词表、站址文件偏好与词表、取清单强度、磁力补取开关与每轮颗数、规则原文 textarea；行错误列表；`保存规则` 把表单拼回规则 DSL 并提交数组字段，`恢复默认` 只填回草稿不落盘。
  - **推送**（`backfill_settings` / `backfill_settings_update` / `backfill_qb_tags` / `backfill_qb_tag_create`）：Whisparr 模式显示质量档案下拉（读不到 profiles 显示提示）；Motrix 显示「下载器不支持」且无保存；qB 模式显示下载器分类输入 + 推送标签开关、输入框、已选胶囊与 fixed 悬浮多选层（`z-index:100100`，输入过滤、回车选择或新建缺失标签、上下键、Esc 只关浮层不关弹窗、点击外部关闭）；保存走 `values` 批量结构；qB 标签列表读取失败时字段下方显示错误且保留已保存选择。
  - 「初始化插件？」弹窗副标题为「会删除本机全部 SSD:* 偏好与两个浏览器库，并删除服务端的关注 / 忽略 / 性别 / 已读 / 设置五份 meta 与整棵镜像目录。此操作不可撤销。」，主按钮「初始化」为红底白字（`.ssd-dp-btn-danger`）。
- **网络状态模块**：设置页「补档」下方、自检上方；面板与自检同款视觉——蓝色强调渐变底（8% → transparent 46%）+ 顶部 2px 渐变条 + 13px 圆角 + 1px 柔边框。数据存 `SSD:dp:network.v1`（只存本机）：`modules` 记录 `latest/trending/popular/performers/studios` 最近一次真实加载耗时与成败（命中新鲜缓存直接跳过不记；超时/失败/被替换算失败）；`rounds` 记录最近 7 次刷新：手动 `doRefresh` 一轮从刷新开始计时，镜像刷新计为 `latest` 请求，手动刷新触发的其余数据集作为任务，全部落定或失败后成一截，换源取消旧轮次；非首屏的后台 `doRefresh`（静默刷新）也写入 `rounds`（`background: true`）。首屏 boot 刷新、`ensureDatasets()` 数据集按需加载（切视图 / 改筛选 / 导入等）与 `onPollUpdate` 轮询重读 latest 一律 `track: false`：只更新模块采样与 `side` 侧项，不写 `rounds`、不进「本次耗时」与折线图（数据集加载常由服务端 op 完成，若写入轮次会让本次耗时变成服务端耗时）。`side` 记录「服务端」（当前轮内所有 `runPluginOperation` 耗时合计，落盘进 `round.serverMs` 并同步 `side.server`）与「关注轮询」（后端 worker 最近一次真实轮询耗时，由 `follow_badge_get` 的 `lastMs / lastOk / lastPollAt` 同步，不取前端读取快照的往返耗时）最近一次耗时，只读不参与模块占比。`NETWORK_SHARE_KEYS` 排除按需加载的 `popular`（累计热门）：`networkModuleShares` 占比横条、占比图例、最慢模块与「最近 N 个模块」徽章都不含累计热门（`modules.popular` 仍保留采样供兼容）。UI：顶部一行 4 张指标卡（本次耗时、平均耗时、网络抖动、失败率；旧「丢包」已更名，指标为累计失败模块请求占比，`rounds` 最多保留 7 轮、请求数/失败数汇总这 7 轮，卡片副标只显示 `失败数/请求数 次失败`，不再写「最多 7 轮」）；下方 `.ssd-net-layout` 两栏面板：左「模块加载耗时占比」（分块横条 + 双列图例，图例带 ms/百分比，失败红标；图例末尾用 `.ssd-net-legend-divider` 虚线隔开三行侧项：「服务端」「关注轮询」「累计热门」，侧项改用线性图标 `.ssd-net-sideico`（服务端=服务器机架、关注轮询=与关注 tab 同一条 `ICONS.follow` 爱心、累计热门=火焰），中性色失败转危险色，仅显示 ms/失败，无百分比、不计入占比分母与横条；「关注轮询」尚无真实轮询记录时显示 `—` 且不标失败，悬停 `title` 提示「上次轮询：N 分钟/小时前 · 成功/失败」或「尚未轮询」；累计热门固定排在服务端 / 关注轮询之后，不再因排除占比而从图例消失），右「近 7 次刷新总耗时」（压缩版 SVG 网格折线图，横向 5 条 + 每个数据点纵向网格，最多 7 点，失败点红色，末点标注本次耗时，后台更新点悬停提示带「后台更新」）；hint 说明口径并显示最慢模块，文案为「耗时取最近一次加载；失败率=失败请求占比；抖动=相邻刷新耗时差均值。 最慢：xxx（ms）」。无记录显示空态文案（仅有侧项时仍显示侧项图例），不发起网络请求。≤720px 指标卡 2×2、两栏改单列。
- **自检模块**：设置页最底部（初始化页脚上方），标题只叫「自检」（英文 `Self-check`），不写「SB」。`src/api/backfill.ts::runBackfillSelfTest()` 调 `runPluginOp({ mode: "backfill_selftest" })`，设置页打开自动跑一次并有「重新检测」按钮；结果只缓存在前端模块内存 60 秒（无持久化），避免设置弹窗引发页面重绘时重复探测。面板参考原版 checks panel：`.ssd-set-self` 带绿色顶边渐变、图标块标题、状态胶囊（通过绿 / 无法判断黄 / 需处理红 / 检测中中性）、说明行；检查项 `selfCheckRowNode()` 为左侧色条卡片，含 `OK / ! / ? / –` 胶囊 + 固定宽名称列（桌面 196px）+ 说明/建议一段（非 ok 带 ` — hint`）；≤640px 收成 `36px + 1fr` 两列，值列在名称下方；加载/失败/无项目为虚线空态块。
- **设置页底部顺序与页脚间距**：… 界面 → 补档（总开关 + 弹窗入口）→ 网络状态 → 自检 → 初始化页脚；原「连接测试」模块已删除。`.ssd-set-foot` `margin-top:0` + `padding-top:14px`，自检到分隔线（14px flex gap）与分隔线到「初始化插件」按钮（14px）上下对称。
- **设置存储归属**：
  - 仅浏览器本地：界面（宽屏布局 / 角标 / 五项上限 / 总览模块）、工具栏（排序 / 每页 / 网格列表 / 卡片大小）、网络状态（`SSD:dp:network.v1`）、自检（仅内存 60s 缓存）、补档总开关首帧缓存 `SSD:backfillEnabled`。
  - 服务端跨设备：`meta-prefs.json` 内的白名单（查询源、回看窗口、通知总闸、预告计入提醒、标签按钮、问源标签、Whisparr 档案、场景/演员入库默认字段）；已忽略 `meta-ignore.json`；关注 `meta-follow.json`；已读 `meta-read.json`；性别偏好 `meta-gender.json`；补档 `backfill/state.json` 的 `control`（总开关 + 自动三开关 + 限额）。

## 19. 初始化与重置

- **初始化插件**：清本机 `SSD:*`、两个浏览器库（`ssdDiscoverSync`、遗留 `ssdDiscoverCache`）、
  服务端五份 meta 与 `sync/` 目录；完成后停在设置页，**不发起源站查询**。
- **重建本源镜像**：只删该源的服务端 sync，再 full 重取 + 整份重拉本机块；其他源不动。
- **清空已读 / 忽略**：走 `meta_reset`，只能清当前类型，不误删其他 meta。

## 20. 验收与对拍

1. 改完先 `pnpm test`（lint + format + typecheck + build + vitest + python）。
2. `pnpm dev:install` 装进 9999，再打开 9998 原版，同一数据同一视口对比
   （默认 1440×900，窄屏 390；视口用 DevTools 的 `emulate`，不要依赖 `resize_page`）。
3. 文案 / 计数 / 顺序逐条比；能写成断言的写进单测，不靠目测。
4. 纯逻辑改动必须补单测；UI 改动至少截默认主题 + Sticky + 窄屏三张。
5. 每次收口记录：做了什么、遗留什么、与旧实现的差异、产物大小。

## 21. 已知偏差与遗留

| 项 | 状态 |
|---|---|
| 跨进程 meta 锁 | 已做（第四十三轮）：`.meta.lock` / `.sync.lock` 文件锁，见 §4.5 |
| TPDB 截断 + full 的删除保护 | 已做（第四十三轮）：`rows < 上轮 × 0.5` 判截断、保留旧块，见 §4.5 |
| `markRead` 崩溃窗口 | 已做（第四十三轮）：本机镜像改为即时落盘，见 §5.2 |
| 旧 `architecture.md` | 仍提页面缓存，以本文与代码为准 |
| 多源错误择优合并（原版 `mergeErr`） | 不搬：原版只用于「发现演员」模块同时缺 `latest` 与 `trendingPerf`；3.0 该模块只吃 `performers` 单数据集，自带报错 + 重试 |
| 后端返回信封 | 3.0 每个 op 多带 `error` / `version` 两键（原版只在出错时给 `error`），前端不读，属附加字段 |
| `whisparr_status` 的 `mode` | 3.0 回报真实 `mode`，原版硬写 `"whisparr"`；前端只读 `configured` |
| 页头 N 个场景 / M 位演员 | 已对齐（第四十五轮）：演员侧 ∪ 工作室侧按 `endpoint:id` 去重；M 取本地关联条数（含重复 stash_id 的那条），见 §5.5 |
| 最新 / 预告子 tab 计数 | 已对齐（第四十五轮）：先按视图排序（已发布 date-desc、预告 date-asc）再套「每演员上限」，数字与网格同一份 |
| 每演员上限口径 | 已对齐（第四十五轮）：软上限 + **只给库内关联演员计名额**（原版 `capByActor`）；`linked` 未读到时退回全员计数 |
| 总览「最新发布 / 即将发布」副标 | 已对齐（第四十五轮）：都是 `capByActor(overviewCapPerActor)` 之后的条数，且只数已发布那侧 |
| 总览「有新发布的演员」人次 | 已对齐（第四十五轮）：分组与计数都在「去已拥有 / 去已忽略」之后，预告不计入时整组剔除 |
| 页头 N 个场景里的工作室并集 | 未对齐：3.0 工作室数据集未在数据层剪掉已拥有场景，页头是事后过滤（口径一致，实现路径不同） |
| 演员卡排序（总览「有新发布的演员」） | 已对齐（第四十六轮）：按 `statItems().length` 降序 → 最新日期降序 → 插入序（原版 `sortActorGroupsByStats`）。别改回日期优先 |
| 工作室 chips 排序 / 计数 / 显示名 | 已对齐（第四十六轮）：chips 按条数降序 → 最新降序；条数走 `statItems`（关闭=已发布，开启=全量）；组名优先用收藏工作室的本地名（`Prestige`），兜底镜像名（`PRESTIGE`） |
| 工作室钻取页 | 已对齐（第四十六轮）：列表照常给全量（含预告），头部写 `N 部新作品 · M 部预告 · 最新 Y`，`最新` 取已发布侧最大值，`共 N 部` 为全量；开关开启时不再单列预告段 |
| 工作室 chips 计数的过滤链 | 已对齐（第四十七轮）：chip 数字与未读点都走「statItems → 视图过滤」，会剔掉已拥有 / 已忽略（实测 PRESTIGE 镜像 8 部已发布、chip 显示 6，差的正是库里的 ABF-397 / ABF-398）；排序的「最新」也取过滤后的最大值 |
| 工作室数据的刷新时机 | 已对齐（第四十七轮）：打开发现页时 perf 与 studios 两个 scope 都做一次增量 pull（只发 chunk_get，不查源站）；此前只拉 perf，工作室 tab 会停在上一次，出现「本中 14 vs 原版 17」这类假差异 |

**第四十五轮（口径对齐）的验收数**：同一份镜像（rev 11/12、perf 515 行）下 9999 与 9998 逐字一致——
页头 `367 个场景 / 124 位演员`、总览 `93 位演员 · 530 人次 · 回看 30 天` / `107 部未拥有`、
最新子 tab `已发布 · 204 / 预告 · 136`。

**第四十六轮（预告开关对齐）的验收数**：同一镜像、两边都把 `notifyPreviewScenes` 设为同一值时逐字一致——
关闭：页头 `367/124`、总览 `93 位演员 · 530 人次`、演员卡顺序 `逢沢みゆ 38 / 北岡果林 34 / 花守夏歩 32`、
工作室 chips `S1 No.1 Style · 39 / 本中 · 11 / Prestige · 6`、
钻取 `39 部新作品 · 36 部预告 · 最新 2026-12-08 / 共 75 部`；
开启：页头 `558/124`、总览 `101 位演员 · 932 人次`、演员卡 `逢沢みゆ 61 / 北岡果林 54`、
chips `S1 No.1 Style · 75 / 本中 · 17 / Prestige · 14`、钻取 `75 部新作品 · 最新 2027-01-12 / 共 75 部`——与原版逐字一致。


## 22. 补档（订阅 / 下载 / 记录）

### 22.1 定位与数据目录

- SceneBackfill（SB 1.3.2）并入 3.0，**默认 SB 不存在**、不迁 9999 旧数据、不做跨插件层。
- 服务端数据目录：`plugin-data/stashDiscover/backfill/`（`state.json`、`history.json`、`settings.json`、`locks/`）；引擎设 `PLUGIN_ID="stashDiscover"`、`DATA_SUBDIR="backfill"`，**不读原版 `plugin-data/SceneBackfill/`**（旧独立插件即使仍安装也当不存在）。
- 设置唯一来源为 3.0 yml：`pipeline`、`indexer`、`indexerUrl`、`indexerApiKey`、`netTimeout`、`whisparrStashRoot`、`savePath`、`stashPath`、`saveBackfillMeta`；原 SB 的 `downloader` / `downloaderKey` 映射到 3.0 的 `downloaderType` / `downloaderPassword`；`whisparrUrl` / `whisparrApiKey`、`downloaderUrl` / `downloaderUsername` 共用；`downloaderCategory` 已从 Stash 插件设置页删除（`downloaderCategory` 键不再存在于 yml / 前端 Settings）。Stash 原生插件设置页按 Indexer / Downloader / Whisparr 同类字段相邻成组，删除重复的 `jackettUrl` / `jackettApiKey` / `jackettTimeout`；前端 `normalizeSettings` 与后端 `_normalize_config` 对旧配置回退：`indexerUrl←jackettUrl`、`indexerApiKey←jackettApiKey`、`netTimeout←jackettTimeout`，新 `indexer` 为空且旧 URL 存在时推断 `indexer="jackett"`。
- 下载器分类唯一来源：补档配置弹窗「推送」模块 `pushCategory`（存 `backfill/settings.json`，允许留空原样保存）。有值时补档推送与发现页 / 发现 tab 场景弹窗「找资源」推送共用；发现页「找资源」每次推送前经 `backfill_settings` 读取（不受 `enableDiscoverPage=false` 影响），有值传该值、为空或读取失败传空串（保留旧找资源无分类行为）；补档自身推送空值时回落默认 `SceneBackfill`。原版 `SceneBackfill` 的 `settings.json` 不参与读取。
- 自动化开关与筛选存服务端 control（`backfill_control`）：总开关 `enabled`（默认开启）、`autoSearch` / `autoPush` / `autoImport`（默认全关）、`maxTotalGB` / `maxPerDay` / `searchGap` / `searchPerHour`；筛选规则存 `state.json` 的 `rules`（`backfill_rules`，含 DSL `text`、范围/门槛/未知策略、排序偏好与高级项）；推送设置存 `backfill/settings.json`（`backfill_settings` / `backfill_settings_update`：`whisparrProfile` / `pushCategory` / `pushTagsOn` / `pushTags`；`pushCategory` 默认空串且原样保存）。三个 task：`BackfillTick` / `BackfillSearch` / `BackfillImport`（缩略至同一 tick 分发）。
- 补档总开关关闭（`enabled=false`）：`do_tick` 直接返回 `disabled` idle 不执行任何动作，`ticker` 视作 idle；保存关闭时会写 stop 标记并通知在跑 worker 退出（仅在本次确实带 `enabled` 参数时处理停标记）；前端隐藏补档 tab 与胶囊、停止胶囊轮询，当前在补档页则回总览，`?view=backfill` 深链落到总览；已有订阅、下载、记录数据保留，重新开启恢复。

### 22.2 两类订阅与状态机

- **A 型**（库内无文件场景）：主键为 Stash `sceneId`，沿用 SB merge 链路写 `sb_merge_to` / `sb_merge_at`；存量无文件场景不自动进订阅，需在补档「订阅」页点「导入」手动勾选（`backfill_import_scan` / `backfill_import`），仅扫描、不自动全库 capture。
- **B 型**（源站订阅，发现页开启时详情弹窗/批量「订阅」产生）：主键 `src:<host>:<remoteId>`，`state["subs"]` 存快照，同一份工作记录落 `state["scenes"]` 复用引擎链路；下载完成后按番号/标题在 Stash 查新场景并 `sceneUpdate` 回填 title/date/code/studio/performers/urls，**不 merge、不写 `sb_merge_to`**；封面图不写入 Stash。
- 状态机：
  - 订阅：待搜索（`captured`/`no_result`）→ 搜索中 → 待判断（`low_confidence`）→ 待推送（`matched`）→ 移入下载；
  - 下载：下载中（`pushed`/`importing`）→ 待关联（`downloaded`）→ 关联成功 → 记录·已关联；
  - 任意活动态删除（`backfill_delete`）→ 记录·已删除；删除与下载器联动按桶精确匹配本任务（不按 tag / category 批量删，不碰其他任务）：待关联 / 关联失败只删插件任务与仍在的下载器任务、不删磁盘文件；下载中 / 已暂停同时删除下载器任务与磁盘文件；下载器里已无该任务（任务丢失）只删插件任务、不删文件。Whisparr `remove` 传 `deleteFiles` 开关，qB / aria2 / Motrix 仅对选中记录的 `chosen.hash` 调 `delete(hash, delete_files=...)`；历史 `deletedFrom` 写实际桶（下载中 / 已暂停 / 待关联 / 关联失败 / 任务丢失）；
  - 取消/搁置（parked）不写入记录。
- 发现页开关对按钮的影响：开 →「订阅」（默认只入内嵌队列；全局 `saveBackfillMeta` 开启时先走现有入库预览建无文件场景再按 A 型订阅）；关 →「入库」（原流程不变）。工具栏场景批量同理改「订阅 / 批量订阅」。

### 22.3 限额、退避与关联

- 限额由引擎 tick 消耗 `maxTotalGB` / `maxPerDay` / `searchGap` / `searchPerHour`；失败任务按引擎既有退避重试。下载失败 / 任务丢失 / 关联失败只作告警（下载子 tab 用红色三角+感叹号 alert 图标覆盖数字、胶囊第 2 组图标红点 + 胶囊红边框），不计入胶囊「下载中」数字，也不混入待推送等其它数字。
- 下载完成后由 `backfill_progress` / tick 调 `subs.link_ready()` 扫新场景回填；未找到保持「待关联」等待下次重试，不主动触发 Stash 扫描。
- 记录只收终态：`history.json` 由 `history.append_history` 追加、`trim` 到最多 1000 条循环删最旧、原子写；字段含 kind（linked/deleted）、title/code/studio/performers/size/resolution/release、at、sceneId 或 host+remoteId、deletedFrom、torrentRemoved 等；**不存「待关联」**。删除行「重新订阅」经 `backfill_resubscribe` 做防重（B 型按 `src:host:remoteId`，A 型按 `sceneId`）。

### 22.4 胶囊、导航角标与响应式布局

- 一级 tab 顺序：`总览 / 关注 / 最新 / 热门 / 发现演员 / 工作室 / 补档 / 设置`（「补档」在「设置」左侧）。
- 「补档」tab 后的导航数字角标沿用原 SB `pickBadge` 优先级：`found > ready > active > doneInc(+) > pending`，全部为 0 不显示；tone 色 `gr/bl/cy/ye`，`>99` 截断为 `99+`，已关联增量带 `+`。数据由按需刷新的 `backfill_capsule`（一次返回 `status + history + progress`）计算：`found = counts.push`（Whisparr 模式恒 0）、`ready = counts.awaitLink`、`active = 实时 progress 中 downloading + paused`（与胶囊第 2 组同口径）、`doneInc = 已关联增量`、`pending = counts.judge + counts.seek`。刷新时机：首次挂载、切换补档总开关、页面从隐藏恢复可见（距上次 ≥15s）、`ssd:backfill-changed`（补档页动作 / 打开记录）；发现页仅存在活跃下载（`dlActive > 0`）且可见时 15s 轮询，空闲 / 仅暂停不轮询；补档视图由自身 `refreshData` 轮询取回 capsule 后经事件回传，外壳不再重复请求；卸载时清理定时器与全部事件监听。
- 胶囊按原版统计栏口径固定显示三组，零值也显示 `0`，每组只显示语义图标 + 数量（不显示文字标签；悬停显示文字 tooltip；右侧旧 `cap-dot` 已删）：第一组动态（`push`→待推送，绿色勾 + 绿色数字 `#1f9d63`，`.is-gr`；`judge`→待判断，黄色三角 + 黄色数字 `#e0a516`，`.is-ye`；`seek`→待搜索，中性放大镜 + 中性数字 `var(--ssd-tx2)`，`.is-mut`；全 0 默认「待推送」；不再加图标绿点）；第二组「下载中」取实时 `progress.torrents` 中 `downloading + paused`（不含 `awaiting`、`failed`/`missing`）——图标与数字同色：有下载中任务用主题色 `var(--ssd-acc)`（`.is-active`，当前主题为蓝），只有暂停任务用黄色 `#e0a516`（`.is-pause`），无任务继承胶囊文字色；图标右上角：存在失败/任务丢失（`failed`/`missing` 或 `capsule.warn`）时红点 `var(--ssd-danger)`（`.has-fail`）且胶囊边框同步变红（`.has-warn`），否则存在无进度任务（qB `state === "stalledDL"`，对应原版 SB 统计栏心跳图标的「长时间没动静」语义；暂停或 0% 下载不算）时黄点 `#e0a516`（`.has-noprogress`）且边框不变，失败红点优先；第三组「已关联」取上次看过「记录」子 tab 后新增的已关联条数（基线 `SSD:backfillHistSeen` 存最新已关联 `at`，打开记录子 tab 即推进并触发胶囊刷新归零）——有值时图标与数字同用确定色 `var(--ssd-success)`（跟随主题成功绿），归零恢复继承文字色。完整口径见 [BACKFILL-BADGE-SEMANTICS.md](BACKFILL-BADGE-SEMANTICS.md)。
- 布局：宽屏下补档 tab 与胶囊同时显示；宽度不足以并排时只隐藏胶囊，不再把数值压进 tab 文案；窄屏（≤760px）tab 栏 4 列网格，胶囊隐藏，「补档」tab 正常占格。胶囊三组均可单独点击，分别直接进入补档的「订阅 / 下载 / 记录」子 tab（不在补档页时同时切到补档页）；不再统一落到上次子 tab。
- 尺寸：桌面端（≥761px）一级 tab 栏（含分段胶囊容器）高度 44px，tab 按钮高 34px；宽屏主 tab（>840px）字号 13.5px、图标 16px、内边距 0 14px，761–840px 收为字号 13px、图标 15px、内边距 0 11px；宽屏补档胶囊高 34px；子 tab 与窄屏四列 tab 保持紧凑高度。一级 tab 栏所有 SVG 图标统一渲染盒尺寸（由 `.ssd-dp-tab svg` 控制，禁止内联尺寸覆盖；磁铁 `viewBox="64 32 512 608"` 按实际字形包围盒（x 96..544 / y 96..576）双向居中，卫星 `viewBox="-32 -32 576 576"` 加光学留白，与 24 网格描边图标视觉大小一致）。主 tab `.ssd-dp-tab-n` 与子 tab `.ssd-dp-subtab-n` 数字角标收紧为 `margin-left:3px`、`min-width/height:15px`、`padding:0 4px`、`font-size:9.5px`，不撑宽按钮。

### 22.5 前端轮询与记录页展示

- 补档视图可见时 15s 刷新（`refreshData` 并行 `backfill_list` + `backfill_capsule`；一次 `backfill_capsule` 同时返回 `status / history / progress`，补档页首刷直接复用其中的 `progress`，不再单独请求 `backfill_progress`），页面隐藏停轮询，结果连续相同两次降到 60s；每轮 `refreshData` 通过 `ssd:backfill-changed` detail 把 capsule 数据回传给发现页外壳直接同步，外壳不额外发 `backfill_capsule`。轮询数据与上次渲染的 UI 指纹一致时跳过整页 `paint()`（不重建 DOM，避免周期性强制刷新）；本地动作与取清单结束走强制刷新分支，数据未变也重绘页面与当前弹窗以恢复按钮状态 / 清理进度条。
- 子 tab 使用与发现页同款分段胶囊（`.ssd-dp-tabs.ssd-dp-subtabs`），后挂计数（非零才显示）：订阅 = 该页待处理三组全部结果数（push + judge + seek）；下载 = 该页 `progress` 中除「待关联」（awaiting）以外全部结果数（downloading + paused + failed/missing），存在失败/任务丢失时数字徽章改用补档 `BF_ICONS.alert` 红色「三角形 + 感叹号」图标覆盖（`is-warn`，数字移到 aria-label），存在待关联时「下载」标签右上角加蓝点；记录 = 仅已关联增量（`linked` 且 `at > SSD:backfillHistSeen`），打开记录子 tab 即推进基线并归零。页面上方显示发现页同款工具栏：搜索 + 网格/列表 + 卡片大小 + 多选；排序 / 每页 / 标签筛选 / 数据源仍隐藏。订阅页工具栏额外显示「索引器 / 分辨率」两个下拉筛选：选项取自全部待推送（`matched`）场景最佳候选的 `indexer` / `resolution` 去重排序，只过滤待推送组（其余组与搜索词独立），改动即时重绘且不持久化。
- 补档图标体系：`src/ui/backfill-icons.ts` 移植原版 SceneBackfill 的 16×16 / `stroke-width:1.6` / round cap-join 描边图标集（页面内显示 14px），补档内不再复用 3.0 的 24 网格图标；分组头、卡片、列表与弹窗图标语义对齐原版：待推送 `check`、待判断 `alert`、待搜索/无结果 `search`（放大镜）、初始待搜索状态 `clock`、待确认 `alert`、缺清单（磁力）`magnet`、已通过 `check`、已淘汰/任务丢失 `x`、下载中 `download`、推送 `upload`、待关联 `link` 与自动入库 `link`、暂停 `pause`、失败 `alert`、关联失败 `link`（红色）、已搁置 `ban`、已删除/移除/删除任务 `trash`、记录日期组 `calendar`；后续补齐 `seed`（做种）、`folder`（来源站）、`hourglass`（ETA）三枚；按钮同步改用 SF 网格（推送 upload / 搜索 search / 删除与移除 trash）；一级 tab「补档」图标为原版 SF 导航同款 FontAwesome 实心磁铁（FA6 solid/magnet，448×512，fill=currentColor）。分组头（页面与详情弹窗折叠组）右侧统一显示折叠箭头（`.sb-gh-caret.sb-ico`，14px，折叠时旋转）；记录列表动作改为纯图标按钮（打开场景为外链图标 `<a class="sb-icb" href="/scenes/<id>">`，重新订阅为 refresh 图标，带 `title/aria-label` 且无文字），桌面/中屏动作列固定 30px、≤640px 固定 27px，有/无动作按钮的行状态与徽章列保持对齐，窄屏内容区不再空出右侧约 1/3。记录网格封面「已关联」pill 与列表同色，取 `var(--bf-gr)`（不再使用草绿 `#a9ba5a`）。`.is-h-cy` 语义色修正为青（`#24837b/#5abdac`），补齐 `pu`、固定亮色封面 pill。
- 徽章口径对齐 SF：结果卡（待推送）状态列只显示带图标计数徽章——通过 `check`（确定绿）/ 等待筛选 `magnet`（青）/ 待确认 `alert`（黄）/ 淘汰 `x`（灰），`通过筛选` 为 0 时隐藏，附锁（黄锁无框 13px）与搁置（旧数据）、否决提示；待搜索与待判断卡沿用 `pendingBadges`：`搜到 N 个候选`（`search` 图标）放首位，通过筛选 / 缺清单 / 待确认 / 淘汰仅在计数 > 0 时显示，`待自动搜索 / 待手动搜索` 仅在 `attempts === 0` 时显示，已搜过只保留「第 N 次」；候选徽章按 `resBadge`（分辨率默认中性粗体，命中规则分辨率或 VR 才绿 + check）、做种 `seed` + 数字、来源站 `folder`，不带「免比率」徽章，详情 / 下载 / 记录日期徽章统一为 `calendar` + `MM-DD`（跨年 `YYYY/MM-DD`，title 完整时间）。封面 pill：结果卡只显示标签（不显示免比率、不再叠状态 pill）；待搜索卡保留采集状态 pill；封面左下角 `sb-shot-code` 统一表示搜索词（番号显示番号，标题查询显示「标题」两字），待搜索卡片正文不再重复「搜索词：…」。待推送 / 待判断卡片与列表行只保留主操作（推送 / 搜索）与删除，不再显示 refresh「重试」，待判断不含「确认」按钮（对齐原版 SF 的立即搜索，集成版无搁置）；待搜索组中从未搜索过（`attempts === 0` 且 captured）的卡片 / 列表行底部显示带放大镜图标的「搜索」主按钮，不再显示 refresh「重试」；搜过的保持重试。待判断 / 待搜索卡片不渲染绿色「最佳候选」块，仅待推送（`matched`）取 `bestCandidate`。已知后端英文错误（`Indexer URL is empty` → 「索引器地址未填写」、`qBittorrent / Motrix URL is empty`、Whisparr 未配置、qB API key / 登录 / add / export HTTP、Motrix RPC / Web 认证、`Whisparr returned non-JSON`、`torrent fetch HTTP`、连接被拒绝 / 超时 / DNS / 无路由 / 网络不可达等）由 `bfErrorText` 映射为中文，覆盖 `scene.error`、连接失败原因、下载失败行、加载失败与 toast；中文前缀（如「搜索失败：…」）只翻译内层原因，未知错误与英文界面保留原文。
- 补档颜色令牌块按 SF 原值改为 `color-scheme: var(--ssd-scheme)` + `light-dark()` 字面值（不再用 `--ssd-*` 派生）：线 `rgba(0,0,0,.15)/rgba(255,255,255,.13)`、软线 `.08/.07`、提亮面 `rgba(255,255,255,.68)/.05`、下沉面 `rgba(0,0,0,.055)/.26`、hover `.05/.08`、文字 `#45433e/#c9c7c0`、强调 `#131110/#f6f4ed`、次级 `#78766f/#97958d`、三级 `#a3a199/#6d6b63`、高亮 `#100f0f/#eceae1`、语义色取 SF 明亮档（re `#af3029/#e8705f`、ye `#ad8301/#dfb431`、cy `#24837b/#5abdac`、bl `#205ea6/#66a0c8`、pu `#5e409d/#a699d0`、ma `#a02f6f/#e47da8`）；「确定色」`--bf-gr` 不再写死草绿，改为 `var(--ssd-success, light-dark(#66800b, #a9ba5a))`——`theme.ts` 采样 Stash 的 `.btn-success` 实底 / `.text-success` 前景（alpha > .5 优先，否则前景，最后回退橄榄绿）并按原版 `fit(gr,[ui,bg],3,dark)` 拟合出 `--ssd-success`。按钮族补 `.hv-warn`（悬停红）、`.hv-acc`（悬停橙）、`.is-risk`（黄描边）、`.sb-btn-link`（链接按钮）；`.sb-btn-sm` 恢复 SF 的 24px 高 / 上下 3 左右 10。补 `.sb-badge--res`（font-weight 600）与 `.sb-lock`。
- 订阅页列表条：左侧只读展示三个自动化状态（自动搜索(放大镜) / 自动推送(上传) / 自动入库(关联)，Whisparr 隐藏自动搜索、自动推送改「自动加片」仍用上传图标）；状态块为药丸形（高 26px、内边距 0 9px、圆角 999px，圆点在前 + 语义图标在后），只显示圆点与图标、不显示文字，悬停用纯 CSS tooltip 显示名称，不可点击且悬停不变色；未开启为 10% 中性灰半透明底、开启为绿色 12% 底。删除顶部汇总文案；右侧「+ 导入」与齿轮按钮，齿轮与 28px 的「+ 导入」同高并垂直居中（`.sb-listbar-btns .sb-icb { height:28px; min-width:28px; padding:0 }`），打开同一套补档配置弹窗（自动化 / 筛选规则 / 推送），关闭后刷新补档数据。
- 补档工具行布局：工具行与子 tab 同处 `.ssd-dp-headrow.ssd-bf-headrow`，头部与下方内容统一留 `14px`；宽屏（>760px）不换行，子 tab 在左，工具行 `flex:1` 紧跟其后（左工具与子 tab 间距 12px），左 `.sb-listbar-meta` 与右 `.sb-listbar-btns` 各自独立底框（1px 边框、`--bf-raise` 底、`6px 11px` 内边距、9px 圆角），右组靠右对齐；订阅 / 下载右侧为操作按钮，记录页左侧为筛选分段（宽屏不再给分段套额外底框）。≤760px 子 tab 一行、工具行换行占满整行并恢复单底框：容器本身带边框底色，左右子组去框透明，视觉合并为一个底框。
- 补档卡片 / 列表行点击弹窗（移植原版 SceneBackfill：只有封面与标题是点击热区，`.is-open-trigger`，标题悬停变 `--bf-or`；多选模式下点击只勾选、不弹窗；弹窗内按钮/链接点击不触发打开；内容区 / 徽章 / 操作区不打开）：
  - 订阅 → 场景详情弹窗（宽 `min(900px, 100%)`）：封面（flex 0 0 264px、圆角 9、sink 底、`object-fit: contain` 完整显示、容器上限 4:3——宽图加载后按自然比例缩短，方图/竖图封顶 4:3 居中留 sink 边）、番号 / 日期 · 工作室（11px 三级灰常规）、标题（15px/600/3 行）、演员 chips、状态 / 候选统计 / ★评分、标签 chips（10.5px 无底 + 细边，perf 标签橙 45% 边 + 10% 底）、详情文本（11.5px/1.55）；动作「重新搜索（主按钮）/ 打开场景 / 删除（悬停红，二次确认态：首次点击变「确认删除」红底红边并 4s 自动复位，再次点击才 `backfill_delete` 并进入记录·已删除、关闭弹窗）」（Whisparr 改为「交给 Whisparr」；不再有「搁置」）；最佳选择块（margin 12 14 4 / padding 10 12 / 圆角 11 / 绿 45% 边 + 9% 底；等宽候选名、徽章、理由 chips、「推送这条」）只在待推送（`matched`）且不在搜索 / 取清单进度时显示，待判断（`low_confidence`）不显示最佳选择也不高亮 best 候选；点击「重新搜索」后立即隐藏最佳选择与 best 高亮，显示 `.sb-pick--pf` 进度块——搜索请求中为「搜索中…」不定进度条（`.is-searching` 滑块动画、按钮「搜索中…」禁用），返回 running prefetch job 后为「取清单中… + done/total 份」百分比进度条并每 2s 轮询 `backfill_prefetch_status`，完成后刷新数据并恢复最佳选择；进入补档页会接管后台仍在运行的取清单任务；候选分组「通过 / 缺清单（磁力）/ 待确认 / 已淘汰（默认折叠，点击分组头展开）」；弹窗正文首个候选分组（如待判断无最佳选择时直接以「缺清单（磁力）」开头）与进度块/最佳选择块之后的首组均留 12px 顶部内边距，不贴头部间隔条；候选改为行式列表（无圆角无卡片底、相邻软线分隔、padding 10 12；最佳行绿 7% 底 + inset 2px 绿竖条；淘汰行降透明度）；每条候选带来源站与理由 chips（细边 + sink 底），失败候选显示卡住原因。
  - 下载 → 下载详情弹窗（宽 `min(720px, 100%)`）：封面（同上完整显示 + 4:3 上限）、番号 / 日期 · 工作室、标题、演员、release、状态；大百分比（26px/700）+ 实色青进度条（4px 高，大号 7px）+ 大小/速度/ETA/日期/百分比/做种徽章 + 种子名（等宽、sink 底细边）；状态行 `.sb-dl-state` 居中排齐，状态徽章与「下载器里没有这个任务 / Whisparr 里没有这个场景」均带图标、等高对齐；动作「暂停（黄描边）/ 继续（主按钮）、重试（失败）、关联（待关联主按钮，有 `importError` 时为「重试关联」+ refresh 图标，走 `backfill_import` + `sceneId` 单场景手动关联）、删除（下载中 / 已暂停 / 待关联 / 关联失败 / 任务丢失均提供，统一走 `downloadDelete` 确认：实时任务提示同时删除下载器任务与磁盘文件，其余提示只删插件任务和仍在的下载器任务、不删文件，确认后 `backfill_delete` 并关闭弹窗，移入「记录 · 已删除」；不再有「移除任务」）、打开场景（链接按钮）」；待关联对象自动入库失败时状态胶囊为红色「关联失败」并使用红色 `link` 图标（不再用三角）；关联入口在有待关联对象的下载卡片 / 列表行 / 弹窗补全为「关联 / 重试关联」。待推送所有「推送」动作（卡片、列表行、详情弹窗最佳选择、Whisparr 按钮、多选工具条）使用向上 `upload` 图标，仅下载中/下载速度/导入等下载语义继续用 `download`。`imported` 状态按已关联 100% 展示且不再显示关联按钮。
  - 记录 → 记录详情弹窗（同一套 SB 弹窗头）：类型 / 日期 / 大小 / 分辨率等徽章（分辨率走 `resBadgeNode`、日期 `calendar` + `MM-DD`）、release、记录时间；动作「打开场景（`/scenes/<id>`）、重新订阅（已删除且未重复订阅时）、删除记录（确认后走 `backfill_history_delete`，后端按 `kind/at/host/remoteId/sceneId/code` 精确匹配只删 `history.json` 一条，不删场景 / 订阅 / 磁盘文件）」。记录卡片 / 列表行 / 弹窗均提供「删除记录」按钮。
  - 弹窗外壳与关闭钮对齐 SF：overlay `padding:24px` + `rgba(0,0,0,.66)` 底 + 2px 背景模糊（≤560px 8px）；`.ssd-modal.ssd-bf-dialog` 14px 圆角 + 1px `--bf-line` 边 + `0 24px 60px rgba(0,0,0,.55)` 阴影 + `max-height: calc(100dvh - 64px)`（≤560px 改 `calc(100dvh - 16px)` 用满高度）；弹窗内层 `.ssd-bf.sb-modal` 为 flex 列、12px 字号，并重置 `width:100%/max-width:none/max-height:none/border:0/border-radius:0/background:transparent/box-shadow:none/overflow:hidden/overscroll-behavior:auto`，隔离同页原版 SceneBackfill 全局 `.sb-modal` 样式（其窄屏 `overflow-y:auto` 会叠出第二条滚动条或带入边框背景）。关闭钮统一为 SF `modal-x`：26×26、`--bf-tx2` 图标（14px svg）、`--bf-sink` 半透明底（暗色 `rgba(0,0,0,.26)`）、1px `--bf-line` 细边、圆角 7、无阴影，悬停 `--bf-hi` + `--bf-hover` 底，桌面端盖在封面 / 右上角且不占头部布局；≤640px 单列头部 padding 14、通用关闭钮 `top/right 14px`，动作行与候选自动换行；≤640px 详情弹窗关闭钮固定弹窗 / 窗口右上角 `top/right 6px`，位于封面与弹窗外框之间并轻压封面右上角约 18×18，不改封面布局（头部保持原 14px padding）。
  - 弹窗数据随 15s 轮询与操作 busy 局部重绘并保持滚动位置，关闭时清空当前弹窗渲染器；样式作用域 `.ssd-bf-dialog` + 弹窗根 `.ssd-bf` 复用 SB 样式。桌面端（≥641px）详情 / 下载弹窗按原版 SF 结构滚动：外层 `.ssd-modal-body` 为 flex 列且 `overflow:hidden`（不再出现贯穿头部的整高外层原生滚动条），头部 / 封面 `.sb-modal-head` 固定不滚，仅内容区 `.sb-modal-body` 内部滚动，细滚动条（`scrollbar-width:thin` + 6px webkit thumb，颜色 `var(--bf-line)`，`scrollbar-gutter:auto`）；窄屏（≤640px）仅外层 `.ssd-modal-body` 一个滚动容器（内层 `.sb-modal` `overflow:hidden`），≤560px 隐藏其原生滚动条（`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`），触摸/滚轮仍正常整页滚动。窄屏布局：极窄屏（≤560px）补档详情 / 下载 / 记录 / 导入 / 确认弹窗与全局 `.ssd-modal` 统一四周 8px 留边、圆角 14px，高度随内容收缩并在遮罩内垂直居中，超长时受 `max-height: calc(100dvh - 16px)` 约束内部滚动（补档弹窗上下仅 8px，用满可用高度）；详情 / 下载弹窗 body 不预留滚动条槽（`scrollbar-gutter: auto`）。
- 导入弹窗：`ssd-bf-import-dialog`（宽 `min(920px, 94vw)` 且 `max-width: 920px` 覆盖 `.ssd-modal` 默认 820 上限，1280 宽下卡片 5 列）结构：
  - 头部 `.ssd-bf-import-head`：强调色图标块（34px）+ 标题「导入库内无文件场景」（16px / 行高 1.3），标题下方不再有说明副标题，而是直接显示动态状态「正在读取… / 共 N 条，可选 M 条 / 读取失败…」（`.ssd-bf-import-status`，12px / 行高 1.35）；上下 padding 12/11（移动端 11/10、徽章 32px），整行高约 62px；底部 1px 分隔线，右侧给关闭按钮留位。
  - 无独立扫描条：`.ssd-bf-import-list` 卡片网格直接放在弹窗内容区（`repeat(auto-fill, minmax(160px, 1fr))`，≤520px 两列），默认排序把已订阅卡片放到末尾（稳定排序，其余保持扫描顺序）；列表区顶部留 14px（窄屏 12px）内边距，滚动只发生在 `.ssd-bf-import-listwrap`（桌面 `max-height: min(60vh, 600px)`，≤560px 不再全屏拉满，与全局弹窗一致 8px 留边、高度随内容收缩并垂直居中，超过 `calc(100dvh - 16px)` 时列表区内部滚动）；`.ssd-modal-body` 明确 `scrollbar-gutter: auto` 避免右侧预留滚动条空槽；空态 / 读取失败显示虚线条。
  - 底部操作条 `.ssd-bf-import-bar`：独立底框 + 上分隔线；左侧依次为「全选」胶囊与「刷新」按钮，两者相邻（「导入选中 (N)」由 `margin-left: auto` 推到最右）；三个控件统一 32px 高、上下对齐；保留 `scanBackfillImport(1, 200)` 与 `pickBackfillImport(ids)`。
  - 卡片：封面 16:9，无图时显示中性影片图标占位；番号不做强调色、不占信息区，只在封面左下角显示中性小徽章（无番号不显示，inset 3px）；左上勾选框 18px、已订阅徽章 9px 字号（inset 5px 贴近封面边缘）；下方显示标题（两行截断）/ 日期 · 工作室 / 演员。
  - 扫描缓存：`importScanCache` 为模块级状态，单次网页内首次打开扫描一次，关闭重开直接复用不重复请求；「刷新」强制重新扫描并更新缓存；导入成功后在缓存里把对应行标为已订阅，避免重开仍可选。网页刷新后缓存清空。
- 下载页列表条：删除顶部汇总文案；左侧连接文案对齐原版（`qBittorrent 已连接` / `qBittorrent 连接失败：...`，名称取 `backfill_progress.downloader`，失败为短句，已知英文原因走中文映射如 `qBittorrent URL is empty` →「地址未填写」）；窄屏 ≤640px 且已连接时只显示「已连接」（保留前面的圆形状态点，失败文案仍完整）；右侧为图标+文字按钮「启动 / 暂停 / 移除」（对应原「全部继续 / 全部暂停 / 移除任务丢失」，功能不变：Whisparr 隐藏前两个；无实时任务或无丢失时置灰；移除丢失先确认）。`backfill_torrent` 支持 `ids` 批量继续/暂停/移除与 `bulk=1` 移除丢失。下载卡片日期（进入下载 / 进入待关联）兼容后端秒级时间戳，展示前统一换算为毫秒。待关联组头 / 状态胶囊改用 `link` 图标，待关联卡片、列表行与下载弹窗均提供手动「关联」按钮（`importBackfillScene(sceneId)`，`backfill_import` 只传 `sceneId`，已关联行不显示）。
- 补档页多选：订阅 / 下载 / 记录三个子 tab 都支持多选；卡片 / 列表行出现勾选框，始终保留「删除」按钮（无选中时置灰不可点）；多选不跨 tab，切换主 tab、补档子 tab、记录分段或执行成功后自动退出多选。
  - 订阅：全匹配「推送」+「删除」、全非匹配「搜索」+「删除」、混合仅「删除」；全选只选第一个未折叠且非空组（「全选本组」，再次点击清空）。
  - 下载：所有桶（下载中 / 已暂停 / 待关联 / 关联失败 / 任务丢失）都可勾选；选中行属于同一桶时前置该桶动作（下载中「暂停」、已暂停「启动」、待关联「关联 / 重试关联」、失败 / 任务丢失「重试」），跨组只保留「删除」；全选只选第一个未折叠且非空组；删除确认按选中桶生成文案（全实时提示同时删文件，全非实时提示不删文件，混合各自说明），确认后走 `backfill_delete`。
  - 记录：全选范围为当前分段（全部 / 已关联 / 已删除）+ 搜索过滤后的整页结果（标题「全选本页」）；选中混合或全部为已关联时动作只有「删除」；只有所选条目全部为 `kind==="deleted"` 时才追加「重新订阅」（已在订阅中的跳过，全部已订阅时置灰）。记录选择键 `bf:hist:<historySelectId(entry)>`（按 `kind|at|host|remoteId|sceneId|code` 稳定编码），批量删除逐条 `backfill_history_delete`，仅移除记录、不删场景 / 订阅 / 磁盘文件；批量重新订阅逐条 `backfill_resubscribe`。
  - 订阅 / 下载删除确认后走 `backfill_delete`，被删任务移入「记录 · 已删除」；可在记录里「重新订阅」，也可在导入弹窗中重新加入。「已选 N · 本页 M 项」计数仍按整页。
- 订阅与下载子 tab 使用 SB 分组头（可折叠，仅显示非空分组）；组内按当前模式渲染 SB 卡片（封面状态 pill、番号/搜索方式、日期或进度、判定徽章、最佳候选凹块、操作）或 SB 列表行（封面+进度条 | 详情 | 状态 | 其他徽章 | 操作，含 1100 / 759 / 640 响应式断点）。记录子 tab 使用同一套 tile / row 外壳与日期分组头。
- 卡片与列表样式沿用原 SB 设计，配色改用 SF 的 `light-dark()` 字面令牌块（随 3.0 `color-scheme` 切亮/暗），作用域限定 `.ssd-bf` / `.ssd-bf-dialog`；卡片大小三档复用发现页 `csize` 偏好：桌面/中屏 160 / 250 / 300px minmax（641–900 中屏小/中档改 3 列），≤640px 按 160 / 250 / 300px 自动列数，≤480px 与发现页同款直接映射 3 / 2 / 1 列（`data-csize=0/1/2`）。卡片排版按三档缩放且中档为默认基准：中档标题 13px、封面徽章 10.5px、卡片徽章 10.5px / 高 19px；小档标题 12px、封面徽章 9.5px、卡片徽章 9.5px / 高 17px，底部动作按钮收为 26×26 纯图标（文字包在 `.sb-btn-t` 内隐藏，保留 `title/aria-label` 与图标）；大档标题 15px、封面徽章 12px、卡片徽章 12px / 高 22px；≤1100 / ≤640 紧凑断点下中档沿用原紧凑尺寸（9.5px 基准），小/大档继续按 9 / 10.5px 拉开档差。卡片内容限行截断：标题最多 2 行（ellipsis）、演员行最多 1 行不换行、卡片徽章区按三档徽章高度最多两行（`max-height: calc(var(--bf-tile-badge-h)*2 + 6px)`，超出裁切不显示）；最佳结果标题单行 ellipsis、徽章行单行 nowrap 且超出裁切。小档卡片正文 / 底部横向内边距收紧为 6px（中/大档保持原值），小档最佳结果块 padding 收为 `7px 7px 6px`。≤640 紧凑断点封面徽章更贴边：状态 pill left/top 2px，搜索词 code left 2px / bottom 1px，日期 right 2px / bottom 1px，带进度条时 code/date bottom 6px。悬停卡片时（仅 `hover:hover` 设备）封面上的 `.sb-pill` / `.sb-shot-code` / `.sb-shot-date` / `.sb-shot-pct` 淡出透明（0.12s），露出完整封面；移开恢复。补档页多选态工具栏响应式：关闭宽屏布局时沿用原版右对齐——≥561px 工具栏右侧预留 90px，视图切换「网格 / 列表」绝对定位在 `right: 10px` 垂直居中，左侧搜索 / 标签 / 多选条在剩余区域居中；开启宽屏布局（`.ssd-dp-page.is-wide`）时视图切换改为回到 flex 文档流，紧接动作按钮右侧，与搜索框 / 标签 / 多选条一起由工具栏统一居中（`padding-right: 10px`，不再绝对定位靠右）；两种布局横向空间不足时都先隐藏视图切换按钮（`.is-select-tight`，搜索与多选条保持单行，多选条保自然宽让搜索框先缩），隐藏后仍放不下时再把多选条整行换到第二行（`.is-select-wrap`）；≤560px 沿用「更多」移动布局（宽屏布局开启时「更多」仍留在搜索 + 标签同一行，多选条独占第二行）。
- 弹窗遮罩由 `pointerdown` 关闭改为 `click` 关闭：按下起点必须在遮罩本身且点击目标仍是遮罩时才 `preventDefault + stopPropagation` 并关闭，防止关闭后 click 穿透到下层内容；弹窗内拖到遮罩不误关。
- 补档工具栏图标对齐原版：多选入口为「笔 + 框」（原版 `SSD_ICON_EDIT`），全选按钮为空框 / 框 + 勾两态切换；标签筛选为双价签（FA solid tags），移动端「更多工具」折叠按钮为两横 + 两圈；工具栏模块保留未用导出已清理。主导航卫星图标不再写内联 `width/height:1em`，与其它导航图标共用 `.fa-icon` 尺寸（移动端不再更小）。
- 记录页参照 Downloads Toolkit History：分段筛选（全部/已关联/已删除+计数）、日期分组（今天/昨天/近 7 天/月份）、每页 50 + 显示更多；已关联行打开 Stash 场景，已删除行「重新订阅」（已在订阅中则置灰提示）；卡片 / 列表行 / 详情弹窗均提供「删除记录」（确认后只删 `history.json` 条目，列表随之刷新）。

### 22.6 跨导航缓存与启动调用合并

- 发现页采用手写 DOM keep-alive：`entry/index.ts` 持有模块级会话，React 路由卸载只暂停并从 DOM 摘出 `.ssd-dp-page`，不销毁状态、数据集或 DOM；返回发现页直接挂回并恢复轮询/巡检，不重新 `boot()`。关闭发现页总闸（`ssd:discover-disabled`）时才销毁会话。
- 首屏持久化状态（prefs / gender / follow / read / ignore id 集）由一次 `bootstrap_get` 预热，`src/api/bootstrap.ts` 按 name 一次性消费；未预热或已消费后回退 `meta_get`/`meta_query`，写冲突/重试不读快照。
- 镜像按口径由 `mirror_get` 一次取 catalog + 变化块（`store/mirror.ts::pullScopes`），首屏 `load` 结果在 10 秒内供 `studios` 复用；补档胶囊由 `backfill_capsule` 一次返回 `status + history + progress`（同时触发自动关联并减少 Python 进程启动）；入口在任意页面（含发现页）都调用 `follow_badge_get` 读取后端共享角标。

### 22.7 与 SB 原版的已知有意差异

- SB 原「搁置 / parked」tab 删除；库里无文件场景改由「订阅」页「导入」手动导入；原「待处理」更名「订阅」；「记录」为新增（仅终态）；发现页胶囊对齐原统计栏口径并压缩为三组（第 1 组动态待推送/待判断/待搜索，第 2 组「下载中」只计实时 downloading + paused，第 3 组已关联增量），已关联沿用看记录后清零，详细口径见 [BACKFILL-BADGE-SEMANTICS.md](BACKFILL-BADGE-SEMANTICS.md)；「记录」子 tab 原版没有对应批量动作，集成版提供「删除记录 / 重新订阅」多选且全选按当前分段 + 搜索后的整页结果。
- 补档子 tab 改用发现页同款分段胶囊与子 tab 计数；补档页显示发现页工具栏（搜索 / 网格列表 / 卡片大小 / 多选）；补档卡片、列表与点击弹窗沿用 SB 设计，主题变量改为 SF 同款 `light-dark()` 字面颜色令牌（不引入 SB 的 `--sb-*` 采样脚本），作用域限定 `.ssd-bf` / `.ssd-bf-dialog`，可与独立 SB 插件互不干扰。
- 订阅详情 / 下载 / 记录弹窗按 SB 原版重建；下载待关联对象补齐手动「关联」按钮（走 `backfill_import` + `sceneId`，对应后端 `_import_one`，不与导入弹窗 `ids` 冲突）；记录弹窗为同一套 SB 弹窗头简化版而非独立 done modal。
- 订阅三组与下载四组仅在有条目时显示分组头；记录子 tab 为 3.0 新增，使用与订阅/下载相同的 tile / row 外壳与日期分组头。
- 设置页承载补档总开关与「自动化开关与筛选」弹窗（自动化 / 筛选规则 / 推送三模块）；连接/路径等 yml 项由 Stash 原生插件设置页显示。

### 22.8 发现页第 115 轮交互对齐

- **工具栏图标**：多选入口改回「笔 + 框」（`ICONS.edit`），全选按钮用空框 `ICONS.box` / 框 + 勾 `ICONS.boxOn` 两态，按是否已全选当前范围切换并同步 title（「全选本页」/「取消全选」）。
- **弹窗关闭钮**：通用 `.ssd-modal-close` 保持半透明背景（`color-mix(in srgb, var(--ssd-ui3) 72%, transparent)`），边框改为 `--ssd-hi` 45% 清晰描边，× SVG `stroke-width: 2.1px`；补档弹窗关闭钮保持 `--bf-sink` 半透明底，边框提到 `--bf-hi` 38% / hover 55%，图标同步 2.1px。
- **移动端多选工具栏吸顶**：`syncStickTop()` 只把 `nav.top-nav` 且 `position !== static && rect.top <= 8` 的顶栏高度写入 `--ssd-stick-top`；移动端固定在底部的 `.navbar` 不再被当成顶栏造成顶部空隙，滚动时多选工具条贴顶。
- **发现页多选动作分工**：`selectionProfile()` 照原版 `selProfile()`：总览=关注+订阅；关注=已读+订阅；最新已发布=已读+订阅（预告子 tab 的已读取决于 `previewCounted`）；热门=仅订阅；发现演员本地有更新=关注（无入库）、其他子源=仅入库；工作室 / 演员钻取=已读+订阅；其余默认关注+订阅。动作显隐、禁用与 `aria-hidden` 按 profile 和选中数统一渲染。
- **场景卡徽章浮窗**：标签 / 演员徽章悬停显示原版 `.popover.hover-popover-content.bs-popover-bottom.show.fade` + `.ssd-hover-arrow`（150ms 离开宽限、可悬停、点击吞掉不打开弹窗）；标签列出全部 `.tag-item`，演员浮窗按本地库映射把本地演员（头像 + 名字）排前、非本地名字排后，本地头像点击跳本地演员详情；同一时刻只保留一个浮窗，页面重绘会清理 body 上的孤儿浮窗。
- **场景详情翻页**：按打开锚点所在容器的 `.ssd-scene-card` / `.ssd-scene-row` / `tr`（`__ssdItem`）收集序列；桌面在弹窗外侧显示左右箭头（窄屏隐藏，不循环，到边界禁用），底部提示桌面「按 ← → 切换」/ 移动端「左右滑动切换」+ 等宽 `n / N`；键盘 ←/→ 翻页（忽略输入框 / 选区 / 导入预览打开），移动端单指横滑阈值 50px、横向需 ≥ 纵向 2 倍且起点排除封面区域，避免误触；翻页静默关闭旧弹窗并重开新场景，不堆叠弹窗。
- **场景详情演员徽章按性别整颗着色**：去掉性别小圆点，按 `performer.gender` 给整颗 `.ssd-pill-performer` 加 `pf-f` 粉 `#ff69b4` / `pf-m` 蓝 `#4169e1` / `pf-tf`·`pf-tm` 紫 `#dda0dd` / `pf-nb` 青绿 `#20c997` / `pf-u` 灰 `#6c757d`（白字 + 深色 text-shadow，hover 深一档）。
- **遮罩防误触补全**：遮罩关闭仍走 `click`，并补上原版起点判定——必须从遮罩 pointerdown 起手、位移 ≤ 8px、时长 ≤ 700ms 且不是键盘触发的 `detail===0` 点击才关闭。

### 22.9 发现页第 117 轮交互对齐

- **总览标题间距与场景详情分块**：总览模块标题行恢复原版 `.ssd-sec-head` 基线对齐 / `flex-wrap:wrap` / `gap:0.7rem`（actors 行距 1px、计数行高 1.3）、`.ssd-sec-title` inline-flex 基线对齐 / `gap:0.45rem`，模块 body 网格补回 `margin-top:4px`。场景详情弹窗恢复 `.ssd-modal-section` 底部分隔线、`.ssd-modal-acts` 居中（动作区到信息标题 33px）、`.ssd-meta-grid` 底部 8px 与 `.ssd-meta-item` / `.ssd-dg-panel` 描边及分组间距。
- **卡片演员浮窗**：`.popover.hover-popover-content .performer-tag-container.row` 恢复原版纵向布局（58×58 头像在上、名称在下）；本地演员头像点击进入发现页演员钻取（无本地场景时向源站补取），`drillReturn` 记录进入前视图 / 页码 / 滚动位置，返回按钮恢复页码并滚回原位置；其他退出钻取路径同步清理或恢复。
- **总览演员小卡多选与动作**：总览「有新发布的演员 / 发现演员」小卡传入 `selectable:true`，`data-perf-rank` 标记外部演员来源；总览全选同时选择场景卡 / 行与演员小卡。`selectionProfile()` 在总览按选中类型动态计算：零选中显示置灰「订阅 / 忽略」；混合（如全选演员+场景）只显示「忽略」；仅选场景显示「订阅 / 忽略」；仅选本地更新演员显示「关注 / 忽略」；仅选外部演员显示「入库 / 忽略」。
- **列表模式多选打勾**：列表行 `tr.is-selected .ssd-scene-card-check` 补选中态背景 / 边框与 `::after` 对勾显示（实测主题色底、对勾 opacity 1）。
- **场景详情演员浮动卡**：场景详情里的演员名字 pill 可点击（`stopPropagation` 后打开），复刻原版 `showPerformerCard` 浮动卡：96×144（2:3）头像框 + 左下年龄 / 右下国旗，本地演员查 `performerLocal`、非本地查 `performerDetail` 异步补头像 / 年龄 / 国籍；点击卡片在新标签打开源站演员页，点击外部 / 弹窗 body 滚动 / 切换或关闭弹窗收起，再次点击同一 pill 切换关闭。
- **复选框统一左上角**：场景卡 `.ssd-scene-card-check` `top/left:0.5rem`、演员小卡 `.ssd-mini-check` `top:4px; left:4px`、补档卡 `.ssd-bf .sb-selcheck` `left:7px`（列表行保持垂直居中），实测均在卡片左上角。

### 22.10 发现页 / 场景详情 / 补档 / 详情发现 tab 第 118 轮对齐

- **总览**：模块标题图标 `align-self:center`；「发现演员」先取共同出演（`perSource=2`，默认 `rows.performers*12` 即 12 张），不足用热门榜补满，共演卡为外部演员（多选给入库 / 忽略）；浏览器窗口宽度变化 ≥2px 防抖 200ms 重算总览卡片行数（忽略高度变化，避免移动端地址栏导致滚动复位）。
- **卡片与列表**：演员浮窗名称列等宽、头像在上名称在下；演员小卡复选框 18×18 贴边（`top/left:2px`）；总览 / 各视图全选按钮带色且带勾；列表多选复选框移到最左列垂直居中、实底 z-index 10 防透传；封面角标竖向排列，优先级复选框（选中下移）> 榜单名次 > 其他；封面「预告」仅在总览预告模块 / 最新-预告显示「N 天后」，热门 / 详情发现 tab 保持「预告」。
- **列表字段开关**：列表内容区左上角新增「字段」`details` 开关，8 列（封面图片 / 标题 / 日期 / 工作室代码 / 时长 / 工作室 / 演员 / 标签）可逐项开关并写 `localStorage` 键 `ssd3:listColumns`，默认全显示，至少保留一列；只切列显示不改排序 / 分页。
- **点击热区**：发现页卡片仅封面 / 标题打开详情弹窗；列表仅封面打开详情，标题新标签打开源站；多选态卡片 / 列表任意位置仍切换选中（列表标题拦住默认跳转）。
- **场景详情弹窗**：本地演员名字徽章加 1px 主题色内描边；去掉演员 / 标签 / 简介之间的分割线（有意偏离）；番号点击复制（Clipboard API + execCommand 兜底）并对文字与标签染绿；「找资源」挂出搜索区时「找资源 / 搜索」按钮置灰，按 `.ssd-modal-body` 内部滚动到搜索状态 / 结果顶部；六张信息值单行省略并带全文 `title`；封面右下角补页码 / 「查找剧照」入口（`gallery.ts`：r18.dev combined JSON 自动取 DMM gallery，失败时按 1–30 张探测 DMM CDN，真实尺寸 ≥300×200 过滤，支持左右按钮 / 横滑切换、结果内存缓存、无剧照 2.5s 提示后归位页码）。
- **热门**：子 tab 累计热度英文改为 `Popular`；时间范围英文对齐 `Past week / Past month / Past year / All time / Since a date…`；选择「自某日起…」后下拉收起为左侧 ▾ 按钮 + 同高日期输入 + 原生日历下拉，手动改日期生效。
- **补档记录**：「今天 / 昨天 / 近 7 天」分组头按语言显示 `Today / Yesterday / Last 7 days`（域层分组键不变）。
- **演员 / 工作室详情「发现」tab**：工具栏及控件补挂 Stash 原生类名（`.filtered-list-toolbar.btn-toolbar`、`.clearable-input-group.search-term-input`、`.form-control`、`.btn.btn-secondary`、`.btn-group`、`.page-size-selector`、`.sort-by-select`、`.zoom-slider-container`），样式读取 Bootstrap/Stash 主题变量以适配第三方主题；「全部源」下拉移到刷新按钮左侧并与工具栏控件统一 34px 高度；查询 / 提示状态用带图标 `.ssd-panel-state.card` 状态框；标签筛选浮窗加 `ssd-tagf-native` 与原生按钮 / card / 表单类名并随主题着色；标签 / 演员浮窗、封面徽章、详情弹窗与发现页复用同一套共享组件，详情弹窗接入忽略 / 找资源 / 入库动作。

### 22.11 第 119 轮 UI 复刻与交互修补

- **演员浮窗**：不覆写 Stash 原生布局，移除自造 flex / 76px 网格；`.hover-popover-content` 走原生 block 居中限宽 `32rem`，`.performer-tag-container.row` 为原生 inline-block（头像在上、名字在下），头像 `.image-thumbnail` 原生高 100px、按名字格居中；远程 `.tag-item.badge` 原生 inline-flex 与本地名字底边对齐，徽章间原生 `margin:5px`（相邻 10px）；仅保留主题色覆写与尖尖。本地有更新演员卡在视图挂载前直接写入 `/performer/<localId>/image`（不依赖 `isConnected`，失败回退首字），不查源站头像；总览「有新发布的演员」与发现演员「本地有更新」都生效。
- **卡片时长**：`.overlay-duration` 强制普通数字特性与正常字距，避免主题 `tabular-nums` 挤扁冒号。
- **列表**：列表沿用原生 `.table-list.scene-table` 内部滚动（`max-height: calc(100dvh - 210px)`）；多选切换重绘时同时保存并恢复该容器 `scrollTop` 与 `window.scrollY`，勾选不再跳顶。表头 `thead` 恢复原生 `position:sticky; top:0`（`z-index:3`），字段行 / 列标题不随行内容滚动。新增原生首列 `th/td.select-col`（收窄为 30px：左 padding 8px / 右 padding 2px + 20px 内容宽）：表头最左放字段开关（`fa-table-columns` 双窗格 SVG，20px 按钮，`details` 菜单在表头内，`z-index:60`），数据行多选框（20px）独立成列、垂直居中并靠左 8px 对齐，不再叠在封面上。封面列锁定 160px 宽（`th.cover_image-head` / `td.cover_image-data` 同宽 + `max-width`），封面单元格无左右 padding 且内容居中；列表缩略图占满封面列宽（`width:100%`、高 100px）并以 `object-fit:contain; object-position:center` 在框内等比居中完整显示、不裁切，复选框右边缘到缩略图框 2px；切换其它字段时封面单元格与缩略图位置、尺寸不变。字段开关里的「标题」列置灰锁定（`disabled`、`is-locked` 0.55 透明度），默认勾选且不可取消；`readListColumns` / `writeListColumns` 均强制补回 `title`。
- **演员弹窗**：共演 / 热门演员弹窗移除「关注」；头像区恢复卡片底色、描边与圆角，翻页箭头贴头像左右；共演统计按「与 A/B 等 N 位演员 · 共演 M 部」，热门按「热门榜 #N · M 部作品」；加载态改原版三点动画 +「加载中…」并带 `--ssd-bg2` 背景 / `--ssd-line2` 边框状态框；共演场景仍全列。
- **总览全选**：总览行数裁剪在下一帧 rAF 执行，`render()` / 总览局部刷新之后补一次 rAF `renderSelCount()`；`selectAll` 非空时显式 `on=true`，全选后按钮带色带勾且可一键取消。
- **场景详情**：本地演员名字前的主题色细描边删除，改为左上角订书针（回形针）关联图标（16×16 不透明主题色，`top:-4px; left:-5px`，`pointer-events:none`）；「找资源」去掉外层整段滚底，只保留 `find-dialog` 的状态 / 结果最小平滑滚动（`input.focus({preventScroll:true})` 防止自动聚焦抢先瞬时跳底）；搜索栏右侧「搜索」按钮在搜索中（自动 / 手动）文案切换为「搜索中」，结束恢复「搜索」。
- **热门时间范围**：`src/ui/components/date-range.ts` 移植 V2 `drMount`：非 since 用自绘范围菜单；since 为 `[▾][文本日期框][日历按钮]` 三格连体（自动补 `-`、700ms/失焦/回车生效），自绘 react-datepicker 结构月历（月 / 年下拉、前后月、周末 / 今日 / 选中 / 禁用、选中✓、弹层限高翻上），焦点描边统一主题色；since 模式下箭头菜单仍列出「自某日起…」并保持选中高亮；从相对天数切 since 时预填当前窗口起点（7/30/365 天前），等价窗口仅重绘不重查 `popular`（`shell.ts` 比较前后 `dateAfter`）。
- **点击热区**：发现页场景卡本体默认箭头；非多选仅封面 / 标题手型，简介 `cursor:text`；多选态整卡手型。列表行仅多选态手型；非多选态空白区域保持默认箭头、文字区域保留浏览器文本光标，封面与标题链接手型。
- **总览视图**：总览固定网格。常态仍显示「网格 / 列表」切换，但网格常亮、列表置灰不可点（`aria-disabled=true`、`cursor:not-allowed`），悬停提示「总览页不支持」，点击不改写 `SSD:dp:prefs.mode`；多选态隐藏切换且不预留右侧 90px；其它支持双视图的页面保留切换并正常持久化用户选择。
- **底部分页**：总览 / 关注 / 热门演员榜 / 补档三个子 tab 之外，带底部分页的页面（最新、热门、发现演员本地 / 共演、演员 / 工作室钻取、演员 / 工作室详情「发现」tab、已忽略管理）底部分页条统一吸底并水平居中（`position:sticky`，网格 / 列表均生效）；移动端通过 `--ssd-pager-offset` 避让固定底部导航（`src/ui/sticky-env.ts` 与 `--ssd-stick-top` 统一同步）。吸底分页用一个实心底 `.ssd-pager-group` 包住箭头与全部页码（外框 1px、圆角 9px、阴影），组内按钮无独立边框 / 圆角 / 底色（当前页保留主题色高亮），数字之间 1px 分割线，末页数字前 2px 加粗分割线；顶部标题行分页不吸底、保持右对齐且沿用旧样式。
- **演员卡三档与演员列表（第 119 轮补丁 14 / 15）**：演员网格（总览「有新发布的演员 / 发现演员」模块与发现演员三个子 tab）跟随工具栏「卡片大小」三档：小档（0）现有演员小卡（44 头像，桌面最小卡宽 168 / 窄屏 140）；中档（1）`.is-poster.is-sm` 为大档原生卡布局再缩小一档（桌面最小列宽 180px、名称 13.5 / 副文案 11.5，窄屏两列）；大档（2）`.is-poster` 采用 Stash 原生演员卡最小档布局（2:3 封面 + 底部信息区、桌面最小列宽 225px、名称 15 / 副文案 12.5，窄屏一张演员一行）；中档 / 大档卡片元素均为我们关注的信息（性别图标 + 姓名、最新 / 与谁 / 作品数副文案、新作 / 共演 / 热门榜角标、已关注封面心标），本地有更新三档仍直接读库内 `/performer/<id>/image`。中档 / 大档多选复选框 22px（窄屏 26px）与场景卡同大，小档保持 18px。发现演员视图支持列表模式：`.ssd-dp-rows.is-list.perf` 复刻原生 `performer-table`（select-col 字段开关 + 20px 多选复选框、图片缩略图 100px 高），列按子 tab 为 图片 / 名称（锁定不可取消） / 别名 / 性别 / 新作·同场·作品 / 最新 / 共演 / 热门榜，字段持久化键 `ssd3:perfListColumns`；别名多个以 `, ` 拼接、超长省略并 `title` 全量、无别名显示 `—`；本地别名复用 `localPerformerRows`（同时持久化进 `perfLib.aliases`），热门演员榜在原有 `queryPerformers` 选择集追加 `aliases`，共演在原有 `findPerformer{images aliases}` 批查顺带别名并缓存，三者都不新增请求次数。非多选态仅图片 / 名称打开，多选态整行 / 复选框切换。
- **演员卡三档再校准与本地列表详情（第 119 轮补丁 16）**：工具栏三档改为——大档（2）`.is-poster` 采用 Stash 原生演员卡最小档规模（2:3 封面、名称 15 / 副文案 12.5、桌面最小列宽 225px、窄屏一张演员一行）；中档（1）`.is-poster.is-sm` 为大档再缩小一档（名称 13.5 / 副文案 11.5、桌面最小列宽 180px、窄屏两列）；小档（0）保持现有演员小卡；中档 / 大档复选框仍 22px（窄屏 26px）。演员列表的头像缩略图统一 `object-fit: contain; object-position: center` 自适应完整显示不裁切。本地有更新列表复用原有 `findPerformers` 同一次请求追加取 `gender / birthdate / country / height_cm / scene_count`（不增加请求），新增 `出生 / 年龄（本地按出生日期算周岁） / 国家（两位代码转本地化名称） / 身高 / 作品（本地库内参演总数，区别于新作）` 列，空值显示 `—`，随 `ssd3:perfListColumns` 字段开关控制；本地详情随 `perfLib.meta` 持久化缓存，旧缓存无 `meta` 时回退空并重新向本地库校验。
- **演员列表头像去盒子与国家列居中（第 119 轮补丁 17）**：演员列表 `.ssd-perf-row-pic` 容器不再显示底色盒子与圆角（透明背景，保留 110×100 容器与 `object-fit: contain; object-position: center` 完整居中显示不裁切）；「国家」表头与单元格值水平居中显示（保留 78px 省略宽度）。
- **关注轮询后台驱动与跨设备共享角标（第 119 轮补丁 18）**：关注轮询迁到后端，`follow-badge.json` 为唯一共享权威，`follow_badge_get` 按签名（meta rev / catalog rev / owned 缓存）即时重算并返回同一快照；`backend/follow_worker.py` 由后端按需非阻塞拉起、文件锁单实例常驻，每 6 小时到点刷新一轮；任何手动刷新 / 静默后台更新（`sync_fetch` perf 成功）都会重算角标并把 `lastAt` 重置为当前时刻（`nextAt = lastAt + 6h`），返回值携带 `badge` 供发现页立即应用；任意设备 / 浏览器打开任意 Stash 页面只调用一次 `follow_badge_get` 即可立即看到相同且准确的导航角标；无关注时 worker 写 0 并记计时，失败 5 分钟后重试；前端删除 6h 本地节流与 `pageActive`，`core/poll.ts` 仅保留状态归一化与后端快照归一化。
- **窄屏宽屏布局回落与热门子 tab 铺满（第 125 轮）**：开启宽屏布局但视口宽度 `<561px` 时，工具栏忽略宽屏差异（不收紧 `fit-content`、不居中、不透明底边），恢复与未开启宽屏一致的整行满宽、可见底边框与默认对齐；`≥561px` 才启用宽屏工具栏收紧样式。热门页 `.ssd-dp-headrow > .ssd-dp-subhead` 在 `≤760px` 下撑满整行（`flex: 1 1 100%; width: 100%; min-width: 0`），「近期热门 / 累计热度」两个子 tab 按整行两等分铺满，累计热度的时间范围 / 更新时间自然换到下一行。
- **演员卡中档 iPad 列数（第 126 轮）**：`views.css` 在 `761–900px`（iPad mini 竖屏 768 等）把演员卡中档 `.ssd-perf-grid[data-csize="1"]` 最小列宽收紧到 `160px`，大档保持 `225px`；768 宽、网格约 710px 时大档 3 列、中档 4 列（约 168.5px 宽），中档比大档多 1~2 列。桌面（>900px）中档仍为 180px 列宽、390 窄屏中档两列 / 大档一行均不变。
- **场景详情字重 / 卡片默认角标 / 关注页（第 127 轮）**：场景详情弹窗字重对齐原版 v2.10.1——`.ssd-meta-value` 500、普通 `.ssd-pill` 500、演员 `.ssd-pill-performer` 600（`.ssd-dg-label` 原已 600），简介 `.ssd-synopsis-text` 原版无字重保持常规 400。网格卡片鼠标悬停封面时 `.ssd-badges`（默认角标，含名次 / 在库中 / 预告等）与原生工作室 / 时长角标一起 0.12s 淡出透明，移出恢复（仅 `hover:hover` 设备）；列表模式把同套默认角标复用到标题下方 `.ssd-list-badges` 横向一行。关注页「全部标记为已读」图标改为原版双勾（`M18 6 7 17l-5-5` + `m22 10-7.5 7.5L13 16`），`.ssd-view-follow` 改回块级流，演员分组间距由 `.ssd-dp-fgrp` 单独控制为原版 12px。
- **工作室列表与排序 / 未读样式与钻取页（第 128 轮）**：工作室 tab 支持工具栏网格 / 列表切换，列表模式复用场景列表（`.ssd-dp-rows.is-list`）并显示未读行样式；工作室 tab、演员钻取页、工作室钻取页的工具栏排序均生效（按当前排序对过滤后的场景排序后再分页），进入 / 退出钻取时同步刷新工具栏可用状态。未读卡片样式对齐原版 v2.10.1：去掉卡片根外描边 `box-shadow` 与列表左侧红条，改由卡片根 `isolation: isolate` + `::before` 9% `--ssd-re` 背景滤镜（`z-index:-1`）+ `::after` 2px `--ssd-re` 内描边（`inset:0; z-index:12; pointer-events:none`）；列表未读行 `td` 背景为 14% `--ssd-re`，封面 `outline: 2px solid var(--ssd-re); outline-offset:-2px`。热门 tab 的排序下拉保持可用，`option[value="unread"]` 第 128 轮曾置灰禁用并带提示「当前视图没有未读场景可排序 / Unread scenes are not available in this view」（发现演员已改演员专属排序，见第 131 轮）；第 141 轮起原本禁用的页面直接隐藏该选项（见下方第 141 轮条）；若历史排序值为不可用项则回退（热门回 `hot`，预告回 `date-asc`，其余回 `date-desc`）。演员钻取页 / 工作室钻取页默认对所有未读场景显示原版粉色内框与背景滤镜，不依赖是否选择「未读场景」排序。
- **钻取封面模糊铺底与返回按钮悬停（第 130 轮）**：工作室钻取头 `.ssd-dp-studiopic` 复刻原版 1:1 方框：主体封面 `object-fit: contain` 完整显示不裁切，容器 `isolation: isolate` + `::before` 用同一张图 `background-size: cover`、`inset: -14%` 铺底，滤镜 `blur(18px) saturate(1.2) brightness(0.46)`（比原版 0.62 再压暗一档）；`renderStudioDrill` 同步把封面地址写入 `--ssd-studio-bg`，加载失败 / 无图回退名字首字母时清除变量。演员 / 工作室钻取右上角返回按钮 `.ssd-dp-extbtn` 补回原版 `1px solid var(--ssd-ui3)` 边框与 `transition: color 0.15s, border-color 0.15s`，悬停时文字与边框同步变为主题强调色 `--ssd-accent-text`。
- **第 132 轮演员排序文案与关注演员详情**：发现演员排序文案精简为「年龄 ↑ / 新作数 ↓ / 最新作品 ↓ / 作品数 ↓」「同场次数 ↓ / 最新作品 ↓ / 共演人数 ↓」，热门演员榜默认项改称「原榜顺序」（排序键与行为不变）。关注演员组头「详情」改走 `onOpenPerformerScenes(performer, group.items.slice())`，不再触发源站 `performerScenes` 查询，直接使用关注镜像窗口内场景进入普通本地演员钻取；组内超过 `perPage` 时尾部补原版 `.ssd-dp-fgrp-more`（「仅显示前 N 部，还有 M 部・查看全部 →」，单行省略、强调色链接），点击同样打开缓存内的本地演员钻取。
- **第 131 轮发现页对齐**：工作室钻取页补「源站打开」按钮（`core/endpoints.ts` 新增 `boxStudioUrl`，`renderStudioDrill` 动作区按原版品牌名 + 外链图标生成）；总览工具栏「每页个数」只显示用户偏好一项、置灰不可点并提示「总览页不支持」（`lockPerPage`；离开总览恢复完整 24/48/96）；场景详情弹窗本地演员关联标记改为订书针图标 `ICONS.paperclip`，位置 `top:-4px; left:-5px`（仍 16×16 不透明主题色）；发现演员 tab 工具栏排序改为演员专属选项（场景排序全部隐藏）：本地有更新含年龄 / 新作数 / 最新作品 / 作品数，共同出演含同场次数 / 最新作品 / 共演人数，热门演员榜含作品数，均含默认与名字，按子 tab 各自记忆。`toolbar.ts` 支持 `sortOptions` 自定义选项，`domain/performers.ts` 增加 `PerformerSortKey` 与归一化。
- **发现页细节对齐（第 129 轮）**：热门 / 发现演员排序的「未读场景」禁用项改为显式 `color: GrayText; opacity: 1`，还原浏览器原生禁用灰（实测 `rgb(109,109,109)` 对启用项 `rgb(245,248,250)`）。场景详情弹窗本地演员链接角标放大为 16×16、改用不透明 `var(--ssd-accent)` 主题按钮色；移除 `.ssd-modal-title` 右侧 40px 预留 padding，并把 `.ssd-modal-body` 的 `scrollbar-gutter` 从 `stable` 改为 `auto`，消除标题 / 简介等所有内容右侧的固定空白条（section 左右 20px、面板左右 12px 对称）。列表模式（场景 / 演员）表头与字段值统一左对齐，仅首列选择框、场景封面列、演员头像列保持居中；演员数值列保留 `tabular-nums`。工作室钻取页封面不再要求分组 id 为数字：`favoriteStudioRows()` 查询补 `image_path`，收藏工作室映射带出 `image` / `localId` 写入 `StudioGroup` 与 studio `Drill`，钻取头优先加载本地收藏工作室封面（缺失 / 加载失败回退名字首字母），「工作室主页」按钮改按 `localId` 显示。
- **工具栏排序下拉按视图收敛（第 141 轮）**：原版核对确认 `hot` 仅热门榜单有源站位次语义；原版关注页下拉 DOM 仍是全局 7 项，但只有「未读场景」会重排组内、其余不生效，因此从行为上等价于默认日期倒序 + 未读两项。现实现按需求收敛：热门 tab 显示 `hot`、隐藏 `unread`；其他场景页隐藏 `hot`；最新-预告且关闭「预告也计入统计」时隐藏 `unread`；关注页只显示「发布日期 ↓ / 未读场景」，默认 `date-desc`、会话内生效、不写全局排序、刷新回 `date-desc`，切换未读仅重排组内且冻结组顺序；钻取页排序用独立槽位，进入继承来源页排序、离开清除，避免污染关注页。`toolbar.ts` 删除禁用 option 机制，`sceneSortOptions` 改为按白名单生成。
- **场景详情图片查看器（第 142 轮）**：点击场景详情弹窗的封面 / 剧照打开浏览器内全屏查看器（`src/ui/dialogs/image-viewer.ts`，参考 binge `ImageLightbox`）。横向 scroll-snap 轨道，支持左右箭头、鼠标 / 触屏 pointer 拖动翻页、底部 `n / N` 页码、右上角关闭按钮、点击图片外空白关闭；键盘 Esc / ← / → 仅作用于查看器，不关闭或翻动下层场景弹窗；打开期间锁定 body 滚动，关闭归还焦点。查看器层级 `100000` 高于场景弹窗 `99999`；场景弹窗销毁时兜底关闭。
- **外部演员头像查看器与入库预览头像序号（第 143 轮）**：外部演员弹窗（共同出演 / 热门演员榜）点击头像区同样打开全屏图片查看器，对 `detail.images` 去重后的多张头像左右翻页；查看器关闭时 `onClose(index)` 按当前滚动位置回传最后停留下标，弹窗头像、箭头禁用态与 `n/N` 计数同步为该张；再次打开从该张开始，点「＋ 加入库」也将该张头像传给演员入库预览与 `performerCreate/ performerUpdate` 的 `image`。入库预览「头像」字段在源域名后追加当前选用序号：`example.com · 6 / 12`（`domain/performer-import.ts::performerImageFieldText`；缺省从 `detail.images` 去重查下标，单图无源张数时只显域名）；弹窗关闭时兜底关查看器，头像无图（首字占位）时不打开查看器。
- **图片查看器半透明遮罩 / 粗环占位 / 按需预取（第 144 轮）**：查看器空白区遮罩为 `rgb(0 0 0 / 72%)` + `blur(6px)`；每张 slide 预留粗环加载动画（`52px` / `5px` 边框），加载中隐藏空图片、失败显示「图片加载失败」；`<img>` 初始不设 `src`，仅当前页立即加载，当前页 load / error 后最多预取 `index + 1` 一张，不预取上一张，快速拖动期间不预取、吸附结束后补下一张；图片显式 `width/height:auto` + `max-width/max-height:100%`，按实际尺寸展示且不超过窗口宽高。
- **说明**：本节覆盖 22.10 中演员浮窗 58×58 / 名字列等宽、列表复选框叠封面 / 字段开关独立条与 `z-index:10`、本地演员内描边、原生日期控件相关旧口径；发现页 / 演员工作室详情「发现」tab 本轮未动，另开任务按假数据截图逐项复刻。

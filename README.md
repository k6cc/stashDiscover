# stashDiscover 3.0

[English](README.en.md) | **简体中文**

一个 Stash 插件：把 stash-box 源站上你库里还没有的场景找出来，让它们触手可及。

- 发现页：总览 / 关注 / 最新 / 热门 / 发现演员 / 工作室 / 设置，七个 tab 覆盖「今天有什么新片」到「按演员、厂牌往下钻」。
- 演员页与工作室页的「发现」tab：按当前演员 / 厂牌在全部源站扫未拥有的场景，多源按番号合并。
- 场景卡：在库角标、名次角标、预告角标、未读红框；详情弹窗、找资源、入库、忽略、多选批量动作。
- 关注与角标：关注名单按演员分组、未读置顶，导航角标每 6 小时至多检查一次；已读与关注走服务端共享元数据，换浏览器可重建。
- 所有源站、索引器、下载器请求都走插件后端，浏览器只与本机 Stash 通信。

- 插件 id 仍是 **`stashDiscover`**：设置键名、路由、`plugin-data/stashDiscover/` 目录与原版一致，换装不需要迁移数据。
- 许可 **AGPL-3.0-only**（见 `LICENSE`，来源说明见 `NOTICE`）。

> 版本号以 `src/plugin/stashDiscover.yml` 为唯一来源；构建时注入前端 banner 与后端常量，不在别处手写。

## 目录

- [功能](#功能)
- [安装](#安装)
- [配置项](#配置项)
- [界面与操作](#界面与操作)
- [数据与存储](#数据与存储)
- [架构与目录](#架构与目录)
- [命令](#命令)
- [开发与测试](#开发与测试)
- [兼容性与升级](#兼容性与升级)
- [常见问题](#常见问题)
- [已知限制](#已知限制)
- [文档](#文档)
- [许可](#许可)

## 功能

### 发现页

| Tab | 内容 |
|---|---|
| 总览 | 六个模块：有新发布的演员、最新发布、热门、即将发布、工作室新发布、发现演员；可开关、排序、设行数，热门与即将发布可并排 |
| 关注 | 按关注演员分组、未读组置顶、组内未读优先；支持展开、全部已读 |
| 最新 | 已发布 / 预告两个子 tab，带计数；默认按日期升序 |
| 热门 | 近期热门 / 累计热度；累计热度支持近一周、近一个月、近一年、不限时间、自某日起，并显示更新时间 |
| 发现演员 | 本地有更新 / 共同出演 / 热门榜三个子源；性别偏好过滤；演员卡可钻取到该演员的场景 |
| 工作室 | 多源同厂牌合并，按 studio id 分组，含子厂牌与母厂牌层级；支持筛选与钻取 |
| 设置 | 总览模块、提醒与预告口径、查询源、回看窗口、五项上限、角标位置、入库默认字段、已忽略管理、本地镜像维护 |

页头有总数与状态文案（加载中 / 已刷新 / 失败），筛选行包含搜索、标签、排序、每页 24/48/96、
网格/列表、卡片大小、数据源；全部记入设备偏好，下次打开保持。

### 场景与演员

- 场景卡：封面、时长、工作室、演员、标签、在库 / 名次 / 预告角标、未读红框。
- 详情弹窗：完整信息、演员列表、标签、在源站打开、入库态、找资源入口。
- 多选：批量入库、批量忽略、批量已读、批量关注选中场景的演员；工具条原地变为批量操作条。
- 演员浮窗：点头像看简介，跳转后「返回」恢复原视图、页码与滚动位置。
- 找资源：按番号 → 片商+演员 → 日期+演员 → 标题推断搜索词，结果按匹配度重排并折叠低匹配，
  可复制磁力、推送 qBittorrent / Motrix，stashdb 源可推 Whisparr v3。
- 入库：字段预览、演员三态（新建 / 关联 / 跳过）、标签按名查建、按 stash-box id 或番号判重。
- 忽略：即时生效、可撤销；已忽略管理页支持搜索、恢复、导出 / 导入 JSON。

### 详情页「发现」tab

- 演员页与工作室页各注入一个 tab，内容懒加载。
- 在当前配置的全部 box 上扫「未拥有」的场景；`preferredBox` 可指定首选源。
- 窗口用 `recentDays` / `previewDays`：预告单独成块，最多 50 页、单页 15 秒、总预算 45 秒；
  到预算不是错误，已取到的照常展示并在状态行说明。
- 演员没有 stash_id 时可按名字在源站查找，二次确认后把 `stash_id` 写回库。
- 失败文案区分：源不支持 / 源上没有该演员或工作室 / 网络失败 / 鉴权失败 / 限流。

### 关注、未读与角标

- 关注名单与已读记录存服务端共享 meta，换浏览器 / 换设备可按服务端那份重建。
- 未读判据：关注演员 + 已发布（或勾选预告计入）+ 未读 + 在回看窗口内。
- 导航角标按演员分组累加（旧口径，同一部片两位关注演员算两次）；卡片红框按场景去重。
- 任意页面打开时检查一次，6 小时内至多真拉一次；关闭提醒后角标隐藏、轮询停用，但已读照写。

## 安装

### 前置条件

- 较新的 Stash 版本。
- Stash 进程可用的 Python 3（后端是 Python）。
- 至少配置一个 stash-box 源。
- 需要找资源 / 推送时，再配 Jackett 与下载器（可后补）。

### 方式一：zip 安装（推荐）

```bash
pnpm install
pnpm build:release
pnpm zip        # 生成 stashDiscover-vX.Y.Z.zip（扁平结构）
```

在 Stash 的 设置 → 插件 里安装该 zip（或解压到插件目录下的 `stashDiscover/`），然后点「重新加载插件」。

### 方式二：从源码直接推到实例

```bash
pnpm install
pnpm dev:install --url http://localhost:9999/graphql --api-key <ApiKey> \
                --plugin-dir E:/stashAPP/plugins/k6cc
```

等价于：构建 → 覆盖四个产物 → `reloadPlugins` → 轮询 `plugins { id version }` 直到版本一致。
配置也可写在被 git 忽略的 `tools/local.json`：

```json
{ "url": "http://localhost:9999/graphql", "apiKey": "...", "pluginDir": "E:/stashAPP/plugins/k6cc" }
```

### 手动安装

1. 把 `dist/` 里的 `stashDiscover.{yml,js,css,py}` 复制到 `<Stash 插件目录>/stashDiscover/`。
2. **只覆盖文件，不要删目录**——删目录会被 Stash 当成卸载。
3. GraphQL 发 `mutation { reloadPlugins }`（请求头带 `ApiKey`）。
4. 刷新页面；在 设置 → 界面 → 菜单项 里确认「发现」已勾选。

## 配置项

设置位置：Stash → 设置 → 插件 → stashDiscover。

| 设置 | 默认 | 说明 |
|---|---|---|
| Recent Window (days) | 空 = 180 | 详情页 tab 的回看窗口；0 = 不限 |
| Preview Window (days) | 空 = 7 | 未来日期算预告；-1 隐藏，0 全部未来，N 为 N 天内 |
| Jackett API URL | 空 | Jackett 基址或 Torznab 端点，如 `http://127.0.0.1:9117`；Docker 里用宿主 IP |
| Jackett API Key | 空 | Jackett 面板右上角的 API Key |
| Jackett Timeout (seconds) | 空 = 120 | 慢索引器可调大，上限 600 |
| Downloader (qb / motrix) | 空 = qb | `qb` 或 `motrix` |
| Downloader URL | 空 | qB Web UI `http://host:8080`；Motrix RPC 或 Server 2.4+ Web |
| Downloader Username | 空 | qB 登录名；Motrix 与 API Key 模式可空 |
| Downloader Password / RPC Secret | 空 | qB 密码 / qB 5.2+ `qbt_` API Key / Motrix RPC Secret |
| Downloader Category | 空 | 仅 qB；连接测试会校验分类存在 |
| Whisparr URL | 空 | 空则隐藏 Whisparr 按钮；v3 基址 |
| Whisparr API Key | 空 | Whisparr → Settings → General |
| Preferred stash-box | 空 | 详情页 tab 的首选源（endpoint 子串），空 = 全查 |
| Scene code dedupe | 关 | 打开后番号相同也算同一部；刷新后生效 |
| Discover page | 开 | 总闸：关掉后无导航项、无页面、不轮询；演员/工作室 tab 不受影响 |

> 布尔设置在部分 Stash 版本里会以字符串 `"true"/"false"` 读回，插件两种都认；
> 从没动过的设置读出来是 `undefined`，按上表默认值兜底。

## 界面与操作

- **入口**：左侧导航「发现」（路由 `/plugins/stashDiscover`，可带 `?view=`）。导航项在有关注未读时显示数字角标；
  默认主题角标在左上，Sticky 主题由主题规则接管到右上。
- **发现页**：顶部页头（计数 / 状态 / 刷新）+ 一级 tab + 筛选行 + 内容 + 分页。
- **演员 / 工作室页**：详情页多出的「发现」tab，切到才取数；状态行显示扫描进度、45 秒预算与源站错误。
- **场景卡**：点卡开详情；详情内可入库、找资源、忽略；批量操作通过卡片左上勾选进入。
- **设置 tab**：所有显示偏好即时生效；「回看窗口」确认后写入；「初始化插件」与「重建本源镜像」都会二次确认。

## 数据与存储

| 数据 | 位置 | 说明 |
|---|---|---|
| 共享 meta | 服务端 `plugin-data/stashDiscover/meta-{follow,ignore,gender,read,prefs}.json` | 权威副本，增量合并；单文件上限 8 MB |
| 源站镜像 | 服务端 `plugin-data/stashDiscover/sync/<host>/{catalog.json,chunk-*.json,studios/}` | 服务端写、前端按指纹读 |
| 浏览器镜像 | IndexedDB `ssdDiscoverSync`（`chunks` / `meta`） | 服务端不可达时先出这份 |
| 设备偏好 | `localStorage` `SSD:dp:prefs` | 排序、每页、视图、源、窗口、上限等 |
| 已读 | `SSD:dp:read.v1` + 服务端 `meta-read.json` | 键 `<endpoint>:<sceneId>` |
| 忽略 | `SSD:dp:ignore.v3`（id 集）+ 服务端 `meta-ignore.json`（快照） | 本地只存判断键，管理页显示走服务端 |
| 轮询 | `SSD:dp:poll.v1` | `lastAt / genAt / host` |
| 角标缓存 | `SSD:dp:unread.v1` | 含口径版本，换装后自动重算 |

换装 / 升级不需要迁移：插件 id、路由、目录名、库名、键名全部沿用。页面源站数据集缓存复用原版库
`ssdDiscoverCache`（读 TTL 7 天；过期与坏记录读时删除，启动和写入路径按小时节流扫除）；「初始化插件」会整库清空。

## 架构与目录

前端 TypeScript 打成单文件，Python 后端处理所有外部请求；分层规则是硬约束：

```text
ui → domain → store / api → core
```

- `domain/` 是纯逻辑，不碰 DOM / 存储 / 网络；任何「算」的东西先在这里落地并配单测。
- `store/` 与 `api/` 互不 import；每个能力只有一个出口（读镜像只在 `store/mirror.ts`）。
- 模块不导出单例；单例在 `entry/` 装配一次后按参数传。
- i18n 只走 `tc(中文, English)`；颜色只用主题令牌（角标底色是历史例外）。

| 路径 | 说明 |
|---|---|
| `src/plugin/stashDiscover.yml` | 插件清单，版本唯一来源；CSP 与资产映射也在这里 |
| `src/entry/index.ts` | 清单声明的唯一脚本：路由、导航项、两个面板注入点 |
| `src/core/` | 超时分档、限流退避、i18n、日志、错误分类、主题令牌、URL |
| `src/api/` | stash GraphQL、stash-box、TPDB、Jackett、下载器、Whisparr、`runPluginOperation` |
| `src/store/` | 镜像（IndexedDB）、设备偏好、关注 / 忽略 / 已读 / 轮询 |
| `src/domain/` | 窗口、未读、排序分页、去重、入库计划、搜索词、标签规则 |
| `src/ui/` | 发现页壳、六视图、卡片、弹窗、工具栏、设置页、详情页 tab |
| `src/css/` | 样式源，构建按固定顺序拼接 |
| `backend/stashDiscover.py` | raw 插件后端：镜像落盘、meta、Jackett、推送、维护 |
| `build.mjs` | 五步构建 + 产物自检（四件套、版本一致、bundle 不含源码路径） |
| `tools/` | `dev-install.mjs`、`diff-parity.mjs`、`parity-probe.js`、`zip.mjs`、`verify/`（V3 可复用无头 / 真机验证脚本，见 `tools/verify/README.md`） |
| `tests/` | `unit/`（vitest）、`python/`（unittest） |
| `docs/` | 交接、口径、更改记录、经验；`docs/dev/` 为本地开发笔记（gitignore，只留 `architecture.md` 与当前施工清单） |

## 命令

| 命令 | 作用 |
|---|---|
| `pnpm build` | `src/` + `backend/` → `dist/stashDiscover.{yml,js,css,py}` |
| `pnpm build:release` | 同上，压缩（release 用） |
| `pnpm test` | biome lint + format → `tsc --noEmit` → build → vitest → ruff + unittest |
| `pnpm test:unit` / `pnpm test:py` | 只跑单侧测试 |
| `pnpm dev:install` | 构建 → 覆盖本地插件目录 → `reloadPlugins` → 轮询版本 |
| `pnpm zip` | 打扁平结构的 `stashDiscover-vX.Y.Z.zip` |
| `node tools/diff-parity.mjs` | 新旧实现差分对拍（支持复用人工快照） |
| `node tools/verify/verify-backfill-ui.mjs` | 补档 UI 页面层 mock 无头回归（需先部署当前构建到 9999；脚本索引见 `tools/verify/README.md`） |
| `node tools/verify/shot-backfill-ui.mjs` | 补档 UI 截图（订阅 / 下载 / 记录，默认写系统 temp） |

`pnpm dev:install` 读 `STASH_URL` / `STASH_API_KEY` / `STASH_PLUGIN_DIR`，或读被 git 忽略的
`tools/local.json`（`{"url": ..., "apiKey": ..., "pluginDir": ...}`）。

## 开发与测试

```bash
pnpm install
pnpm test          # 全闸门：lint / format / typecheck / build / vitest / ruff + unittest
pnpm dev:install   # 装进本地实例并校验版本
```

- 单测覆盖 `domain/` 全量、`store/` 的分块与裁剪、`core/` 的格式化与超时判定；
  后端测试覆盖各 op 的输入输出、镜像落盘、忽略淘汰、推送参数拼装（假 HTTP）。
- 改取数 / 缓存逻辑必须补单测；改 UI 至少截默认主题、Sticky、390 窄屏三张。
- 对拍用两个实例：新版在 9999，原版 v2.10.1 在 9998；同数据同视口逐页比文案、计数、顺序。
- 视口用 DevTools 的 `emulate`（`resize_page` 在部分环境不生效），设完先读一次 `innerWidth` 确认。

## 兼容性与升级

- **数据兼容**：路径、库名、键名与原版逐字一致；升级 / 回退都不需要迁移脚本。
- **路由兼容**：`/plugins/stashDiscover`；导航项 id 与菜单项开关不变。
- **设置兼容**：yml 键名不变；旧 `capPerActor` / `capPerStudio` 只作读取兜底。
- **CSP**：新增源站域名必须同时改 `src/plugin/stashDiscover.yml` 的 `csp.connect-src`，否则浏览器会拦。
- **反代**：Jackett 聚合搜索在慢索引器上常超过 60 秒，请把反向代理读超时放宽到 **180 秒以上**。
- **Docker**：Jackett / 下载器地址不要写 `localhost`，用宿主 IP 或 `host.docker.internal`。

## 常见问题

**装完没有「发现」入口？**
先看插件设置里 `Discover page` 是否打开，再看 设置 → 界面 → 菜单项 是否勾了「发现」，
最后确认 `reloadPlugins` 后 `plugins { id version }` 的版本是新的。

**发现页有壳但没卡片？**
至少要有已配置的 stash-box，并且库内演员 / 工作室已关联到源站记录；否则镜像里没有可展示的场景。
设置 tab 的「本地镜像」会显示块数，可以据此判断是否取到过数据。

**改了代码页面没变？**
检查是否存在同 id 的第二份 yml（Stash 可能加载了另一份），以及版本是否真的变了。
`pnpm dev:install` 会对这两件事告警 / 校验。

**角标数字不更新？**
角标最多每 6 小时真拉一次；刚导入关注或缓存口径变化时会自动绕过节流。也可以手动刷新发现页。

**中文 / 日文标题乱码？**
后端已强制三流 UTF-8；若仍乱码，先确认 Stash 进程使用的是 Python 3 而不是别的解释器。

**限流后一直很慢？**
被 429 打过的源会进入 5 分钟惩罚期，请求间隔拉到 1 秒；等惩罚结束或换源。

**找资源很慢 / 被切断？**
先看 Jackett 超时设置（默认 120 秒），再确认反代读超时 ≥ 180 秒。

## 已知限制

1. TPDB 截断保护按条数比例（`SYNC_TRUNC_RATIO = 0.5`）判断，阈值是保守值；若截断幅度未触发阈值，跑 `full` 取数时仍可能把截断窗口外的旧块当成「已消失」删掉。该问题已搁置，等真实截断样本再校准。
2. 排序 / 每页 / 网格列表 / 卡片大小 / 角标位置 / 总览布局 / 各项上限等设备级显示偏好只存本机，不跨设备（有意设计）；跨设备只共享 `meta-prefs` 白名单、性别 / 关注 / 忽略 / 已读数据与服务端镜像。
3. 已读标记本机 `localStorage` 立即落盘，服务端合并写按 1.5 秒一批（`pagehide` / 页面隐藏时 flush）；若浏览器在这段时间内崩溃，最近一批（≤1.5 秒）的已读可能未合并到服务器，刷新后按服务器镜像覆盖，表现为回退为未读。
4. 仅支持 Chrome/Chromium 系浏览器（Safari 未验证；无测试条件，已搁置）。

## 文档

| 文档 | 内容 |
|---|---|
| [详细口径](docs/BEHAVIOR.md) | 窗口、未读、排序、缓存、超时、推送等全部判定规则 |
| [更改记录](docs/CHANGELOG.md) | 版本线、阶段总表与近期轮次摘要 |

架构与交接文档、经验沉淀仅本地保留（`docs/dev/architecture.md`、`docs/LESSONS.md`），不入仓库。

开发笔记（`AGENTS.md`、`docs/dev/`）只在本地保留，不提交到本仓库。

V3 自己的沉淀规范见 `AGENTS.md`「经验与脚本沉淀」：经验进 `docs/LESSONS.md`（机制坑）/ `docs/BEHAVIOR.md`（行为口径）/ `docs/CHANGELOG.md`（轮次改动），可复用脚本进 `tools/verify/`（索引 `tools/verify/README.md`）；旧仓库 `stash-jav-tools/stash-testkit` 是 v2 的测试工具集，不混用。

## 许可

AGPL-3.0-only。见 [LICENSE](LICENSE)；原插件来源与归属见 [NOTICE](NOTICE)。

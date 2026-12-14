# 项目交接文档

> 适用对象：第一次接手 `stashDiscover 3.0` 的同学。
> 读完这份应该能做到：把仓库跑起来、装进实例、知道每个目录管什么、出问题时先查哪里。
> 行为细节不在这里，见 [BEHAVIOR.md](BEHAVIOR.md)；改动过程见 [CHANGELOG.md](CHANGELOG.md)；踩坑结论见 [LESSONS.md](LESSONS.md)。

## 1. 一句话现状

对已发布插件 `stashDiscover` v2.10.1 的从零重写：功能与视觉对齐原版，架构换成
`core / domain / api / store / ui` 分层 + esbuild 单 bundle + Python 后端，配单测与后端测试。

| 项 | 值 |
|---|---|
| 插件 id | `stashDiscover`（与原版一致，设置键、路由、数据目录都不变） |
| 对外版本 | **3.0**（对已发布 v2.10.1 的重写实现） |
| 清单版本 | `src/plugin/stashDiscover.yml` 里 `version: 0.1.0`（**唯一版本来源**；发布 3.0 时统一提升） |
| 分支状态 | `main` 与 `origin/main` 同步，工作树干净 |
| 当前产物 | `stashDiscover.js` 约 583 KB、`stashDiscover.css` 约 119 KB、`stashDiscover.py` 约 92 KB |
| 测试基线 | `pnpm test` 全绿：vitest 317 项 + python 62 项 + biome/tsc |
| 最后一个提交 | `3157f54 fix(ui): 轮询未读过滤已入库与已忽略` |
| 许可证 | AGPL-3.0-only（见 `LICENSE` / `NOTICE`） |

## 2. 十分钟跑起来

环境：Node.js ≥ 20、pnpm、Python 3（跑后端测试与 Stash 运行插件都要）、一个可用的 Stash 实例。

```bash
pnpm install
pnpm build          # 产出 dist/ 四件套
pnpm test           # lint + format + typecheck + build + vitest + ruff/unittest
```

安装到实例（推荐，自动校验版本）：

```bash
# 三种配置来源任选：命令行 > 环境变量 > tools/local.json（该文件被 gitignore）
pnpm dev:install --url http://localhost:9999/graphql --api-key <你的 ApiKey> \
                --plugin-dir E:/stashAPP/plugins/k6cc
```

`tools/local.json` 形状：

```json
{ "url": "http://localhost:9999/graphql", "apiKey": "...", "pluginDir": "E:/stashAPP/plugins/k6cc" }
```

不想用脚本就手动做等价三步：

1. 把 `dist/` 四个文件覆盖到 `<插件目录>/stashDiscover/`（**只覆盖、不删目录**，删目录会被 Stash 当成卸载）。
2. GraphQL 发 `mutation { reloadPlugins }`，请求头带 `ApiKey: <key>`。
3. `query { plugins { id version } }` 确认版本与 yml 一致，否则就是没生效（见 §10）。

> 本机长期保留两个实例：**9999 = 新实现**（`E:\stashAPP`），**9998 = 原版 v2.10.1**
> （`E:\Temp\stashAPP-old`，插件与数据都在那边）。对拍、回归都靠这一对。

## 3. 代码地图

```
src/
  entry/      插件入口，唯一被打包进 bundle 的脚本：装配路由、导航项、两个面板注入点
  core/       地基：超时分档、限流退避、i18n(tc)、日志、错误分类、主题令牌、URL 拼接
  api/        对外调用：stash GraphQL、stash-box GraphQL、TPDB REST、Jackett、
              下载器、Whisparr、以及本插件自己的 runPluginOperation
  store/      持久化：镜像(IDB)、设备偏好(localStorage)、关注/忽略/已读/轮询(服务端 meta)
  domain/     纯逻辑：窗口、未读、排序分页、去重、入库计划、搜索词、标签规则
  ui/         页面与控件：page/ 发现页壳、views/ 六视图、cards/、dialogs/、toolbar/、
              settings/、panel/ 演员页与工作室页的「发现」tab
  css/        样式源，build.mjs 按固定顺序拼成一个 css
backend/      stashDiscover.py：raw 插件后端，所有源站/下载器请求都从这里出
tests/        unit（vitest）、python（unittest）
tools/        dev-install.mjs（构建+安装+重载）、diff-parity.mjs（新旧对拍）、zip.mjs
docs/         交接 / 口径 / 更改记录 / 经验；docs/dev/ 是开发期分期笔记（gitignore）
```

硬性分层规则（改代码前先看这条）：

- 依赖只能向下：`ui → domain → store/api → core`。
- `domain/` 不碰 `document`、`localStorage`、`fetch`；`store/` 与 `api/` 互不 import。
- UI 不许直接 `fetch` / `indexedDB`；每个能力只有一个出口（读镜像只在 `store/mirror.ts`）。
- 模块只导出函数/类，不导出单例；单例在 `entry/` 装配一次后按参数传。
- i18n 只走 `tc(中文, English)`；颜色只用主题令牌，不写死 hex（角标底色是历史例外）。

## 4. 运行形态

| 项 | 约定 |
|---|---|
| 前端入口 | `dist/stashDiscover.js`，manifest 的 `ui.javascript` 只声明它 |
| 样式 | `dist/stashDiscover.css`，源在 `src/css/`，构建按固定顺序拼 |
| 后端 | `dist/stashDiscover.py`，源在 `backend/`，构建只做拷贝 + 版本注入 |
| 发现页路由 | `/plugins/stashDiscover`（`src/entry/index.ts` 的 `NAV_PATH`），可带 `?view=` |
| 总闸 | 插件设置 `enableDiscoverPage`；关掉后无导航项、无页面、不轮询，演员/工作室 tab 不受影响 |
| 资产映射 | manifest 的 `assets` **只映射 `/assets/`**，不映射整个插件目录 |
| 动态注入 | **禁止**。旧实现运行期注入脚本 + `?v=` 绕缓存，重写后整条链已移除 |
| CSP | 只列真实源站；新增域名必须同时改 yml 与本文件 |

## 5. 数据放在哪

| 数据 | 位置 | 说明 |
|---|---|---|
| 共享 meta | 服务端 `plugin-data/stashDiscover/meta-{follow,ignore,gender,read,prefs}.json` | 权威副本，增量合并，单文件上限 8 MB |
| 源站镜像 | 服务端 `plugin-data/stashDiscover/sync/<host>/{catalog.json,chunk-*.json,studios/}` | 服务端写、前端按指纹读 |
| 浏览器镜像 | IndexedDB `ssdDiscoverSync`（store `chunks` / `meta`） | 服务端不可达时先出这份 |
| 设备偏好 | `localStorage` `SSD:dp:prefs` | 排序、每页、视图、源、回看窗口、五项上限等 |
| 已读 | `localStorage` `SSD:dp:read.v1` + 服务端 `meta-read.json` | 键 `<endpoint>:<sceneId>`，两边同构 |
| 忽略 | `localStorage` `SSD:dp:ignore.v3`（只存 id 集）+ 服务端 `meta-ignore.json`（带标题/封面快照） | 本地只存判断用 id，管理页显示走服务端 |
| 轮询 | `localStorage` `SSD:dp:poll.v1` | `lastAt` / `genAt` / `host` |
| 页面偏好同步（未接） | 服务端 `meta-prefs.json` | 目前跨设备偏好没同步，见 §9 |

换装不需要迁移：路径、库名、键名全部沿用原版。唯一的例外是旧的页面缓存库
`ssdDiscoverCache` 已废弃，初始化插件时会连同清掉。

## 6. 后端接口

Stash raw 插件协议：stdin 收 `{"server_connection": {...}, "args": {...}}`，stdout 只认
`{"output": ...}` 或 `{"error": "..."}` 两层包装（裸对象会被当字符串）。日志走 stderr，
前缀 `\x01i\x02` / `\x01w\x02` / `\x01e\x02`。

`runPluginOperation(args)` 按 `args.mode` 分发：

| mode | 作用 |
|---|---|
| `ping` | 健康检查 + 版本 |
| `sync_fetch` | 服务端回源站取数并落镜像（`syncMode: incr / full`） |
| `sync_put` | 直接写入镜像（增量） |
| `chunk_get` | 取 catalog / 指定块 |
| `meta_get` / `meta_put` / `meta_patch` / `meta_merge` / `meta_query` / `meta_reset` | 五类共享元数据的读写 |
| `search` | Jackett/Torznab 聚合搜索 |
| `push_download` / `push_test` | 推送 qB / Motrix、连接测试 |
| `whisparr_profiles` / `whisparr_status` / `whisparr_push` | Whisparr v3 |
| `maintenance_reset` / `maintenance_init` | 重建本源镜像 / 初始化插件 |

注意点：

- `server_connection` 的键首字母大写（Go 结构体无 json tag）：`Scheme / Host / Port / SessionCookie / Dir / PluginDir`；
  **没有 `Endpoint`、没有 `ApiKey`**，认证靠 `SessionCookie`。本地调试才允许传 `Endpoint`。
- Windows 上 `sys.stdin/stdout/stderr` 必须显式 `reconfigure(encoding="utf-8")`，否则中文/日文标题会乱码或抛异常。
- `meta_put/patch/merge/reset` 与 `ingest` 各自有进程内 `RLock` 串行化；**没有跨进程锁**（见 §9）。
- `Dir` 是配置目录，`plugin-data` 挂它下面，比从插件目录向上找 `config.yml` 可靠。

## 7. 构建与发布

`build.mjs` 五步：读 yml 版本 → esbuild 打包入口（iife / chrome120 / release 才 minify）→
按序拼 CSS → 拷贝 py（注入版本）与 yml → 自检（四件套齐全、版本一致、bundle 不含 `src/` 路径字面量）。

发版：

```bash
# 1) 只改 src/plugin/stashDiscover.yml 的 version
pnpm build:release
pnpm zip            # 生成 stashDiscover-vX.Y.Z.zip（扁平结构）
# 2) 装 zip 或覆盖文件 → reloadPlugins
```

回退：换回上一个 zip（或覆盖回上一版四个文件）再 `reloadPlugins`。数据不需要回滚，
因为存储形态与键名从原版沿用；唯一要注意的是**新版写过的 meta 字段旧版不认识时会被忽略**，
不会破坏旧版读取。

## 8. 常用排查路径

| 症状 | 先看哪 |
|---|---|
| 改了代码但页面没变 | 版本是否真的变了（`query { plugins { id version } }`）；是否存在同 id 的第二份 yml（`dev-install` 会告警） |
| 发现页整页不出现 | 插件设置 `enableDiscoverPage`；Stash 设置 → Interface → Menu Items 是否勾了「发现」 |
| 页头计数 0 / 卡片空 | 是否有已关联演员的源；`stats()` 里镜像块数；服务端 `sync/` 目录 |
| 角标数字不对 | 6 小时节流（`SSD:dp:poll.v1`）；`UNREAD_VERSION` 是否升过；当前选中的源与关注记录 endpoint 是否一致 |
| 导航项在 Sticky 主题下文字消失 | 主题用 `.btn > span ~ *` 抓角标；图标必须是 `<svg>` 本体，不能再套 `span`（见 LESSONS） |
| 首屏图标一直转圈 | `boot()` 结束是否 `render()`；看 `.spinning` 节点数量 |
| 429 后一直很慢 | `SourceGate` 对该源进入 5 分钟惩罚期，间隔拉到 1s；等惩罚结束或换源 |
| 中文标题乱码 / 后端抛 Unicode 错 | py 三流是否 `reconfigure(encoding="utf-8")` |
| 新增源站连不上 | yml 的 `csp.connect-src` 是否加了域名 |

## 9. 已知限制（交接时必须知道）

1. **跨进程 meta 锁缺失**：`do_meta_*` 与 `ingest` 只有进程内 `RLock`。两个 Stash 进程
   （或备份任务）同时写同一份 meta 时，仍可能后写覆盖先写；靠 rev/stale 重试兜住一部分。
2. **TPDB 截断 + full 的删除风险**：`ingest` 在 `full` 模式下按本轮结果重建 catalog，
   若 TPDB 返回被截断，截断窗口外的旧块可能被当成「已消失」删掉。这是继承行为，未修。
3. **页面偏好仅本机**：排序/每页/视图等只进 `localStorage`；原版在轮询前会同步 shared prefs，
   3.0 没有做跨设备同步，换设备要重新调。
4. **`markRead` 有 300 ms 崩溃窗口**：内存即时生效、磁盘 300 ms 合并写、服务端 1.5 s 合并提交；
   浏览器在这 300 ms 内崩溃会丢这一小批已读。
5. **页面缓存层已删除**：`src/store/cache.ts` 不再存在（旧实现有 12h/7d 的页面缓存）。
   现在只有镜像 + 服务端 meta 两层；`ssdDiscoverCache` 只在初始化时清理。
6. **`docs/dev/architecture.md` 有陈旧段落**：仍提到页面缓存与 `store/cache`，
   以 [BEHAVIOR.md](BEHAVIOR.md) 与代码为准。

## 10. 交接检查清单

- [ ] `pnpm install && pnpm test` 全绿（不要跳过 python 那半）。
- [ ] `pnpm dev:install` 能装进 9999 并报版本一致。
- [ ] 打开发现页，六个视图 + 设置页都能出内容；导航角标数字与关注页未读一致。
- [ ] 9998 原版还能开，用于对拍（插件开关别动它的数据）。
- [ ] 知道三个入口：发现页 `/plugins/stashDiscover`、演员页「发现」tab、工作室页「发现」tab。
- [ ] 读一遍 [BEHAVIOR.md](BEHAVIOR.md) 的「窗口」「未读」「网络」三节再改取数逻辑。
- [ ] 改完任何取数/缓存逻辑，补一条单测；改 UI 至少截一次 1440×900 与 390 宽。

## 11. 文档索引

| 文档 | 内容 |
|---|---|
| [HANDOVER.md](HANDOVER.md) | 本文：上手、地图、数据位置、排查、限制 |
| [BEHAVIOR.md](BEHAVIOR.md) | 详细口径：窗口、未读、排序、缓存、超时、推送、设置等全部判定规则 |
| [CHANGELOG.md](CHANGELOG.md) | 更改记录：按阶段与收口轮次列出改了什么 |
| [LESSONS.md](LESSONS.md) | 经验沉淀：平台坑、前端坑、数据坑、验证方法 |
| `docs/dev/architecture.md` | 架构说明（部分陈旧，见 §9.6） |
| `docs/dev/plan/*.md` | P0–P13 分期清单与每期遗留（gitignore，仅本地） |
| `README.md` / `README.en.md` | 对外说明与命令 |

# stashDiscover（重写版）

[English](README.en.md) | **简体中文**

一个 Stash 插件：把 stash-box 源站上你库里还没有的场景找出来，让它们触手可及。

本仓库是对已发布插件 `stashDiscover` 的**从零重写**（原实现从 `stash-jav-tools`
单仓发布）。目标是与原插件功能对齐，同时换一套能继续生长的架构：TypeScript 模块打成单文件、
core/domain/api/store/ui 分层，并配一套测试兜底。

- 插件 id 仍是 **`stashDiscover`** —— 设置项、路由、`plugin-data/stashDiscover/` 目录与原插件一致。
- 暂不发布到任何插件源：从源码构建后装 zip，或本地起索引。
- 许可证 **AGPL-3.0-only**（见 `LICENSE`，来源说明见 `NOTICE`）。

## 状态

**P0（工程基座）到 P12（收口与差分验收）已完成**：
`pnpm build` 产出可安装的四件套，`pnpm test` 卡住 lint/format/typecheck/build/单测/python，
`pnpm dev:install` 能装进本地 Stash 并校验版本。
界面上导航入口、发现页外壳、演员页 / 工作室页的「发现」tab、中英双语都已就位；
页头有计数与三态状态文案，筛选行（搜索 / 标签 / 排序 / 每页 / 视图 / 卡片大小 / 源）全部生效并记设备偏好；
六个内容视图全部接真实数据：总览（模块开关与顺序 / 上限）、最新（含预告）、热门（名次角标 / 累计热度 + 时间范围）、
发现演员（演员卡 → 场景钻取）、工作室（按厂牌分组 → 钻取）、关注（按演员分组 / 未读置顶 / 全部已读）。
详情页 tab 会按演员 / 工作室在全部已配 box 上扫未拥有场景，多源按番号合并并可按单源过滤；
工作室含子厂牌与 box 母厂牌层级，预告单独成块；未关联编号的演员可在源站按名字查找，
二次确认后把 `stash_id` 写回库；tab 内容懒加载，状态行显示扫描进度、45 秒预算与源站错误。
发现页第 7 个「设置」tab 收拢了总览模块、提醒与预告口径、查询源、回看窗口（确认后写入）、
五项上限、场景卡角标位置、入库默认字段（场景 / 演员分开保存）和已忽略管理；
「本地镜像」显示块数并可二次确认重建本源镜像，「初始化插件」会清空本机 `SSD:*`、两个浏览器库
以及服务端的五份 meta 与镜像目录，完成后停设置页且不发起源站查询。
关注名单与已读记录走服务端共享元数据（换浏览器可按服务端那份重建），导航角标每 6 小时至多检查一次，
关注演员的未读场景在卡片上描红框；场景可一键入库（字段预览、演员/标签/工作室三态、按番号或
stash-box id 判重）或忽略（即时生效、可撤销，已忽略管理页支持搜索 / 恢复 / 导出导入 JSON），
已拥有与已忽略的条目会从发现列表里自动摘掉；「找资源」弹窗按番号 / 片商+演员 / 日期+演员 / 标题
自动推断搜索词，结果按匹配度重排并折叠低匹配，可复制磁力、推送 qBittorrent / Motrix 或
（仅 stashdb 源）Whisparr，所有源站与下载器请求都走后端。
P12 收口：TPDB 的「热门」兜底改为全站最新并保留源站位次，工作室按 `studio id` 分组；
弱网首屏（Fast 3G）8.9s 出首卡、插件只发 1 个 js + 1 个 css；离线刷新给 toast 且不动画面，
手动刷新失败保留卡片 + 降暗 + 页头红字；限流文案带 `Retry-After` 秒数；
`tools/diff-parity.mjs` 可自动换装对拍，也能用 `--new-snap/--old-snap` 复用人工快照（见 `docs/dev/p12-diff.json`）。

## 命令

| 命令 | 作用 |
|---|---|
| `pnpm build` | `src/` + `backend/` → `dist/stashDiscover.{yml,js,css,py}` |
| `pnpm build:release` | 同上，压缩（release 用） |
| `pnpm test` | biome lint + format → `tsc --noEmit` → build → vitest → ruff + unittest |
| `pnpm test:unit` / `pnpm test:py` | 只跑单侧测试 |
| `pnpm dev:install` | 构建 → 覆盖本地 Stash 插件目录 → `reloadPlugins` → 轮询版本 |
| `pnpm zip` | 打扁平结构的 `stashDiscover-vX.Y.Z.zip` |

`pnpm dev:install` 读 `STASH_URL` / `STASH_API_KEY` / `STASH_PLUGIN_DIR`，或读被 git 忽略的
`tools/local.json`（`{"url": ..., "apiKey": ..., "pluginDir": ...}`）。

> 反代超时：Jackett 聚合搜索在慢索引器上常超过 60 秒，请把反向代理的读超时放宽到
> **180 秒以上**，否则长搜索会被代理先切断。

## 目录

| 路径 | 说明 |
|---|---|
| `src/plugin/stashDiscover.yml` | 插件清单——版本号的唯一来源 |
| `src/entry/index.ts` | 清单声明的唯一脚本，打成 `dist/stashDiscover.js` |
| `src/css/*.css` | 样式源，由 `build.mjs` 按固定顺序拼接 |
| `backend/stashDiscover.py` | Python 后端；版本在构建时注入 |
| `build.mjs` | 五步构建管线 + 产物自检 |
| `tools/` | `dev-install.mjs`、`zip.mjs` |
| `tests/` | `unit/`（vitest）、`python/`（unittest） |

## 环境要求

- 较新的 Stash 版本。
- Stash 进程可用的 Python 3（后端是 Python，与原插件一致）。
- 至少配置一个 stash-box 源。
- 开发需要 Node.js ≥ 20 与 pnpm。

开发笔记（`AGENTS.md`、`docs/dev/`）只在本地保留，不提交到本仓库。


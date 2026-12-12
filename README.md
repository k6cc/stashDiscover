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

**P0（工程基座）到 P5（场景卡与详情弹窗）已完成**：
`pnpm build` 产出可安装的四件套，`pnpm test` 卡住 lint/format/typecheck/build/单测/python，
`pnpm dev:install` 能装进本地 Stash 并校验版本。
界面上导航入口、发现页外壳、演员页 / 工作室页的「发现」tab、中英双语都已就位；
页头有计数与三态状态文案，筛选行（搜索 / 标签 / 排序 / 每页 / 视图 / 卡片大小 / 源）全部生效并记设备偏好，
「最新」视图能显示镜像里的真实场景：网格是场景卡（封面 / 角标 / 标签与演员计数），
点开是详情弹窗（元信息 / 演员 / 标签 / 简介 / 链接 / 动作位），并支持多选。
其余视图与排名角标从 P6 起，入库 / 忽略 / 找资源等动作从 P8/P9 起。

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


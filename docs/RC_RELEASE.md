# RC / 测试版发布规范（stashDiscover）

> **读这文件的时机**：要把还没定型的改动先给部分用户试装、或需要真实大库 / 真实源站验证时。日常正式发版见根 `AGENTS.md` 发版节。
> 本规范按 `k6cc/stashDiscover` 单插件独立仓库重写，沿用旧仓库已验证的平台口径（`stash-jav-tools/docs/reference/rc-release.md`）。
> 一句话口径：**RC 进主安装索引、另起 `stashDiscover-RC` 条目，包内身份一个字不改**；装 RC 前先卸载正式版；正式版收敛只升正式版条目，`-RC` 条目长期保留。

## 0. 日常发版节奏

1. **改动先只存本地 / 提交进 `main`，默认不发版**：不改版本号、不推 tag、不建 release。只有用户明确同意发版才进入流程。
2. **需要线上验证才发 RC**：3.0 版本线从 `3.0.0-rc1` 起步，同一轮里 RC 号递增（`3.0.0-rc2` → `3.0.0-rc3` → `3.0.0-rc4` → `3.0.0-rc5` → `3.0.0-rc6` → `3.0.0-rc7` → `3.0.0-rc8` → `3.0.0-rc9` → `3.0.0-rc10` → `3.0.0-rc11` → …），每次都是 Pre-release，正文首行「安装前请先卸载正式版」。
3. **RC 通过后再发正式版**：版本号去掉 `-rcN` 变成 `3.0.0`；正式版 release 只升正式版条目，`stashDiscover-RC` 条目保留不动，后续 RC 继续覆盖它。
4. **安装索引长期保留 `-RC` 条目**：后续多轮线上测试只发新 RC 覆盖这一条，不占正式版条目、不改正式版版本号。
5. 没有用户明确指令就不发版。

## 1. 版本号、tag 与包身份

| 项 | 值 | 说明 |
|---|---|---|
| 插件 yml `version:` | `3.0.0-rc11` | 带 `-rcN`；Stash 插件列表显示 `stashDiscover (3.0.0-rc11)` |
| tag | `stashDiscover-v3.0.0-rc11` | `.github/workflows/release.yml` 监听 `stashDiscover-v*.*.*` |
| 索引条目 id / name | `stashDiscover-RC` | 只存在于索引侧，与正式版 `stashDiscover` 条目并存 |
| 包内 yml 文件名 | `stashDiscover.yml` | **不改** |
| 包内 yml `name:` | `stashDiscover` | **不改** |
| 代码里的 `PLUGIN_ID` / 路由 `/plugins/stashDiscover` / `NAV_ID` | `stashDiscover` | **不改** |

版本号仍以 `src/plugin/stashDiscover.yml` 为唯一来源：`build.mjs` 构建时自动写入前端 banner 的 `PLUGIN_VERSION`、`dist/stashDiscover.yml` 与后端入口常量，不要手改别处。

**为什么索引条目叫 `stashDiscover-RC`、包内身份却不改**（Stash master `8777c0b` 实测口径）：

1. 插件 id 取 yml **文件名**去扩展名，不是 `name:` 字段；`name:` 只用于显示。
2. 设置、`plugin-data/<id>/`、hook、`runPluginOperation(pluginID)` 全按这个 id 记账。
3. 安装器不读 zip 内 yml，按索引条目 id 建目录 `plugins/<源>/stashDiscover-RC/`。

所以 RC 包安装后插件 id 仍是 `stashDiscover`：设置、`plugin-data/stashDiscover/`、关注名单、忽略记录、偏好、镜像、已读全部与正式版共用同一份，切换版本不需要迁移数据。

**代价是同一个 id 只能生效一个**：两目录并存时目录按字典序加载，`stashDiscover/` 排在 `stashDiscover-RC/` 前面，正式版永远胜出，RC 目录只会留一行 `plugin ID already exists` 日志。因此**必须先卸载正式版再装 RC**——这是功能前提，不是礼貌提示。

## 2. 安装索引与 README

安装索引为 `k6cc/stash-plugins` 的 `plugins/main/index.yml`。当前仓库已预置 `stashDiscover-RC` 占位条目（此前指向旧仓库的 `2.10.1-rc1`），发 3.0 RC 时由 release workflow 就地更新，不手工改写索引仓库。

```yaml
- id: stashDiscover
  name: stashDiscover
  metadata:
    description: "Finds unowned scenes on your stash-box instances through Discover tabs and a Discover page, with backfill and download-source search."
  version: 2.10.1
  ...
- id: stashDiscover-RC
  name: stashDiscover-RC
  metadata:
    # 固定一句英文：测试分支 + 先卸正式版 + 想回正式版就卸载重装。不复述正式版介绍，也不从插件 yml 同步。
    description: "Test build of stashDiscover; uninstall the stable stashDiscover before installing (same plugin id), and reinstall the stable release to go back."
  version: 3.0.0-rc11
  date: 2026-12-28 12:00:00
  path: https://github.com/k6cc/stashDiscover/releases/download/stashDiscover-v3.0.0-rc11/stashDiscover-v3.0.0-rc11.zip
  sha256: ...
```

- **RC**：只 upsert `- id: stashDiscover-RC` 条目（`version` / `date` / `path` / `sha256` / `description`）；正式版 `stashDiscover` 条目不动；`path` 指向本仓库 `k6cc/stashDiscover` 的 Release（替换旧仓库链接）。
- **正式版收敛**：只升 `stashDiscover` 条目（版本、时间、`path` 改指本仓库 Release、sha256、description 从本仓库 yml 同步），**不删** `stashDiscover-RC` 条目，它长期留在索引里给后续 RC 覆盖。
- **两处 README 都不动**：本仓库 `README.md` / `README.en.md` 是稳定功能文档，RC 阶段不改；索引仓库 `README.md` 只反映正式版，`sync_readme.py` 会跳过 `-RC` 条目和带 `-` 的预发布版本，`validate_index.py` 对 `-RC` 条目跳过 README 漂移检查（其余字段照常校验）。
- **正式版收敛前置**：索引仓库 README 的「相关仓库」目前只有 `stash-jav-tools`；收敛 `3.0.0` 正式版前，要先把 `k6cc/stashDiscover` 补进「相关仓库」（并把「包含的插件」表里 stashDiscover 的仓库链接改到本仓库），否则 `validate_index.py` 会以 release repo 不在相关仓库为由拒绝推送。

## 3. 发布工作流与密钥

- `.github/workflows/ci.yml`：`main` push / PR 跑 `pnpm test`。
- `.github/workflows/release.yml`：push tag `stashDiscover-v*.*.*` 触发，权限 `contents: write`，步骤：
  1. 从 tag 解析版本（`stashDiscover-v3.0.0-rc11` → `3.0.0-rc11`）；
  2. 安装 Node 20 / pnpm、Python 3.11 + ruff，跑完整门禁 `pnpm test`；
  3. `pnpm zip` 构建并生成 `stashDiscover-v<version>.zip`（扁平结构：根四件套 + `LICENSE` / `NOTICE` + 英文 `README.md` + `backend/` + `assets/`）；
  4. 计算 sha256、北京时间戳、Release 下载 URL；
  5. 创建 GitHub Release：tag 含 `-rc` 时 `prerelease: true`，正文固定包含「安装前请先卸载正式版 `stashDiscover`」及数据共用 / 回退说明；正式版 `prerelease: false`；
  6. 用仓库 secret **`STASH_PLUGINS_TOKEN`**（已在本仓库配置，repo scope）clone `k6cc/stash-plugins` 更新索引：RC 只 stage `plugins/main/index.yml`，正式版同时跑 `scripts/sync_readme.py` 并 stage 索引 + 索引 README；推送前过 `scripts/validate_index.py`；并发推送冲突按 `fetch + reset --hard origin/main` 重试最多 5 次。
- secret 缺失时 workflow 告警并跳过索引更新、仍创建 Release；此时需手动补索引（正常环境该 secret 已配置）。
- 不使用 `concurrency` 串行：索引更新步骤自带竞争安全重试，避免并发触发时中间 run 被取消。

## 4. 发 RC 前检查

- [ ] `src/plugin/stashDiscover.yml` 的 `version` 改为 `3.0.0-rcN`，tag 准备为 `stashDiscover-v3.0.0-rcN`（两者一致，都带 `-rcN`）
- [ ] **不要改包内身份**：yml 文件名、`name:`、`PLUGIN_ID`、路由、`NAV_ID` 全部保持正式版那套
- [ ] 提交改动并确认工作区干净（`git status`）；本轮改动涉及的旧注释与失效引用已清理；`pnpm test` 全绿（release workflow 会再跑一遍）
- [ ] 不改本仓库 `README.md` / `README.en.md`；不改索引仓库 README；不手工往索引 README 写 `-RC`
- [ ] 需要本地验证包管理器安装 RC 时：测试站的 `stashDiscover/` 若是 `dev-install` 直接放进 `plugins/k6cc/` 的（无 manifest），包管理器安装 `-RC` 会新建 `plugins/k6cc/stashDiscover-RC/`，两目录同 id → 正式版目录先加载；验证前先把脚本部署的目录挪走
- [ ] 推送 tag：`git tag stashDiscover-v3.0.0-rcN && git push origin stashDiscover-v3.0.0-rcN`；触发 release workflow

**发版检查口径**：RC 与日常正式版都走轻量发版检查（工作区干净、本轮改动注释与引用一致、`pnpm test` 与打包通过）。全仓临时文件 / 旧注释 / 死代码大扫除只在大版本前集中做一次（如 `3.0.0`），不作为每次发版硬门禁。发后逐项复核（Pages 状态、README 漂移等）只对正式版强制；RC 仍必须过 `pnpm test` 与发布后基础确认。

## 5. 发 RC 后验证

基础确认（每次 RC 必做）：

1. `gh run list -R k6cc/stashDiscover --limit 1` → `release` run 成功
2. `gh release view stashDiscover-v3.0.0-rcN -R k6cc/stashDiscover --json isPrerelease,body,assets` → `isPrerelease: true`，正文含「安装前请先卸载正式版」，zip 资产存在且大小正常
3. 安装索引 `-RC` 条目已指向新版本与本仓库 Release：

   ```bash
   curl -s "https://k6cc.github.io/stash-plugins/plugins/main/index.yml?cb=$(date +%s)" | grep -A6 "id: stashDiscover-RC"
   ```

   确认 `version` 为 `3.0.0-rcN`、`path` 为 `https://github.com/k6cc/stashDiscover/releases/download/stashDiscover-v3.0.0-rcN/...`，正式版 `stashDiscover` 条目未被动到

以下留给正式版或出问题时排查：

4. 索引仓库 README 仍是正式版内容，无 RC 行
5. 包内身份未改：`unzip -p stashDiscover-v3.0.0-rcN.zip stashDiscover.yml | grep -E '^(name|version):'` → `name: stashDiscover`、`version: 3.0.0-rcN`
6. Pages：`gh api repos/k6cc/stash-plugins/pages --jq .status` 应为 `built`

## 6. RC 期间的施工约束

- **RC 直接跑在正式数据上**：关注名单、忽略记录、偏好、镜像、已读、补档状态都是正式版那一份。所以「数据结构只加字段、不改语义」是硬约束——回退到 `2.10.1` 时必须仍能读懂 3.0 RC 写下的数据。
- 浏览器 `localStorage` / `IndexedDB` 同源共用（`SSD:*`、`ssdDiscoverSync`、`ssdDiscoverCache`），服务端也共用 `plugin-data/stashDiscover/`，两侧口径一致。
- 不会产生第二份 `plugin-data`；也**不能**靠它做「正式版 / RC 并行对比」；需要对比时用独立的测试实例（如 9999 / 9998）。
- 每次切换版本都要在包管理器层面卸载再安装（RC 与正式版是不同索引条目，包内是同一个插件 id）。

## 7. 安装 / 更新 / 回退 / 收敛

**安装**

1. 设置 → 插件 → 先卸载正式版 `stashDiscover`（不卸载的话装完不会生效，见 §1）
2. 在同一个源里找到 **stashDiscover - RC** 条目 → 安装
3. 插件列表显示 `stashDiscover (3.0.0-rcN)` 即为 RC 生效；若仍显示正式版版本号，说明正式版目录还占着这个 id

**更新**：rcN → rcN+1 在包管理器里点「检查更新」即可；manifest 键是 `(stashDiscover-RC, 源 URL)`，按 `date` 比较，不碰正式版条目。

**名字不一致是正常的**：包列表显示条目名 `stashDiscover - RC`，插件列表显示 yml 的 `name` + 版本 `stashDiscover (3.0.0-rcN)`。

**回退到正式版**

1. 包列表卸载 `stashDiscover - RC`（只删该目录与 manifest，不碰 `plugin-data` 与设置）
2. 再从同一个源安装正式版 `stashDiscover` 条目；关注 / 忽略 / 偏好 / 镜像 / 补档数据原样保留

**收敛到正式版 `3.0.0`**

- 正式版 release 只升 `stashDiscover` 条目（`path` 改指本仓库 Release）并同步索引 README，`stashDiscover-RC` 条目原样保留（后续 RC 继续覆盖它）。
- 因为数据本来就是同一份，用户侧只需要「卸载 RC 包 → 装正式版」，不需要迁移；不卸载直接装正式版不会被加载（同 id 正式版目录字典序在前）。

## 8. 已验证 / 边界

- 「同 id 两目录只加载一个、且正式版目录胜出」已在测试站真机验证（2026-12-12，旧仓库 `rc4`，Stash 2.9.x + 源码 master `8777c0b`）：正式版目录存在时 RC 目录被跳过；移走正式版目录后 RC 生效且插件 id 仍为 `stashDiscover`；全程 `plugin-data/` 只有 `stashDiscover` 一个目录。
- 同时验证：安装器按索引条目 id 建 `stashDiscover-RC/` 目录，安装后再加载才报 `plugin ID already exists`，不算安装失败；`uninstallPackages` 只删插件目录与 manifest，`plugin-data` 原样保留（卸载异步，约 3 秒目录才消失）。
- 边界：以上结论对应 Stash master `8777c0b`（2026-12-06）。插件 id 取法、包管理器 manifest 结构、`ReloadPlugins` 去重逻辑任一处变化，本规范都要重核。
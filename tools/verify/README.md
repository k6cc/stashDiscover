# tools/verify — V3 真机 / 无头验证脚本

> stashDiscover V3 的可复用验证脚本（不是单测；单测在 `tests/`）。
> 脚本只放本目录。

## 脚本索引

| 脚本 | 验什么 | 会写数据吗 | 跑法 |
|---|---|---|---|
| `verify-backfill-ui.mjs` | 补档 UI 全链路回归：订阅 / 下载 / 记录三类弹窗与卡片、多选与批量动作、工具栏响应式、胶囊与子 tab 计数、导入流程；发现页场景卡 / 演员卡 / 演员浮窗 / 详情弹窗、多选动作与复选框、演员列表与钻取、标签筛选、排序与分页、各视图三档布局 | 否（页面层 mock 全部 `backfill_*` op，含 `backfill_capsule` 的 `progress`） | `node tools/verify/verify-backfill-ui.mjs` |
| `verify-capsule-poll.mjs` | 胶囊轮询节流：发现页空闲 / 仅暂停时不周期轮询；有活跃下载时按 15s 轮询；补档视图自身轮询不产生重复请求；无运行时异常 | 否（页面层 mock `backfill_capsule` / 统计 `backfill_list`，其余请求透传） | `node tools/verify/verify-capsule-poll.mjs` |
| `shot-backfill-ui.mjs` | 同套 mock 的补档 UI 截图：订阅 / 下载 / 记录各一张 | 否 | `node tools/verify/shot-backfill-ui.mjs [输出目录]`（默认系统 temp 下 `ssd-backfill-shots`） |
| `verify-auto-daemon.mjs` | 自动化守护链路：设置页保存开启自动搜索后自动拉起守护、停守护模拟重启后开页自动续起、全关保存清掉 `daemon.want`、底部只有「保存」 | **会写真实服务端 control 并起停守护**；`finally` 还原原 control 并停掉测试拉起的守护 | `node tools/verify/verify-auto-daemon.mjs` |
| `verify-scene-viewer.mjs` | 场景详情图片查看器：点封面打开全屏查看器、层级高于场景弹窗、计数、左右箭头、鼠标拖动、触屏划动、键盘隔离、点图片不关 / 点空白关闭、右上角关闭、Esc 仅关查看器 | 否（页面层只读打开现有场景详情，mock 仅拦截 r18.dev 剧照接口） | `node tools/verify/verify-scene-viewer.mjs` |
| `verify-performer-avatar-viewer.mjs` | 外部演员弹窗头像查看器与入库预览头像序号：翻页 → 关闭同步弹窗计数 → 重开定位 → 入库预览字段 → `performerCreate` payload；遮罩 / 粗环占位 / 按需预取 | 否（mock stash-box `findPerformer`、`performerCreate`；本地全量演员查询 mock 只在点「加入库」前开启，避免总览加载时误触发关注列表清理） | `node tools/verify/verify-performer-avatar-viewer.mjs` |
| `verify-ignore-network.mjs` | 忽略图标与已忽略管理布局、网络状态失败率与轮次上限、刷新 / 切页不新增 `rounds` | 否（只点总览热门卡 `readable:false`） | `node tools/verify/verify-ignore-network.mjs` |
| `verify-link-media-e2e.py` | 补档关联后媒体任务拆分项（`linkCover/linkShots/linkGallery/linkGroup`）：A 型关联全链路（写 `ssd_link_media` / 记录 queued / 剧照+封面 / 图库 / 合集 / 记录 done）、B 型 `link_ready` + 12h 缓存复用（剧照 0 下载、复用已有 Group）、C 分项（仅剧照 + 自定义文件夹/上限，不碰封面/图库/合集）、JavShotsAuto 读到标记跳过；注意假 GraphQL 不校验 schema 字段 | 否（进程内假 GraphQL + 本地图片 HTTP 源 + 临时目录，不连真实 Stash、不写用户数据） | `python tools/verify/verify-link-media-e2e.py`（`JSA_DIR` 可指定 JavShotsAuto 目录，找不到会跳过避让项） |

## 前置与配置

- 本地 Stash `http://localhost:9999` 已装当前构建（`pnpm build` + `pnpm dev:install`）。
- Chrome 默认 `C:/Program Files/Google/Chrome/Application/chrome.exe`，可用环境变量 `CHROME` 覆盖。
- 端口可用 `SSD_CDP_PORT` 覆盖（默认：UI 回归 9406、截图 9407、胶囊轮询 9408；守护脚本默认自动选空闲端口，避免撞本机其他服务）。
- 无头 profile 建在系统 temp 目录并在 `finally` 清理；截图默认写系统 temp，不落在仓库或 `E:/Temp` 根目录。
- 关注轮询 / 共享角标：后端单测 `python -m unittest tests/python/test_follow_badge.py` 与镜像同步 `tests/python/test_mirror.py`（覆盖轻量关注查询、knownSet 早停、7 天全窗口对账、partial 回填）；真实链路可调 `runPluginOperation(plugin_id:"stashDiscover", args:{mode:"follow_badge_get"})` 并核对 `plugin-data/stashDiscover/follow-badge.json`、`follow-poll.json`、`follow-owned.json`、`follow-worker.log`，再开两个浏览器 profile 比较导航角标是否同值。
- 镜像新鲜期：`perf` / `studios` 统一 12 小时（`MIRROR_FRESH_MS`，`tests/unit/store/mirror.test.mjs` 断言）。

## 覆盖要点

- 补档：网格三档卡片与列表模式排版、封面徽章、动作按钮、多选避让与统一复选框、选中单层内描边；订阅 / 下载 / 记录弹窗与二次确认；工具栏宽屏与窄屏折叠；胶囊计数与告警；自动化守护。
- 发现页：总览 / 关注 / 最新 / 热门 / 演员 / 工作室各视图；场景卡与演员卡三档布局；演员浮窗、本地头像、共演与热门榜列；多选动作分工与复选框；场景详情弹窗、封面 / 剧照 / 预告片与图片查看器；标签筛选；排序与分页。
- 通用：主题类名复用（颜色跟随原生与主题）；移动端断点、底部导航与安全区；无运行时异常。

## 新增验证脚本时

1. 脚本放本目录，开头注释写清：验什么、跑法、环境变量、会不会写真实数据。
2. 能在页面层 mock `runPluginOperation` 的优先 mock（`window.fetch` 返回 `{data:{runPluginOperation:...}}`）；会写真实状态的必须 `finally` 还原并在上表标明。
3. 无头 Chrome profile 用 `path.join(os.tmpdir(), "ssd-chrome-<name>-<pid>")`，`finally` 中 `proc.kill()` 后等 ~300ms 再 `rmSync`。
4. 在本表登记；可复用的机制坑写进 `docs/LESSONS.md`。
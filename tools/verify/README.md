# tools/verify — V3 真机 / 无头验证脚本

> 这里是 stashDiscover V3 自己的可复用验证脚本（不是单测；单测在 `tests/`）。
> 旧仓库 `stash-jav-tools/stash-testkit` 是 v2 的工具集，V3 的脚本只放本目录。

## 脚本索引

| 脚本 | 验什么 | 会写数据吗 | 跑法 |
|---|---|---|---|
| `verify-backfill-ui.mjs` | 补档 UI 全链路回归：悬停卡片封面徽章淡出、≤640px 详情弹窗关闭钮贴弹窗右上角 6px 且头部 padding-top 40px 与封面矩形不相交、记录卡片 / 列表 / 弹窗「删除记录」（确认后 `backfill_history_delete` 只删一条）、待关联下载弹窗「删除」（确认后 `backfill_delete` 并关弹窗）、订阅页「索引器 / 分辨率」筛选（选项去重排序、只过滤待推送、组合过滤）、订阅多选无选中仍显示置灰「删除」、补档全选只选第一个未折叠非空组再次点击清空、iPad mini 768 宽多选工具栏保留视图切换且不重叠、左侧内容居中；关注页补档胶囊（三组动态图标与数字同色、待推送绿勾 / 待判断黄三角 / 待搜索中性放大镜、无绿点；第 2 组「下载中」只计实时 downloading + paused，有下载中任务图标+数字主题色 / 仅暂停图标+数字黄色且无黄点 / 无任务继承文字色、仅 `stalledDL` 显示无进度黄点、失败红点 + 胶囊红边框 / 黄点无告警且边框不变；第 3 组与记录子 tab 只计已关联增量、有值图标+数字确定绿、看记录后归零；无右侧旧圆点、窄屏隐藏）、子 tab 计数（订阅=该页全部结果、下载=排除待关联、失败用红色 alert 三角+感叹号图标覆盖数字、待关联蓝点）、补档 tab 与子 tab 数字紧凑、订阅页自动化状态药丸（圆点+图标 / 未开启中性灰 / 悬停文字不变色）、工具行宽屏与子 tab 同行（左贴 12px / 右贴齐 / 与内容 14px / 左右独立底框）、窄屏工具行另起一行单底框、补档网格三档卡片大小与排版（390 宽 3/2/1 列 + 1280 宽三档卡片宽度递增；标题 / 封面徽章 / 卡片徽章字号逐档递增、小档底部动作按钮 26×26 仅留图标且保留 title/aria；小档正文 / 底栏横向内边距 6px；长文本限行实测标题 2 行 / 演员 1 行 ellipsis / 卡片徽章两行裁切 / 最佳结果标题与徽章各 1 行裁切；390 宽封面 pill 2px 贴边、code/date left/right 2px bottom 1px）、导入弹窗（920px 宽 / 页头 ≤64px / 内容区 max-height 60vh / 无扫描条 / 数量状态在头部副标题位 / 底栏刷新紧跟全选且与导入选中同高对齐 / 已订阅沉底排序 / 番号封面小徽章贴边 3px / 无滚动条空槽 / 扫描缓存重开不重扫 / 刷新强扫 / 导入后置灰）与封面卡片、下载按钮「启动 / 暂停 / 移除」、订阅 / 下载多选简化、订阅 / 下载 / 记录三类 SB 弹窗（元数据 / 最佳选择 / 已淘汰折叠 / 推送最佳 / 下载进度与暂停 / 记录场景链接）、桌面端弹窗仅内容区 `.sb-modal-body` 滚动（外层 `overflow:hidden` 不滚、头部固定、细滚动条、无外层滚动条）、窄屏 375×667 详情弹窗（8px 上下左右满高、唯一外层滚动容器且原生滚动条隐藏、内层 `.sb-modal` `overflow:hidden`、关闭钮 26px 半透明深底 + 1px 细边贴窗口右上角 6px、头部 padding-top 40px 预留、与封面矩形不相交）；窄屏导入 / 下载 / 记录弹窗近边留白 + 自动高度居中 + 14px 圆角、补档图标统一 SF 16 网格 / 1.6 线宽及三组头勾 / 警示 / 放大镜语义、卡片 SF 带图标计数徽章、无免比率、封面左下角搜索词（番号 / 「标题」）且待搜索正文不重复、从未搜索卡显示「搜索」而非重试、确定色跟随 `--ssd-success` 主题成功绿、详情 / 下载 / 记录弹窗的 SF 排版与颜色令牌（内层 flex 列 12px、关闭钮 26px sink 半透明底 + 细边、pick 圆角 11、候选行式列表、封面 contain 完整显示且 ≤4:3、详情动作「删除」无「搁置」并改按钮二次确认态（首次 armed 不删 / 二次走 `backfill_delete`）、待推送/待判断卡无重试按钮、待判断弹窗无最佳选择、搜索错误与 qB 连接失败中文映射、待搜索与重新搜索进度条（搜索中不定进度 → 取清单 `done/total 份` 进度 → 完成后恢复最佳选择）、待判断卡无「确认」改「搜索」且首组留 12px 间距、待判断/待搜索徽章候选数在前且隐藏 0 通过筛选、captured 已搜过不重复挂待手动/自动徽章、tab 补档改为 FA6 solid 磁铁（448×512 fill，viewBox `64 32 512 608` 且字形包围盒双向居中）、组头/弹窗折叠箭头可见（14px）、待关联/自动入库 link 图标、关联失败为红色 link pill + 卡片重试关联、待关联卡片/弹窗「关联」按钮走 `backfill_import` + `sceneId`、待推送卡/弹窗推送按钮为 upload 图标、记录列表有/无动作行徽章与状态列左边界对齐、动作改纯图标且窄屏 27px 动作列占满内容、记录网格/列表绿色令牌一致、下载任务丢失两徽章同行等高对齐、主 tab 图标统一 16×16（磁铁/卫星光学留白）、齿轮与导入同高、仅封面/标题可开弹窗且标题悬停变色（网格/列表均验）、窄屏下载连接文案简化为「已连接」+ 状态点、标签筛选面板点击外部 pointerdown / Esc 关闭、切换主 tab 退出多选并清空、下载子 tab 各桶均可勾选且同组显示组动作（暂停 / 启动 / 关联 / 重试关联 / 重试）跨组仅删除、下载删除按桶确认（实时任务同时删文件 / 非实时不删文件）、记录子 tab 多选（全选本页全部结果 / 已关联仅删除 / 混合仅删除 / 已删除才出现重新订阅并验证 `backfill_resubscribe` 与 `backfill_history_delete` 入参）、订阅批量删除走 `backfill_delete`、多选态不弹窗、无运行时异常 | 否（页面层 mock 全部 `backfill_*` op，含 `backfill_capsule` 的 `progress`） | `node tools/verify/verify-backfill-ui.mjs` |
| `shot-backfill-ui.mjs` | 同套 mock 的补档 UI 截图：订阅 / 下载 / 记录各一张 | 否 | `node tools/verify/shot-backfill-ui.mjs [输出目录]`（默认系统 temp 下 `ssd-backfill-shots`） |
| `verify-auto-daemon.mjs` | 自动化守护真链路：设置页弹窗无「启动守护」按钮 → 保存开启自动搜索后自动拉起守护 → 停守护模拟重启后开页自动续起 → 全关保存清掉 `daemon.want` 且无启动意图 → 底部只有「保存」 | **会写真实服务端 control 并起停守护**；`finally` 还原原 control 并停掉测试拉起的守护（起跑时原自动开关若开着会先临时全关） | `node tools/verify/verify-auto-daemon.mjs` |
| `verify-ignore-network.mjs` | 忽略图标（场景弹窗 / 设置页「已忽略管理」实心禁止符 + 固定深红）、已忽略管理场景/演员与搜索/工具同行对齐（宽屏）/不拉满（390 窄屏）、已忽略卡片令牌 `--ssd-bg2` / `--ssd-ui2`、网络状态「失败率」替代「丢包」/近 7 轮上限/累计热门不入占比图例/占比徽章计数、刷新网页与切换页面不新增 `rounds` | 否（只点总览热门卡 `readable:false`；不写真实数据） | `node tools/verify/verify-ignore-network.mjs` |

## 前置与配置

- 本地 Stash `http://localhost:9999` 已装当前构建（`pnpm build` + `pnpm dev:install`）。
- Chrome 默认 `C:/Program Files/Google/Chrome/Application/chrome.exe`，可用环境变量 `CHROME` 覆盖。
- 端口可用 `SSD_CDP_PORT` 覆盖（默认：UI 回归 9406、截图 9407、守护 9397）。
- 无头 profile 建在系统 temp 目录并在 `finally` 清理；截图默认写系统 temp，不落在仓库或 `E:/Temp` 根目录。

## 新增验证脚本时

1. 脚本放本目录，开头注释写清：验什么、跑法、环境变量、会不会写真实数据。
2. 能在页面层 mock `runPluginOperation` 的优先 mock（`window.fetch` 返回 `{data:{runPluginOperation:...}}`）；会写真实状态的必须 `finally` 还原并在上表标明。
3. 无头 Chrome profile 用 `path.join(os.tmpdir(), "ssd-chrome-<name>-<pid>")`，`finally` 中 `proc.kill()` 后等 ~300ms 再 `rmSync`。
4. 在本表登记；可复用的机制坑写进 `docs/LESSONS.md`，一次性验证结果写进 `docs/CHANGELOG.md` 对应轮次。
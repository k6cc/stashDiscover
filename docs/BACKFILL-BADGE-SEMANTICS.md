# 补档数字角标语义表

> 适用范围：`stashDiscover` V3 补档（内嵌 SceneBackfill，数据读 `plugin-data/stashDiscover/backfill/`，不读原版 SceneBackfill）。
> 实现位置：`src/domain/backfill.ts`、`src/ui/page/shell.ts`、`src/ui/views/backfill.ts`、`backend/backfill/ops.py`。

## 1. 补档主 tab 数字角标

只显示一枚，按优先级从高到低命中即停；全部为 0 时隐藏。数据来自 `backfill_capsule`（一次返回 `status + history + progress`）。

| 顺序 | 含义 | 计数来源 | 颜色 / 样式 | 截断 |
|---|---|---|---|---|
| 1 | 待推送（已搜到结果） | `found = push`：场景 `status === "matched"`；Whisparr 模式恒 0 | 绿 `.is-gr`，底 `#1f9d63` | `>99` → `99+` |
| 2 | 待关联（已下载待入库） | `ready = awaitLink`：场景 `status === "downloaded"` | 蓝 `.is-bl`，底 `#3b82f6` | `>99` → `99+` |
| 3 | 下载中（实时任务） | `active = 实时 progress 中 downloading + paused`（与胶囊第 2 组同口径，不再取 `counts.downloading`） | 青 `.is-cy`，底 `#0ea5c6`，深字 `#06131a` | `>99` → `99+` |
| 4 | 新增已关联 | 记录 `history.items` 中 `kind === "linked"` 且 `at > SSD:backfillHistSeen` | 蓝 `.is-bl`，文字带 `+` | `>99` → `+99` |
| 5 | 待判断 + 待搜索 | `judge`：`low_confidence`；`seek`：`captured` / `no_result` | 黄 `.is-ye`，底 `#e0a516`，深字 `#1a1300` | `>99` → `99+` |

- 打开「记录」子 tab 会把 `SSD:backfillHistSeen` 推进到最新已关联 `at`，第 4 项随之清零。
- 主 tab 角标是「待推送有结果」最优先的提示位（绿色数字），不另加红点。

## 2. 补档胶囊（发现页 tab 栏右侧，宽屏显示）

固定三组，每组只显示语义图标 + 数量；零值也显示 `0`；悬停 tooltip 显示文字；点击分别进入「订阅 / 下载 / 记录」子 tab。协议 `backfill_capsule` 一次返回 `{ status, history, progress }`，三组角标全部由这一份数据派生。

| 位置 | 名称 | 计数来源 | 颜色 / 标记 |
|---|---|---|---|
| 第 1 组（动态图标） | 待推送 / 待判断 / 待搜索 | `pendingCapsule({ push, judge, seek })`：优先级 `push > judge > seek`，全 0 默认「待推送 0」 | 图标与数字同色：**待推送** = 绿色勾 `#1f9d63`（`.is-gr`，同时表示「有结果待推送」，不再加右上角绿点）；**待判断** = 黄色三角 `#e0a516`（`.is-ye`）；**待搜索** = 中性放大镜 `var(--ssd-tx2)`（`.is-mut`） |
| 第 2 组 | 下载中 | 实时 `progress.torrents` 按 `downloadBucketOf` 分桶，只统计 `downloading` + `paused`（不含待关联 `awaiting`、失败 `failed`/`missing`） | 图标与数字同色：存在下载中任务（`active > 0`）用主题色 `var(--ssd-acc)`（`.is-active`，当前主题为蓝色）；只有暂停任务（`active === 0 && paused > 0`）用黄色 `#e0a516`（`.is-pause`）；无任务时图标与数字均继承胶囊文字色。图标右上角：**失败/任务丢失**（failed/missing 或 `capsule.warn`）显示红点 `var(--ssd-danger)`（`.has-fail`），且胶囊边框同步变红（`.has-warn`）；否则存在**无进度任务**（qB `state === "stalledDL"`，对应原版 SB 统计栏心跳图标的「长时间没动静」语义；暂停任务与 0% 下载不算）显示黄点 `#e0a516`（`.has-noprogress`），边框不变；失败红点优先级更高 |
| 第 3 组 | 已关联 | 同主 tab 第 4 项：上次看过记录后新增的 linked 条数（`SSD:backfillHistSeen` 之后） | 有值（`> 0`，`.has-value`）时图标与数字同用确定色 `var(--ssd-success)`（跟随主题成功绿，回退 `#1f9d63`）；归零后恢复继承胶囊文字色；打开记录子 tab 后归零（胶囊与记录子 tab 同步） |

- 胶囊右侧旧 `cap-dot` 红点节点已删除：失败告警改由第 2 组图标红点 + 胶囊红边框表达，不再占右侧额外位置。
- 第 2 组为何只算 downloading + paused：假数据里 `START-608`、`OFJE-505` 状态为 `pushed`，但实时进度分别是 `missing` 与 `importError`，现在落在失败分支，不再被误算成「下载中 2」。

## 3. 补档子 tab 数字角标

非零才显示；统一使用 `.ssd-dp-subtab-n`（强调色 72% 半透明底 + 强调色文字，`margin-left:3px`、`min-width/height:15px`、`padding:0 4px`、`font-size:9.5px`），`>99` → `99+`。

| 子 tab | 计数来源 | 特殊标记 |
|---|---|---|
| 订阅 | 该页订阅三组全部结果数：`push + judge + seek` | 无 |
| 下载 | 该页 `progress` 中除「待关联」（`awaiting`）以外的全部结果数：`downloading + paused + failed/missing` | 存在失败/任务丢失（`failed`/`missing`）时数字徽章加 `.is-warn`：改用补档 `BF_ICONS.alert` 红色「三角形 + 感叹号」图标 `#e8705f` 覆盖（不再是纯色三角；原数字保留在 aria-label）；存在待关联（`awaiting`）时不影响数字，改为「下载」标签右上角蓝点 `#3b82f6`（`.ssd-dp-subtab-label.has-dot`） |
| 记录 | 仅统计已关联**增量**：`history.items` 中 `kind === "linked"` 且 `at > SSD:backfillHistSeen` | 打开记录子 tab 即把基线推进到最新已关联 `at` 并清零（胶囊第 3 组同步）；记录页内筛选按钮上的全部/已关联/已删除总数仍按全部历史计数，不受增量口径影响 |

> 「待关联」故意不计入下载数字，只以标签蓝点提示存在；避免把下载任务数和待处理入库混在一个数字里。

## 4. 待推送组统计落在哪

- **主 tab 角标**：有结果且优先于其他状态时显示绿色 `push` 数（Whisparr 模式不计）。
- **胶囊第 1 组**：优先级最高；显示「待推送 N」时图标与数字统一为绿色勾 + 绿色数字（不再另加绿点）。
- **订阅子 tab**：数字为三组总和（含待推送）；进页后「待推送」分组组头显示该组条数。
- **不额外加红点**：待推送结果用绿色；红色只保留给失败/任务丢失告警（下载子 tab 红色 alert 图标、胶囊第 2 组红点与红边框）。

## 5. 相关颜色与截断

- 主 tab 角标底：绿 `#1f9d63`、蓝 `#3b82f6`、青 `#0ea5c6`（字 `#06131a`）、黄 `#e0a516`（字 `#1a1300`）。
- 胶囊：待推送绿 `#1f9d63`、待判断/仅暂停/黄点 `#e0a516`、下载中活动图标与数字 `var(--ssd-acc)`、已关联有值图标与数字确定色 `var(--ssd-success)`、无下载任务继承胶囊文字色、失败红点与告警边 `var(--ssd-danger)`。
- 子 tab：计数强调色胶囊；失败覆盖红色 alert（三角 + 感叹号）图标 `#e8705f`；待关联蓝点 `#3b82f6`。
- 所有数字 `>99` 截断：普通 `99+`，带 `+` 增量显示 `+99`。
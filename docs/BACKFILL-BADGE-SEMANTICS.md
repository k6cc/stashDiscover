# 补档数字角标语义表

> 适用范围：`stashDiscover` V3 补档（内嵌 SceneBackfill，数据读 `plugin-data/stashDiscover/backfill/`）。
> 实现位置：`src/domain/backfill.ts`、`src/ui/page/shell.ts`、`src/ui/views/backfill.ts`、`backend/backfill/ops.py`。

## 1. 补档主 tab 数字角标

只显示一枚，按优先级从高到低命中即停；全部为 0 时隐藏。

| 顺序 | 含义 | 计数来源 | 颜色 / 样式 | 截断 |
|---|---|---|---|---|
| 1 | 待推送（已搜到结果） | `push`：场景 `status === "matched"`；Whisparr 模式不计（`found = 0`） | 绿 `.is-gr`，底 `#1f9d63` | `>99` → `99+` |
| 2 | 待关联（已下载待入库） | `awaitLink`：场景 `status === "downloaded"` | 蓝 `.is-bl`，底 `#3b82f6` | `>99` → `99+` |
| 3 | 已推送（在下载器/等待入库） | `downloading`：场景 `status === "pushed"` | 青 `.is-cy`，底 `#0ea5c6`，深字 `#06131a` | `>99` → `99+` |
| 4 | 新增已关联 | 记录 `history.items` 中 `kind === "linked"` 且 `at > SSD:backfillHistSeen` | 蓝 `.is-bl`，文字带 `+` | `>99` → `+99` |
| 5 | 待判断 + 待搜索 | `judge`：`low_confidence`；`seek`：`captured` / `no_result` | 黄 `.is-ye`，底 `#e0a516`，深字 `#1a1300` | `>99` → `99+` |

- 打开「记录」子 tab 会把 `SSD:backfillHistSeen` 推进到最新已关联 `at`，第 4 项随之清零。
- 主 tab 角标是「待推送有结果」最优先的提示位（绿色数字），不另加红点。

## 2. 补档胶囊（发现页 tab 栏右侧，宽屏显示）

固定三组，每组只显示语义图标 + 数量；零值也显示 `0`；悬停 tooltip 显示文字；点击分别进入「订阅 / 下载 / 记录」子 tab。

| 位置 | 名称 | 计数来源 | 颜色 / 标记 | 说明 |
|---|---|---|---|---|
| 第 1 组（动态） | 待推送 / 待判断 / 待搜索 | `pendingCapsule({ push, judge, seek })`：优先级 `push > judge > seek`，全 0 默认「待推送 0」 | 数字继承胶囊文字色；**当显示「待推送」且 `push > 0` 时，图标右上角显示绿点 `#1f9d63`（`.has-push`）** | 绿点 = 有搜索到结果待推送，与主 tab 绿色角标同义；不用红点 |
| 第 2 组 | 已推送 | `counts.downloading`：后端统计场景 `status === "pushed"` 的记录数 | 数字继承胶囊文字色 | **不是实时下载器活跃任务数**。只要状态仍是 `pushed` 就计数，下载器里任务丢失/入库失败也仍在此数中；下载子 tab 的「下载中」按实时任务分桶（`downloading + paused`），二者口径不同 |
| 第 3 组 | 已关联 | 同主 tab 第 4 项：上次看过记录后新增的 linked 条数（`SSD:backfillHistSeen` 之后） | 数字继承胶囊文字色 | 打开记录子 tab 后归零 |
| 胶囊右侧圆点 | 入库失败告警 | `capsule.warn = any(scene.importError or scene.importFails)` | 红点 `var(--ssd-danger)`（6px） | **只表示失败告警**，不表示待推送/待关联；红点显示时胶囊边框同步变红 |

> 为什么胶囊中间会显示 2：当前假数据里 `START-608` 与 `OFJE-505` 两个场景的 `status` 都是 `pushed`，所以 `counts.downloading = 2`。它们在下载页按实时任务状态分桶后分别落入「任务丢失 / 关联失败」失败组，并不在「下载中」组；因此中间组已正名为「已推送」，与下载子 tab 的「下载中」区分。

## 3. 补档子 tab 数字角标

非零才显示；统一使用 `.ssd-dp-subtab-n`（强调色 72% 半透明底 + 强调色文字，`margin-left:3px`、`min-width/height:15px`、`padding:0 4px`、`font-size:9.5px`），`>99` → `99+`。

| 子 tab | 计数来源 | 说明 |
|---|---|---|
| 订阅 | `push + judge + seek`（订阅页三个分组的全部待处理场景） | 页面内分组顺序固定「待推送 → 待判断 → 待搜索」，各组组头另有自己的计数 |
| 下载 | 实时进度中 `downloadBucketOf(row)` 为 `downloading` 或 `paused` 的条数 | 不含 `awaiting`（待关联）与失败/任务丢失；待关联在下载页有独立分组，不计入本数字 |
| 记录 | `historyCounts(state.history).linked`（已关联记录总数） | 不是增量；增量只体现在胶囊第 3 组与主 tab `+N` |

## 4. 待推送组统计落在哪

- **主 tab 角标**：有结果且优先于其他状态时显示绿色 `push` 数（Whisparr 模式不计）。
- **胶囊第 1 组**：优先级最高；`push > 0` 时显示「待推送 N」并带绿点。
- **订阅子 tab**：数字为三组总和（含待推送）；进页后「待推送」分组组头显示该组条数。
- **不额外加红点**：待推送结果用绿色（主 tab 数字 / 胶囊绿点）；红色只保留给入库失败告警。

## 5. 相关颜色与截断

- 主 tab 角标底：绿 `#1f9d63`、蓝 `#3b82f6`、青 `#0ea5c6`（字 `#06131a`）、黄 `#e0a516`（字 `#1a1300`）。
- 胶囊待推送绿点：`#1f9d63`；胶囊告警红点：`var(--ssd-danger)`。
- 子 tab 计数：强调色胶囊（`.ssd-dp-subtab-n`）。
- 所有数字 `>99` 截断：普通 `99+`，带 `+` 增量显示 `+99`。
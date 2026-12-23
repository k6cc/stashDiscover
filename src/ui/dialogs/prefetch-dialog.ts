/**
 * 预取设置与状态弹窗（发现页设置「预告和剧照」分组里的按钮打开；仅持久缓存开启可点）。
 */
import {
  mediaCacheStatus,
  mediaCacheSweep,
  mediaConfigGet,
  mediaConfigSet,
  mediaPrefetchGet,
  type MediaStats,
  type PrefetchSnapshot,
} from "../../api/media";
import { tc } from "../../core/i18n";
import { formatBytes, normalizeMediaConfig, type MediaConfig } from "../../domain/media";
import { el } from "../dom";
import {
  mediaPrefetchPaused,
  pauseMediaPrefetch,
  resumeMediaPrefetch,
  subscribeMediaStatus,
} from "../media-prefetch";
import { openDialog } from "./base";
import { settingBox, settingRow, switchToggle } from "../settings/common";

function numberInput(
  value: number,
  min: number,
  max: number,
  onChange: (value: number) => void,
): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.className = "ssd-set-num";
  input.min = String(min);
  input.max = String(max);
  input.value = String(value);
  input.addEventListener("change", () => {
    const parsed = Number(input.value);
    const safe = Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.trunc(parsed))) : value;
    input.value = String(safe);
    onChange(safe);
  });
  return input;
}

function timeLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const date = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function openPrefetchDialog(options: { onChanged?: () => void } = {}): void {
  const body = el("div", "ssd-prefetch-dialog");
  const title = el("h3", "ssd-dp-title");
  title.textContent = tc("预取设置与状态", "Prefetch settings & status");
  body.appendChild(title);

  const form = settingBox("ssd-prefetch-form");
  body.appendChild(form);

  const statusBox = el("div", "ssd-media-status");
  body.appendChild(statusBox);

  const actions = el("div", "ssd-prefetch-actions");
  body.appendChild(actions);

  let config: MediaConfig = normalizeMediaConfig(null);
  let stats: MediaStats | null = null;
  let snapshot: PrefetchSnapshot | null = null;
  let closed = false;
  let refreshTimer = 0;

  async function saveConfig(patch: Partial<MediaConfig>): Promise<void> {
    try {
      const result = await mediaConfigSet(patch);
      config = normalizeMediaConfig(result.config);
      options.onChanged?.();
      await refreshStatus();
    } catch {
      // 保存失败保留旧值；下次打开重新读取
    }
  }

  function buildForm(): void {
    form.replaceChildren();
    const enabledRow = settingRow(tc("开启预取", "Enable prefetch"));
    enabledRow.control.appendChild(
      switchToggle(
        config.prefetchEnabled,
        (on) => {
          config = { ...config, prefetchEnabled: on };
          void saveConfig({ prefetchEnabled: on });
        },
        tc("开启预取", "Enable prefetch"),
      ),
    );
    form.appendChild(enabledRow.row);
    form.appendChild(
      el(
        "div",
        "ssd-set-hint",
        tc(
          "仅持久缓存开启时可预取；一次刷新动作生成/续跑名单，跑完即停，不常驻。",
          "Only available with persistent cache. One snapshot per refresh action; stops when done.",
        ),
      ),
    );

    const sourceOverview = settingRow(
      tc("预取来源：总览当前一屏", "Source: visible overview modules"),
    );
    sourceOverview.control.appendChild(
      switchToggle(
        config.prefetchSourceOverview,
        (on) => {
          config = { ...config, prefetchSourceOverview: on };
          void saveConfig({ prefetchSourceOverview: on });
        },
        tc("总览当前一屏", "Visible overview"),
      ),
    );
    form.appendChild(sourceOverview.row);

    const sourceFollow = settingRow(tc("预取来源：关注名单", "Source: follow list"));
    sourceFollow.control.appendChild(
      switchToggle(
        config.prefetchSourceFollow,
        (on) => {
          config = { ...config, prefetchSourceFollow: on };
          void saveConfig({ prefetchSourceFollow: on });
        },
        tc("关注名单", "Follow list"),
      ),
    );
    form.appendChild(sourceFollow.row);

    const scopeRow = settingRow(tc("关注页预取范围", "Follow scope"));
    const scopeSelect = document.createElement("select");
    scopeSelect.className = "ssd-set-select";
    for (const [value, label] of [
      ["all", tc("全部场景", "All scenes")],
      ["unread", tc("仅未读场景", "Unread only")],
    ] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      scopeSelect.appendChild(option);
    }
    scopeSelect.value = config.followScope;
    scopeSelect.addEventListener("change", () => {
      const scope = scopeSelect.value === "unread" ? "unread" : "all";
      config = { ...config, followScope: scope };
      void saveConfig({ followScope: scope });
    });
    scopeRow.control.appendChild(scopeSelect);
    form.appendChild(scopeRow.row);

    const limitRow = settingRow(tc("每个来源数量上限", "Items per source"));
    limitRow.control.appendChild(
      numberInput(config.prefetchLimit, 1, 200, (value) => {
        config = { ...config, prefetchLimit: value };
        void saveConfig({ prefetchLimit: value });
      }),
    );
    form.appendChild(limitRow.row);

    const intervalRow = settingRow(tc("探测间隔（秒）", "Probe interval (s)"));
    intervalRow.control.appendChild(
      numberInput(config.prefetchIntervalSec, 1, 60, (value) => {
        config = { ...config, prefetchIntervalSec: value };
        void saveConfig({ prefetchIntervalSec: value });
      }),
    );
    form.appendChild(intervalRow.row);
  }

  function buildCapacity(): void {
    const capTitle = el("div", "ssd-set-sub");
    capTitle.textContent = tc("容量与清理", "Capacity & cleanup");
    form.appendChild(capTitle);

    const shortRow = settingRow(tc("短时缓存上限（MB）", "Short cache limit (MB)"));
    shortRow.control.appendChild(
      numberInput(config.shortLimitMb, 64, 8192, (value) => {
        config = { ...config, shortLimitMb: value };
        void saveConfig({ shortLimitMb: value });
      }),
    );
    form.appendChild(shortRow.row);

    const persistRow = settingRow(tc("持久缓存上限（MB）", "Persistent limit (MB)"));
    persistRow.control.appendChild(
      numberInput(config.persistentLimitMb, 64, 65536, (value) => {
        config = { ...config, persistentLimitMb: value };
        void saveConfig({ persistentLimitMb: value });
      }),
    );
    form.appendChild(persistRow.row);

    form.appendChild(
      el(
        "div",
        "ssd-set-hint",
        tc(
          "短时缓存 24 小时过期，持久缓存 30 天过期；超限按最久未访问淘汰。",
          "Short cache expires in 24h, persistent in 30d; over-limit evicts least recently used.",
        ),
      ),
    );
  }

  function paintStatus(): void {
    statusBox.replaceChildren();
    if (stats === null) {
      statusBox.appendChild(el("div", "ssd-set-hint", tc("正在读取状态…", "Loading status…")));
      return;
    }
    const mode =
      stats.mode === "persistent"
        ? tc("持久缓存（30 天）", "Persistent (30d)")
        : tc("短时缓存（24 小时）", "Short (24h)");
    const head = el("div", "ssd-media-status-head");
    head.textContent = tc("当前模式：", "Mode: ") + mode;
    statusBox.appendChild(head);

    const used = el("div", "ssd-media-usage");
    used.textContent = `${tc("已用", "Used")} ${formatBytes(stats.totalBytes)} / ${formatBytes(stats.limitBytes)} · ${tc("预告", "trailers")} ${stats.trailerCount} (${formatBytes(stats.trailerBytes)}) · ${tc("剧照", "shots")} ${stats.shotCount} (${formatBytes(stats.shotBytes)})`;
    statusBox.appendChild(used);

    const bar = el("div", "ssd-media-bar");
    const fill = el("span", "ssd-media-bar-fill");
    const ratio = stats.limitBytes > 0 ? Math.min(1, stats.totalBytes / stats.limitBytes) : 0;
    fill.style.width = `${Math.round(ratio * 100)}%`;
    bar.appendChild(fill);
    statusBox.appendChild(bar);

    const prefetch = stats.prefetch;
    if (prefetch !== null) {
      const info = el("div", "ssd-media-prefetch-info");
      info.textContent = tc(
        `名单：${prefetch.done} / ${prefetch.total} · 成功 ${prefetch.counts.ok} · 无数据 ${prefetch.counts.none} · 失败 ${prefetch.counts.error} · 跳过 ${prefetch.counts.skip}`,
        `List: ${prefetch.done} / ${prefetch.total} · ok ${prefetch.counts.ok} · none ${prefetch.counts.none} · error ${prefetch.counts.error} · skipped ${prefetch.counts.skip}`,
      );
      statusBox.appendChild(info);
      const time = el("div", "ssd-set-hint");
      time.textContent =
        tc("名单生成：", "Created: ") +
        timeLabel(prefetch.createdAt) +
        tc("，有效至：", ", valid until: ") +
        timeLabel(prefetch.expiresAt) +
        (prefetch.current !== ""
          ? tc("，正在处理：", ", current: ") + prefetch.current
          : tc("，本份名单已跑完", ", list finished"));
      statusBox.appendChild(time);
      if (snapshot !== null) {
        const detail = el("div", "ssd-set-hint");
        detail.textContent = snapshot.items
          .slice(0, 8)
          .map((item) => `${item.title || item.scene_id}：${item.status || "…"}`)
          .join(" · ");
        statusBox.appendChild(detail);
      }
    } else {
      statusBox.appendChild(
        el(
          "div",
          "ssd-set-hint",
          cfgPrefetchOff()
            ? tc("预取未开启（或持久缓存未开启）", "Prefetch is off (or persistent cache is off)")
            : tc(
                "尚无预取名单；下一次缓存刷新动作会生成",
                "No snapshot yet — the next cache refresh will create one",
              ),
        ),
      );
    }
  }

  function cfgPrefetchOff(): boolean {
    return !stats?.config.persistent || !stats?.config.prefetchEnabled;
  }

  function paintActions(): void {
    actions.replaceChildren();
    const paused = mediaPrefetchPaused();
    const pauseBtn = document.createElement("button");
    pauseBtn.type = "button";
    pauseBtn.className = "ssd-set-btn";
    pauseBtn.textContent = paused
      ? tc("继续预取", "Resume prefetch")
      : tc("暂停预取", "Pause prefetch");
    pauseBtn.disabled = stats?.prefetch === null || stats?.prefetch === undefined;
    pauseBtn.addEventListener("click", () => {
      if (mediaPrefetchPaused()) resumeMediaPrefetch();
      else pauseMediaPrefetch();
      paintActions();
    });
    const sweepBtn = document.createElement("button");
    sweepBtn.type = "button";
    sweepBtn.className = "ssd-set-btn";
    sweepBtn.textContent = tc("清理过期缓存", "Clean expired cache");
    sweepBtn.addEventListener("click", () => {
      sweepBtn.disabled = true;
      void mediaCacheSweep(false)
        .then(() => refreshStatus())
        .finally(() => {
          sweepBtn.disabled = false;
        });
    });
    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "ssd-set-btn";
    reloadBtn.textContent = tc("刷新状态", "Refresh status");
    reloadBtn.addEventListener("click", () => void refreshStatus());
    actions.append(pauseBtn, sweepBtn, reloadBtn);
  }

  async function refreshStatus(): Promise<void> {
    if (closed) return;
    try {
      const [status, snap] = await Promise.all([mediaCacheStatus(), mediaPrefetchGet()]);
      if (closed) return;
      stats = status;
      snapshot = snap.prefetch;
      paintStatus();
      paintActions();
    } catch {
      if (!closed) paintStatus();
    }
  }

  const unsubscribe = subscribeMediaStatus((next) => {
    if (closed || next === null) return;
    stats = next;
    paintStatus();
    paintActions();
  });

  const handle = openDialog({
    label: tc("预取设置与状态", "Prefetch settings & status"),
    body,
    className: "ssd-prefetch-modal",
    onDestroy: () => {
      closed = true;
      if (refreshTimer !== 0) window.clearTimeout(refreshTimer);
      unsubscribe();
    },
  });

  void (async () => {
    try {
      const result = await mediaConfigGet();
      if (closed) return;
      config = normalizeMediaConfig(result.config);
    } catch {
      config = normalizeMediaConfig(null);
    }
    buildForm();
    buildCapacity();
    await refreshStatus();
    const tick = (): void => {
      if (closed) return;
      void refreshStatus();
      refreshTimer = window.setTimeout(tick, 2500);
    };
    refreshTimer = window.setTimeout(tick, 2500);
  })();

  // 供关闭按钮/外部引用避免 lint 未使用
  void handle;
}

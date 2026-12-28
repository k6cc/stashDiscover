/**
 * 设置页「预告和剧照」分组（发现页设置弹窗）：
 * - 基础开关来自 yml（发现页 + 发现 Tab 共用），这里只展示当前状态，不另造覆盖开关；
 * - 持久缓存开关 + 「预取设置与状态」按钮（关闭持久缓存时置灰不可点）。
 */
import { mediaConfigGet, mediaConfigSet, mediaFeatureOff } from "../../api/media";
import { readSettings } from "../../api/settings";
import { tc } from "../../core/i18n";
import { normalizeMediaConfig } from "../../domain/media";
import { openPrefetchDialog } from "../dialogs/prefetch-dialog";
import { ICONS } from "../icons";
import { actionButton, hint, settingBox, settingRow, switchToggle } from "./common";

export function mediaSection(): HTMLElement {
  const box = settingBox("ssd-set-media");
  const ymlTrailer = settingRow(tc("查询预告片", "Query trailers"), "ssd-set-inline");
  const ymlShots = settingRow(tc("查询剧照", "Query screenshots"), "ssd-set-inline");
  const ymlTrailerNote = hint(tc("读取中…", "Loading…"));
  const ymlShotsNote = hint(tc("读取中…", "Loading…"));
  ymlTrailer.control.textContent = "—";
  ymlShots.control.textContent = "—";
  const ymlNote = hint(
    tc(
      "以上两项由插件 yml 设置控制，发现页与发现 Tab 共用；修改请到 Stash 插件设置。",
      "These two switches come from the plugin yml and are shared by the Discover page and Discover tabs. Edit them in Stash plugin settings.",
    ),
    "ssd-set-yml-note",
  );

  const persistRow = settingRow(tc("持久缓存", "Persistent cache"), "ssd-set-inline");
  const persistSwitch = switchToggle(
    false,
    (on) => {
      persistSwitch.disabled = true;
      void mediaConfigSet({ persistent: on })
        .then(() => refresh())
        .catch(() => refresh());
    },
    tc("持久缓存", "Persistent cache"),
  );
  persistRow.control.appendChild(persistSwitch);
  const persistNote = hint("");

  let config = normalizeMediaConfig(null);
  let loaded = false;
  let featureKnown = false;
  let featureOn = false;
  let prefetchButton: HTMLButtonElement | null = null;

  function paint(): void {
    const canUse = loaded && featureKnown && featureOn;
    const persistOn = canUse && config.persistent;
    persistSwitch.classList.toggle("on", persistOn);
    persistSwitch.setAttribute("aria-checked", persistOn ? "true" : "false");
    persistSwitch.disabled = !canUse;
    persistNote.textContent =
      featureKnown && !featureOn
        ? tc(
            "查询预告片与剧照都已关闭，缓存已关闭并清理。",
            "Trailer and screenshot queries are both off; caching is disabled and cleared.",
          )
        : config.persistent
          ? tc(
              `开启：预告片/剧照 持久保存到服务端 plugin-data 目录，可开启预取。`,
              "On: trailers/shots are persisted in the server plugin-data directory; prefetch available.",
            )
          : tc(
              "关闭：只保留 24 小时短时缓存，每次缓存刷新动作清理预告片缓存（默认容量 512MB）；发现 Tab 只读命中/短缓存。",
              "Off: 24h short cache only; trailers are cleared on each cache refresh action (default 512MB); Discover tabs use read-only/short cache.",
            );
    if (prefetchButton !== null) {
      prefetchButton.disabled = !persistOn;
    }
  }

  async function refresh(): Promise<void> {
    try {
      const result = await mediaConfigGet();
      config = normalizeMediaConfig(result.config);
      loaded = true;
    } catch {
      // 已读到过权威值时，离线/失败保留当前显示，不把开关误打回关闭态
      if (!loaded) config = normalizeMediaConfig(null);
    }
    paint();
  }

  prefetchButton = actionButton({
    label: tc("预取设置与状态", "Prefetch settings & status"),
    icon: ICONS.cloud,
    onClick: () => openPrefetchDialog({ onChanged: () => void refresh() }),
  });
  const preRow = settingRow(tc("预取设置与状态", "Prefetch settings & status"));
  preRow.control.appendChild(prefetchButton);

  box.append(
    ymlTrailer.row,
    ymlTrailerNote,
    ymlShots.row,
    ymlShotsNote,
    ymlNote,
    persistRow.row,
    persistNote,
    preRow.row,
  );

  void readSettings()
    .catch(() => null)
    .then((settings) => {
      if (settings === null) {
        ymlTrailer.control.textContent = "—";
        ymlShots.control.textContent = "—";
        ymlTrailerNote.textContent = tc("读取插件设置失败", "Failed to read plugin settings");
        ymlShotsNote.textContent = tc("读取插件设置失败", "Failed to read plugin settings");
        paint();
        return;
      }
      ymlTrailer.control.textContent = settings.sceneTrailerEnabled
        ? tc("开", "On")
        : tc("关", "Off");
      ymlShots.control.textContent = settings.sceneShotsEnabled ? tc("开", "On") : tc("关", "Off");
      ymlTrailerNote.textContent = tc(
        "控制预告位是否显示与是否探测预告片。",
        "Controls whether the trailer slot is shown and probed.",
      );
      ymlShotsNote.textContent = tc(
        "控制是否显示并探测剧照（与预告片独立）。",
        "Controls screenshot slides and probing (independent of trailers).",
      );
      featureKnown = true;
      featureOn = settings.sceneTrailerEnabled || settings.sceneShotsEnabled;
      paint();
      if (!featureOn) {
        void mediaFeatureOff()
          .catch(() => null)
          .then(() => refresh());
      }
    });

  paint();
  void refresh();
  return box;
}

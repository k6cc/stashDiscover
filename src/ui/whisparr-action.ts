/**
 * 场景详情弹窗的 Whisparr 按钮（stashdb.org 源且配置齐全时显示）。
 * 质量档案读服务端统一设置（补档下方 Whisparr 模块），不再读浏览器 prefs。
 * recordTask：Whisparr 模式下直接创建补档任务并发送，供补档页跟踪进度和入库。
 */
import {
  type BackfillWhisparrSendResult,
  fetchBackfillSettings,
  sendBackfillWhisparr,
} from "../api/backfill";
import { whisparrPush, whisparrStatus } from "../api/push";
import { readSettings } from "../api/settings";
import { tc } from "../core/i18n";
import type { SceneItem } from "../domain/scene";
import { describeError } from "../core/errors";
import { el } from "./dom";
import { ensureLocalSceneForWhisparr } from "./page/scene-import";
import { sceneSubscribePayload } from "./scene-subscribe";
import { showToast } from "./toast";

const SEND_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/></svg>';

export interface WhisparrActionOptions {
  primary?: boolean;
  recordTask?: boolean;
  onImported?: (localId: string) => void;
}

export function createWhisparrAction(
  item: SceneItem,
  endpoint: string,
  owned?: () => boolean,
  options: WhisparrActionOptions = {},
): HTMLButtonElement | null {
  if (!/stashdb\.org/i.test(endpoint)) return null;
  const button = el("button", "ssd-dp-btn" + (options.primary === true ? " primary" : ""));
  button.type = "button";
  button.title = tc(
    "让 Whisparr 搜索并下载这条场景",
    "Let Whisparr search for and download this scene",
  );
  button.innerHTML = `<span class="ssd-dp-bico">${SEND_ICON}</span><span class="ssd-dp-btxt">Whisparr</span>`;
  const setLabel = (text: string): void => {
    const label = button.querySelector(".ssd-dp-btxt");
    if (label) label.textContent = text;
  };
  let ready = true;

  void (async () => {
    try {
      const settings = await readSettings();
      if (settings.whisparrUrl.trim() === "" || settings.whisparrApiKey.trim() === "") {
        button.remove();
        return;
      }
      const status = await whisparrStatus(settings.whisparrUrl, settings.whisparrApiKey, item.id);
      if (status.configured !== true) {
        button.remove();
        return;
      }
      if (status.exists === true) {
        button.disabled = true;
        setLabel(tc("已发送", "Sent"));
      }
    } catch {
      // 状态查不到时仍允许点击，后端会给出实际错误
    }
  })();

  button.addEventListener("click", () => {
    if (!ready || button.disabled) return;
    button.disabled = true;
    void (async () => {
      if (options.recordTask === true) {
        setLabel(tc("发送中…", "Sending…"));
        try {
          const settings = await readSettings();
          let outcome: BackfillWhisparrSendResult;
          if (settings.saveBackfillMeta === true) {
            setLabel(tc("加入库中…", "Adding…"));
            const localId = await ensureLocalSceneForWhisparr(item, endpoint, settings.codeDedupe);
            if (localId === "") throw new Error(tc("未找到本地场景", "Local scene not found"));
            options.onImported?.(localId);
            setLabel(tc("发送中…", "Sending…"));
            outcome = await sendBackfillWhisparr({ sceneId: localId });
          } else {
            outcome = await sendBackfillWhisparr({ item: sceneSubscribePayload(item) });
          }
          if (outcome.ok !== true) {
            throw new Error(outcome.message || outcome.error || tc("发送失败", "Send failed"));
          }
          setLabel(tc("已发送", "Sent"));
          showToast({
            text: outcome.message || tc("已发送到 Whisparr", "Sent to Whisparr"),
          });
          owned?.();
        } catch (error) {
          button.disabled = false;
          setLabel("Whisparr");
          showToast({
            text: tc("Whisparr 发送失败：", "Whisparr failed: ") + describeError(error),
            duration: 7000,
          });
        } finally {
          ready = true;
        }
        return;
      }
      const [settings, backfill] = await Promise.all([
        readSettings(),
        fetchBackfillSettings().catch(() => null),
      ]);
      if (settings.whisparrUrl.trim() === "" || settings.whisparrApiKey.trim() === "") {
        button.disabled = false;
        ready = true;
        return;
      }
      setLabel(tc("发送中…", "Sending…"));
      try {
        const outcome = await whisparrPush({
          whisparrUrl: settings.whisparrUrl,
          whisparrApiKey: settings.whisparrApiKey,
          stashId: item.id,
          title: item.title || item.code || item.id,
          year: item.releaseDate.slice(0, 4),
          profile: String(backfill?.whisparrProfile ?? ""),
          rootFolder: String(backfill?.whisparrRoot ?? ""),
          monitored: backfill?.whisparrMonitored !== false,
          searchOnAdd: backfill?.whisparrSearchOnAdd !== false,
          tags: Array.isArray(backfill?.whisparrTags) ? backfill.whisparrTags : [],
        });
        setLabel(tc("已发送", "Sent"));
        showToast({ text: outcome.message });
        owned?.();
      } catch (error) {
        button.disabled = false;
        setLabel("Whisparr");
        showToast({
          text: tc("Whisparr 发送失败：", "Whisparr failed: ") + describeError(error),
          duration: 7000,
        });
      } finally {
        ready = true;
      }
    })();
  });
  return button;
}

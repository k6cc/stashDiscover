/**
 * 发现页与发现 tab 共用的补档订阅动作：入队 / 已订阅标记 / 按钮态。
 */
import {
  fetchBackfillList,
  type SubscribeItem,
  type SubscribeResult,
  subscribeBackfill,
} from "../api/backfill";
import { tc } from "../core/i18n";
import type { SceneItem } from "../domain/scene";
import { markSubscribedId, markSubscribedItem, subscribedKeyOf } from "./subscribed";

export function sceneSubscribePayload(item: SceneItem): SubscribeItem {
  return {
    host: item.host,
    remoteId: item.id,
    code: item.code,
    title: item.title,
    studio: item.studio,
    studioId: item.studioId ?? "",
    performers: item.performers.map((p) => p.name),
    performerIds: Object.fromEntries(
      item.performers.filter((p) => p.id !== "").map((p) => [p.name, p.id]),
    ),
    date: item.releaseDate,
    image: item.images[0] ?? "",
    links: item.urls.map((u) => u.url),
  };
}

export function markSubscribedButton(node: HTMLButtonElement): void {
  if (!node.isConnected) return;
  node.textContent = tc("已订阅", "Subscribed");
  node.disabled = true;
  node.classList.add("is-owned");
}

export async function markIfSubscribed(item: SceneItem, node: HTMLButtonElement): Promise<void> {
  try {
    const list = await fetchBackfillList();
    const key = subscribedKeyOf(item);
    const localId = item.inLib?.id ?? "";
    const hit = (list.scenes ?? []).find(
      (scene) => scene.id === key || (localId !== "" && scene.id === localId),
    );
    if (hit === undefined) return;
    markSubscribedId(hit.id);
    markSubscribedButton(node);
  } catch {
    // 列表取不到就不抢先改按钮；点击时后端仍会判重
  }
}

export function subscribeItemNow(
  item: SceneItem,
  node: HTMLButtonElement,
): Promise<SubscribeResult> {
  return subscribeBackfill([sceneSubscribePayload(item)]).then((out) => {
    if ((out.added ?? []).length > 0 || (out.skipped ?? []).some((s) => s.reason === "already")) {
      markSubscribedItem(item);
      markSubscribedButton(node);
    }
    return out;
  });
}

export function subscribeSceneIdNow(
  sceneId: string,
  node: HTMLButtonElement,
): Promise<SubscribeResult> {
  return subscribeBackfill([{ sceneId }]).then((out) => {
    if ((out.added ?? []).length > 0 || (out.skipped ?? []).some((s) => s.reason === "already")) {
      markSubscribedId(sceneId);
      markSubscribedButton(node);
    }
    return out;
  });
}

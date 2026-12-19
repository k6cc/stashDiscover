/**
 * 关注轮询：任意页面打开即检查一次，6 小时内至多真拉一次。
 *
 * 取数只走镜像（服务端 sync_fetch 一轮 + 按指纹拉变化块），不额外查源站；
 * 算完后写 `poll.genAt`（页头时间用）与 `unread.v1`（角标初值用）。
 * 失败不写状态、不覆盖角标 —— 下次打开自然重试。
 */
import { createMirrorData } from "../api/mirror-data";
import { ownedSceneKeys } from "../api/stash";
import { POLL_MIN_MS, nextPollState, pollDue } from "../core/poll";
import { warn } from "../core/log";
import { windowStart } from "../domain/window";
import { normalizeLookbackDays } from "../domain/settings-prefs";
import { groupFollowedScenes, totalUnread } from "../domain/unread";
import { loadFollow } from "../store/follow";
import { ignoreKey, isPerformerIgnored, isSceneIgnored } from "../store/ignore";
import { recordNetworkSide } from "../store/network-stats";
import { readPagePrefs } from "../store/page-prefs";
import { readPollState, writePollState } from "../store/poll";
import { bootstrapRead, isRead } from "../store/read";
import { syncSharedPrefs } from "../store/shared-prefs";
import {
  notifyMuted,
  publishUnread,
  readCachedUnread,
  cachedUnreadVersion,
  UNREAD_VERSION,
} from "./nav-badge";

const mirror = createMirrorData();
let running: Promise<number> | null = null;
/** 发现页打开期间以页面自己算的未读为准；轮询不覆盖，避免两个源口径打架 */
let pageActive = false;

export function setDiscoverActive(on: boolean): void {
  pageActive = on;
}

function todayIso(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export interface FollowPollOptions {
  /** 绕过节流（刚导入关注后立即重算） */
  force?: boolean;
}

/**
 * 检查并（至多每 6 小时）重算未读；返回角标数字。
 * 并发调用共享同一轮，不重复发请求。
 */
export function startFollowPoll(options: FollowPollOptions = {}): Promise<number> {
  if (running !== null) return running;
  running = run(options).finally(() => {
    running = null;
  });
  return running;
}

async function run(options: FollowPollOptions): Promise<number> {
  // 提醒关闭：不轮询、不动角标（缓存保持原值，重新打开即可恢复）
  if (notifyMuted()) return readCachedUnread();
  // 发现页已打开：页面会按当前源自己算，轮询不必再拉一轮
  if (pageActive) return readCachedUnread();

  const state = readPollState();
  // 缓存里的口径版本变了（换装/改口径）：跳过 6h 节流，立刻重算一次，
  // 否则角标会顶着旧口径的数字（或版本不符时读出的 0）一直等到下次到点。
  const outdated = cachedUnreadVersion() !== UNREAD_VERSION;
  if (!pollDue(state, Date.now(), options.force === true || outdated)) {
    const cached = readCachedUnread();
    publishUnread(cached);
    return cached;
  }

  // 与 V2 同口径：真正到点才同步源设置与关注名单（6h 至多各一次）；
  // 节流命中时连这两个小请求也不发。
  const [follow] = await Promise.all([
    loadFollow().catch(() => ({ store: { performers: {} }, rev: 0 })),
    syncSharedPrefs().catch(() => false),
  ]);
  if (Object.keys(follow.store.performers).length === 0) {
    // 没有关注就不必写缓存；初始化后不要把刚清掉的 SSD:* 又建回来
    if (readCachedUnread() !== 0) publishUnread(0);
    return 0;
  }

  let sources: Awaited<ReturnType<typeof mirror.sources>>;
  try {
    sources = await mirror.sources();
  } catch {
    return readCachedUnread();
  }
  if (sources.length === 0) return readCachedUnread();

  const prefs = readPagePrefs();
  const wanted = typeof prefs.source === "string" ? prefs.source.toLowerCase() : "";
  // 指定了源却匹配不上：整轮不发请求、不写 poll.v1、角标保持（旧实现同口径）。
  // 回退到别的源会把角标算成另一个源的未读，并且锁 6 小时。
  const matched =
    wanted === "" ? sources[0] : sources.find((source) => source.endpoint.toLowerCase() === wanted);
  const box = matched;
  if (box === undefined) return readCachedUnread();
  const pollStartedAt = performance.now();

  const today = todayIso();
  const windowDays = normalizeLookbackDays(prefs.lookbackDays);
  const start = windowStart(windowDays, today);
  const previewCounted = prefs.notifyPreviewScenes === true;

  try {
    await bootstrapRead(windowDays);
    let dataset = await mirror.load(box.host);
    if (dataset === null || Date.now() - dataset.generatedAt >= POLL_MIN_MS) {
      const outcome = await mirror.refresh(box.host, { windowDays });
      dataset = {
        host: outcome.host,
        sourceName: outcome.sourceName,
        items: outcome.items,
        generatedAt: outcome.generatedAt,
        stale: false,
      };
    }

    const endpoint = box.endpoint.toLowerCase();
    // 与关注页 rebuildFollow 同口径：已忽略的演员整组不算；已入库 / 已忽略的场景不算。
    // 不同页面打开时没有发现页的 state.owned，这里现读一次本地 Stash（6h 才一次）；
    // 读不到就按「都不在库」跑，跟发现页的降级一致。
    const followed = Object.values(follow.store.performers).filter(
      (record) =>
        record.endpoint.toLowerCase() === endpoint &&
        !isPerformerIgnored(record.endpoint, record.stashId),
    );
    let owned = new Set<string>();
    try {
      owned = await ownedSceneKeys();
    } catch {
      // 本地库读不到：不按已入库过滤
    }
    const items = dataset.items.filter(
      (item) =>
        !owned.has(ignoreKey(box.endpoint, item.id)) && !isSceneIgnored(box.endpoint, item.id),
    );
    const groups = groupFollowedScenes(items, followed, {
      today,
      windowStart: start,
      previewCounted,
      isRead: (sceneId) => isRead(box.endpoint, sceneId),
    });
    // 红框集合在发现页里自己算；这里只落角标数字
    const n = totalUnread(groups);
    writePollState(nextPollState(state, box.host, dataset.generatedAt));
    // 计算期间发现页可能刚挂上：交给页面发布，别用这里的源口径覆盖它
    if (!pageActive) publishUnread(n);
    recordNetworkSide("followPoll", Math.max(0, performance.now() - pollStartedAt), true);
    return n;
  } catch (error) {
    recordNetworkSide("followPoll", Math.max(0, performance.now() - pollStartedAt), false);
    warn("关注轮询失败:", error);
    return readCachedUnread();
  }
}

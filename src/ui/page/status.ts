/**
 * 页头状态文案：唯一出口。
 *
 * 旧实现的教训：定时器与重绘各自写一份文案，必然互相覆盖。这里只有纯函数，
 * 页头组件拿它算好再写 DOM；「现在几点」由调用方传入，方便单测。
 */
import { tc } from "../../core/i18n";

/** 结果类后缀（`+3` / `无新增`）挂 10 秒后回落成纯时间 */
export const REFRESH_NOTE_MS = 10_000;

export interface RefreshNote {
  text: string;
  /** 有值 = 到点自动撤回；失败类不带（常驻到下次成功） */
  until?: number;
  fail?: boolean;
  /** 静默刷新失败：只给灰字，不染红 */
  soft?: boolean;
  /** 完整句子：页头为窄屏省字，悬停时看这里 */
  tip?: string;
}

export interface StatusInput {
  refreshing: boolean;
  refreshDone: number;
  refreshTotal: number;
  loadingPending: number;
  loadingTotal: number;
  /** 页头显示的元数据时间（镜像生成时间与角标轮询取较新） */
  displayAt: number;
  note: RefreshNote | null;
}

/** 相对时间；terse = 后面还要接「· +3」时省掉「更新」两字 */
export function relTime(at: number, terse = false, now = Date.now()): string {
  if (!at) return "";
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 60) return tc("刚刚更新", "just now");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return tc(minutes + (terse ? " 分钟前" : " 分钟前更新"), minutes + "m ago");
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tc(hours + (terse ? " 小时前" : " 小时前更新"), hours + "h ago");
  const days = Math.floor(hours / 24);
  return tc(days + (terse ? " 天前" : " 天前更新"), days + "d ago");
}

/** 悬停里的绝对时间：本地 HH:MM */
export function clockText(at: number): string {
  if (!at) return "";
  const date = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 静默失败时「这份快照有多旧」：只给最短写法（N 小时 / N 天）。
 * 不到 1 小时也按 1 小时报 —— 页头放得下「1 小时前快照」，但写「刚刚」会自相矛盾。
 */
export function staleAgeLabel(at: number, now = Date.now()): string {
  if (!at) return "";
  const ms = now - at;
  if (ms < 0) return "";
  let hours = Math.floor(ms / 3_600_000);
  if (hours < 1) hours = 1;
  if (hours < 24) return tc(hours + " 小时", hours + "h");
  return tc(Math.floor(hours / 24) + " 天", Math.floor(hours / 24) + "d");
}

export function statusText(state: StatusInput, now = Date.now()): string {
  if (state.refreshing) {
    return tc(
      "更新中 " + state.refreshDone + "/" + state.refreshTotal,
      "Updating " + state.refreshDone + "/" + state.refreshTotal,
    );
  }
  if (state.loadingPending > 0) {
    const total = Math.max(state.loadingTotal, state.loadingPending);
    return tc(
      "加载中 " + Math.max(0, total - state.loadingPending) + "/" + total,
      "Loading " + Math.max(0, total - state.loadingPending) + "/" + total,
    );
  }

  const note = state.note;
  const live = note !== null && (note.until === undefined || now <= note.until);
  if (!live) return relTime(state.displayAt, false, now);
  if (note.fail === true) return note.text;

  const shortBase = relTime(state.displayAt, true, now);
  return shortBase === "" ? note.text : shortBase + " · " + note.text;
}

/** 悬停文案：完整句子 + 元数据绝对时间（两行） */
export function statusTitle(state: StatusInput, now = Date.now()): string {
  const short = statusText(state, now);
  const note = state.note;
  const live = note !== null && (note.until === undefined || now <= note.until);
  const full = live && note?.tip !== undefined ? note.tip : short;
  const abs = state.displayAt
    ? tc(
        "元数据更新 " + clockText(state.displayAt),
        "Metadata updated " + clockText(state.displayAt),
      )
    : "";
  if (full === "") return abs;
  return abs === "" ? full : full + "\n" + abs;
}

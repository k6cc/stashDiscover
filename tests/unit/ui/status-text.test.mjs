/** 页头状态文案矩阵：正常 / 更新中 / 加载中 / +N / 无新增 / 失败 / 静默失败 / 超时时间 */
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale } from "../../../src/core/i18n";
import {
  REFRESH_NOTE_MS,
  clockText,
  relTime,
  staleAgeLabel,
  statusText,
  statusTitle,
} from "../../../src/ui/page/status";

const NOW = Date.UTC(2026, 11, 13, 4, 30, 0);
const MINUTE = 60_000;

function base(overrides = {}) {
  return {
    refreshing: false,
    refreshDone: 0,
    refreshTotal: 0,
    loadingPending: 0,
    loadingTotal: 0,
    displayAt: 0,
    note: null,
    ...overrides,
  };
}

beforeAll(() => {
  setLocale("zh-CN");
});

describe("相对时间", () => {
  it("刚更新 / 分钟 / 小时 / 天，terse 省掉「更新」两字", () => {
    expect(relTime(NOW - 30_000, false, NOW)).toBe("刚刚更新");
    expect(relTime(NOW - 4 * MINUTE, false, NOW)).toBe("4 分钟前更新");
    expect(relTime(NOW - 4 * MINUTE, true, NOW)).toBe("4 分钟前");
    expect(relTime(NOW - 3 * 3_600_000, false, NOW)).toBe("3 小时前更新");
    expect(relTime(NOW - 3 * 3_600_000, true, NOW)).toBe("3 小时前");
    expect(relTime(NOW - 2 * 86_400_000, false, NOW)).toBe("2 天前更新");
    expect(relTime(NOW - 2 * 86_400_000, true, NOW)).toBe("2 天前");
  });

  it("边界：59 秒仍是「刚刚」，60 秒进位；空时间输出空串", () => {
    expect(relTime(NOW - 59_000, false, NOW)).toBe("刚刚更新");
    expect(relTime(NOW - 60_000, false, NOW)).toBe("1 分钟前更新");
    expect(relTime(0, false, NOW)).toBe("");
  });
});

describe("状态文案", () => {
  it("刷新中报进度（优先于一切）", () => {
    expect(statusText(base({ refreshing: true, refreshDone: 2, refreshTotal: 4 }), NOW)).toBe(
      "更新中 2/4",
    );
  });

  it("首屏加载报进度：已完成 = 总数 - 未完成", () => {
    expect(statusText(base({ loadingPending: 3, loadingTotal: 4 }), NOW)).toBe("加载中 1/4");
  });

  it("结果类：有时间时用短写 + 「· +3」；没时间就只写结果", () => {
    const note = { text: "+3", until: NOW + REFRESH_NOTE_MS };
    expect(statusText(base({ displayAt: NOW - 4 * MINUTE, note }), NOW)).toBe("4 分钟前 · +3");
    expect(statusText(base({ note }), NOW)).toBe("+3");
  });

  it("「无新增」同一条口径", () => {
    const note = { text: "无新增", until: NOW + 1000 };
    expect(statusText(base({ displayAt: NOW - 2 * MINUTE, note }), NOW)).toBe("2 分钟前 · 无新增");
  });

  it("结果类 10 秒后回落成纯时间；失败类常驻", () => {
    const expired = { text: "+3", until: NOW - 1 };
    expect(statusText(base({ displayAt: NOW - 4 * MINUTE, note: expired }), NOW)).toBe(
      "4 分钟前更新",
    );

    const fail = { text: "刷新失败", fail: true };
    expect(statusText(base({ displayAt: NOW - 4 * MINUTE, note: fail }), NOW)).toBe("刷新失败");
  });

  it("失败三态：手动失败 / 连不上服务端用本机镜像 / 静默失败（快照年龄）", () => {
    expect(statusText(base({ note: { text: "刷新失败", fail: true } }), NOW)).toBe("刷新失败");
    expect(statusText(base({ note: { text: "连不上服务端 · 本机镜像", fail: true } }), NOW)).toBe(
      "连不上服务端 · 本机镜像",
    );
    expect(
      statusText(base({ note: { text: "2 天前快照 · 更新失败", fail: true, soft: true } }), NOW),
    ).toBe("2 天前快照 · 更新失败");
  });

  it("没有任何数据与状态时输出空串（不写「刚刚」）", () => {
    expect(statusText(base(), NOW)).toBe("");
  });
});

describe("悬停文案", () => {
  it("失败时第一行是完整句子，第二行是元数据绝对时间", () => {
    const note = {
      text: "刷新失败",
      fail: true,
      tip: "刷新失败：连不上 Stash 服务端（网络中断、反向代理不可用或被拦截）· 现在显示的是本机镜像",
    };
    const title = statusTitle(base({ displayAt: NOW, note }), NOW);
    const [first, second] = title.split("\n");
    expect(first).toBe(note.tip);
    expect(second).toBe("元数据更新 " + clockText(NOW));
  });

  it("正常时第一行是相对时间，第二行是绝对时间", () => {
    const title = statusTitle(base({ displayAt: NOW - 4 * MINUTE }), NOW);
    expect(title.split("\n")).toEqual([
      "4 分钟前更新",
      "元数据更新 " + clockText(NOW - 4 * MINUTE),
    ]);
  });
});

describe("快照年龄", () => {
  it("不到 1 小时按 1 小时报；之后按小时 / 天", () => {
    expect(staleAgeLabel(NOW - 10 * MINUTE, NOW)).toBe("1 小时");
    expect(staleAgeLabel(NOW - 5 * 3_600_000, NOW)).toBe("5 小时");
    expect(staleAgeLabel(NOW - 25 * 3_600_000, NOW)).toBe("1 天");
    expect(staleAgeLabel(0, NOW)).toBe("");
  });
});

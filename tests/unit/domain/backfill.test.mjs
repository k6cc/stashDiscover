import { describe, expect, it } from "vitest";
import {
  capsuleCounts,
  downloadBucketOf,
  filterHistory,
  formatSize,
  formatSpeed,
  groupHistoryByDate,
  groupSubscriptions,
  historyCounts,
  historyDateBucket,
  isAlreadySubscribed,
  subGroupOf,
} from "../../../src/domain/backfill";

describe("补档 · 订阅分组", () => {
  it("引擎状态映射到三组", () => {
    expect(subGroupOf("matched")).toBe("push");
    expect(subGroupOf("low_confidence")).toBe("judge");
    expect(subGroupOf("captured")).toBe("seek");
    expect(subGroupOf("no_result")).toBe("seek");
    expect(subGroupOf("pushed")).toBeNull();
    expect(subGroupOf("downloaded")).toBeNull();
    expect(subGroupOf("imported")).toBeNull();
  });

  it("groupSubscriptions 按三组归类且不混入下载态", () => {
    const scenes = [
      { id: "1", status: "matched" },
      { id: "2", status: "low_confidence" },
      { id: "3", status: "captured" },
      { id: "4", status: "no_result" },
      { id: "5", status: "pushed" },
      { id: "src:tpdb:x", status: "matched" },
    ];
    const out = groupSubscriptions(scenes);
    expect(out.push.map((s) => s.id)).toEqual(["1", "src:tpdb:x"]);
    expect(out.judge.map((s) => s.id)).toEqual(["2"]);
    expect(out.seek.map((s) => s.id)).toEqual(["3", "4"]);
  });
});

describe("补档 · 记录", () => {
  const items = [
    { kind: "linked", at: 100, title: "Alpha", code: "A-1" },
    { kind: "deleted", at: 200, title: "Beta", code: "B-2", studio: "Studio X" },
    { kind: "linked", at: 300, title: "Gamma", performers: ["Alice"] },
  ];

  it("计数与筛选", () => {
    expect(historyCounts(items)).toEqual({ all: 3, linked: 2, deleted: 1 });
    expect(filterHistory(items, "deleted", "").map((x) => x.title)).toEqual(["Beta"]);
    expect(filterHistory(items, "all", "studio x").map((x) => x.title)).toEqual(["Beta"]);
    expect(filterHistory(items, "all", "alice").map((x) => x.title)).toEqual(["Gamma"]);
    expect(filterHistory(items, "linked", "beta")).toEqual([]);
  });

  it("日期分组：今天 / 昨天 / 近 7 天 / 月份", () => {
    const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const day = 86400000;
    expect(historyDateBucket(now, now)).toBe("今天");
    expect(historyDateBucket(now - day, now)).toBe("昨天");
    expect(historyDateBucket(now - 3 * day, now)).toBe("近 7 天");
    expect(historyDateBucket(new Date(2026, 9, 5).getTime(), now)).toBe("2026-10");
    const grouped = groupHistoryByDate(
      [
        { kind: "linked", at: now },
        { kind: "deleted", at: now - day },
        { kind: "linked", at: now - 2 * day },
      ],
      now,
    );
    expect(grouped.map((g) => [g.label, g.items.length])).toEqual([
      ["今天", 1],
      ["昨天", 1],
      ["近 7 天", 1],
    ]);
  });

  it("重新订阅防重：B 型按 host+remoteId，A 型按 sceneId", () => {
    const scenes = [{ id: "src:tpdb:abc" }, { id: "12" }];
    expect(
      isAlreadySubscribed({ kind: "deleted", at: 1, host: "tpdb", remoteId: "abc" }, scenes),
    ).toBe(true);
    expect(
      isAlreadySubscribed({ kind: "deleted", at: 1, host: "tpdb", remoteId: "zzz" }, scenes),
    ).toBe(false);
    expect(isAlreadySubscribed({ kind: "deleted", at: 1, sceneId: "12" }, scenes)).toBe(true);
    expect(isAlreadySubscribed({ kind: "deleted", at: 1, sceneId: "99" }, scenes)).toBe(false);
  });
});

describe("补档 · 下载与胶囊", () => {
  it("下载分组", () => {
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", state: "downloading" })).toBe(
      "downloading",
    );
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", state: "pausedDL" })).toBe("paused");
    expect(downloadBucketOf({ sceneId: "1", status: "downloaded", ready: true })).toBe("awaiting");
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", state: "missing" })).toBe("failed");
    expect(downloadBucketOf({ sceneId: "1", status: "pushed", importError: "boom" })).toBe(
      "failed",
    );
  });

  it("胶囊口径：订阅 / 下载各取第一个非零组", () => {
    expect(capsuleCounts({ push: 0, judge: 2, seek: 5 })).toEqual({ sub: 2, dl: 0 });
    expect(capsuleCounts({ push: 0, judge: 0, seek: 5, downloading: 3 })).toEqual({
      sub: 5,
      dl: 3,
    });
    expect(capsuleCounts({ awaitLink: 0, downloading: 4 })).toEqual({ sub: 0, dl: 4 });
    expect(capsuleCounts({ awaitLink: 2, downloading: 4 })).toEqual({ sub: 0, dl: 2 });
  });

  it("速度与大小格式", () => {
    expect(formatSpeed(0)).toBe("0 B/s");
    expect(formatSpeed(512)).toBe("512 B/s");
    expect(formatSpeed(1024 * 1024 * 12.3)).toBe("12.3 MB/s");
    expect(formatSpeed(1024 * 1024 * 150)).toBe("150 MB/s");
    expect(formatSize(0)).toBe("—");
    expect(formatSize(1024 ** 3 * 2.5)).toBe("2.5 GB");
  });
});

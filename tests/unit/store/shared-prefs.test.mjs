/**
 * 设置跨设备（D7）：白名单裁剪、200ms 合并、服务器覆盖本地、rev 落后的重写。
 * 假 localStorage + 假 GraphQL，走真实的 store → api → meta 链路。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHARED_PREFS_EVENT,
  adoptSharedPrefs,
  queueSharedPrefs,
  resetSharedPrefsForTest,
  sharedDocNow,
  syncSharedPrefs,
} from "../../../src/store/shared-prefs.ts";
import { PAGE_PREF_KEY, readPagePrefs, writePagePrefs } from "../../../src/store/page-prefs.ts";
import { IMPORT_PREF_KEY, readPerformerImportPrefs } from "../../../src/store/import-prefs.ts";
import { NOTIFY_KEY } from "../../../src/store/notify-prefs.ts";

function makeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map),
  };
}

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/** 按 mode 分流的假后端：handlers[mode] 逐个出队（不够用就复用最后一个） */
function stubBackend(handlers) {
  const calls = [];
  const seen = new Map();
  globalThis.fetch = async (_url, init) => {
    const args = JSON.parse(init.body).variables.a;
    calls.push(args);
    const list = handlers[args.mode] ?? [];
    const index = seen.get(args.mode) ?? 0;
    seen.set(args.mode, index + 1);
    const handler = list[Math.min(index, list.length - 1)];
    if (!handler) throw new Error("unexpected mode " + args.mode);
    return json({ data: { runPluginOperation: handler(args) } });
  };
  return calls;
}

let store;
let dispatched;

beforeEach(() => {
  vi.useFakeTimers();
  store = makeStorage();
  dispatched = [];
  globalThis.window = {
    localStorage: store,
    dispatchEvent: (event) => {
      dispatched.push(event.type);
      return true;
    },
  };
  resetSharedPrefsForTest();
});

afterEach(() => {
  vi.useRealTimers();
  delete globalThis.fetch;
  delete globalThis.window;
  resetSharedPrefsForTest();
});

describe("白名单", () => {
  it("只改了角标 / 上限这类本机看法：一次都不上传", async () => {
    const calls = stubBackend({ meta_put: [() => ({ ok: true, rev: 1 })] });
    writePagePrefs({ badgePos: "tl", overviewCapPerActor: 5 });
    await vi.advanceTimersByTimeAsync(300);
    expect(calls).toHaveLength(0);
  });

  it("上传的文档用原版键名（recentDays），白名单外的键不上传", () => {
    store.setItem(
      PAGE_PREF_KEY,
      JSON.stringify({
        source: "https://stashdb.org/graphql",
        lookbackDays: 15,
        badgePos: "tl",
        genderFilter: ["FEMALE"],
      }),
    );
    const doc = sharedDocNow();
    expect(doc.prefs).toEqual({
      source: "https://stashdb.org/graphql",
      recentDays: 15,
    });

    adoptSharedPrefs({ prefs: { recentDays: 7, badgePos: "bl" } });
    expect(readPagePrefs().lookbackDays).toBe(7);
    // 白名单外的键一个都不认
    expect(readPagePrefs().badgePos).toBe("tl");
  });

  it("入库默认字段是原版结构（{scene, performer}），平铺旧数据读时折叠", () => {
    store.setItem(IMPORT_PREF_KEY, JSON.stringify({ code: false, performer: { image: false } }));
    store.setItem(NOTIFY_KEY, "0");
    const doc = sharedDocNow();
    expect(doc.import).toEqual({ scene: { code: false }, performer: { image: false } });
    expect(doc.notify).toBe(false);
  });
});

describe("写入合并", () => {
  it("200ms 内的多次改动并成一次上传", async () => {
    const calls = stubBackend({ meta_put: [() => ({ ok: true, rev: 3 })] });
    queueSharedPrefs({ prefs: { tagButton: false } });
    queueSharedPrefs({ prefs: { askTags: true } });
    queueSharedPrefs({ notify: false });
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(250);
    expect(calls).toHaveLength(1);
    expect(calls[0].data.prefs).toMatchObject({ tagButton: false, askTags: true });
    expect(calls[0].data.notify).toBe(false);
  });

  it("rev 落后：拉服务器那份合并后重写一次", async () => {
    const calls = stubBackend({
      meta_put: [() => ({ ok: false, stale: true, rev: 5 }), () => ({ ok: true, rev: 6 })],
      meta_get: [() => ({ ok: true, rev: 5, updatedAt: 1, data: { prefs: { tagButton: false } } })],
    });
    queueSharedPrefs({ prefs: { askTags: true } });
    await vi.advanceTimersByTimeAsync(250);

    const puts = calls.filter((call) => call.mode === "meta_put");
    expect(puts).toHaveLength(2);
    // 第一次用本地 rev（0）→ 被拒；第二次按服务器 rev 重写，字段是并集
    expect(puts[0].rev).toBe(0);
    expect(puts[1].rev).toBe(5);
    expect(puts[1].data.prefs).toEqual({ tagButton: false, askTags: true });
    // 合并结果落回本地镜像
    expect(readPagePrefs().tagButton).toBe(false);
    expect(readPagePrefs().askTags).toBe(true);
  });

  it("写失败只提示一次，不静默也不刷屏", async () => {
    const warnings = [];
    const { onSharedPrefsWarn } = await import("../../../src/store/shared-prefs.ts");
    onSharedPrefsWarn((message) => warnings.push(message));
    stubBackend({ meta_put: [() => ({ ok: false, error: "body too large" })] });
    queueSharedPrefs({ prefs: { tagButton: false } });
    await vi.advanceTimersByTimeAsync(250);
    queueSharedPrefs({ prefs: { tagButton: true } });
    await vi.advanceTimersByTimeAsync(250);
    expect(warnings).toEqual(["body too large"]);
  });
});

describe("启动同步", () => {
  it("服务器有这份文件：以服务器为准，并广播重画", async () => {
    store.setItem(PAGE_PREF_KEY, JSON.stringify({ tagButton: true, badgePos: "tl" }));
    store.setItem(NOTIFY_KEY, "1");
    stubBackend({
      meta_get: [
        () => ({
          ok: true,
          rev: 9,
          updatedAt: 1,
          data: {
            prefs: { tagButton: false, lookbackDays: 60 },
            import: { performer: { image: false } },
            notify: false,
          },
        }),
      ],
    });

    const changed = await syncSharedPrefs();
    expect(changed).toBe(true);
    expect(readPagePrefs().tagButton).toBe(false);
    expect(readPagePrefs().lookbackDays).toBe(60);
    // 本机独有的键留着
    expect(readPagePrefs().badgePos).toBe("tl");
    expect(readPerformerImportPrefs().image).toBe(false);
    expect(store.getItem(NOTIFY_KEY)).toBe("0");
    expect(dispatched).toContain(SHARED_PREFS_EVENT);
  });

  it("服务器还没有这份文件：用本机当前值建基线", async () => {
    store.setItem(PAGE_PREF_KEY, JSON.stringify({ source: "https://javstash.org/graphql" }));
    const calls = stubBackend({
      meta_get: [() => ({ ok: true, rev: 0, updatedAt: 0, data: null })],
      meta_put: [() => ({ ok: true, rev: 1 })],
    });
    const changed = await syncSharedPrefs();
    expect(changed).toBe(false);
    const put = calls.find((call) => call.mode === "meta_put");
    expect(put.data.prefs.source).toBe("https://javstash.org/graphql");
    expect(dispatched).not.toContain(SHARED_PREFS_EVENT);
  });
});

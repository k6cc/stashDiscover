/** 忽略名单并发：服务端快照 adopt 后回放最新 pending，界面不丢刚做的操作 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  metaMerge: vi.fn(),
  metaQuery: vi.fn(),
  bootstrapIgnoreSnapshot: vi.fn(),
}));

vi.mock("../../../src/api/meta", () => ({
  metaMerge: api.metaMerge,
  metaQuery: api.metaQuery,
}));

vi.mock("../../../src/api/bootstrap", () => ({
  bootstrapIgnoreSnapshot: api.bootstrapIgnoreSnapshot,
}));

const EP = "https://stashdb.org/graphql";
const RECORD = { at: 1000 };

function installStorage() {
  const local = new Map();
  const session = new Map();
  const make = (map) => ({
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  });
  const localStorage = make(local);
  const sessionStorage = make(session);
  globalThis.window = { localStorage, sessionStorage, dispatchEvent: () => true };
  globalThis.localStorage = localStorage;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.resetModules();
  api.metaMerge.mockReset();
  api.metaQuery.mockReset();
  api.bootstrapIgnoreSnapshot.mockReset();
  installStorage();
});

describe("忽略名单并发回放", () => {
  it("stale adopt 期间新增的忽略操作不丢", async () => {
    const mod = await import("../../../src/store/ignore");
    const first = deferred();
    api.metaMerge
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => Promise.resolve({ ok: true, rev: 6 }))
      .mockImplementation(() => Promise.resolve({ ok: true, rev: 7 }));

    mod.ignoreScene(EP, "s1", RECORD);
    const flushing = mod.flushIgnore();
    await flushMicrotasks();
    expect(api.metaMerge).toHaveBeenCalledTimes(1);

    mod.ignoreScene(EP, "s2", RECORD);
    first.resolve({
      ok: false,
      stale: true,
      rev: 5,
      ids: { scenes: { [EP]: ["server1"] }, performers: {} },
    });
    await flushing;

    expect(mod.isSceneIgnored(EP, "server1")).toBe(true);
    expect(mod.isSceneIgnored(EP, "s1")).toBe(true);
    expect(mod.isSceneIgnored(EP, "s2")).toBe(true);
    expect(mod.ignoreHasPending()).toBe(true);

    await mod.flushIgnore();
    expect(mod.isSceneIgnored(EP, "s2")).toBe(true);
  });

  it("bootstrap 拉取期间新增的忽略操作不被服务端快照覆盖", async () => {
    const mod = await import("../../../src/store/ignore");
    const snapshot = deferred();
    api.bootstrapIgnoreSnapshot.mockImplementationOnce(() => snapshot.promise);
    api.metaMerge.mockImplementation(() => Promise.resolve({ ok: true, rev: 9 }));

    const booting = mod.bootstrapIgnore();
    await flushMicrotasks();
    mod.ignoreScene(EP, "new1", RECORD);
    snapshot.resolve({
      rev: 8,
      trimmed: 0,
      ids: { scenes: { [EP]: ["old1"] }, performers: {} },
    });
    await booting;

    expect(mod.isSceneIgnored(EP, "old1")).toBe(true);
    expect(mod.isSceneIgnored(EP, "new1")).toBe(true);
    expect(mod.ignoreHasPending()).toBe(true);

    await mod.flushIgnore();
    expect(mod.isSceneIgnored(EP, "new1")).toBe(true);
  });
});

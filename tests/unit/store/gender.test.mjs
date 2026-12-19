/**
 * 性别偏好跨设备（meta-gender）：服务端优先 / 空服务端迁移本地 / 保存 / stale / 失败。
 * 假 localStorage + 假 GraphQL，走真实 store → api → meta 链路。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetGenderForTest, saveGenders, syncGender } from "../../../src/store/gender.ts";
import { PAGE_PREF_KEY, readPagePrefs, writePagePrefs } from "../../../src/store/page-prefs.ts";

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
  };
}

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/** 按 mode 出队：handlers[mode] 每项可为对象或 (args) => 对象 */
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
    const result = typeof handler === "function" ? handler(args) : handler;
    return json({ data: { runPluginOperation: result } });
  };
  return calls;
}

beforeEach(() => {
  resetGenderForTest();
  globalThis.window = { localStorage: makeStorage() };
});

afterEach(() => {
  resetGenderForTest();
  delete globalThis.fetch;
  delete globalThis.window;
});

describe("性别偏好服务端同步", () => {
  it("服务端有合法值时以服务端为准并写本地镜像，不再上传", async () => {
    writePagePrefs({ genderFilter: ["FEMALE"] });
    const calls = stubBackend({
      meta_get: [{ rev: 3, updatedAt: 1, data: { filter: ["male", "BOGUS", "MALE"] } }],
    });
    await expect(syncGender()).resolves.toBe(true);
    expect(readPagePrefs().genderFilter).toEqual(["MALE"]);
    expect(calls.map((c) => c.mode)).toEqual(["meta_get"]);
  });

  it("服务端为空时把本地当前值上传做一次性迁移", async () => {
    writePagePrefs({ genderFilter: ["NON_BINARY"] });
    const calls = stubBackend({
      meta_get: [{ rev: 2, updatedAt: 1, data: null }],
      meta_put: [(args) => ({ ok: true, rev: args.rev + 1 })],
    });
    await expect(syncGender()).resolves.toBe(false);
    expect(calls.map((c) => c.mode)).toEqual(["meta_get", "meta_put"]);
    expect(calls[1]).toMatchObject({ mode: "meta_put", name: "gender", rev: 2 });
    expect(calls[1].data).toEqual({ filter: ["NON_BINARY"] });
    expect(JSON.parse(globalThis.window.localStorage.getItem(PAGE_PREF_KEY)).genderFilter).toEqual([
      "NON_BINARY",
    ]);
  });

  it("保存成功时携带当前 rev，并更新下次写入用的 rev", async () => {
    writePagePrefs({ genderFilter: ["FEMALE"] });
    const calls = stubBackend({
      meta_get: [{ rev: 4, updatedAt: 1, data: { filter: ["FEMALE"] } }],
      meta_put: [
        (args) => ({ ok: true, rev: args.rev + 1 }),
        (args) => ({ ok: true, rev: args.rev + 1 }),
      ],
    });
    await syncGender();
    await expect(saveGenders(["FEMALE", "MALE"])).resolves.toEqual({ ok: true });
    await expect(saveGenders(["MALE"])).resolves.toEqual({ ok: true });
    const puts = calls.filter((c) => c.mode === "meta_put");
    expect(puts[0]).toMatchObject({ name: "gender", rev: 4, data: { filter: ["FEMALE", "MALE"] } });
    expect(puts[1]).toMatchObject({ name: "gender", rev: 5, data: { filter: ["MALE"] } });
  });

  it("stale 时回拉服务端最新值交给调用方采用", async () => {
    writePagePrefs({ genderFilter: ["FEMALE"] });
    const calls = stubBackend({
      meta_get: [
        { rev: 2, updatedAt: 1, data: { filter: ["FEMALE"] } },
        { rev: 6, updatedAt: 2, data: { filter: ["NON_BINARY"] } },
      ],
      meta_put: [{ ok: false, stale: true, rev: 6 }],
    });
    await syncGender();
    const result = await saveGenders(["MALE"]);
    expect(result).toEqual({ ok: false, stale: true, genders: ["NON_BINARY"] });
    expect(calls.map((c) => c.mode)).toEqual(["meta_get", "meta_put", "meta_get"]);
  });

  it("服务端写入失败时返回错误，不抛异常", async () => {
    stubBackend({ meta_put: [{ ok: false, error: "disk full" }] });
    await expect(saveGenders(["MALE"])).resolves.toEqual({ ok: false, error: "disk full" });
  });
});

/** 返回原位：同 path 才认，取完即删；过期 / 坏 JSON / 字段越界都安全兜底 */
import { describe, expect, it } from "vitest";
import { RETURN_KEY, RETURN_TTL_MS, takeReturn } from "../../../src/domain/back-stack";

function fakeStorage() {
  const data = new Map();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

function seedReturn(storage, state, now = Date.now()) {
  storage.setItem(RETURN_KEY, JSON.stringify({ ...state, at: now }));
}

const STATE = {
  path: "/plugins/stashDiscover?view=latest",
  view: "latest",
  page: 3,
  search: "abc",
  scrollTop: 817,
};

describe("返回原位", () => {
  it("同 path 取回完整状态，并删掉记录", () => {
    const storage = fakeStorage();
    seedReturn(storage, STATE, 1_000);
    expect(takeReturn(storage, STATE.path, 2_000)).toEqual(STATE);
    expect(storage.data.has(RETURN_KEY)).toBe(false);
    expect(takeReturn(storage, STATE.path, 2_000)).toBeNull();
  });

  it("path 不同不认（不是返回，是从别处点进来）", () => {
    const storage = fakeStorage();
    seedReturn(storage, STATE, 1_000);
    expect(takeReturn(storage, "/plugins/stashDiscover?view=follow", 2_000)).toBeNull();
    expect(storage.data.size).toBe(0);
  });

  it("超过 TTL 作废", () => {
    const storage = fakeStorage();
    seedReturn(storage, STATE, 1_000);
    expect(takeReturn(storage, STATE.path, 1_000 + RETURN_TTL_MS + 1)).toBeNull();
  });

  it("坏 JSON / 缺字段不炸", () => {
    const storage = fakeStorage();
    storage.setItem(RETURN_KEY, "{oops");
    expect(takeReturn(storage, STATE.path)).toBeNull();

    storage.setItem(RETURN_KEY, JSON.stringify({ at: Date.now(), view: "latest" }));
    expect(takeReturn(storage, STATE.path)).toBeNull();
  });

  it("页码与滚动位置越界时归一化", () => {
    const storage = fakeStorage();
    storage.setItem(
      RETURN_KEY,
      JSON.stringify({ ...STATE, page: 0, scrollTop: -40, at: Date.now() }),
    );
    expect(takeReturn(storage, STATE.path)).toMatchObject({ page: 1, scrollTop: 0 });
  });

  it("storage 不可用（隐私模式）时静默失败", () => {
    expect(takeReturn(null, STATE.path)).toBeNull();
  });
});

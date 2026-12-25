/** 关注记录清理：本地演员删除 / 移除当前源 stash_id 后只清该源失效记录 */
import { describe, expect, it } from "vitest";
import { pruneFollowPerformers } from "../../../src/domain/follow-prune";

const STASHDB = "https://stashdb.org/graphql";
const JAVSTASH = "https://javstash.org/graphql";

function record(stashId, endpoint, name = stashId) {
  return { stashId, endpoint, name, image: null, localId: stashId, addedAt: 1 };
}

describe("清理失效关注记录", () => {
  it("只移除当前源里本地库已不存在的演员，其它源与仍关联的保留", () => {
    const performers = {
      s1: record("s1", STASHDB),
      s2: record("s2", STASHDB),
      j1: record("j1", JAVSTASH),
    };
    const out = pruneFollowPerformers(performers, STASHDB, (id) => id.toLowerCase() === "s1");
    expect(out.removed).toBe(1);
    expect(Object.keys(out.performers).sort()).toEqual(["j1", "s1"]);
    expect(out.performers.j1).toBe(performers.j1);
  });

  it("端点按等价写法匹配（裸主机 / 带 path 与配置 endpoint 视为同源）", () => {
    const performers = {
      s1: record("s1", "stashdb.org"),
      j1: record("j1", "https://www.javstash.org/graphql"),
    };
    const out = pruneFollowPerformers(performers, STASHDB, () => false);
    expect(out.removed).toBe(1);
    expect(Object.keys(out.performers)).toEqual(["j1"]);
  });

  it("s stashId 大小写由调用方 hasLocal 决定，记录本身按原键保留", () => {
    const performers = { ABC: record("ABC", STASHDB) };
    const out = pruneFollowPerformers(performers, STASHDB, (id) => id.toLowerCase() === "abc");
    expect(out.removed).toBe(0);
    expect(out.performers.ABC).toBe(performers.ABC);
  });
});

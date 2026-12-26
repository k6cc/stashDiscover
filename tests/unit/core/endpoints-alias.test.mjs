/** 源站实体身份键：端点别名等价匹配（`javstash` ↔ `https://javstash.org/graphql`） */
import { describe, expect, it } from "vitest";
import {
  sameBoxEndpoint,
  sourceIdKey,
  sourceIdKeyMatches,
  splitSourceIdKey,
} from "../../../src/core/endpoints";

describe("源站身份键", () => {
  it("sourceIdKey 去首尾空白并小写", () => {
    expect(sourceIdKey(" https://JavStash.org/graphql ", " AbC ")).toBe(
      "https://javstash.org/graphql:abc",
    );
    expect(sourceIdKey("", "x")).toBe(":x");
  });

  it("splitSourceIdKey 按最后一个冒号拆分", () => {
    expect(splitSourceIdKey("https://javstash.org/graphql:s1")).toEqual({
      endpoint: "https://javstash.org/graphql",
      id: "s1",
    });
    expect(splitSourceIdKey("https://host:8443/graphql:s1")).toEqual({
      endpoint: "https://host:8443/graphql",
      id: "s1",
    });
    expect(splitSourceIdKey("no-colon")).toBeNull();
    expect(splitSourceIdKey(":s1")).toBeNull();
    expect(splitSourceIdKey("ep:")).toBeNull();
  });

  it("sourceIdKeyMatches 按端点别名与 id 大小写匹配", () => {
    const key = "https://javstash.org/graphql:S1";
    expect(sourceIdKeyMatches(key, "javstash", "s1")).toBe(true);
    expect(sourceIdKeyMatches(key, "https://www.javstash.org/graphql", "s1")).toBe(true);
    expect(sourceIdKeyMatches(key, "http://javstash.org/graphql", "s1")).toBe(true);
    expect(sourceIdKeyMatches(key, "https://stashdb.org/graphql", "s1")).toBe(false);
    expect(sourceIdKeyMatches(key, "javstash", "s2")).toBe(false);
    expect(sourceIdKeyMatches("bad-key", "javstash", "s1")).toBe(false);
  });

  it("sameBoxEndpoint 域名前缀等价，但不同域不等价", () => {
    expect(sameBoxEndpoint("javstash", "https://javstash.org/graphql")).toBe(true);
    expect(sameBoxEndpoint("https://stashdb.org/graphql", "stashdb.org")).toBe(true);
    expect(sameBoxEndpoint("https://stashdb.org/graphql", "https://javstash.org/graphql")).toBe(
      false,
    );
    expect(sameBoxEndpoint("", "")).toBe(true);
    expect(sameBoxEndpoint("", "javstash")).toBe(false);
  });
});

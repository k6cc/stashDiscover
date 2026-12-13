/** 端点归一化：四种旧实现处理过的写法 + 本机/内网不动 */
import { describe, expect, it } from "vitest";
import {
  boxBrandName,
  boxPerformerUrl,
  boxSceneUrl,
  equivalentEndpoints,
  hostOf,
  isLocalHost,
} from "../../../src/core/endpoints";

describe("端点等价写法", () => {
  it("只填了 host → 补 /graphql 并升 https", () => {
    expect(equivalentEndpoints("http://stashdb.org")).toEqual(["https://stashdb.org/graphql"]);
  });

  it("带 www 且 https → 只换成裸域", () => {
    expect(equivalentEndpoints("https://www.stashdb.org/graphql")).toEqual([
      "https://stashdb.org/graphql",
    ]);
  });

  it("http 带路径 → 升 https", () => {
    expect(equivalentEndpoints("http://stashdb.org/graphql")).toEqual([
      "https://stashdb.org/graphql",
    ]);
  });

  it("本来就规范 → 没有候选", () => {
    expect(equivalentEndpoints("https://stashdb.org/graphql")).toEqual([]);
  });

  it("没写 scheme → 不改写", () => {
    expect(equivalentEndpoints("stashdb.org")).toEqual([]);
  });

  it("本机 / 内网 / docker 服务名一律不动", () => {
    expect(equivalentEndpoints("http://127.0.0.1:9998/graphql")).toEqual([]);
    expect(equivalentEndpoints("http://192.168.1.9:8080/graphql")).toEqual([]);
    expect(equivalentEndpoints("http://stash-box:9998/graphql")).toEqual([]);
    expect(isLocalHost("localhost")).toBe(true);
    expect(isLocalHost("example.com")).toBe(false);
  });

  it("hostOf 取 host（失败时原样返回）", () => {
    expect(hostOf("https://stashdb.org/graphql")).toBe("stashdb.org");
    expect(hostOf("not a url")).toBe("not a url");
  });
});

describe("源站网页地址与品牌名", () => {
  it("场景页 = origin + /scenes/<id>", () => {
    expect(boxSceneUrl("https://javstash.org/graphql", "abc")).toBe(
      "https://javstash.org/scenes/abc",
    );
    expect(boxSceneUrl("https://theporndb.net/graphql", "x1")).toBe(
      "https://theporndb.net/scenes/x1",
    );
  });

  it("端点没写规范也能拼", () => {
    expect(boxSceneUrl("javstash.org/graphql", "abc")).toBe("javstash.org/scenes/abc");
  });

  it("演员页 = origin + /performers/<id>", () => {
    expect(boxPerformerUrl("https://javstash.org/graphql", "p1")).toBe(
      "https://javstash.org/performers/p1",
    );
  });

  it("品牌名带 www / 大小写都命中，未知主机回裸主机", () => {
    expect(boxBrandName("https://javstash.org/graphql")).toBe("JAVStash");
    expect(boxBrandName("https://www.stashdb.org/graphql")).toBe("StashDB");
    expect(boxBrandName("https://example.com/graphql")).toBe("example.com");
  });
});

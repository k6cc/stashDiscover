/** 链接去重：只有「trim + 去尾斜杠 + 小写」全等才合并；同站多条补差异段 */
import { describe, expect, it } from "vitest";
import { dedupeLinks, linkKey, urlDiffTail, urlHost } from "../../../src/domain/links";

describe("去重键", () => {
  it("trim + 去尾斜杠 + 小写", () => {
    expect(linkKey("  HTTPS://Example.COM/Path///  ")).toBe("https://example.com/path");
    expect(linkKey("https://example.com/path/")).toBe(linkKey("https://example.com/path"));
  });

  it("同一地址重复 3 次（含尾斜杠、大小写差异）合成 1 条", () => {
    const rows = dedupeLinks([
      { url: "https://www.dmm.co.jp/mono/dvd/-/detail/=/cid=abc/", site: "DMM" },
      { url: "https://www.dmm.co.jp/mono/dvd/-/detail/=/cid=abc", site: "DMM" },
      { url: "HTTPS://WWW.DMM.CO.JP/MONO/DVD/-/DETAIL/=/CID=ABC/", site: "DMM" },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe("DMM");
    expect(rows[0].url).toBe("https://www.dmm.co.jp/mono/dvd/-/detail/=/cid=abc/");
  });

  it("空地址与空白跳过", () => {
    expect(dedupeLinks([{ url: "  " }, { url: "" }])).toEqual([]);
  });
});

describe("同站多条", () => {
  it("DMM 的 mono/video 两个详情页各留一条，并补差异段", () => {
    const rows = dedupeLinks([
      { url: "https://www.dmm.co.jp/mono/dvd/-/detail/=/cid=abc/", site: "DMM" },
      { url: "https://www.dmm.co.jp/digital/videoa/-/detail/=/cid=abc/", site: "DMM" },
    ]);
    expect(rows.map((row) => row.label)).toEqual(["DMM · mono/dvd", "DMM · digital/videoa"]);
  });

  it("路径完全一致时用 query 区分", () => {
    const rows = dedupeLinks([
      { url: "https://example.com/watch?v=1", site: "Example" },
      { url: "https://example.com/watch?v=2", site: "Example" },
    ]);
    expect(rows.map((row) => row.label)).toEqual(["Example · ?v=1", "Example · ?v=2"]);
  });

  it("差异段也取不到就补序号，绝不吞入口（第一条保持原名）", () => {
    const rows = dedupeLinks([
      { url: "https://example.com/watch", site: "Example" },
      { url: "https://example.com/watch#a", site: "Example" },
    ]);
    expect(rows.map((row) => row.label)).toEqual(["Example", "Example (2)"]);
  });

  it("没有 site 名时退回域名（去 www）", () => {
    const rows = dedupeLinks([{ url: "https://www.example.co.jp/a" }]);
    expect(rows[0].label).toBe("example.co.jp");
  });

  it("5 条入口全部保留（同场景含 DMM 两个详情页）", () => {
    const rows = dedupeLinks([
      { url: "https://www.dmm.co.jp/mono/dvd/-/detail/=/cid=abc/", site: "DMM" },
      { url: "https://www.dmm.co.jp/digital/videoa/-/detail/=/cid=abc/", site: "DMM" },
      { url: "https://javstash.org/scenes/1", site: "JAVStash" },
      { url: "https://stashdb.org/scenes/2", site: "StashDB" },
      { url: "https://example.com/title/abc", site: "Example" },
    ]);
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.label)).toEqual([
      "DMM · mono/dvd",
      "DMM · digital/videoa",
      "JAVStash",
      "StashDB",
      "Example",
    ]);
  });
});

describe("差异段", () => {
  it("从第一处不同起取最多两段；解 URL 编码", () => {
    expect(
      urlDiffTail(
        "https://a.test/mono/dvd/-/detail/=/cid=abc/",
        "https://a.test/digital/videoa/-/detail/=/cid=abc/",
      ),
    ).toBe("mono/dvd");
    expect(urlDiffTail("https://a.test/x/%E4%B8%AD/1", "https://a.test/x/y/1")).toBe("中/1");
  });

  it("域名与协议不同不参与比较（只看路径/参数）", () => {
    expect(urlDiffTail("http://a.test/x/1", "https://b.test/x/2")).toBe("1");
    expect(urlDiffTail("https://a.test/x", "https://a.test/x")).toBe("");
  });

  it("urlHost 解析失败时原样返回", () => {
    expect(urlHost("not a url")).toBe("not a url");
  });
});

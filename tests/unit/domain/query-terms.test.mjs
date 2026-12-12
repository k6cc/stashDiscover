/** 搜索词推断：番号 / 片商+演员 / 日期+演员 / 标题 */
import { describe, expect, it } from "vitest";
import {
  looksLikeCode,
  queryDate,
  queryPerformer,
  searchQueryAlts,
  searchQueryFor,
} from "../../../src/domain/query-terms";

function scene(overrides = {}) {
  return {
    id: "s1",
    host: "stashdb.org",
    title: "Some Title",
    code: "",
    details: "",
    releaseDate: "2026-11-04",
    productionDate: "",
    duration: 0,
    director: "",
    studio: "DogHouse Digital",
    performers: [{ id: "p1", name: "Jane Doe", gender: "FEMALE" }],
    tags: [],
    images: [],
    urls: [],
    ...overrides,
  };
}

describe("番号判定", () => {
  it("常见番号：SSIS-001 / FC2-PPV-123 / 051424_001", () => {
    expect(looksLikeCode("SSIS-001")).toBe(true);
    expect(looksLikeCode("FC2-PPV-1234567")).toBe(true);
    expect(looksLikeCode("051424_001")).toBe(true);
  });

  it("域名 / uuid / 纯标题不是番号", () => {
    expect(looksLikeCode("japanhdv.com-6097")).toBe(false);
    expect(looksLikeCode("51522be6-40be-4a4d-b212-946f9a571f07")).toBe(false);
    expect(looksLikeCode("Only Words")).toBe(false);
  });
});

describe("搜索词形态", () => {
  it("有番号 → 番号", () => {
    expect(searchQueryFor(scene({ code: "SSIS-001" }))).toEqual({ q: "SSIS-001", kind: "code" });
  });

  it("无番号但有片商 + 拉丁演员 → 片商+演员", () => {
    expect(searchQueryFor(scene())).toEqual({ q: "DogHouseDigital Jane Doe", kind: "studio" });
  });

  it("无片商 → 日期+演员（YY MM DD）", () => {
    expect(searchQueryFor(scene({ studio: "" }))).toEqual({
      q: "26 11 04 Jane Doe",
      kind: "date",
    });
  });

  it("日文演员名不拼日期词 → 标题兜底", () => {
    const item = scene({
      studio: "",
      performers: [{ id: "p1", name: "北岡果林", gender: "FEMALE" }],
      title: "日本語タイトル",
    });
    expect(searchQueryFor(item)).toEqual({ q: "日本語タイトル", kind: "title" });
  });

  it("全部为空 → null；只有非番号 code → code 兜底", () => {
    expect(searchQueryFor(scene({ studio: "", title: "", performers: [] }))).toBeNull();
    expect(
      searchQueryFor(scene({ code: "slug-only", studio: "", title: "", performers: [] })),
    ).toEqual({
      q: "slug-only",
      kind: "code",
    });
  });

  it("女/跨女优先，全男场景退到第一位", () => {
    const mixed = scene({
      performers: [
        { id: "m1", name: "Male One", gender: "MALE" },
        { id: "f1", name: "Female One", gender: "TRANSGENDER_FEMALE" },
      ],
    });
    expect(queryPerformer(mixed)?.name).toBe("Female One");
    const maleOnly = scene({ performers: [{ id: "m1", name: "Male One", gender: "MALE" }] });
    expect(queryPerformer(maleOnly)?.name).toBe("Male One");
  });

  it("备选词：日期+演员 / 标题，去掉与主词重复的", () => {
    const alts = searchQueryAlts(scene());
    expect(alts.map((alt) => alt.q)).toEqual(["26 11 04 Jane Doe", "Some Title"]);
    const titlePrimary = searchQueryAlts(
      scene({ studio: "", title: "Some Title", performers: [] }),
    );
    expect(titlePrimary).toEqual([]);
  });

  it("日期取发行日期，缺失时退回制作日期", () => {
    expect(queryDate(scene({ releaseDate: "", productionDate: "2026-01-02" }))).toBe("26 01 02");
  });
});

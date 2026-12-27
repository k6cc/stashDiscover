import { describe, expect, it } from "vitest";
import { favoriteStudioSig, matchFavoriteStudios } from "../../../src/domain/studio-favorites";

describe("收藏工作室匹配与指纹", () => {
  it("按端点别名匹配当前源，映射本地信息并收集关联 id", () => {
    const rows = [
      {
        id: "12",
        name: "Prestige",
        imagePath: "/p.jpg",
        stashIds: [
          { endpoint: "https://javstash.org/graphql", stashId: "A-1" },
          { endpoint: "https://stashdb.org/graphql", stashId: "S-1" },
        ],
      },
      {
        id: "13",
        name: "SOD",
        imagePath: "",
        stashIds: [{ endpoint: "https://www.javstash.org", stashId: "B-2" }],
      },
      {
        id: "14",
        name: "Other",
        imagePath: "",
        stashIds: [{ endpoint: "https://stashdb.org/graphql", stashId: "S-3" }],
      },
    ];
    const match = matchFavoriteStudios(rows, "https://javstash.org/graphql");
    expect(match.linkedCount).toBe(2);
    expect(match.ids).toEqual(["a-1", "b-2"]);
    expect(match.meta.get("a-1")).toEqual({
      name: "Prestige",
      image: "/p.jpg",
      localId: "12",
    });
    expect(match.sig).toBe(favoriteStudioSig(["A-1", "B-2"]));
  });

  it("没有当前源关联时 linkedCount 为 0", () => {
    const rows = [
      {
        id: "1",
        name: "Only StashDB",
        imagePath: "",
        stashIds: [{ endpoint: "https://stashdb.org/graphql", stashId: "S-1" }],
      },
    ];
    const match = matchFavoriteStudios(rows, "https://theporndb.net/graphql");
    expect(match.linkedCount).toBe(0);
    expect(match.ids).toEqual([]);
  });

  it("指纹与后端 _fav_sig 同算法（小写排序 + | 拼接）", async () => {
    expect(favoriteStudioSig(["B-2", "a-1"])).toBe("61a4703b");
  });
});

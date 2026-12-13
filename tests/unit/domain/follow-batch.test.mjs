/** 场景批量关注：跨场景去重、跳过已关注、按源取 endpoint */
import { describe, expect, it } from "vitest";
import { sceneFollowCandidates } from "../../../src/domain/follow-batch";

function scene(host, performers) {
  return {
    host,
    performers: performers.map(([id, name]) => ({ id, name, gender: "" })),
  };
}

const endpointOf = (host) => (host === "" ? "" : "https://" + host + "/graphql");

describe("场景批量关注", () => {
  it("跨场景同一演员只留一条，保留首次出现的顺序", () => {
    const out = sceneFollowCandidates(
      [
        scene("a.org", [
          ["p1", "A"],
          ["p2", "B"],
        ]),
        scene("a.org", [
          ["p2", "B"],
          ["p3", "C"],
        ]),
      ],
      endpointOf,
      new Set(),
    );
    expect(out).toEqual([
      { id: "p1", name: "A", endpoint: "https://a.org/graphql" },
      { id: "p2", name: "B", endpoint: "https://a.org/graphql" },
      { id: "p3", name: "C", endpoint: "https://a.org/graphql" },
    ]);
  });

  it("已关注的跳过；空编号丢弃", () => {
    const out = sceneFollowCandidates(
      [
        scene("a.org", [
          ["p1", "A"],
          ["", "Nobody"],
          ["p2", "B"],
        ]),
      ],
      endpointOf,
      new Set(["p1"]),
    );
    expect(out.map((item) => item.id)).toEqual(["p2"]);
  });

  it("不同场景取各自的源 endpoint；无源的空 host 整条跳过", () => {
    const out = sceneFollowCandidates(
      [scene("a.org", [["p1", "A"]]), scene("", [["p2", "B"]]), scene("b.org", [["p1", "A"]])],
      endpointOf,
      new Set(),
    );
    expect(out).toEqual([{ id: "p1", name: "A", endpoint: "https://a.org/graphql" }]);
  });
});

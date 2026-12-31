/**
 * 连接测试（D6）：后端三项 items + 前端 stash-box 的拼装与三态口径。
 * 假 fetch 按 GraphQL 的 query 内容分流：runPluginOperation 走它自己的夹具，
 * stash-box 两条查询各回一份。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionTest, stashBoxChecks } from "../../../src/api/conn-test.ts";
import { setLocale } from "../../../src/core/i18n.ts";

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), query: body?.query ?? "", variables: body?.variables ?? null });
    return handler(body ?? {}, calls.length - 1);
  };
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete globalThis.fetch;
  setLocale("zh");
});

describe("stashBoxChecks", () => {
  it("有 Key 且本地有演员链接才算通过，并带上计数", async () => {
    setLocale("zh");
    stubFetch((body) => {
      if (body.query.includes("stashBoxes")) {
        return json({
          data: {
            configuration: {
              general: {
                stashBoxes: [
                  { name: "StashDB", endpoint: "https://stashdb.org/graphql", api_key: "k" },
                  { name: "JAVStash", endpoint: "https://javstash.org/graphql", api_key: "" },
                ],
              },
            },
          },
        });
      }
      return json({
        data: {
          findPerformers: {
            performers: [
              { stash_ids: [{ endpoint: "https://stashdb.org/graphql", stash_id: "a" }] },
              { stash_ids: [{ endpoint: "https://STASHDB.org/graphql", stash_id: "b" }] },
              { stash_ids: [{ endpoint: "https://javstash.org/graphql", stash_id: "c" }] },
            ],
          },
        },
      });
    });

    const items = await stashBoxChecks();
    expect(items.map((item) => item.key)).toEqual([
      "stashbox:https://stashdb.org/graphql",
      "stashbox:https://javstash.org/graphql",
    ]);
    // 端点大小写不同也算同一个 box
    expect(items[0].ok).toBe(true);
    expect(items[0].detail).toContain("2");
    // 缺 Key：不通过，但不给 hint（链接数够，问题在 Key 本身）
    expect(items[1].ok).toBe(false);
    expect(items[1].detail).toContain("缺少 API Key");
    expect(items[1].hint).toBe("");
  });

  it("没配 stash-box 时只回一条失败项并提示去哪配", async () => {
    setLocale("zh");
    stubFetch(() => json({ data: { configuration: { general: { stashBoxes: [] } } } }));
    const items = await stashBoxChecks();
    expect(items).toHaveLength(1);
    expect(items[0].ok).toBe(false);
    expect(items[0].hint).toContain("元数据提供者");
  });

  it("读不到 Stash 配置时折成一条失败项，不抛", async () => {
    setLocale("zh");
    stubFetch(() => json({ errors: [{ message: "boom" }] }));
    const items = await stashBoxChecks();
    expect(items[0].ok).toBe(false);
    expect(items[0].detail).toContain("读取 Stash 配置失败");
  });

  it("本地演员查询失败也不抛", async () => {
    setLocale("zh");
    stubFetch((body) => {
      if (body.query.includes("stashBoxes")) {
        return json({
          data: {
            configuration: {
              general: {
                stashBoxes: [
                  { name: "StashDB", endpoint: "https://stashdb.org/graphql", api_key: "k" },
                ],
              },
            },
          },
        });
      }
      return json({ errors: [{ message: "count failed" }] });
    });
    const items = await stashBoxChecks();
    expect(items[0].ok).toBe(false);
    expect(items[0].detail).toContain("统计本地演员失败");
  });
});

describe("connectionTest", () => {
  it("后端三项在前、stash-box 在后，保留后端给的 skip 状态", async () => {
    setLocale("zh");
    const calls = stubFetch((body) => {
      if (body.query.includes("runPluginOperation")) {
        return json({
          data: {
            runPluginOperation: {
              mode: "test",
              ok: false,
              items: [
                {
                  key: "jackett",
                  label: "Jackett",
                  ok: true,
                  detail: "jackett:9117 可达",
                  hint: "",
                },
                {
                  key: "qbittorrent",
                  label: "qBittorrent",
                  ok: true,
                  detail: "qb:8080 · qBittorrent v5",
                  hint: "",
                },
                {
                  key: "savePath",
                  label: "Downloader Save Path",
                  ok: true,
                  detail: "/downloads",
                  hint: "",
                },
                {
                  key: "stashPath",
                  label: "Stash-side Download Path",
                  ok: true,
                  state: "unknown",
                  detail: "/mnt/downloads",
                  hint: "qBittorrent 不在本机，无法验证下载器侧目录",
                },
                {
                  key: "pathMap",
                  label: "路径一致性",
                  ok: true,
                  state: "unknown",
                  detail: "下载器侧 /downloads → Stash 侧 /mnt/downloads",
                  hint: "两侧路径不同，确认挂载后指向同一份文件",
                },
                {
                  key: "whisparr",
                  label: "Whisparr",
                  ok: true,
                  state: "skip",
                  detail: "未配置（可选）",
                  hint: "填 URL 与 API Key",
                },
                {
                  key: "trailerProxy",
                  label: "Trailer Proxy",
                  ok: true,
                  state: "skip",
                  detail: "未配置（可选）",
                  hint: "填 HTTP/HTTPS 代理地址",
                },
              ],
            },
          },
        });
      }
      if (body.query.includes("stashBoxes")) {
        return json({
          data: {
            configuration: {
              general: {
                stashBoxes: [
                  { name: "StashDB", endpoint: "https://stashdb.org/graphql", api_key: "k" },
                ],
              },
            },
          },
        });
      }
      return json({ data: { findPerformers: { performers: [] } } });
    });

    const items = await connectionTest({
      recentDays: "",
      previewDays: "",
      indexerUrl: "http://jackett:9117",
      indexerApiKey: "k",
      netTimeout: "",
      downloaderType: "qbittorrent",
      downloaderUrl: "http://qb:8080",
      downloaderUsername: "u",
      downloaderPassword: "p",
      savePath: "/downloads",
      stashPath: "/mnt/downloads",
      pathProbe: false,
      whisparrUrl: "",
      whisparrApiKey: "",
      trailerProxy: "http://127.0.0.1:7890",
      preferredBox: "",
      codeDedupe: false,
      enableDiscoverPage: true,
    });

    expect(items.map((item) => item.key)).toEqual([
      "jackett",
      "qbittorrent",
      "savePath",
      "stashPath",
      "pathMap",
      "whisparr",
      "trailerProxy",
      "stashbox:https://stashdb.org/graphql",
    ]);
    expect(items[3].state).toBe("unknown");
    expect(items[4].state).toBe("unknown");
    expect(items[5].state).toBe("skip");
    // 没有演员链接到这个 box：不算通过，并说明发现页看不到它的数据
    expect(items[7].ok).toBe(false);
    expect(items[7].hint).toContain("发现页");

    const op = calls[0].variables.a;
    expect(op.mode).toBe("test");
    expect(op.downloaderUrl).toBe("http://qb:8080");
    expect(op.savePath).toBe("/downloads");
    expect(op.stashPath).toBe("/mnt/downloads");
    expect(op.trailerProxy).toBe("http://127.0.0.1:7890");
    expect(op.lang).toBe("zh");
  });
});

describe("stash-box 缺名字时的 label", () => {
  it("回落到源站主机名（原版 _host_of：去协议与 /graphql）", async () => {
    setLocale("zh");
    stubFetch((body) => {
      if (body.query.includes("stashBoxes")) {
        return json({
          data: {
            configuration: {
              general: {
                stashBoxes: [
                  { name: null, endpoint: "https://theporndb.net/graphql", api_key: "k" },
                ],
              },
            },
          },
        });
      }
      return json({
        data: {
          findPerformers: {
            performers: [
              { stash_ids: [{ endpoint: "https://theporndb.net/graphql", stash_id: "x" }] },
            ],
          },
        },
      });
    });
    const items = await stashBoxChecks();
    expect(items[0].label).toBe("theporndb.net");
  });
});

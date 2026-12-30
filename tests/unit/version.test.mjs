import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DIST, ROOT, SRC_MANIFEST, packageReadme, readVersion, runBuild } from "../../build.mjs";

/** 与旧实现 v2.10.1 的 settings 键名逐个对齐，少一个都算破坏兼容 */
const SETTINGS_KEYS = [
  "recentDays",
  "previewDays",
  "downloaderType",
  "downloaderUrl",
  "downloaderUsername",
  "downloaderPassword",
  "whisparrUrl",
  "whisparrApiKey",
  "preferredBox",
  "codeDedupe",
  "enableDiscoverPage",
  // 补档（SceneBackfill 并入）：与 3.0 共用 downloader*/whisparr* 同名项，下列为补档自有键
  // Fill Mode（原 pipeline）已移到发现页设置 → 补档 → backfill/settings.json
  "indexer",
  "indexerUrl",
  "indexerApiKey",
  "netTimeout",
  "whisparrStashRoot",
  "savePath",
  "stashPath",
  "saveBackfillMeta",
  "sceneTrailerEnabled",
  "sceneShotsEnabled",
  "trailerProxy",
];

describe("插件清单", () => {
  it("version 取自 src/plugin/stashDiscover.yml", async () => {
    const version = await readVersion();
    expect(version).toMatch(/^\d+\.\d+\.\d+(-rc\d+)?$/);
  });

  it("settings 键名与旧实现一致", async () => {
    const text = await readFile(SRC_MANIFEST, "utf8");
    const block = text.match(/^settings:\n([\s\S]*?)(?=^\S)/m)?.[1] ?? "";
    const keys = [...block.matchAll(/^ {2}([A-Za-z]\w*):$/gm)].map((m) => m[1]);
    expect(keys.sort()).toEqual([...SETTINGS_KEYS].sort());
  });
});

describe("包内 README", () => {
  it("图片地址改为 GitHub 绝对地址", () => {
    const out = packageReadme(
      '![Overview](docs/screenshots/en/overview.jpg)\n<img src="docs/screenshots/en/narrow-overview.jpg" width="240">',
    );
    expect(out).toContain(
      "![Overview](https://raw.githubusercontent.com/k6cc/stashDiscover/main/docs/screenshots/en/overview.jpg)",
    );
    expect(out).toContain(
      '<img src="https://raw.githubusercontent.com/k6cc/stashDiscover/main/docs/screenshots/en/narrow-overview.jpg" width="240">',
    );
    expect(out).not.toContain("](docs/screenshots/en/");
    expect(out).not.toContain('src="docs/screenshots/en/');
  });
});

describe("构建产物", () => {
  it("bundle 的 PLUGIN_VERSION 等于清单 version", async () => {
    const version = await runBuild();
    expect(path.isAbsolute(DIST)).toBe(true);
    expect(path.dirname(DIST)).toBe(ROOT);

    const bundle = await readFile(path.join(DIST, "stashDiscover.js"), "utf8");
    expect(bundle).toContain(`var PLUGIN_VERSION = "${version}";`);
  });

  it("dist 顶层只有必需件 + 许可文件 + backend/（+ assets/），且不含禁止项", async () => {
    await runBuild();
    const top = (await readdir(DIST)).sort();
    const required = [
      "stashDiscover.css",
      "stashDiscover.js",
      "stashDiscover.py",
      "stashDiscover.yml",
    ];
    for (const name of required) expect(top).toContain(name);
    for (const name of ["LICENSE", "NOTICE"]) expect(top).toContain(name);
    for (const name of top) {
      expect([...required, "LICENSE", "NOTICE", "backend", "assets"]).toContain(name);
    }
    expect(top).not.toContain("__pycache__");
  });
});

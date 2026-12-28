/**
 * 把 dist/ 打成 stashDiscover-vX.Y.Z.zip：扁平结构，manifest 在根，可直接装。
 * 包内根目录附一份英文版 README.md（内容取自 README.en.md，图片地址转为 GitHub 绝对地址）
 * 以及 build 产出的 LICENSE / NOTICE。
 * 先跑一次 build，避免把旧产物打进包。
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import { DIST, ROOT, listDistFiles, packageReadme, runBuild } from "../build.mjs";

const PLUGIN_ID = "stashDiscover";

async function main() {
  const version = await runBuild();

  const files = await listDistFiles();
  const entries = {};
  for (const rel of files) {
    entries[rel] = new Uint8Array(await readFile(path.join(DIST, rel)));
  }
  const readme = packageReadme(await readFile(path.join(ROOT, "README.en.md"), "utf8"));
  entries["README.md"] = new TextEncoder().encode(readme);

  const out = path.join(ROOT, `${PLUGIN_ID}-v${version}.zip`);
  await writeFile(out, zipSync(entries, { level: 9 }));
  console.log(
    `[ok] ${path.basename(out)}（${Object.keys(entries).length} 个文件，扁平结构，含英文 README.md 与许可文件）`,
  );
}

main().catch((err) => {
  console.error(`[x] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

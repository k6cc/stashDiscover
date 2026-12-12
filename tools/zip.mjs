/**
 * 把 dist/ 打成 stashDiscover-vX.Y.Z.zip：扁平结构，manifest 在根，可直接装。
 * 先跑一次 build，避免把旧产物打进包。
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import { DIST, ROOT, runBuild } from "../build.mjs";

const PLUGIN_ID = "stashDiscover";
const DIST_FILES = [`${PLUGIN_ID}.yml`, `${PLUGIN_ID}.js`, `${PLUGIN_ID}.css`, `${PLUGIN_ID}.py`];

async function main() {
  const version = await runBuild();

  const entries = {};
  for (const name of DIST_FILES) {
    entries[name] = new Uint8Array(await readFile(path.join(DIST, name)));
  }

  const out = path.join(ROOT, `${PLUGIN_ID}-v${version}.zip`);
  await writeFile(out, zipSync(entries, { level: 9 }));
  console.log(`[ok] ${path.basename(out)}（${DIST_FILES.length} 个文件，扁平结构）`);
}

main().catch((err) => {
  console.error(`[x] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

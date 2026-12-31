/** API 合规防回归：浏览器不再直连源站，所有源站请求走插件后端统一查询网关。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

describe("API 合规守卫", () => {
  it("box.ts / tpdb.ts 不直接调用 fetch 或旧传输层", () => {
    for (const file of ["src/api/box.ts", "src/api/tpdb.ts"]) {
      const text = read(file);
      expect(text).not.toMatch(/\bfetch\s*\(/);
      expect(text).not.toContain("requestJson");
      expect(text).not.toContain("XMLHttpRequest");
      expect(text).toContain("callSourceOp");
    }
  });

  it("取数上下文不再保留浏览器侧限流/直连字段", () => {
    const context = read("src/api/context.ts");
    const transport = read("src/api/transport.ts");
    expect(context).not.toContain("SourceGate");
    expect(context).not.toContain("RequestLimiter");
    expect(context).not.toContain("fetchImpl");
    expect(transport).not.toContain("requestJson");
    expect(transport).not.toContain("SourceGate");
  });

  it("后端统一网关带真实 UA、保持 StashDB 60 与 TPDB 1.1s 下限且不使用 searchScenes", () => {
    const backend = read("backend/stashDiscover.py");
    expect(backend).toContain('SYNC_BOX_UA = "stashDiscover/" + read_version()');
    expect(backend).toContain('"User-Agent": SYNC_BOX_UA');
    expect(backend).toContain("STASHDB_HARD_CAP_RPM = 60");
    expect(backend).toContain("TPDB_REST_GAP = 1.1");
    expect(backend).toContain("TPDB_RPM_CAP = int(60.0 / TPDB_REST_GAP)");
    expect(backend).toContain("def do_box_gql");
    expect(backend).toContain("def do_tpdb_get");
    expect(backend).not.toContain("searchScenes");
  });
});

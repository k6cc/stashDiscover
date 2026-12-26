/**
 * 纯逻辑：双语、错误分类、设置归一化、视图 id 与 ?view= 解析。
 * 全部可脱离浏览器跑 —— 只有 shell.ts 的 viewFromSearch 需要 import，
 * 它本身不碰 DOM。
 */
import { describe, expect, it } from "vitest";
import {
  classifyError,
  errorMessage,
  errorSeverity,
  rateLimitMessage,
  AppError,
} from "../../src/core/errors";
import { isZh, setLocale, tc } from "../../src/core/i18n";
import { DEFAULT_SETTINGS, normalizeSettings, toBool } from "../../src/core/settings";
import { DEFAULT_MEDIA_CONFIG, normalizeMediaConfig } from "../../src/domain/media";
import { viewFromSearch } from "../../src/ui/page/shell";
import { VIEWS, isViewId } from "../../src/ui/page/views";

describe("双语", () => {
  it("zh 走中文、en 走英文", () => {
    setLocale("zh-CN");
    expect(isZh()).toBe(true);
    expect(tc("发现", "Discover")).toBe("发现");

    setLocale("en-US");
    expect(isZh()).toBe(false);
    expect(tc("发现", "Discover")).toBe("Discover");
  });

  it("locale 没初始化时退回英文（不把中文漏进英文界面）", () => {
    setLocale("");
    expect(tc("发现", "Discover")).toBe("Discover");
  });
});

describe("错误分类", () => {
  it("带分类的错误原样透出", () => {
    expect(classifyError(new AppError("rate-limit", "x"))).toBe("rate-limit");
  });

  it("HTTP 状态码按类归", () => {
    expect(classifyError({ status: 401 })).toBe("auth");
    expect(classifyError({ status: 403 })).toBe("auth");
    expect(classifyError({ status: 429 })).toBe("rate-limit");
    // 其它非 2xx：源站拒绝（原版 blocked），不是网络层也不是泛泛的 source
    expect(classifyError({ status: 500 })).toBe("blocked");
    expect(classifyError({ status: 404 })).toBe("blocked");
  });

  it("接口报错 / 坏响应分开归（原版 graphql / parse）", () => {
    expect(classifyError(new Error("graphql: boom"))).toBe("graphql");
    expect(classifyError(new Error("non-JSON response"))).toBe("parse");
    expect(classifyError(new AppError("parse", "non-JSON response"))).toBe("parse");
  });

  it("严重度排序与原版 mergeErr 一致", () => {
    expect(errorSeverity("auth")).toBeGreaterThan(errorSeverity("rate-limit"));
    expect(errorSeverity("rate-limit")).toBeGreaterThan(errorSeverity("blocked"));
    expect(errorSeverity("blocked")).toBeGreaterThan(errorSeverity("graphql"));
    expect(errorSeverity("graphql")).toBeGreaterThan(errorSeverity("parse"));
    expect(errorSeverity("parse")).toBe(errorSeverity("timeout"));
    expect(errorSeverity("timeout")).toBeGreaterThan(errorSeverity("unreachable"));
    expect(errorSeverity("unreachable")).toBeGreaterThan(errorSeverity("unknown"));
  });

  it("连不上与超时分开", () => {
    expect(classifyError(new TypeError("Failed to fetch"))).toBe("unreachable");
    expect(classifyError({ name: "AbortError" })).toBe("timeout");
    expect(classifyError(new Error("request timed out"))).toBe("timeout");
  });

  it("三类主文案互不相同，且跟着语言走", () => {
    setLocale("zh-CN");
    const zh = ["unreachable", "source", "rate-limit"].map((kind) => errorMessage(kind));
    expect(new Set(zh).size).toBe(3);
    expect(zh[2]).toContain("限流");

    setLocale("en-US");
    const en = ["unreachable", "source", "rate-limit"].map((kind) => errorMessage(kind));
    expect(new Set(en).size).toBe(3);
    expect(en[2]).toMatch(/rate limiting/i);
  });
});

describe("设置归一化", () => {
  it("预告片 / 剧照 / 持久缓存 / 开启预取默认关，总闸默认开", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({})).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({}).enableDiscoverPage).toBe(true);
    expect(normalizeSettings({}).sceneTrailerEnabled).toBe(false);
    expect(normalizeSettings({}).sceneShotsEnabled).toBe(false);
    expect(DEFAULT_MEDIA_CONFIG.persistent).toBe(false);
    expect(DEFAULT_MEDIA_CONFIG.prefetchEnabled).toBe(false);
    expect(normalizeMediaConfig({}).persistent).toBe(false);
    expect(normalizeMediaConfig({}).prefetchEnabled).toBe(false);
  });

  it("布尔既认 Boolean 也认字符串（Stash 版本差异）", () => {
    expect(normalizeSettings({ codeDedupe: true }).codeDedupe).toBe(true);
    expect(normalizeSettings({ codeDedupe: "true" }).codeDedupe).toBe(true);
    expect(normalizeSettings({ codeDedupe: "false" }).codeDedupe).toBe(false);
    expect(normalizeSettings({ enableDiscoverPage: "false" }).enableDiscoverPage).toBe(false);
    expect(toBool(undefined, true)).toBe(true);
    expect(toBool("0", true)).toBe(false);
  });

  it("字符串项原样保留，未知键不进来", () => {
    const settings = normalizeSettings({ recentDays: "30", preferredBox: "javstash", nope: 1 });
    expect(settings.recentDays).toBe("30");
    expect(settings.preferredBox).toBe("javstash");
    expect(Object.hasOwn(settings, "nope")).toBe(false);
  });

  it("预告片代理默认空并去掉首尾空白", () => {
    expect(DEFAULT_SETTINGS.trailerProxy).toBe("");
    expect(normalizeSettings({}).trailerProxy).toBe("");
    expect(normalizeSettings({ trailerProxy: "  http://127.0.0.1:7890  " }).trailerProxy).toBe(
      "http://127.0.0.1:7890",
    );
  });

  it("旧版 jackett* 字段回退到合并后的 Indexer / Network Timeout", () => {
    const legacy = normalizeSettings({
      jackettUrl: "http://jackett:9117",
      jackettApiKey: "old-key",
      jackettTimeout: "90",
    });
    expect(legacy.indexerUrl).toBe("http://jackett:9117");
    expect(legacy.indexerApiKey).toBe("old-key");
    expect(legacy.netTimeout).toBe("90");
    expect(legacy.indexer).toBe("jackett");
    // 新字段有值时优先用新值
    const merged = normalizeSettings({
      jackettUrl: "http://old:9117",
      indexerUrl: "http://prowlarr:9696",
      indexer: "prowlarr",
      indexerApiKey: "new-key",
      netTimeout: "60",
    });
    expect(merged.indexerUrl).toBe("http://prowlarr:9696");
    expect(merged.indexerApiKey).toBe("new-key");
    expect(merged.netTimeout).toBe("60");
    expect(merged.indexer).toBe("prowlarr");
    expect(Object.hasOwn(merged, "jackettUrl")).toBe(false);
  });
});

describe("限流文案", () => {
  it("有 Retry-After 时带秒数，没有时给通用句", () => {
    setLocale("zh-CN");
    expect(rateLimitMessage(new AppError("rate-limit", "x", { retryAfterMs: 7000 }))).toBe(
      "被限流，7 秒后重试",
    );
    expect(rateLimitMessage(new AppError("rate-limit", "x"))).toBe("被限流，稍后重试");
    expect(rateLimitMessage(new AppError("timeout", "x"))).toBe(errorMessage("timeout"));
  });
});

describe("视图与 ?view=", () => {
  it("内容视图 + 设置，补档在设置左侧", () => {
    expect(VIEWS.map((view) => view.id)).toEqual([
      "overview",
      "follow",
      "latest",
      "trending",
      "performers",
      "studios",
      "backfill",
      "settings",
    ]);
    expect(isViewId("settings")).toBe(true);
    expect(isViewId("backfill")).toBe(true);
    expect(viewFromSearch("?view=backfill")).toBe("backfill");
    expect(viewFromSearch("?view=settings")).toBe("settings");
  });

  it("只认白名单里的 view，其它值当没写", () => {
    expect(viewFromSearch("?view=trending")).toBe("trending");
    expect(viewFromSearch("?a=1&view=Follow")).toBe("follow");
    expect(viewFromSearch("?view=nope")).toBeNull();
    expect(viewFromSearch("")).toBeNull();
  });
});

/** 媒体配置 / 预取名单纯逻辑 */
import { describe, expect, it } from "vitest";
import {
  buildPrefetchList,
  DEFAULT_MEDIA_CONFIG,
  formatBytes,
  normalizeMediaConfig,
  prefetchSignature,
} from "../../../src/domain/media";

function scene(host, id, urls = []) {
  return { host, id, title: id, images: [], urls: urls.map((url) => ({ url })) };
}

describe("媒体配置归一化", () => {
  it("缺省值：短时 512MB / 持久 4GB / 缓存时效 30 天 / 预取关 / 5 个来源各 24 / 工作室仅未读 / 间隔 5s", () => {
    const config = normalizeMediaConfig(null);
    expect(config).toEqual(DEFAULT_MEDIA_CONFIG);
    expect(config.persistent).toBe(false);
    expect(config.shortLimitMb).toBe(512);
    expect(config.persistentLimitMb).toBe(4096);
    expect(config.cacheTtlDays).toBe(30);
    expect(config.prefetchEnabled).toBe(false);
    expect(config.prefetchDownload).toBe(false);
    expect(config.prefetchSourceLatest).toBe(true);
    expect(config.prefetchSourceTrending).toBe(true);
    expect(config.prefetchSourcePreview).toBe(true);
    expect(config.prefetchSourceStudios).toBe(true);
    expect(config.prefetchSourceFollow).toBe(true);
    expect(config.prefetchLimitLatest).toBe(24);
    expect(config.prefetchLimitTrending).toBe(24);
    expect(config.prefetchLimitPreview).toBe(24);
    expect(config.prefetchLimitStudios).toBe(24);
    expect(config.prefetchLimitFollow).toBe(24);
    expect(config.followScope).toBe("unread");
    expect(config.studioScope).toBe("unread");
    expect(config.prefetchIntervalSec).toBe(5);
  });

  it("钳制越界数字与非法枚举", () => {
    const config = normalizeMediaConfig({
      persistent: true,
      shortLimitMb: 1,
      persistentLimitMb: 999999999,
      cacheTtlDays: 999,
      prefetchEnabled: true,
      prefetchDownload: true,
      followScope: "weird",
      studioScope: "weird",
      prefetchLimitLatest: 999,
      prefetchLimitTrending: 0,
      prefetchIntervalSec: 0,
      prefetchSourceLatest: false,
    });
    expect(config.persistent).toBe(true);
    expect(config.shortLimitMb).toBe(64);
    expect(config.persistentLimitMb).toBe(65536);
    expect(config.cacheTtlDays).toBe(365);
    expect(normalizeMediaConfig({ cacheTtlDays: 0 }).cacheTtlDays).toBe(1);
    expect(config.followScope).toBe("unread");
    expect(normalizeMediaConfig({ followScope: "all" }).followScope).toBe("all");
    expect(config.studioScope).toBe("unread");
    expect(normalizeMediaConfig({ studioScope: "list" }).studioScope).toBe("list");
    expect(normalizeMediaConfig({ studioScope: "all" }).studioScope).toBe("all");
    expect(config.prefetchLimitLatest).toBe(200);
    expect(config.prefetchLimitTrending).toBe(1);
    expect(config.prefetchIntervalSec).toBe(1);
    expect(config.prefetchSourceLatest).toBe(false);
    expect(config.prefetchSourceTrending).toBe(true);
    expect(config.prefetchSourceFollow).toBe(true);
    expect(config.prefetchDownload).toBe(true);
  });

  it("旧配置的单总览开关与单上限回退为 4 个总览来源的缺省值", () => {
    const config = normalizeMediaConfig({ prefetchSourceOverview: false, prefetchLimit: 33 });
    expect(config.prefetchSourceLatest).toBe(false);
    expect(config.prefetchSourceTrending).toBe(false);
    expect(config.prefetchSourcePreview).toBe(false);
    expect(config.prefetchSourceStudios).toBe(false);
    expect(config.prefetchSourceFollow).toBe(true);
    expect(config.prefetchLimitLatest).toBe(33);
    expect(config.prefetchLimitTrending).toBe(33);
    expect(config.prefetchLimitPreview).toBe(33);
    expect(config.prefetchLimitStudios).toBe(33);
    expect(config.prefetchLimitFollow).toBe(33);
  });
});

describe("预取名单", () => {
  const config = {
    ...DEFAULT_MEDIA_CONFIG,
    prefetchLimitLatest: 2,
    prefetchLimitTrending: 1,
    prefetchLimitPreview: 1,
    prefetchLimitStudios: 1,
    prefetchLimitFollow: 2,
  };

  it("五个来源按各自上限取数并跨来源去重", () => {
    const latest = [scene("h", "1"), scene("h", "2"), scene("h", "3")];
    const trending = [scene("h", "2"), scene("h", "4")];
    const preview = [scene("h", "5")];
    const studios = [scene("h", "1"), scene("h", "6")];
    const follow = [scene("h", "2"), scene("h", "7"), scene("h", "8")];
    const items = buildPrefetchList({ latest, trending, preview, studios, follow, config });
    expect(items.map((item) => item.scene_id)).toEqual(["1", "2", "4", "5", "6", "7", "8"]);
  });

  it("来源开关关闭时不取对应来源", () => {
    const items = buildPrefetchList({
      latest: [scene("h", "1")],
      trending: [scene("h", "2")],
      preview: [scene("h", "3")],
      studios: [scene("h", "4")],
      follow: [scene("h", "5", ["https://a/5"])],
      config: {
        ...config,
        prefetchSourceLatest: false,
        prefetchSourceTrending: false,
        prefetchSourcePreview: false,
        prefetchSourceStudios: false,
      },
    });
    expect(items).toHaveLength(1);
    expect(items[0].scene_id).toBe("5");
    expect(items[0].links).toEqual(["https://a/5"]);
  });

  it("签名随配置和名单顺序变化", () => {
    const list = {
      latest: [scene("h", "1")],
      trending: [scene("h", "2")],
      preview: [scene("h", "3")],
      studios: [scene("h", "4")],
      follow: [scene("h", "5")],
    };
    const items = buildPrefetchList({ ...list, config });
    const a = prefetchSignature(config, items);
    const b = prefetchSignature({ ...config, followScope: "all" }, items);
    const c = prefetchSignature({ ...config, studioScope: "list" }, items);
    const d = prefetchSignature({ ...config, prefetchLimitTrending: 7 }, items);
    const e = prefetchSignature({ ...config, prefetchDownload: true }, items);
    const f = prefetchSignature(config, items.slice().reverse());
    expect(new Set([a, b, c, d, e, f]).size).toBe(6);
  });
});

describe("容量显示", () => {
  it("按 B / KB / MB / GB 格式化", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512 * 1024 * 1024)).toBe("512.0 MB");
    expect(formatBytes(4 * 1024 * 1024 * 1024)).toBe("4.00 GB");
  });
});

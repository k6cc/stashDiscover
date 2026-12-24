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
  it("缺省值：短时 512MB / 持久 4GB / 缓存时效 30 天 / 预取关 / 关注仅未读 / 上限 24 / 间隔 5s", () => {
    const config = normalizeMediaConfig(null);
    expect(config).toEqual(DEFAULT_MEDIA_CONFIG);
    expect(config.persistent).toBe(false);
    expect(config.shortLimitMb).toBe(512);
    expect(config.persistentLimitMb).toBe(4096);
    expect(config.cacheTtlDays).toBe(30);
    expect(config.prefetchEnabled).toBe(false);
    expect(config.prefetchDownload).toBe(false);
    expect(config.followScope).toBe("unread");
    expect(config.prefetchLimit).toBe(24);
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
      prefetchLimit: 999,
      prefetchIntervalSec: 0,
      prefetchSourceOverview: false,
    });
    expect(config.persistent).toBe(true);
    expect(config.shortLimitMb).toBe(64);
    expect(config.persistentLimitMb).toBe(65536);
    expect(config.cacheTtlDays).toBe(365);
    expect(normalizeMediaConfig({ cacheTtlDays: 0 }).cacheTtlDays).toBe(1);
    expect(config.followScope).toBe("unread");
    expect(normalizeMediaConfig({ followScope: "all" }).followScope).toBe("all");
    expect(config.prefetchLimit).toBe(200);
    expect(config.prefetchIntervalSec).toBe(1);
    expect(config.prefetchSourceOverview).toBe(false);
    expect(config.prefetchSourceFollow).toBe(true);
    expect(config.prefetchDownload).toBe(true);
  });
});

describe("预取名单", () => {
  const config = { ...DEFAULT_MEDIA_CONFIG, prefetchLimit: 2 };

  it("总览在前、关注在后；跨来源去重；每个来源独立上限", () => {
    const overview = [scene("h", "1"), scene("h", "2"), scene("h", "3")];
    const follow = [scene("h", "2"), scene("h", "4"), scene("h", "5")];
    const items = buildPrefetchList({ overview, follow, config });
    expect(items.map((item) => item.scene_id)).toEqual(["1", "2", "4", "5"]);
  });

  it("来源开关关闭时不取对应来源", () => {
    const overview = [scene("h", "1")];
    const follow = [scene("h", "2", ["https://a/2"])];
    const items = buildPrefetchList({
      overview,
      follow,
      config: { ...config, prefetchSourceOverview: false },
    });
    expect(items).toHaveLength(1);
    expect(items[0].scene_id).toBe("2");
    expect(items[0].links).toEqual(["https://a/2"]);
  });

  it("签名随配置和名单顺序变化", () => {
    const items = buildPrefetchList({
      overview: [scene("h", "1")],
      follow: [scene("h", "2")],
      config,
    });
    const a = prefetchSignature(config, items);
    const b = prefetchSignature({ ...config, followScope: "all" }, items);
    const c = prefetchSignature(config, items.slice().reverse());
    const d = prefetchSignature({ ...config, prefetchDownload: true }, items);
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
  });
});

describe("容量显示", () => {
  it("按 B / KB / MB / GB 格式化", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512 * 1024 * 1024)).toBe("512.0 MB");
    expect(formatBytes(4 * 1024 * 1024 * 1024)).toBe("4.00 GB");
  });
});

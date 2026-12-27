import { describe, expect, it } from "vitest";
import { setLocale } from "../../../src/core/i18n.ts";
import { subscribeBtnTitle } from "../../../src/ui/components/import-btn.ts";

describe("订阅按钮提示", () => {
  it("默认只入补档队列；开启预创建后提示同时创建库场景", () => {
    setLocale("zh");
    expect(subscribeBtnTitle(false)).toBe("订阅到补档，默认只入补档队列");
    expect(subscribeBtnTitle(true)).toBe("订阅到补档，同时创建库场景");
    setLocale("en");
    expect(subscribeBtnTitle(false)).toBe("Subscribe to Backfill (queue only by default)");
    expect(subscribeBtnTitle(true)).toBe("Subscribe to Backfill and create a library scene");
  });
});

/** 演员入库字段映射：枚举显示、三围/从业期拼装、别名拆分、创建/补全写入体 */
import { describe, expect, it } from "vitest";
import {
  buildPerformerCreateInput,
  buildPerformerUpdateInput,
  performerFieldText,
  performerFieldValues,
  performerHasValue,
  performerImageFieldText,
} from "../../../src/domain/performer-import";

const detail = {
  name: "Test",
  gender: "FEMALE",
  birth_date: "1990-01-02",
  death_date: "",
  country: "JP",
  ethnicity: "MIDDLE_EASTERN",
  hair_color: "BLACK",
  eye_color: "",
  height: "168cm",
  band_size: 88,
  cup_size: "F",
  waist_size: 60,
  hip_size: 90,
  career_start_year: 2010,
  career_end_year: 2020,
  tattoos: [{ location: "arm", description: "rose" }],
  piercings: [{ location: "ear" }],
  aliases: ["An Mitsumi, 蜜美杏", "a"],
  urls: [{ url: "https://www.example.com/a" }, { url: "https://www.example.com/a" }],
  images: [{ url: "https://img/1.jpg" }],
};

describe("字段映射", () => {
  it("枚举 → 显示串；身高取数值；空值不写", () => {
    const values = performerFieldValues(detail);
    expect(values.ethnicity).toBe("Middle Eastern");
    expect(values.hair_color).toBe("Black");
    expect(values.eye_color).toBe("");
    expect(values.height_cm).toBe(168);
  });

  it("三围 / 从业期 / 身体改造按原版口径拼", () => {
    const values = performerFieldValues(detail);
    expect(values.measurements).toBe("88F-60-90");
    expect(values.career_length).toBe("2010 - 2020");
    expect(values.tattoos).toBe("arm: rose");
    expect(values.piercings).toBe("ear");
  });

  it("别名按逗号/顿号拆开并对大小写去重；链接去重", () => {
    const values = performerFieldValues(detail);
    expect(values.aliases).toEqual(["An Mitsumi", "蜜美杏", "a"]);
    expect(values.urls).toEqual(["https://www.example.com/a"]);
  });

  it("展示文案：性别本地化、身高带 cm、链接只留域名", () => {
    expect(performerFieldText("gender", "FEMALE")).not.toBe("");
    expect(performerFieldText("height_cm", 168)).toBe("168 cm");
    expect(performerFieldText("urls", ["https://www.example.com/a"])).toBe("example.com");
  });

  it("头像字段：域名后附当前选用第几张 / 总张数", () => {
    expect(performerImageFieldText("https://www.example.com/a.jpg", 5, 12)).toBe(
      "example.com · 6 / 12",
    );
    expect(performerImageFieldText("https://www.example.com/a.jpg", 0, 0)).toBe("example.com");
    expect(performerImageFieldText("https://www.example.com/a.jpg", 12, 12)).toBe("example.com");
  });

  it("空值判定", () => {
    expect(performerHasValue("")).toBe(false);
    expect(performerHasValue([])).toBe(false);
    expect(performerHasValue("x")).toBe(true);
    expect(performerHasValue(0)).toBe(true);
  });
});

describe("创建写入体", () => {
  const values = performerFieldValues(detail);

  it("只写勾选的字段，名字为空时兜底「未知演员」", () => {
    const input = buildPerformerCreateInput(
      values,
      { gender: true, height_cm: true, aliases: true },
      { endpoint: "https://javstash.org/graphql", stashId: "p1", name: "  ", image: "" },
    );
    expect(input.name).toBe("Unknown");
    expect(input.stash_ids).toEqual([{ endpoint: "https://javstash.org/graphql", stash_id: "p1" }]);
    expect(input.gender).toBe("FEMALE");
    expect(input.height_cm).toBe(168);
    expect(input.alias_list).toEqual(["An Mitsumi", "蜜美杏", "a"]);
    expect(input.country).toBeUndefined();
    expect(input.image).toBeUndefined();
  });

  it("勾了头像且源上有图才写 image", () => {
    const input = buildPerformerCreateInput(
      values,
      { image: true },
      {
        endpoint: "ep",
        stashId: "p1",
        name: "N",
        image: "https://img/1.jpg",
      },
    );
    expect(input.image).toBe("https://img/1.jpg");
  });
});

describe("关联补全写入体", () => {
  const values = performerFieldValues(detail);

  it("本地已有值不覆盖，只补空字段", () => {
    const input = buildPerformerUpdateInput(
      { gender: "MALE", country: "", ethnicity: "Asian" },
      values,
      { gender: true, country: true, ethnicity: true },
      { image: "" },
    );
    expect(input.gender).toBeUndefined();
    expect(input.country).toBe("JP");
    expect(input.ethnicity).toBeUndefined();
  });

  it("别名 / 链接取并集；本地已有自定义头像时不改图", () => {
    const input = buildPerformerUpdateInput(
      {
        aliases: ["Local"],
        urls: ["https://local.example/x"],
        image_path: "/data/123abc",
      },
      values,
      { aliases: true, urls: true, image: true },
      { image: "https://img/1.jpg" },
    );
    expect(input.alias_list).toEqual(["Local", "An Mitsumi", "蜜美杏", "a"]);
    expect(input.urls).toEqual(["https://local.example/x", "https://www.example.com/a"]);
    expect(input.image).toBeUndefined();
  });

  it("默认图（default=true）可以被源头像替换", () => {
    const input = buildPerformerUpdateInput(
      { image_path: "/data/default=true" },
      values,
      { image: true },
      { image: "https://img/1.jpg" },
    );
    expect(input.image).toBe("https://img/1.jpg");
  });
});

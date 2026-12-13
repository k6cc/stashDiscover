/** 标签规则：三态循环、any/all、面板计数与排序、排除优先 */
import { describe, expect, it } from "vitest";
import {
  activeTagCount,
  clearTags,
  collectTags,
  cycleTag,
  isTagActive,
  newTagRules,
  setTagsAll,
  sourceTagPlan,
  tagKey,
  tagMatches,
  tagState,
} from "../../../src/domain/tags";

describe("三态循环", () => {
  it("未选 → 必须有 → 排除 → 未选", () => {
    let rules = newTagRules();
    expect(tagState(rules, "巨乳")).toBe("");

    rules = cycleTag(rules, "巨乳");
    expect(tagState(rules, "巨乳")).toBe("inc");

    rules = cycleTag(rules, "巨乳");
    expect(tagState(rules, "巨乳")).toBe("exc");

    rules = cycleTag(rules, "巨乳");
    expect(tagState(rules, "巨乳")).toBe("");
    expect(activeTagCount(rules)).toBe(0);
  });

  it("不修改传入对象（同一份规则可安全跨重绘）", () => {
    const rules = newTagRules();
    const next = cycleTag(rules, "Tag A");
    expect(activeTagCount(rules)).toBe(0);
    expect(activeTagCount(next)).toBe(1);
  });

  it("键去空白 + 小写；显示名保留原写法", () => {
    const rules = cycleTag(newTagRules(), "  Tag A  ");
    expect(tagKey("  Tag A ")).toBe("tag a");
    expect(rules.inc["tag a"]).toBe("Tag A");
    expect(tagState(rules, "TAG A")).toBe("inc");
    expect(tagState(rules, "   ")).toBe("");
  });
});

describe("匹配", () => {
  it("没有规则时全部通过", () => {
    expect(tagMatches(["任意"], newTagRules())).toBe(true);
    expect(isTagActive(newTagRules())).toBe(false);
  });

  it("排除优先：命中排除标签直接失败", () => {
    let rules = cycleTag(newTagRules(), "ab");
    rules = cycleTag(rules, "cd");
    rules = cycleTag(rules, "cd"); // cd → 排除
    expect(rules.exc.cd).toBe("cd");
    expect(tagMatches(["ab", "cd"], rules)).toBe(false);
    expect(tagMatches(["ab"], rules)).toBe(true);
  });

  it("默认 any：命中任一个必须有即可", () => {
    let rules = cycleTag(newTagRules(), "ab");
    rules = cycleTag(rules, "ef");
    expect(tagMatches(["ef", "zz"], rules)).toBe(true);
    expect(tagMatches(["zz"], rules)).toBe(false);
  });

  it("all：必须全部具备", () => {
    let rules = cycleTag(newTagRules(), "ab");
    rules = cycleTag(rules, "ef");
    rules = setTagsAll(rules, true);
    expect(tagMatches(["ab"], rules)).toBe(false);
    expect(tagMatches(["ab", "ef"], rules)).toBe(true);
  });

  it("只有排除、没有必须有：没踩到排除就算通过", () => {
    let rules = cycleTag(newTagRules(), "ab");
    rules = cycleTag(rules, "ab"); // → 排除
    expect(tagMatches([], rules)).toBe(true);
    expect(tagMatches(["ab"], rules)).toBe(false);
  });

  it("清空只清标签，不动 all 开关", () => {
    let rules = setTagsAll(cycleTag(newTagRules(), "ab"), true);
    rules = clearTags(rules);
    expect(activeTagCount(rules)).toBe(0);
    expect(rules.all).toBe(true);
  });
});

describe("面板列表", () => {
  it("按出现次数降序，同数按名字", () => {
    const options = collectTags([["B", "A"], ["A"], ["C"]], newTagRules());
    expect(options.map((o) => [o.name, o.count])).toEqual([
      ["A", 2],
      ["B", 1],
      ["C", 1],
    ]);
  });

  it("同一场景重复标签只算一次；大小写并列时保留先出现的写法", () => {
    const options = collectTags([["Tag A", "tag a"], ["tag a"], ["Tags"]], newTagRules());
    const tagA = options.find((o) => o.key === "tag a");
    expect(tagA?.count).toBe(2);
    // 同一场景里两种写法各出现一次（第二处被去重吃掉），并列时取先出现的
    expect(tagA?.name).toBe("Tag A");
  });

  it("已选但当前列表没有的标签排最前（计数 0），否则取消不掉", () => {
    const rules = cycleTag(newTagRules(), "消失的标签");
    const options = collectTags([["A", "B"]], rules);
    expect(options[0]).toMatchObject({ name: "消失的标签", count: 0, state: "inc" });
  });

  it("状态随规则输出", () => {
    let rules = cycleTag(newTagRules(), "A");
    rules = cycleTag(rules, "B");
    rules = cycleTag(rules, "B");
    const options = collectTags([["A", "B"]], rules);
    expect(options.find((o) => o.name === "A")?.state).toBe("inc");
    expect(options.find((o) => o.name === "B")?.state).toBe("exc");
  });
});

describe("「必须有」交源站", () => {
  it("没有必须有标签：不交源站（只看排除时仍旧本地筛）", () => {
    let rules = cycleTag(newTagRules(), "ab");
    rules = cycleTag(rules, "ab");
    expect(rules.exc.ab).toBe("ab");
    expect(sourceTagPlan(rules, {})).toEqual({ skip: false, missing: [], criterion: null });
  });

  it("解析到 id：INCLUDES；多选且 all 时 INCLUDES_ALL", () => {
    let rules = cycleTag(newTagRules(), "A");
    rules = cycleTag(rules, "B");
    expect(sourceTagPlan(rules, { a: "t1", b: "t2" })).toEqual({
      skip: false,
      missing: [],
      criterion: { value: ["t1", "t2"], modifier: "INCLUDES" },
    });
    rules = setTagsAll(rules, true);
    expect(sourceTagPlan(rules, { a: "t1", b: "t2" }).criterion).toEqual({
      value: ["t1", "t2"],
      modifier: "INCLUDES_ALL",
    });
  });

  it("源上没有这个标签：跳过并给出名字", () => {
    const rules = cycleTag(newTagRules(), "巨乳");
    expect(sourceTagPlan(rules, {})).toEqual({
      skip: true,
      missing: ["巨乳"],
      criterion: null,
    });
  });

  it("all 模式凑不齐：跳过并只列缺少的那几个", () => {
    let rules = cycleTag(newTagRules(), "A");
    rules = setTagsAll(cycleTag(rules, "B"), true);
    const plan = sourceTagPlan(rules, { a: "t1" });
    expect(plan.skip).toBe(true);
    expect(plan.missing).toEqual(["B"]);
  });

  it("any 模式只需解析到一个，其余缺的照常本地筛", () => {
    let rules = cycleTag(newTagRules(), "A");
    rules = cycleTag(rules, "B");
    expect(sourceTagPlan(rules, { a: "t1" })).toEqual({
      skip: false,
      missing: [],
      criterion: { value: ["t1"], modifier: "INCLUDES" },
    });
  });
});

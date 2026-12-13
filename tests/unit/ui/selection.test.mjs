/** 多选：跨页/跨视图累积、退出即清空、通知节流给外壳重绘 */
import { describe, expect, it, vi } from "vitest";
import { createSelection, performerKey, sceneKey } from "../../../src/ui/cards/selection";

describe("选中集", () => {
  it("toggle 自动进入多选；跨页累积不清", () => {
    const selection = createSelection();
    expect(selection.isOn()).toBe(false);
    selection.toggle("a:1");
    selection.toggle("a:2");
    expect(selection.isOn()).toBe(true);
    expect(selection.size()).toBe(2);
    expect(selection.has("a:1")).toBe(true);

    // 翻页 / 切视图：只换渲染，选中集不动
    selection.toggle("b:9");
    expect(selection.size()).toBe(3);
  });

  it("再点一次取消；退出多选清空", () => {
    const selection = createSelection();
    selection.toggle("a:1");
    selection.toggle("a:1");
    expect(selection.size()).toBe(0);

    selection.toggle("a:1");
    selection.setOn(false);
    expect(selection.isOn()).toBe(false);
    expect(selection.size()).toBe(0);
  });

  it("selectAll 只加不删；clear 只清不退出", () => {
    const selection = createSelection();
    selection.setOn(true);
    selection.selectAll(["a:1", "a:2"]);
    selection.selectAll(["a:2", "a:3"]);
    expect(selection.keys().sort()).toEqual(["a:1", "a:2", "a:3"]);
    selection.clear();
    expect(selection.size()).toBe(0);
    expect(selection.isOn()).toBe(true);
  });

  it("变化时通知订阅者，退订后不再通知", () => {
    const selection = createSelection();
    const listener = vi.fn();
    const off = selection.subscribe(listener);
    selection.toggle("a:1");
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    selection.toggle("a:2");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("没有变化时不发通知（避免无意义重绘）", () => {
    const selection = createSelection();
    const listener = vi.fn();
    selection.subscribe(listener);
    selection.setOn(false); // 本来就没开
    selection.clear(); // 本来就是空
    expect(listener).not.toHaveBeenCalled();
  });

  it("sceneKey 用 host:id，不同源同 id 不串", () => {
    expect(sceneKey({ host: "stashdb.org", id: "123" })).toBe("stashdb.org:123");
    expect(sceneKey({ host: "javstash.org", id: "123" })).not.toBe(
      sceneKey({ host: "stashdb.org", id: "123" }),
    );
  });

  it("演员键带 perf| 前缀，与同 id 的场景键互不相干", () => {
    expect(performerKey("javstash.org", "123")).toBe("perf|javstash.org:123");
    expect(performerKey("javstash.org", "123")).not.toBe(
      sceneKey({ host: "javstash.org", id: "123" }),
    );
  });

  it("unselectAll 只删传入的键，其余保留；无变化时不通知", () => {
    const selection = createSelection();
    selection.selectAll(["a:1", "a:2", "a:3"]);
    const listener = vi.fn();
    selection.subscribe(listener);
    selection.unselectAll(["a:1", "a:3", "missing"]);
    expect(selection.keys()).toEqual(["a:2"]);
    expect(listener).toHaveBeenCalledTimes(1);
    selection.unselectAll(["missing"]);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

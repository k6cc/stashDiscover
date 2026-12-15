/** 限流：按源排队、429 惩罚 5 分钟、退避计划 */
import { describe, expect, it } from "vitest";
import {
  BACKOFF_BASE_MS,
  MAX_RETRIES,
  PENALTY_DELAY_MS,
  PENALTY_MS,
  RequestLimiter,
  RETRY_AFTER_CAP_MS,
  SOFT_RETRY_MS,
  SourceGate,
  retryWaitFor,
} from "../../../src/core/ratelimit";
import { AppError } from "../../../src/core/errors";
import { requestJson } from "../../../src/api/transport";

function clockAt(start = 1_000_000) {
  const state = { now: start };
  return { state, now: () => state.now };
}

describe("按源排队", () => {
  it("默认零间隔：没被限流过就不付代价", () => {
    const clock = clockAt();
    const gate = new SourceGate(clock.now);
    expect(gate.take("a")).toBe(0);
    expect(gate.take("a")).toBe(0);
  });

  it("设了固定间隔后就按间隔排队（TPDB 的 900ms）", () => {
    const clock = clockAt();
    const gate = new SourceGate(clock.now);
    gate.setGap("a", 900);
    expect(gate.take("a")).toBe(0);
    expect(gate.take("a")).toBe(900);
  });

  it("不同源互不影响", () => {
    const clock = clockAt();
    const gate = new SourceGate(clock.now);
    gate.setGap("a", 900);
    gate.take("a");
    expect(gate.take("b")).toBe(0);
  });
});

describe("429 惩罚", () => {
  it("被限流后该源进入 5 分钟惩罚期，请求间隔拉到 1s", () => {
    const clock = clockAt();
    const gate = new SourceGate(clock.now);
    gate.penalize("a");

    expect(gate.penalizedUntil("a")).toBe(clock.state.now + PENALTY_MS);
    expect(gate.gapOf("a")).toBe(0); // 固定间隔本身没变

    const first = gate.take("a");
    clock.state.now += first;
    expect(first).toBe(0);
    expect(gate.take("a")).toBeGreaterThanOrEqual(PENALTY_DELAY_MS);
  });

  it("惩罚期结束后恢复零间隔", () => {
    const clock = clockAt();
    const gate = new SourceGate(clock.now);
    gate.penalize("a");
    clock.state.now += PENALTY_MS + 1;
    gate.take("a");
    expect(gate.take("a")).toBe(0);
  });
});

describe("重试计划", () => {
  const plan = (attempt, deadline, extra = {}) => ({ attempt, deadline, ...extra });

  it("429 优先吃 Retry-After，其次按 2s 指数退避", () => {
    const now = () => 1000;
    expect(
      retryWaitFor(
        new AppError("rate-limit", "429", { retryAfterMs: 2000 }),
        plan(0, 9000),
        20000,
        now,
      ),
    ).toBe(2000);
    expect(retryWaitFor(new AppError("rate-limit", "429"), plan(0, 9000), 20000, now)).toBe(
      BACKOFF_BASE_MS,
    );
    expect(retryWaitFor(new AppError("rate-limit", "429"), plan(1, 9000), 20000, now)).toBe(
      BACKOFF_BASE_MS * 2,
    );
  });

  it("重试到上限就不再等；源要求的等待超过上限直接失败", () => {
    expect(
      retryWaitFor(new AppError("rate-limit", "429"), plan(MAX_RETRIES, 9000), 20000, () => 1000),
    ).toBeNull();
    expect(
      retryWaitFor(
        new AppError("rate-limit", "429", { retryAfterMs: RETRY_AFTER_CAP_MS + 1 }),
        plan(0, 900_000),
        20000,
        () => 1000,
      ),
    ).toBeNull();
  });

  it("预算不够就不重试（退避 + 完整一次尝试放不下）", () => {
    // now=1000、deadline=2500：2s 退避已经越过预算
    expect(
      retryWaitFor(new AppError("rate-limit", "429"), plan(0, 2500), 20000, () => 1000),
    ).toBeNull();
  });

  it("网络层偶发只重试一次；鉴权与接口报错不重试", () => {
    const now = () => 1000;
    expect(retryWaitFor(new AppError("unreachable", "network"), plan(0, 90_000), 20000, now)).toBe(
      SOFT_RETRY_MS,
    );
    expect(retryWaitFor(new AppError("timeout", "timeout"), plan(0, 90_000), 20000, now)).toBe(
      SOFT_RETRY_MS,
    );
    expect(
      retryWaitFor(new AppError("unreachable", "network"), plan(1, 90_000), 20000, now),
    ).toBeNull();
    expect(retryWaitFor(new AppError("auth", "401"), plan(0, 90_000), 20000, now)).toBeNull();
    expect(retryWaitFor(new AppError("source", "graphql"), plan(0, 90_000), 20000, now)).toBeNull();
  });

  it("带 softWait 的源（TPDB）按「等完还剩 5s」判，而不是按整次尝试", () => {
    const now = () => 1000;
    expect(
      retryWaitFor(
        new AppError("unreachable", "x"),
        plan(0, 20_000, { softWaitMs: 10_000 }),
        35_000,
        now,
      ),
    ).toBe(10_000);
    expect(
      retryWaitFor(
        new AppError("unreachable", "x"),
        plan(0, 12_000, { softWaitMs: 10_000 }),
        35_000,
        now,
      ),
    ).toBeNull();
  });
});

describe("常驻频率闸（原版 createRateLimiter(3, 300)）", () => {
  it("同时在飞最多 3 个，第 4 个等槽位", async () => {
    const clock = clockAt();
    const limiter = new RequestLimiter(3, 0, clock.now, async () => {});
    const r1 = await limiter.acquire();
    const r2 = await limiter.acquire();
    const r3 = await limiter.acquire();
    expect(limiter.inFlight()).toBe(3);

    let fourth = null;
    limiter.acquire().then((release) => {
      fourth = release;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(fourth).toBeNull(); // 槽位没空出来之前不该放行

    r1();
    await Promise.resolve();
    await Promise.resolve();
    expect(fourth).not.toBeNull();
    expect(limiter.inFlight()).toBe(3);

    r1(); // 释放幂等：重复释放不再多放一个
    await Promise.resolve();
    expect(limiter.inFlight()).toBe(3);
    expect(fourth).not.toBeNull();
  });

  it("两次派发间隔 300ms", async () => {
    const clock = clockAt();
    const sleeps = [];
    const limiter = new RequestLimiter(3, 300, clock.now, async (ms) => {
      sleeps.push(ms);
      clock.state.now += ms;
    });
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
    expect(sleeps).toEqual([300, 300]);
    expect(clock.state.now).toBe(1_000_600);
  });
});

describe("transport 的 limited 开关", () => {
  const jsonResponse = () => new Response("{}", { status: 200 });

  it("limited 请求占闸，非 limited 不占", async () => {
    const clock = clockAt();
    const limiter = new RequestLimiter(1, 0, clock.now, async () => {});
    const deps = {
      gate: new SourceGate(clock.now),
      limiter,
      sleep: async () => {},
      now: clock.now,
      fetchImpl: async () => jsonResponse(),
    };

    const held = await limiter.acquire();
    let limitedDone = false;
    let plainDone = false;
    const limited = requestJson(
      "https://box.example/graphql",
      { timeoutMs: 1000, gateKey: "box", limited: true },
      deps,
    ).then(() => {
      limitedDone = true;
    });
    const plain = requestJson(
      "https://box.example/graphql",
      { timeoutMs: 1000, gateKey: "box" },
      deps,
    ).then(() => {
      plainDone = true;
    });

    await plain;
    expect(plainDone).toBe(true);
    await Promise.resolve();
    expect(limitedDone).toBe(false); // 槽位还被 held 占着

    held();
    await limited;
    expect(limitedDone).toBe(true);
  });
});

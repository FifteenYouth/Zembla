import { afterEach, describe, expect, it, vi } from "vitest";
import type { agentComplete } from "../../ipc/client";
import { inferenceMeter, requestWithInference } from "./live-inference";

const ipc = vi.hoisted(() => ({
  agentComplete: vi.fn<typeof agentComplete>(),
}));
vi.mock("../../ipc/client", () => ipc);

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("可见流式吞吐", () => {
  it("合并增量，每 500ms 至多发布一次，停流保留累计平均值、恢复时包含中途间隔", () => {
    vi.useFakeTimers();
    let clock = 0;
    const report = vi.fn();
    const meter = inferenceMeter(report, () => clock);
    const tick = () => {
      clock += 500;
      vi.advanceTimersByTime(500);
    };
    tick();
    expect(report.mock.calls).toEqual([[{ kind: "started" }]]);
    for (let n = 0; n < 36; n++) meter.push("a");
    expect(report).toHaveBeenCalledTimes(1);
    tick();
    // A single burst has no measurable inter-token duration, even after an idle tick.
    expect(report).toHaveBeenCalledTimes(1);
    for (let n = 0; n < 36; n++) meter.push("b");
    tick();
    expect(report).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "sample", tokensPerSecond: 40, elapsedMs: 500 }),
    );
    tick();
    tick();
    expect(report).toHaveBeenCalledTimes(2);
    for (let n = 0; n < 36; n++) meter.push("c");
    tick();
    expect(report).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "sample", tokensPerSecond: 15, elapsedMs: 2000 }),
    );
    meter.finish();
    tick();
    expect(report).toHaveBeenLastCalledWith({ kind: "ended" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("先清除此请求的采样再应用已结算收据，晚到的 invoke 完成不再重复结束", async () => {
    const events: string[] = [];
    let settle: (r: string) => void = () => {};
    ipc.agentComplete.mockReturnValue(
      new Promise<string>((resolve) => {
        settle = resolve;
      }),
    );
    const pending = requestWithInference({
      input: "{}",
      preferences: {
        endpoint: "http://localhost",
        model: "demo",
        effort: "default",
        onUsage: () => events.push("receipt"),
      },
      onInference: (event) => events.push(event.kind),
    });
    const tally = {
      requests: 1,
      reported: 1,
      settled: 1,
      tokens: 35,
      cached: 4,
      cache_input: 10,
      cache_samples: 1,
      speed_output: 25,
      speed_ms: 500,
      speed_estimates: 0,
    };
    ipc.agentComplete.mock.calls[0]?.[1].onUsage?.({ session: tally, rounds: { "0": tally } });
    expect(events).toEqual(["started", "ended", "receipt"]);
    settle("{}");
    await pending;
    expect(events).toEqual(["started", "ended", "receipt"]);
  });

  it("停止对话立即关闭计时，忽略服务商晚到的正文和思考", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const onInference = vi.fn();
    const onText = vi.fn();
    const onReasoning = vi.fn();
    ipc.agentComplete.mockReturnValue(new Promise<string>(() => {}));
    const request = requestWithInference({
      input: "请求",
      preferences: { endpoint: "http://127.0.0.1", model: "loopback", effort: "default" },
      signal: controller.signal,
      onInference,
      onText,
      onReasoning,
    });
    const [, , text, reasoning] = ipc.agentComplete.mock.calls[0] ?? [];
    text?.("已经发出的");
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    text?.("迟到");
    reasoning?.("迟到思考");
    expect(onText).toHaveBeenCalledOnce();
    expect(onReasoning).not.toHaveBeenCalled();
    expect(onInference.mock.calls).toEqual([[{ kind: "started" }], [{ kind: "ended" }]]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

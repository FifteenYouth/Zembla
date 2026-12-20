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
  it("合并增量，每 500ms 至多发布一次，停流变为 0 而不是一直复用旧速率", () => {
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
    // Do not round each one-character event to one whole output token.
    expect(report).toHaveBeenLastCalledWith({ kind: "sample", tokensPerSecond: 20 });
    tick();
    expect(report).toHaveBeenLastCalledWith({ kind: "sample", tokensPerSecond: 10 });
    tick();
    expect(report).toHaveBeenLastCalledWith({ kind: "sample", tokensPerSecond: 0 });
    meter.finish();
    tick();
    expect(report).toHaveBeenLastCalledWith({ kind: "ended" });
    expect(vi.getTimerCount()).toBe(0);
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

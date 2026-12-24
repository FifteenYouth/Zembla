import { describe, expect, it } from "vitest";
import type { AgentMessage, AgentUsage } from "../../ipc/client";
import { emptyTelemetry } from "./context";
import { sessionRate, tokenMillions, turnUsageFooters, usageText } from "./usage-display";

const sample = (tokens: number): AgentUsage => ({
  tokens, requests: 1, reported: 1, settled: 1, cached: 0, cache_input: 0,
  cache_samples: 0, speed_output: 0, speed_ms: 0, speed_estimates: 0,
});
const user = (continue_turn = false): AgentMessage => ({ role: "user", content: "prompt", continue_turn });
const reply: AgentMessage = { role: "assistant", content: "reply" };
const note: AgentMessage = { role: "notice", content: "note" };
const tool: AgentMessage = { ...note, tool_event: { tool: "read_file", status: "ok" } };
const first = sample(123), second = sample(456);

describe("session consumption", () => {
  it("always uses millions without turning small positive or partial reports into zero", () => {
    expect([0, 1, 9, 225, 1_000, 11_250, 999_999, 1_000_000, 12_345_678].map(tokenMillions))
      .toEqual(["0 M", "0.000001 M", "0.000009 M", "0.000225 M", "0.001 M", "0.01125 M", "0.99999 M", "1 M", "12.345 M"]);
    expect(usageText({tokens:0,requests:1,reported:1})).toBe("0 token");
    expect(usageText({tokens:0,requests:1,reported:0})).toBe("未上报");
    expect(usageText({tokens:0,requests:0,reported:0})).toBe("暂无记录");
  });
  it("preserves the cumulative generation rate after a request stops", () => {
    const final = { ...emptyTelemetry(), speedMs: 4_000, speedOutput: 100 };
    expect(sessionRate(final)).toMatchObject({ rate: 25, estimated: false });
    expect(sessionRate({...final, inferenceActive:true, sampleOutput: 5, sampleMs: 1_000}))
      .toMatchObject({rate:21, estimated:true});
    expect(sessionRate({...final, hasSpeedEstimates:true})).toMatchObject({rate:25, estimated:true});
  });
});

describe("turn receipt placement", () => {
  it("closes at the next ordinary user, even before that turn has any ledger entry", () => {
    const msgs = [user(), note, reply, user(), tool];
    expect([...turnUsageFooters(msgs, {0:first}, 0, 0, 4)]).toEqual([[2,first]]);
    expect([...turnUsageFooters(msgs.slice(0,4), {0:first}, 0, 0, 4)]).toEqual([[2,first]]);
  });
  it("places one receipt after the final answer, not after steering, approval or resume", () => {
    const msgs = [user(), tool, user(true), tool, reply, note, user(), reply];
    const ledger = { 0: first, 6: second };
    expect([...turnUsageFooters(msgs, ledger, 0, 0, msgs.length)]).toEqual([[4,first],[7,second]]);
    expect([...turnUsageFooters(msgs, ledger, 0, 0, 7)]).toEqual([[4,first]]);
    // Starting another send must not hide a receipt for an already saved reply.
    expect([...turnUsageFooters([user(), reply], {0:first}, 0, 0, 2)]).toEqual([[1,first]]);
    expect([...turnUsageFooters([user(), tool, user(true)], {0:first}, 0, 0, 3)]).toEqual([]);
    expect([...turnUsageFooters([user(), tool, tool, user()], {0:first}, 0, 0, 4)]).toEqual([[2,first]]);
  });
  it("uses absolute sequences across page boundaries and hides folded replies", () => {
    const msgs = [reply, note, user(), reply];
    expect([...turnUsageFooters(msgs, {5:first,12:second}, 10, 0, msgs.length)]).toEqual([[0,first],[3,second]]);
    expect([...turnUsageFooters(msgs, {5:first,12:second}, 10, 1, msgs.length)]).toEqual([[3,second]]);
    expect([...turnUsageFooters([note, user(true), reply], {2:first}, 15, 0, 3)]).toEqual([[2,first]]);
    expect([...turnUsageFooters([user()], {0:first}, 0, 0, 3)]).toEqual([]);
  });
});

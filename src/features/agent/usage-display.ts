import { zhCN } from "../../i18n/zh-CN";
import type { AgentMessage, AgentUsage } from "../../ipc/client";
import { averageSpeed, type SessionTelemetry } from "./context";

const t = zhCN.agent;
const tc = t.contextWindow;

export function usageText(u: Pick<AgentUsage, "tokens" | "reported" | "requests">) {
  if (!u.requests) return t.usageEmpty;
  if (!u.reported) return t.usageUnreported;
  const tokens = u.tokens.toLocaleString();
  return u.reported < u.requests ? t.usageAtLeast(tokens, u.requests - u.reported) : t.usageExact(tokens);
}

// Keep small writing turns visible (even a single token), and never round a
// partial lower bound up. The complete unrounded count is available on hover.
export function tokenMillions(tokens: number) {
  const places = tokens < 1_000 ? 6 : tokens < 1_000_000 ? 5 : 3;
  const scale = 10 ** (6 - places);
  return (Math.floor(tokens / scale) / 10 ** places).toFixed(places).replace(/\.?0+$/, "") + " M";
}

export function sessionRate(tel: SessionTelemetry) {
  const rate = averageSpeed(tel);
  const estimated = tel.hasSpeedEstimates || (tel.inferenceActive && tel.sampleMs > 0) ||
    (tel.speedMs === 0 && tel.speedSource === "estimate");
  const hint = tel.inferenceActive && (rate === null || tel.sampleMs > 0)
    ? rate === null ? tc.speedWait : tc.speedLive
    : tel.speedMs > 0
      ? tc.speedSessionAvg(tel.hasSpeedEstimates)
      : tel.speedSource !== null
        ? `${tel.speedSource === "reported" ? tc.speedReported : tc.speedEstimated} · ${tel.speedWindow === "generation" ? tc.speedGeneration : tc.speedRequest}`
        : tc.speedWait;
  return { rate, estimated, hint };
}

/** A round is anchored to an ordinary user message, not to every bubble:
 * steering and explicit resumes continue the same round. Late/missing usage
 * for the next round must never move the previous receipt under its question. */
export function turnUsageFooters(
  messages: readonly AgentMessage[],
  ledger: Record<string, AgentUsage>,
  oldestSeq: number,
  visibleStart: number,
  committedLength: number,
) {
  const footers = new Map<number, AgentUsage>();
  // The first displayed reply can belong to a user outside this page or fold.
  const first = oldestSeq + visibleStart;
  let anchor = -1;
  for (const key of Object.keys(ledger)) {
    const seq = Number(key);
    if (Number.isSafeInteger(seq) && seq < first && seq > anchor) anchor = seq;
  }
  let lastReply = -1;
  let lastTool = -1;
  function close(endedByNextUser: boolean) {
    // A stopped tool-only turn can have real consumption. Show it after its
    // activity when the next turn closes it, never below an unanswered user.
    const index = lastReply >= 0 ? lastReply : endedByNextUser ? lastTool : -1;
    const receipt = ledger[String(anchor)];
    if (index >= 0 && receipt) footers.set(index, receipt);
  }
  for (let i = visibleStart; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === "user") {
      if (!message.continue_turn) {
        close(true);
        anchor = oldestSeq + i;
      }
      lastReply = -1;
      lastTool = -1;
    } else if (message.role === "assistant") {
      lastReply = i;
    } else if (message.tool_event) {
      lastTool = i;
    }
  }
  // A completed, persisted answer stays put while the next send, a settings
  // save or compaction is starting. A live answer is not a finished receipt.
  if (lastReply < committedLength) close(false);
  return footers;
}

import { agentComplete, type AgentSession } from "../../ipc/client";
import { estimateTextTokenWeight } from "./context";
import { waitForModel } from "./model-request";

export type InferenceEvent =
  { kind: "started" } | { kind: "sample"; tokensPerSecond: number } | { kind: "ended" };
export type InferenceListener = (event: InferenceEvent) => void;

const SAMPLE_MS = 500;

/** Timed two-bucket rolling rate; the meter itself never renders per delta. */
export function inferenceMeter(emit: InferenceListener, clock = () => performance.now()) {
  emit({ kind: "started" });
  let lastTick = clock();
  let previous = { tokens: 0, elapsed: 0 };
  let tokens = 0;
  let received = false;
  let lastRate: number | null = null;
  let done = false;
  const timer = setInterval(() => {
    const now = clock();
    if (!received) {
      lastTick = now;
      return;
    }
    const elapsed = Math.max(1, now - lastTick);
    const duration = elapsed + previous.elapsed;
    const rate = Number(((1000 * (tokens + previous.tokens)) / duration).toFixed(1));
    previous = { tokens, elapsed };
    lastTick = now;
    tokens = 0;
    if (rate !== lastRate) {
      lastRate = rate;
      emit({ kind: "sample", tokensPerSecond: rate });
    }
  }, SAMPLE_MS);
  return {
    push(text: string) {
      if (done || !text) return;
      if (!received) {
        // Exclude time spent waiting for the very first stream frame.
        lastTick = Math.max(lastTick, clock() - SAMPLE_MS);
        received = true;
      }
      tokens += estimateTextTokenWeight(text);
    },
    finish() {
      if (done) return;
      done = true;
      clearInterval(timer);
      emit({ kind: "ended" });
    },
  };
}

/** Same cancellation boundary as other model steps; measured only for the
 * Session that initiated this call. Hidden/tool arguments are not estimated. */
export async function requestWithInference({
  input,
  preferences,
  signal,
  isCurrent = () => true,
  onInference,
  onText,
  onReasoning,
}: {
  input: string;
  preferences: AgentSession["preferences"];
  signal?: AbortSignal | undefined;
  isCurrent?: (() => boolean) | undefined;
  onInference?: InferenceListener | undefined;
  onText?: ((text: string) => void) | undefined;
  onReasoning?: ((text: string) => void) | undefined;
}) {
  signal?.throwIfAborted();
  const meter = onInference ? inferenceMeter(onInference) : undefined;
  let active = true;
  const receive = (forward?: (text: string) => void) => (text: string) => {
    if (!active || signal?.aborted || !isCurrent()) return;
    meter?.push(text);
    forward?.(text);
  };
  const text = receive(onText);
  const reasoning = meter || onReasoning ? receive(onReasoning) : undefined;
  try {
    const request = signal
      ? agentComplete(input, preferences, text, reasoning, signal)
      : reasoning
        ? agentComplete(input, preferences, text, reasoning)
        : agentComplete(input, preferences, text);
    return await waitForModel(request, signal);
  } finally {
    active = false;
    meter?.finish();
  }
}

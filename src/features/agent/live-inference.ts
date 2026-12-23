import { agentComplete } from "../../ipc/client";
import { estimateTextTokenWeight } from "./context";
import { waitForModel } from "./model-request";

export type InferenceEvent =
  | { kind: "started" }
  | { kind: "sample"; tokensPerSecond: number; tokens?: number; elapsedMs?: number }
  | { kind: "ended" };
export type InferenceListener = (event: InferenceEvent) => void;

const SAMPLE_MS = 500;

/** Cumulative output from the first delta, not a rolling idle/zero sample.
 * The clock stops at the last delivered output. Long inter-chunk gaps are
 * counted once output resumes; user/tool/idle time after a request is not. */
export function inferenceMeter(emit: InferenceListener, clock = () => performance.now()) {
  emit({ kind: "started" });
  let first: number | null = null;
  let last = 0;
  let tokens = 0;
  let dirty = false;
  let done = false;
  const publish = () => {
    if (!dirty || first === null) return;
    const elapsedMs = last - first;
    // A single chunk delivered synchronously has no measurable decode interval.
    if (elapsedMs < 50) return;
    dirty = false;
    emit({
      kind: "sample",
      tokensPerSecond: Number(((1000 * tokens) / elapsedMs).toFixed(1)),
      tokens,
      elapsedMs,
    });
  };
  const timer = setInterval(publish, SAMPLE_MS);
  return {
    push(text: string) {
      if (done || !text) return;
      last = clock();
      first ??= last;
      tokens += estimateTextTokenWeight(text);
      dirty = true;
    },
    finish() {
      if (done) return;
      done = true;
      clearInterval(timer);
      publish();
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
  preferences: Parameters<typeof agentComplete>[1];
  signal?: AbortSignal | undefined;
  isCurrent?: (() => boolean) | undefined;
  onInference?: InferenceListener | undefined;
  onText?: ((text: string) => void) | undefined;
  onReasoning?: ((text: string) => void) | undefined;
}) {
  signal?.throwIfAborted();
  const meter = onInference ? inferenceMeter(onInference) : undefined;
  const receiveUsage = preferences.onUsage;
  // Tauri may deliver this request's durable usage receipt before its invoke promise
  // settles. Remove precisely its provisional sample BEFORE reading the settled total.
  const route =
    meter && receiveUsage
      ? {
          ...preferences,
          onUsage: (receipt: Parameters<typeof receiveUsage>[0]) => {
            meter.finish();
            receiveUsage(receipt);
          },
        }
      : preferences;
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
      ? agentComplete(input, route, text, reasoning, signal)
      : reasoning
        ? agentComplete(input, route, text, reasoning)
        : agentComplete(input, route, text);
    return await waitForModel(request, signal);
  } finally {
    active = false;
    meter?.finish();
  }
}

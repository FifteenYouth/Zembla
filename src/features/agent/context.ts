import { z } from "zod";
import type { InferenceEvent } from "./live-inference";
import type { AgentSession, AgentToolEvent, AgentUsage } from "../../ipc/client";
import type { AgentPlan, ChatMessage } from "./harness";
import { IMAGE_BYTE_ESTIMATE, modelContentText, type ModelContentPart } from "./attachments";

export const stepMetricsSchema = z.object({
  prompt_tokens: z.number().nullish(),
  completion_tokens: z.number().nullish(),
  total_tokens: z.number().nullish(),
  cached_tokens: z.number().nullish(),
  ttft_ms: z.number().nullish(),
  duration_ms: z.number().nullish(),
  decode_ms: z.number().nullish(),
});
export type StepMetrics = z.infer<typeof stepMetricsSchema>;

export interface SessionTelemetry {
  speedOutput: number;
  hasSpeedEstimates: boolean;
  speedMs: number;
  sampleOutput: number;
  sampleMs: number;
  totalTokens: number;
  requests: number;
  reported: number;
  lastTokPerSec: number | null;
  speedSource: "reported" | "estimate" | null;
  speedWindow: "generation" | "request" | null;
  inferenceActive: boolean;
  liveTokPerSec: number | null;
  lastTtftSec: number | null;
  lastCacheRatio: number | null;
  avgCacheRatio: number | null;
  cachePromptTokens: number;
  cacheHitTokens: number;
  cacheSampleCount: number;
  lastPromptTokens: number | null;
  lastCompletionTokens: number | null;
}

export interface ContextBreakdown {
  usedTokens: number;
  limitTokens: number;
  percentage: number;
  remainingPercentage: number;
  thresholdPercent: number;
  systemTokens: number;
  messageTokens: number;
  toolTokens: number;
}

export function emptyTelemetry(): SessionTelemetry {
  return {
    hasSpeedEstimates: false, speedOutput: 0, speedMs: 0, sampleOutput: 0, sampleMs: 0, totalTokens: 0, requests: 0, reported: 0,
    lastTokPerSec: null,
    speedSource: null,
    speedWindow: null,
    inferenceActive: false,
    liveTokPerSec: null,
    lastTtftSec: null,
    lastCacheRatio: null,
    avgCacheRatio: null,
    cachePromptTokens: 0,
    cacheHitTokens: 0,
    cacheSampleCount: 0,
    lastPromptTokens: null,
    lastCompletionTokens: null,
  };
}

export function inferContextWindow(model: string, overrideTokens?: number | null): number {
  if (typeof overrideTokens === "number" && overrideTokens >= 4096) {
    return overrideTokens;
  }
  const lower = model.toLowerCase();
  if (lower.includes("gemini-")) return 1_000_000;
  if (lower.includes("claude-")) return 200_000;
  if (lower.includes("gpt-5") || lower.includes("o3") || lower.includes("o4")) return 256_000;
  if (lower.includes("gpt-4.1")) return 1_000_000;
  if (lower.includes("gpt-4")) return 128_000;
  if (lower.includes("deepseek")) return 128_000;
  if (lower.includes("qwen")) return 128_000;
  if (lower.includes("kimi") || lower.includes("moonshot")) return 256_000;
  if (lower.includes("glm")) return 128_000;
  return 128_000;
}

export function estimateTextTokens(text: string): number {
  return text ? Math.max(1, Math.ceil(estimateTextTokenWeight(text))) : 0;
}

// Fractional weights can be summed across arbitrarily small stream chunks.
export function estimateTextTokenWeight(text: string): number {
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return cjk * 1.1 + other / 3.6;
}

export function formatCompactTokens(tokens: number): string {
  const value = Math.max(0, Math.round(tokens));
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  }
  return `${value}`;
}

export function restoreUsage(prev: SessionTelemetry, u: AgentUsage): SessionTelemetry {
  return {...prev, hasSpeedEstimates: u.speed_estimates > 0, speedOutput: u.speed_output, speedMs: u.speed_ms,
    requests: u.requests, reported: u.reported, totalTokens: u.tokens,
    cacheSampleCount: u.cache_samples, cachePromptTokens: u.cache_input, cacheHitTokens: u.cached,
    avgCacheRatio: u.cache_input ? percent(u.cached, u.cache_input) : null};
}
// A session average is weighted by generation time. Do not average the rates
// of differently sized steps. Pausing, tool calls and app restarts add no time.
export function averageSpeed(t: SessionTelemetry): number | null {
  const output = t.speedOutput + (t.inferenceActive ? t.sampleOutput : 0);
  const ms = t.speedMs + (t.inferenceActive ? t.sampleMs : 0);
  return ms ? Number((output * 1000 / ms).toFixed(1)) : t.liveTokPerSec ?? t.lastTokPerSec;
}
export function updateInference(prev: SessionTelemetry, event: InferenceEvent): SessionTelemetry {
  switch (event.kind) {
    case "started":
      return {
        ...prev,
        inferenceActive: true, sampleOutput: 0, sampleMs: 0,
        liveTokPerSec: null,
        lastTtftSec: null,
        speedSource: null,
        speedWindow: null,
        lastCacheRatio: null,
      };
    case "sample":
      return prev.inferenceActive ? { ...prev, liveTokPerSec: event.tokensPerSecond, sampleOutput:event.tokens ?? 0, sampleMs:event.elapsedMs ?? 0 } : prev;
    case "ended":
      return { ...prev, inferenceActive: false, lastTokPerSec: prev.liveTokPerSec ?? prev.lastTokPerSec, liveTokPerSec: null };
  }
}

const count = (value: number | null | undefined) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const percent = (part: number, total: number) => Number(((100 * part) / total).toFixed(1));

export function recordStepMetrics(
  prev: SessionTelemetry,
  metrics: StepMetrics,
  fallbackOutputText: string,
): SessionTelemetry {
  const reported = count(metrics.completion_tokens);
  const output = reported ?? (fallbackOutputText ? estimateTextTokens(fallbackOutputText) : null);
  const prompt = count(metrics.prompt_tokens);
  const cached = count(metrics.cached_tokens);
  const ttftMs = count(metrics.ttft_ms);
  const elapsed = count(metrics.duration_ms);
  // Older replies did not distinguish the last output from the end-of-stream
  // usage frame. Keep their former whole-decode estimate, but never fabricate a
  // stream interval from an explicit null (e.g. a non-streaming response).
  const decode = count(metrics.decode_ms) ?? (
    metrics.decode_ms === undefined && elapsed !== null && ttftMs !== null && elapsed > ttftMs + 50
      ? elapsed - ttftMs : null
  );
  const duration = decode && elapsed !== null && decode <= elapsed ? decode : elapsed;
  const lastTokPerSec = duration && output !== null
    ? Number(((output * 1000) / duration).toFixed(1)) : null;

  let { cachePromptTokens, cacheHitTokens, cacheSampleCount } = prev;
  let lastCacheRatio = null;
  if (prompt && cached !== null && cached <= prompt) {
    lastCacheRatio = percent(cached, prompt);
    cachePromptTokens += prompt;
    cacheHitTokens += cached;
    cacheSampleCount++;
  }
  const total = count(metrics.total_tokens) ?? (prompt !== null && reported !== null ? prompt + reported : null);
  return {
    ...prev,
    hasSpeedEstimates: prev.hasSpeedEstimates || (lastTokPerSec !== null && (reported === null || duration !== decode)),
    requests: prev.requests + 1,
    reported: prev.reported + (total === null ? 0 : 1),
    totalTokens: prev.totalTokens + (total ?? 0),
    speedOutput: prev.speedOutput + (duration && reported !== null ? reported : 0),
    speedMs: prev.speedMs + (duration && reported !== null ? duration : 0),
    sampleOutput: 0, sampleMs: 0,
    inferenceActive: false, liveTokPerSec: null,
    lastTokPerSec,
    speedSource: lastTokPerSec === null ? null : reported === null ? "estimate" : "reported",
    speedWindow: lastTokPerSec === null ? null : duration === decode ? "generation" : "request",
    lastTtftSec: ttftMs === null ? null : Number((ttftMs / 1000).toFixed(2)),
    lastCacheRatio,
    avgCacheRatio: cachePromptTokens ? percent(cacheHitTokens, cachePromptTokens) : null,
    cachePromptTokens,
    cacheHitTokens,
    cacheSampleCount,
    lastPromptTokens: prompt ?? prev.lastPromptTokens,
    lastCompletionTokens: output ?? prev.lastCompletionTokens,
  };
}

export interface ActiveMessagesSlice {
  compactionSummary: string | null;
  compactionCount: number;
  activeMessages: AgentSession["messages"];
}

export function sliceAfterLatestCompaction(
  messages: AgentSession["messages"],
): ActiveMessagesSlice {
  let compactionSummary: string | null = null;
  let compactionCount = 0;
  let activeMessages: AgentSession["messages"] = [];
  for (const entry of messages) {
    if (entry.compaction) {
      compactionCount += 1;
      compactionSummary = entry.compaction.summary;
      const kept = Math.max(0, Math.floor(entry.compaction.kept_recent_count ?? 0));
      if (kept === 0) {
        activeMessages = [];
      } else {
        const keptChat: AgentSession["messages"] = [];
        for (let i = activeMessages.length - 1; i >= 0 && keptChat.length < kept; i--) {
          const item = activeMessages[i];
          if (item && item.role !== "notice") {
            keptChat.push(item);
          }
        }
        activeMessages = keptChat.reverse();
      }
    } else {
      activeMessages.push(entry);
    }
  }
  return {
    compactionSummary,
    compactionCount,
    activeMessages,
  };
}

/** 计算需要默认折叠的已压缩历史截止下标（保留最新压缩节点及其 `kept_recent_count` 前置对话）。 */
export function findArchivedCompactionCutoff(messages: AgentSession["messages"]): number {
  let latestCompactionIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.compaction) {
      latestCompactionIndex = i;
      break;
    }
  }
  if (latestCompactionIndex <= 0) return 0;

  const kept = Math.max(
    0,
    Math.floor(messages[latestCompactionIndex]?.compaction?.kept_recent_count ?? 0),
  );
  if (kept === 0) return latestCompactionIndex;

  let preservedNonNotice = 0;
  let cutoff = latestCompactionIndex;
  for (let i = latestCompactionIndex - 1; i >= 0; i--) {
    const item = messages[i];
    if (item && item.role !== "notice") {
      cutoff = i;
      preservedNonNotice += 1;
      if (preservedNonNotice >= kept) break;
    }
  }
  return cutoff;
}

function formatCompactToolNote(event: AgentToolEvent): string {
  const parts = [event.tool];
  if (event.target) parts.push(event.target);
  if (event.summary) parts.push(event.summary);
  if (event.status === "error") parts.push("失败");
  return parts.join(" · ").slice(0, 120);
}

export function extractLatestPlan(messages: AgentSession["messages"]): AgentPlan | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") break;
    const plan = messages[i]?.plan;
    if (plan && plan.steps.length > 0) {
      return {
        ...(plan.title ? { title: plan.title } : {}),
        steps: plan.steps.map((step) => ({ title: step.title, status: step.status })),
      };
    }
  }
  return null;
}

export function buildCompactedHistoryPayload(messages: AgentSession["messages"]): ChatMessage[] {
  const { compactionSummary, activeMessages } = sliceAfterLatestCompaction(messages);
  const tail: ChatMessage[] = [];
  let pendingToolNotes: string[] = [];
  for (const entry of activeMessages) {
    if (entry.role === "notice") {
      if (entry.tool_event && pendingToolNotes.length < 10) {
        pendingToolNotes.push(formatCompactToolNote(entry.tool_event));
      }
      continue;
    }
    if (entry.role === "user") {
      pendingToolNotes = [];
      tail.push({
        role: "user",
        content: entry.content,
        model_context: entry.model_context,
        ...(entry.attachments?.length ? { attachments: entry.attachments } : {}),
      });
      continue;
    }
    const toolSummary = pendingToolNotes.length
      ? pendingToolNotes.join("；").slice(0, 600)
      : undefined;
    pendingToolNotes = [];
    tail.push({
      role: "assistant",
      content: entry.content,
      model_context: entry.model_context,
      ...(toolSummary ? { tool_summary: toolSummary } : {}),
    });
  }
  if (compactionSummary) {
    const summaryRole = tail[0]?.role === "assistant" ? "user" : "assistant";
    return [
      {
        role: summaryRole,
        content: `[早期对话摘要]\n${compactionSummary}`,
      },
      ...tail,
    ];
  }
  return tail;
}

export function computeContextBreakdown({
  model,
  contextWindowTokens,
  autoCompactThreshold,
  messages,
  pendingProgress,
  streaming,
  toolSchemaBytes = 10_500,
  systemPromptChars = 1_600,
  telemetry,
}: {
  model: string;
  contextWindowTokens?: number | null | undefined;
  autoCompactThreshold?: number | null | undefined;
  messages: AgentSession["messages"];
  pendingProgress?: AgentSession["messages"] | undefined;
  streaming?: string | undefined;
  toolSchemaBytes?: number | undefined;
  systemPromptChars?: number | undefined;
  telemetry?: SessionTelemetry | undefined;
}): ContextBreakdown {
  const limitTokens = inferContextWindow(model, contextWindowTokens);
  const thresholdPercent =
    typeof autoCompactThreshold === "number" &&
    autoCompactThreshold >= 50 &&
    autoCompactThreshold <= 95
      ? autoCompactThreshold
      : 82;

  const systemTokens = Math.round(systemPromptChars / 3.4) + Math.round(toolSchemaBytes / 3.6);
  const combined = pendingProgress?.length ? [...messages, ...pendingProgress] : messages;
  const { compactionSummary, activeMessages } = sliceAfterLatestCompaction(combined);
  const allActive = activeMessages;

  let messageTokens = compactionSummary ? estimateTextTokens(compactionSummary) : 0;
  let toolTokens = 0;

  for (const entry of allActive) {
    if (entry.role === "notice") {
      if (entry.tool_event) {
        toolTokens += estimateToolEventTokens(entry.tool_event);
      }
      continue;
    }
    messageTokens += estimateTextTokens(entry.content) + 4;
    for (const attachment of entry.attachments ?? []) {
      if (attachment.kind === "image") {
        // 图片以固定估算计入，绝不计入 base64 体积。
        messageTokens += estimateTextTokens(attachment.name) + IMAGE_BYTE_ESTIMATE;
      } else {
        messageTokens += estimateTextTokens(
          `${attachment.name}\n${attachment.excerpt ?? ""}`,
        );
      }
    }
    if (Array.isArray(entry.model_context)) {
      for (const item of entry.model_context) {
        if (typeof item === "object" && item !== null) {
          const obj = item as { role?: unknown; content?: unknown; tool_calls?: unknown };
          if (obj.role === "tool") {
            toolTokens += estimateTextTokens(
              typeof obj.content === "string" ? obj.content : JSON.stringify(obj.content),
            );
          } else if (obj.tool_calls) {
            toolTokens += estimateTextTokens(JSON.stringify(obj.tool_calls));
          }
        }
      }
    }
  }
  if (streaming) {
    messageTokens += estimateTextTokens(streaming);
  }

  const estimatedTotal = systemTokens + messageTokens + toolTokens;
  const reportedTotal =
    telemetry &&
    telemetry.lastPromptTokens !== null &&
    telemetry.lastPromptTokens > 0
      ? telemetry.lastPromptTokens + (telemetry.lastCompletionTokens ?? 0)
      : null;

  const usedTokens =
    reportedTotal !== null && reportedTotal > estimatedTotal * 0.75
      ? Math.round(reportedTotal)
      : estimatedTotal;

  // Keep segment breakdown proportional to total usedTokens when calibrated
  const scaledSystem = systemTokens;
  let scaledMessages = messageTokens;
  let scaledTools = toolTokens;
  if (usedTokens > estimatedTotal && estimatedTotal > 0) {
    const extra = usedTokens - estimatedTotal;
    scaledMessages += Math.round(extra * 0.75);
    scaledTools += extra - Math.round(extra * 0.75);
  }

  const rawPct = limitTokens > 0 ? Math.min(100, Math.round((usedTokens / limitTokens) * 100)) : 0;
  const percentage = usedTokens > 0 && rawPct === 0 ? 1 : rawPct;

  return {
    usedTokens,
    limitTokens,
    percentage,
    remainingPercentage: Math.max(0, 100 - percentage),
    thresholdPercent,
    systemTokens: scaledSystem,
    messageTokens: scaledMessages,
    toolTokens: scaledTools,
  };
}

function estimateToolEventTokens(event: AgentToolEvent): number {
  const parts = [
    event.tool,
    event.target ?? "",
    event.summary ?? "",
    event.shell?.command ?? "",
    event.shell?.stdout ?? "",
    event.shell?.stderr ?? "",
  ];
  return estimateTextTokens(parts.join(" "));
}

export interface RuntimeModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | ModelContentPart[] | null | undefined;
  tool_calls?:
    | {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[]
    | undefined;
  reasoning_content?: string | null | undefined;
  tool_call_id?: string | undefined;
}

export interface RuntimeTokenCalibration {
  promptTokens: number;
  completionTokens: number;
  messageCountAtCalibration: number;
}

export function estimateRuntimeMessageTokens(message: RuntimeModelMessage): {
  messageTokens: number;
  toolTokens: number;
} {
  if (message.role === "tool") {
    const text = typeof message.content === "string" ? message.content : "";
    return { messageTokens: 0, toolTokens: estimateTextTokens(text) + 4 };
  }
  if (message.role === "user") {
    if (Array.isArray(message.content)) {
      let tokens = estimateTextTokens(modelContentText(message.content)) + 4;
      for (const part of message.content) {
        if (part.type === "image_url") tokens += IMAGE_BYTE_ESTIMATE;
      }
      return { messageTokens: tokens, toolTokens: 0 };
    }
    return { messageTokens: estimateTextTokens(message.content ?? "") + 4, toolTokens: 0 };
  }
  if (message.role === "assistant") {
    const text = typeof message.content === "string" ? message.content : "";
    const messageTokens = text ? estimateTextTokens(text) + 4 : 4;
    const toolTokens = message.tool_calls?.length
      ? estimateTextTokens(JSON.stringify(message.tool_calls))
      : 0;
    return { messageTokens, toolTokens };
  }
  const sysText = typeof message.content === "string" ? message.content : "";
  return { messageTokens: estimateTextTokens(sysText) + 4, toolTokens: 0 };
}

export function computeRuntimeContextBreakdown({
  model,
  contextWindowTokens,
  autoCompactThreshold,
  messages,
  toolSchemaBytes = 10_500,
  calibration,
}: {
  model: string;
  contextWindowTokens?: number | null | undefined;
  autoCompactThreshold?: number | null | undefined;
  messages: RuntimeModelMessage[];
  toolSchemaBytes?: number | undefined;
  calibration?: RuntimeTokenCalibration | null | undefined;
}): ContextBreakdown {
  const limitTokens = inferContextWindow(model, contextWindowTokens);
  const thresholdPercent =
    typeof autoCompactThreshold === "number" &&
    autoCompactThreshold >= 50 &&
    autoCompactThreshold <= 95
      ? autoCompactThreshold
      : 82;

  let systemTokens = Math.round(toolSchemaBytes / 3.6);
  let messageTokens = 0;
  let toolTokens = 0;

  for (const msg of messages) {
    if (msg.role === "system") {
      const sysText = typeof msg.content === "string" ? msg.content : "";
      systemTokens += estimateTextTokens(sysText) + 4;
      continue;
    }
    const est = estimateRuntimeMessageTokens(msg);
    messageTokens += est.messageTokens;
    toolTokens += est.toolTokens;
  }

  const estimatedTotal = systemTokens + messageTokens + toolTokens;
  let calibratedTotal: number | null = null;
  if (
    calibration &&
    calibration.promptTokens > 0 &&
    calibration.messageCountAtCalibration <= messages.length
  ) {
    let deltaTokens = 0;
    for (let i = calibration.messageCountAtCalibration; i < messages.length; i++) {
      const est = estimateRuntimeMessageTokens(messages[i]!);
      deltaTokens += est.messageTokens + est.toolTokens;
    }
    calibratedTotal = calibration.promptTokens + calibration.completionTokens + deltaTokens;
  }

  const usedTokens =
    calibratedTotal !== null && calibratedTotal > estimatedTotal * 0.75
      ? Math.round(calibratedTotal)
      : estimatedTotal;

  let scaledMessages = messageTokens;
  let scaledTools = toolTokens;
  if (usedTokens > estimatedTotal && estimatedTotal > 0) {
    const extra = usedTokens - estimatedTotal;
    const totalDynamic = messageTokens + toolTokens;
    if (totalDynamic > 0) {
      const msgShare = Math.round((extra * messageTokens) / totalDynamic);
      scaledMessages += msgShare;
      scaledTools += extra - msgShare;
    } else {
      scaledMessages += extra;
    }
  }

  const rawPct = limitTokens > 0 ? Math.min(100, Math.round((usedTokens / limitTokens) * 100)) : 0;
  const percentage = usedTokens > 0 && rawPct === 0 ? 1 : rawPct;

  return {
    usedTokens,
    limitTokens,
    percentage,
    remainingPercentage: Math.max(0, 100 - percentage),
    thresholdPercent,
    systemTokens,
    messageTokens: scaledMessages,
    toolTokens: scaledTools,
  };
}

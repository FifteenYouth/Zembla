import type { AgentSession, AgentToolEvent } from "../../ipc/client";
import type { ChatMessage } from "./harness";
import { IMAGE_BYTE_ESTIMATE } from "./attachments";

export interface StepMetrics {
  prompt_tokens?: number | null | undefined;
  completion_tokens?: number | null | undefined;
  total_tokens?: number | null | undefined;
  cached_tokens?: number | null | undefined;
  ttft_ms?: number | null | undefined;
  duration_ms?: number | null | undefined;
}

export interface SessionTelemetry {
  lastTokPerSec: number | null;
  lastTtftSec: number | null;
  lastCacheRatio: number | null;
  avgCacheRatio: number | null;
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
    lastTokPerSec: null,
    lastTtftSec: null,
    lastCacheRatio: null,
    avgCacheRatio: null,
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
  if (!text) return 0;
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
  return Math.max(1, Math.ceil(cjk * 1.1 + other / 3.6));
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

export function recordStepMetrics(
  prev: SessionTelemetry,
  metrics: StepMetrics,
  fallbackOutputText: string,
): SessionTelemetry {
  const completionTokens =
    typeof metrics.completion_tokens === "number" && metrics.completion_tokens > 0
      ? metrics.completion_tokens
      : estimateTextTokens(fallbackOutputText);
  const promptTokens =
    typeof metrics.prompt_tokens === "number" && metrics.prompt_tokens > 0
      ? metrics.prompt_tokens
      : prev.lastPromptTokens;
  const ttftMs = typeof metrics.ttft_ms === "number" && metrics.ttft_ms >= 0 ? metrics.ttft_ms : null;
  const durationMs =
    typeof metrics.duration_ms === "number" && metrics.duration_ms > 0 ? metrics.duration_ms : null;

  let lastTokPerSec = prev.lastTokPerSec;
  if (durationMs !== null && completionTokens > 0) {
    const decodeMs =
      ttftMs !== null && durationMs > ttftMs + 50 ? durationMs - ttftMs : durationMs;
    lastTokPerSec = Number(((completionTokens * 1000) / Math.max(decodeMs, 50)).toFixed(1));
  }

  const lastTtftSec = ttftMs !== null ? Number((ttftMs / 1000).toFixed(2)) : prev.lastTtftSec;

  let lastCacheRatio = prev.lastCacheRatio;
  let avgCacheRatio = prev.avgCacheRatio;
  let cacheSampleCount = prev.cacheSampleCount;
  if (
    typeof metrics.prompt_tokens === "number" &&
    metrics.prompt_tokens > 0 &&
    typeof metrics.cached_tokens === "number" &&
    metrics.cached_tokens >= 0
  ) {
    const ratio = Math.min(100, (metrics.cached_tokens / metrics.prompt_tokens) * 100);
    lastCacheRatio = Number(ratio.toFixed(1));
    const prevSum = (avgCacheRatio ?? 0) * cacheSampleCount;
    cacheSampleCount += 1;
    avgCacheRatio = Number(((prevSum + ratio) / cacheSampleCount).toFixed(1));
  }

  return {
    lastTokPerSec,
    lastTtftSec,
    lastCacheRatio,
    avgCacheRatio,
    cacheSampleCount,
    lastPromptTokens: promptTokens,
    lastCompletionTokens: completionTokens > 0 ? completionTokens : prev.lastCompletionTokens,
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
  let latestIndex = -1;
  let compactionCount = 0;
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.compaction) {
      latestIndex = i;
      compactionCount += 1;
    }
  }
  if (latestIndex === -1) {
    return {
      compactionSummary: null,
      compactionCount: 0,
      activeMessages: messages,
    };
  }
  return {
    compactionSummary: messages[latestIndex]?.compaction?.summary ?? null,
    compactionCount,
    activeMessages: messages.slice(latestIndex + 1),
  };
}

export function buildCompactedHistoryPayload(messages: AgentSession["messages"]): ChatMessage[] {
  const { compactionSummary, activeMessages } = sliceAfterLatestCompaction(messages);
  const tail: ChatMessage[] = activeMessages.flatMap(
    ({ role, content, model_context, attachments }) =>
      role === "notice"
        ? []
        : [
            {
              role,
              content,
              model_context,
              ...(attachments?.length ? { attachments } : {}),
            },
          ],
  );
  if (compactionSummary) {
    return [
      {
        role: "assistant",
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
  const { compactionSummary, activeMessages } = sliceAfterLatestCompaction(messages);
  const allActive = [...activeMessages, ...(pendingProgress ?? [])];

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

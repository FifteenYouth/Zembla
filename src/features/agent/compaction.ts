import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentComplete,
  type AgentMessage,
  type AgentSession,
} from "../../ipc/client";
import {
  estimateRuntimeMessageTokens,
  estimateTextTokens,
  formatCompactTokens,
  sliceAfterLatestCompaction,
  type RuntimeModelMessage,
} from "./context";
import { waitForModel } from "./model-request";
import { attachmentTranscriptText, modelContentText } from "./attachments";

const tc = zhCN.agent.contextWindow;

const summaryResponseSchema = z.object({
  role: z.literal("assistant"),
  content: z.string(),
});

const compactSystemPrompt = [
  "你是长篇写作助手的会话摘要器。请将以下尚未归档的历史对话压缩为高密度中文工作记忆，供后续写作与审稿无损接续。",
  "必须保留以下 5 类关键信息（每类仅写确认存在的事实，不得编造）：",
  "1. 作品核心设定、时间线与人物当前状态；",
  "2. 作者已明确确认的剧情走向、文风要求与禁改约束；",
  "3. 本阶段涉及的作品相对路径（`正文/...`、`设定/...`、`资料/...`）、重要改动结果或待处理提案；",
  "4. 尚未解决的审稿意见、伏笔核查结论与待办步骤；",
  "5. 外部考据的关键事实与来源链接。",
  "直接输出简洁结构化的中文摘要，控制在 800 字以内。",
].join("\n");

export async function compactConversation({
  messages,
  preferences,
  keepRecentTurns = 0,
  mode,
  signal,
  onUsage,
}: {
  messages: AgentMessage[];
  preferences: AgentSession["preferences"];
  keepRecentTurns?: number;
  mode: "auto" | "manual";
  signal?: AbortSignal;
  onUsage?: (beforeTokens: number, afterTokens: number) => void;
}): Promise<AgentMessage> {
  const { compactionSummary, activeMessages } = sliceAfterLatestCompaction(messages);
  const chatEntries = activeMessages.filter((entry) => entry.role !== "notice");
  if (chatEntries.length === 0) {
    throw new Error(tc.nothingToCompact);
  }
  const targetEntries =
    keepRecentTurns > 0 && chatEntries.length > keepRecentTurns
      ? chatEntries.slice(0, chatEntries.length - keepRecentTurns)
      : chatEntries;

  if (targetEntries.length === 0) {
    throw new Error(tc.nothingToCompact);
  }
  const keptRecentCount = chatEntries.length - targetEntries.length;

  const transcriptParts: string[] = [];
  if (compactionSummary) {
    transcriptParts.push(`[上一阶段摘要]\n${compactionSummary}`);
  }
  let beforeTokens = compactionSummary ? estimateTextTokens(compactionSummary) : 0;
  const lastTargetEntry = targetEntries.at(-1);
  const lastTargetIndex = lastTargetEntry ? activeMessages.lastIndexOf(lastTargetEntry) : -1;
  const entriesInRange = lastTargetIndex >= 0 ? activeMessages.slice(0, lastTargetIndex + 1) : [];
  for (const entry of entriesInRange) {
    if (entry.role === "notice") {
      if (entry.tool_event) {
        const ev = entry.tool_event;
        const note = [ev.tool, ev.target, ev.summary, ev.status === "error" ? "失败" : ""]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 200);
        if (note) {
          beforeTokens += estimateTextTokens(note) + 2;
          transcriptParts.push(`[工具操作] ${note}`);
        }
      }
      continue;
    }
    const label = entry.role === "user" ? "作者" : "助手";
    const attachmentText = attachmentTranscriptText(entry.attachments);
    const text = [entry.content.trim(), attachmentText].filter(Boolean).join("\n");
    beforeTokens += estimateTextTokens(text) + 4;
    const clipped = text.length > 3500 ? `${text.slice(0, 3500)}\n…` : text;
    transcriptParts.push(`${label}：${clipped}`);
  }

  if (signal?.aborted) {
    throw new Error(zhCN.agent.stopped);
  }

  const compactPayload = JSON.stringify({
    messages: [
      { role: "system", content: compactSystemPrompt },
      {
        role: "user",
        content: transcriptParts.join("\n\n---\n\n").slice(0, 120_000),
      },
    ],
    tools: [],
  });
  const request = signal
    ? agentComplete(compactPayload, preferences, () => {}, undefined, signal)
    : agentComplete(compactPayload, preferences, () => {});
  const raw = await waitForModel(request, signal);

  if (signal?.aborted) {
    throw new Error(zhCN.agent.stopped);
  }

  const parsed = summaryResponseSchema.parse(JSON.parse(raw));
  const summary = parsed.content.trim();
  if (!summary) {
    throw new Error(tc.compactFailed);
  }

  const afterTokens = estimateTextTokens(summary);
  onUsage?.(beforeTokens, afterTokens);
  const beforeFmt = formatCompactTokens(beforeTokens);
  const afterFmt = formatCompactTokens(afterTokens);

  return {
    role: "notice",
    content:
      mode === "auto"
        ? tc.autoCompactedNotice(targetEntries.length, beforeFmt, afterFmt)
        : tc.manualCompactedNotice(targetEntries.length, beforeFmt, afterFmt),
    compaction: {
      summary,
      compacted_count: targetEntries.length,
      before_tokens: beforeTokens,
      after_tokens: afterTokens,
      created_at: new Date().toISOString(),
      ...(keptRecentCount > 0 ? { kept_recent_count: keptRecentCount } : {}),
    },
  };
}

const SUMMARY_PREFIX = "[早期对话摘要]\n";

function clipTranscriptText(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text;
}

export async function compactRuntimeMessages({
  messagesToCompact,
  keptPersistedCount = 0,
  preferences,
  mode,
  signal,
  onUsage,
}: {
  messagesToCompact: RuntimeModelMessage[];
  keptPersistedCount?: number;
  preferences: AgentSession["preferences"];
  mode: "auto" | "manual";
  signal?: AbortSignal;
  onUsage?: (beforeTokens: number, afterTokens: number) => void;
}): Promise<AgentMessage> {
  if (messagesToCompact.length === 0) {
    throw new Error(tc.nothingToCompact);
  }

  const transcriptParts: string[] = [];
  let beforeTokens = 0;
  for (const entry of messagesToCompact) {
    const est = estimateRuntimeMessageTokens(entry);
    beforeTokens += est.messageTokens + est.toolTokens;
    if (entry.role === "user") {
      const text = modelContentText(entry.content ?? "").trim();
      if (text.startsWith(SUMMARY_PREFIX)) {
        transcriptParts.push(`[上一阶段摘要]\n${text.slice(SUMMARY_PREFIX.length)}`);
        continue;
      }
      if (text) transcriptParts.push(`作者：${clipTranscriptText(text, 3500)}`);
      continue;
    }
    if (entry.role === "assistant") {
      const text = typeof entry.content === "string" ? entry.content.trim() : "";
      if (text.startsWith(SUMMARY_PREFIX)) {
        transcriptParts.push(`[上一阶段摘要]\n${text.slice(SUMMARY_PREFIX.length)}`);
        continue;
      }
      const parts: string[] = [];
      if (text) parts.push(`助手：${clipTranscriptText(text, 3500)}`);
      if (entry.tool_calls?.length) {
        const calls = entry.tool_calls.map(
          (call) => `${call.function.name}(${clipTranscriptText(call.function.arguments, 300)})`,
        );
        parts.push(`[调用工具] ${calls.join("; ")}`);
      }
      if (parts.length) transcriptParts.push(parts.join("\n"));
      continue;
    }
    if (entry.role === "tool") {
      const text = typeof entry.content === "string" ? entry.content.trim() : "";
      if (text) transcriptParts.push(`[工具结果] ${clipTranscriptText(text, 1500)}`);
    }
  }

  if (transcriptParts.length === 0) {
    throw new Error(tc.nothingToCompact);
  }
  if (signal?.aborted) {
    throw new Error(zhCN.agent.stopped);
  }

  const compactPayload = JSON.stringify({
    messages: [
      { role: "system", content: compactSystemPrompt },
      {
        role: "user",
        content: transcriptParts.join("\n\n---\n\n").slice(0, 120_000),
      },
    ],
    tools: [],
  });
  const request = signal
    ? agentComplete(compactPayload, preferences, () => {}, undefined, signal)
    : agentComplete(compactPayload, preferences, () => {});
  const raw = await waitForModel(request, signal);
  if (signal?.aborted) {
    throw new Error(zhCN.agent.stopped);
  }

  const parsed = summaryResponseSchema.parse(JSON.parse(raw));
  const summary = parsed.content.trim();
  if (!summary) {
    throw new Error(tc.compactFailed);
  }

  const afterTokens = estimateTextTokens(summary);
  onUsage?.(beforeTokens, afterTokens);
  const beforeFmt = formatCompactTokens(beforeTokens);
  const afterFmt = formatCompactTokens(afterTokens);

  return {
    role: "notice",
    content:
      mode === "auto"
        ? tc.autoCompactedNotice(messagesToCompact.length, beforeFmt, afterFmt)
        : tc.manualCompactedNotice(messagesToCompact.length, beforeFmt, afterFmt),
    compaction: {
      summary,
      compacted_count: messagesToCompact.length,
      before_tokens: beforeTokens,
      after_tokens: afterTokens,
      created_at: new Date().toISOString(),
      ...(keptPersistedCount > 0 ? { kept_recent_count: keptPersistedCount } : {}),
    },
  };
}

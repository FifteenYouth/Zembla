import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import { agentComplete, type AgentMessage, type AgentSession } from "../../ipc/client";
import {
  estimateRuntimeMessageTokens,
  estimateTextTokens,
  formatCompactTokens,
  inferContextWindow,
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
  "你是长篇写作助手的会话摘要器。请将以下尚未归档的历史对话压缩为高密度中文工作记忆，供后续写作与审稿尽可能准确地接续；摘要可能遗漏细节。",
  "必须保留以下 5 类关键信息（每类仅写确认存在的事实，不得编造）：",
  "1. 作品核心设定、时间线与人物当前状态；",
  "2. 作者已明确确认的剧情走向、文风要求与禁改约束；",
  "3. 本阶段涉及的作品相对路径（`正文/...`、`设定/...`、`资料/...`）、重要改动结果或待处理提案；",
  "4. 尚未解决的审稿意见、伏笔核查结论与待办步骤；",
  "5. 外部考据的关键事实与来源链接。",
  "不确定的信息须标明不确定；不要把助手的推测写成作者确认的决定。",
  "直接输出简洁结构化的中文摘要，保留证据与未解决事项。",
].join("\n");

// 对输入使用保守的 UTF-8 字节预算，并为系统指令、摘要和模型输出留出空间。
// 每段都必须成功后才返回压缩记录，失败时调用方继续保留原有上下文。
async function summarizeTranscript(
  transcriptParts: string[],
  preferences: AgentSession["preferences"],
  contextWindowTokens?: number | null,
  maxOutputTokens?: number | null,
  signal?: AbortSignal,
): Promise<string> {
  const encoder = new TextEncoder();
  const window = inferContextWindow(preferences.model, contextWindowTokens);
  const outputReserve = typeof maxOutputTokens === "number" && maxOutputTokens > 0
    ? Math.ceil(maxOutputTokens)
    : Math.min(2048, Math.floor(window * 0.25));
  // Tokens are provider-specific. UTF-8 bytes form a conservative input budget;
  // explicitly reserve configured output and protocol overhead, then fail closed.
  const budget = Math.min(
    24_000,
    Math.floor(window * 0.4),
    window - outputReserve - encoder.encode(compactSystemPrompt).length - 1024,
  );
  if (budget < 256) throw new Error(tc.compactNoSpace);
  const summaryLimit = Math.max(40, Math.min(800, Math.floor(budget / 8)));
  const systemPrompt = `${compactSystemPrompt}\n摘要尽量控制在 ${summaryLimit} 字以内。`;
  const transcript = transcriptParts.join("\n\n---\n\n");
  // Avoid an unexpectedly unbounded number of paid model requests. The original
  // conversation remains available if this conservative limit is exceeded.
  const maxRequests = 48;
  if (encoder.encode(transcript).length > budget * maxRequests) {
    throw new Error(tc.compactTooLarge);
  }
  const characters = Array.from(transcript);
  let requests = 0;
  let offset = 0;
  let summary = "";
  while (offset < characters.length) {
    if (++requests > maxRequests) throw new Error(tc.compactTooLarge);
    if (signal?.aborted) throw new Error(zhCN.agent.stopped);
    const prefix = summary ? `[上一阶段摘要]\n${summary}\n\n---\n\n` : "";
    let bytes = encoder.encode(prefix).length;
    if (bytes >= budget - 16) throw new Error(tc.compactFailed);
    const chunk: string[] = [];
    while (offset < characters.length) {
      const char = characters[offset];
      if (char === undefined) break;
      const charBytes = encoder.encode(char).length;
      if (bytes + charBytes > budget) break;
      chunk.push(char);
      bytes += charBytes;
      offset += 1;
    }
    if (!chunk.length) throw new Error(tc.compactFailed);
    const payload = JSON.stringify({
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: prefix + chunk.join("") },
      ],
      tools: [],
    });
    const request = signal
      ? agentComplete(payload, preferences, () => {}, undefined, signal)
      : agentComplete(payload, preferences, () => {});
    const raw = await waitForModel(request, signal);
    if (signal?.aborted) throw new Error(zhCN.agent.stopped);
    const parsed = summaryResponseSchema
      .extend({ _finish_reason: z.string().nullish() })
      .parse(JSON.parse(raw));
    if (parsed._finish_reason === "length" || !parsed.content.trim())
      throw new Error(tc.compactFailed);
    summary = parsed.content.trim();
  }
  if (!summary) throw new Error(tc.nothingToCompact);
  return summary;
}

export async function compactConversation({
  messages,
  preferences,
  keepRecentTurns = 0,
  mode,
  signal,
  onUsage,
  contextWindowTokens,
  maxOutputTokens,
}: {
  messages: AgentMessage[];
  preferences: AgentSession["preferences"];
  keepRecentTurns?: number;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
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
          .join(" · ");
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
    transcriptParts.push(`${label}：${text}`);
  }

  const summary = await summarizeTranscript(
    transcriptParts,
    preferences,
    contextWindowTokens,
    maxOutputTokens,
    signal,
  );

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

export async function compactRuntimeMessages({
  messagesToCompact,
  keptPersistedCount = 0,
  preferences,
  mode,
  signal,
  onUsage,
  contextWindowTokens,
  maxOutputTokens,
}: {
  messagesToCompact: RuntimeModelMessage[];
  keptPersistedCount?: number;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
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
      if (text) transcriptParts.push(`作者：${text}`);
      continue;
    }
    if (entry.role === "assistant") {
      const text = typeof entry.content === "string" ? entry.content.trim() : "";
      if (text.startsWith(SUMMARY_PREFIX)) {
        transcriptParts.push(`[上一阶段摘要]\n${text.slice(SUMMARY_PREFIX.length)}`);
        continue;
      }
      const parts: string[] = [];
      if (text) parts.push(`助手：${text}`);
      if (entry.tool_calls?.length) {
        const calls = entry.tool_calls.map(
          (call) => `${call.function.name}(${call.function.arguments})`,
        );
        parts.push(`[调用工具] ${calls.join("; ")}`);
      }
      if (parts.length) transcriptParts.push(parts.join("\n"));
      continue;
    }
    if (entry.role === "tool") {
      const text = typeof entry.content === "string" ? entry.content.trim() : "";
      if (text) transcriptParts.push(`[工具结果] ${text}`);
    }
  }

  if (transcriptParts.length === 0) {
    throw new Error(tc.nothingToCompact);
  }
  const summary = await summarizeTranscript(
    transcriptParts,
    preferences,
    contextWindowTokens,
    maxOutputTokens,
    signal,
  );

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

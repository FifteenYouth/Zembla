import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentComplete,
  type AgentMessage,
  type AgentSession,
} from "../../ipc/client";
import {
  estimateTextTokens,
  formatCompactTokens,
  sliceAfterLatestCompaction,
} from "./context";
import { waitForModel } from "./model-request";
import { attachmentTranscriptText } from "./attachments";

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

  const transcriptParts: string[] = [];
  if (compactionSummary) {
    transcriptParts.push(`[上一阶段摘要]\n${compactionSummary}`);
  }
  let beforeTokens = compactionSummary ? estimateTextTokens(compactionSummary) : 0;
  for (const entry of targetEntries) {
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

  const request = agentComplete(
    JSON.stringify({
      messages: [
        { role: "system", content: compactSystemPrompt },
        {
          role: "user",
          content: transcriptParts.join("\n\n---\n\n").slice(0, 120_000),
        },
      ],
      tools: [],
    }),
    preferences,
    () => {},
  );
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
    },
  };
}

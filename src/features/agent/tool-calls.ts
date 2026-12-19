import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";

// Keep the per-reply limit aligned with llm-proxy, including delegated calls.
export const MAX_TOOL_CALLS_PER_STEP = 32;

const toolCallSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.literal("function"),
  function: z.object({ name: z.string(), arguments: z.string() }),
});

export const toolCallsSchema = z.array(toolCallSchema).max(MAX_TOOL_CALLS_PER_STEP)
  .refine((calls) => new Set(calls.map((call) => call.id)).size === calls.length);

export function parseAssistantReply<T>(raw: string, schema: z.ZodType<T>): T {
  const t = zhCN.agent;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(t.invalidReplyJson);
  }
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  if (issue?.path[0] === "tool_calls" && issue.path.length === 1) {
    if (issue.code === "too_big") throw new Error(t.tooManyToolCalls(MAX_TOOL_CALLS_PER_STEP));
    if (issue.code === "custom") throw new Error(t.duplicateToolCalls);
  }
  throw new Error(issue?.path.length ? t.invalidReplyField(issue.path.join(".")) : t.invalidReply);
}

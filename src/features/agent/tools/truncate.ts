const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const MAX_TOOL_OUTPUT_BYTES = 24 * 1024;

function truncateUtf8ByBytes(text: string, maxBytes: number): string {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return decoder.decode(bytes.subarray(0, end));
}

export function serializeToolResult(result: unknown, maxBytes = MAX_TOOL_OUTPUT_BYTES): string {
  const serialized = JSON.stringify(result);
  if (encoder.encode(serialized).length <= maxBytes) {
    return serialized;
  }
  if (typeof result === "object" && result !== null && "text" in result) {
    const record = result as Record<string, unknown>;
    if (typeof record.text === "string") {
      const overhead = encoder.encode(JSON.stringify({ ...record, text: "", truncated: true })).length + 64;
      const budget = Math.max(512, maxBytes - overhead);
      const sliced = truncateUtf8ByBytes(record.text, budget);
      const compact = JSON.stringify({
        ...record,
        text: `${sliced}\n…（内容已按上下文预算截断，可传 start_line / end_line 分段继续读取）`,
        truncated: true,
      });
      if (encoder.encode(compact).length <= maxBytes) {
        return compact;
      }
    }
  }
  const preview = truncateUtf8ByBytes(serialized, Math.max(512, maxBytes - 256));
  return JSON.stringify({
    truncated: true,
    notice: "工具输出超过单次上下文预算，请缩小目录范围、指定行区间或增加筛选条件。",
    preview,
  });
}

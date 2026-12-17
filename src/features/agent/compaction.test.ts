import { beforeEach, expect, it, vi } from "vitest";
import { compactConversation, compactRuntimeMessages } from "./compaction";

const { agentComplete } = vi.hoisted(() => ({ agentComplete: vi.fn() }));
vi.mock("../../ipc/client", () => ({ agentComplete }));
const preferences = {
  endpoint: "https://example.com/v1/chat/completions",
  model: "demo",
  effort: "default",
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content: "前段摘要" }));
});

it("分段覆盖超长正文和工具结果，不截掉首尾或拆开 Unicode 字符", async () => {
  const content = `开头标记${"文🙂".repeat(50_000)}中间标记${"字".repeat(30_000)}结尾标记`;
  const toolText = `工具首${"料".repeat(8_000)}工具尾`;
  const result = await compactRuntimeMessages({
    messagesToCompact: [
      { role: "user", content },
      { role: "tool", content: toolText, tool_call_id: "one" },
    ],
    preferences,
    contextWindowTokens: 128_000,
    mode: "auto",
  });
  const requests = agentComplete.mock.calls.map(
    ([raw]) => JSON.parse(String(raw)) as { messages: { content: string }[] },
  );
  const sent = requests.map((req) => req.messages[1]?.content ?? "").join("");
  expect(requests.length).toBeGreaterThan(1);
  for (const marker of ["开头标记", "中间标记", "结尾标记", "工具首", "工具尾"])
    expect(sent).toContain(marker);
  for (const req of requests) {
    expect(new TextEncoder().encode(req.messages[1]?.content).length).toBeLessThanOrEqual(
      24_000,
    );
    expect(req.messages[1]?.content).not.toMatch(/[\uD800-\uDBFF]$/);
  }
  expect(result.compaction?.compacted_count).toBe(2);
});

it("手动压缩保留超长单条对话及工具记录的末尾", async () => {
  const result = await compactConversation({
    messages: [
      { role: "user", content: `${"长".repeat(5000)}用户末尾` },
      {
        role: "notice",
        content: "操作",
        tool_event: {
          tool: "read_file",
          target: "文".repeat(250),
          summary: "工具末尾",
          status: "ok",
        },
      },
      { role: "assistant", content: "完成" },
    ],
    preferences,
    contextWindowTokens: 4096,
    mode: "manual",
  });
  const sent = agentComplete.mock.calls.map(([raw]) => String(raw)).join("");
  expect(sent).toContain("用户末尾");
  expect(sent).toContain("工具末尾");
  expect(result.compaction?.compacted_count).toBe(2);
});

it("分段中途失败或结果截断时不返回成功的压缩记录", async () => {
  agentComplete
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "前段摘要" }))
    .mockRejectedValueOnce(new Error("服务暂不可用"));
  const onUsage = vi.fn();
  await expect(
    compactConversation({
      messages: [{ role: "user", content: "长".repeat(5000) }],
      preferences,
      contextWindowTokens: 4096,
      mode: "manual",
      onUsage,
    }),
  ).rejects.toThrow("服务暂不可用");
  expect(onUsage).not.toHaveBeenCalled();
  agentComplete
    .mockReset()
    .mockResolvedValue(
      JSON.stringify({ role: "assistant", content: "不完整", _finish_reason: "length" }),
    );
  await expect(
    compactConversation({
      messages: [{ role: "user", content: "内容" }],
      preferences,
      mode: "manual",
    }),
  ).rejects.toThrow();
});


it("内容过大时在请求前停止，避免产生无限次模型调用", async () => {
  await expect(compactConversation({
    messages: [{ role: "user", content: "长".repeat(30_000) }],
    preferences,
    contextWindowTokens: 4096,
    mode: "manual",
  })).rejects.toThrow("需要整理的内容过多");
  expect(agentComplete).not.toHaveBeenCalled();
});

it("预留配置的输出空间，不足时不发出压缩请求", async () => {
  const input = [{ role: "user" as const, content: "正文".repeat(1500) }];
  await expect(compactConversation({ messages: input, preferences, contextWindowTokens: 4096, maxOutputTokens: 4000, mode: "manual" })).rejects.toThrow("空间不足");
  expect(agentComplete).not.toHaveBeenCalled();
  await compactConversation({ messages: input, preferences, contextWindowTokens: 8192, maxOutputTokens: 6000, mode: "manual" });
  const requests = agentComplete.mock.calls.map(([raw]) => JSON.parse(String(raw)) as {messages: {content: string}[]});
  expect(requests.length).toBeGreaterThan(1);
  for (const req of requests) {
    const encoder = new TextEncoder();
    const inputBytes = req.messages.reduce((sum, msg) => sum + encoder.encode(msg.content).length, 0);
    expect(inputBytes + 6000 + 512).toBeLessThanOrEqual(8192);
  }
});

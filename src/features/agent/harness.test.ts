import { beforeEach, expect, it, vi } from "vitest";
import { runHarness } from "./harness";

const commands = vi.hoisted(() => ({
  agentComplete: vi.fn(),
  agentListFiles: vi.fn(),
  agentReadFile: vi.fn(),
  agentProposeEdit: vi.fn(),
  agentDiscardEdit: vi.fn(),
  agentApplyEdit: vi.fn(),
}));
vi.mock("../../ipc/client", () => commands);

const path = "正文/第一章.md";
const hash = "1".repeat(64);
const preferences = {
  endpoint: "https://example.com/v1/chat/completions",
  model: "demo",
  effort: "default",
} as const;

function tool(name: string, args: string) {
  return JSON.stringify({
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: `call_${name}`,
        type: "function",
        function: { name, arguments: args },
      },
    ],
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

it("读稿并生成修改建议，工具循环不执行写入", async () => {
  const proposal = { id: "1", path, before: "原文", after: "改稿" };
  commands.agentComplete
    .mockResolvedValueOnce(tool("list_files", "{}"))
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path })))
    .mockResolvedValueOnce(
      tool("propose_edit", JSON.stringify({ path, base_hash: hash, content: "改稿" })),
    )
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "建议已准备好。" }));
  commands.agentListFiles.mockResolvedValue([path]);
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  commands.agentProposeEdit.mockResolvedValue(proposal);
  const onProposal = vi.fn();

  const reply = await runHarness({
    workId: "work",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "帮我修改第一章" }],
    isCurrent: () => true,
    onProposal,
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(reply).toBe("建议已准备好。");
  expect(commands.agentReadFile).toHaveBeenCalledWith("work", path);
  expect(commands.agentProposeEdit).toHaveBeenCalledWith("work", path, hash, "改稿");
  expect(onProposal).toHaveBeenCalledWith(proposal);
  expect(commands.agentApplyEdit).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenLastCalledWith(
    expect.stringContaining("pending_user_approval"),
    preferences,
    expect.any(Function),
  );
});

it("不执行参数截断或未经读取的修改建议", async () => {
  commands.agentComplete
    .mockResolvedValueOnce(tool("read_file", '{"path":'))
    .mockResolvedValueOnce(
      tool("propose_edit", JSON.stringify({ path, base_hash: hash, content: "改稿" })),
    )
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "缺少原文。" }));

  await runHarness({
    workId: "work",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "修改" }],
    isCurrent: () => true,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });
  expect(commands.agentReadFile).not.toHaveBeenCalled();
  expect(commands.agentProposeEdit).not.toHaveBeenCalled();
});

it("DeepSeek 推理会话将上轮上下文送回端点，并单独提供可见回复", async () => {
  const thinking = {
    ...preferences,
    endpoint: "https://api.deepseek.com/chat/completions",
    effort: "high",
  } as const;
  const previous = { role: "assistant", content: "第一轮", reasoning_content: "第一轮上下文" };
  const next = { role: "assistant", content: "第二轮", reasoning_content: "第二轮上下文" };
  const onText = vi.fn();
  const onContext = vi.fn();
  commands.agentComplete.mockImplementation(
    (_input, _preferences, output: (value: string) => void) => {
      output(next.content);
      return Promise.resolve(JSON.stringify(next));
    },
  );
  const reply = await runHarness({
    workId: "work",
    preferences: thinking,
    activePath: null,
    isCurrent: () => true,
    history: [
      { role: "assistant", content: previous.content, model_context: [previous] },
      { role: "user", content: "继续" },
    ],
    onProposal: vi.fn(),
    onNotice: vi.fn(),
    onText,
    onContext,
  });
  expect(commands.agentComplete).toHaveBeenCalledWith(
    expect.stringContaining(previous.reasoning_content),
    thinking,
    expect.any(Function),
  );
  expect(onText.mock.calls).toEqual([["第二轮"]]);
  expect(onContext).toHaveBeenCalledWith([next]);
  expect(reply).toBe("第二轮");
});

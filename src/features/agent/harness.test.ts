import { beforeEach, expect, it, vi } from "vitest";
import { runHarness } from "./harness";

const commands = vi.hoisted(() => ({
  agentComplete: vi.fn(),
  agentListFiles: vi.fn(),
  agentReadFile: vi.fn(),
  agentProposeChange: vi.fn(),
  agentDiscardChange: vi.fn(),
  agentApplyChange: vi.fn(),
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
  const proposal = { id: "1", kind: "edit", path, before: "原文", after: "改稿" };
  commands.agentComplete
    .mockResolvedValueOnce(tool("list_files", "{}"))
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path })))
    .mockResolvedValueOnce(
      tool("propose_edit", JSON.stringify({ path, base_hash: hash, content: "改稿" })),
    )
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "建议已准备好。" }));
  commands.agentListFiles.mockResolvedValue([path]);
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  commands.agentProposeChange.mockResolvedValue(proposal);
  const onProposal = vi.fn();

  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "edit",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "帮我修改第一章" }],
    isCurrent: () => true,
    onProposal,
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(reply).toBe("建议已准备好。");
  expect(commands.agentReadFile).toHaveBeenCalledWith("work", "manuscript", path);
  expect(commands.agentProposeChange).toHaveBeenCalledWith("work", "manuscript", {
    kind: "edit",
    path,
    base_hash: hash,
    content: "改稿",
  });
  expect(onProposal).toHaveBeenCalledWith(proposal);
  expect(commands.agentApplyChange).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining("保留原稿的视角、时态、人物口吻"),
    preferences,
    expect.any(Function),
  );
  expect(commands.agentComplete).toHaveBeenLastCalledWith(
    expect.stringContaining("pending_user_approval"),
    preferences,
    expect.any(Function),
  );
});

it("正文助手可读取大纲作为上下文，但不为它生成修改提议", async () => {
  const outline = "大纲/剧情.md";
  commands.agentComplete
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path: outline })))
    .mockResolvedValueOnce(
      tool("propose_edit", JSON.stringify({ path: outline, base_hash: hash, content: "改稿" })),
    )
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已参考大纲。" }));
  commands.agentReadFile.mockResolvedValue({ text: "剧情上下文", hash, read_only: true });

  await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "edit",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "参考大纲续写" }],
    isCurrent: () => true,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(commands.agentReadFile).toHaveBeenCalledWith("work", "manuscript", outline);
  expect(commands.agentComplete).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining("剧情上下文"),
    preferences,
    expect.any(Function),
  );
  expect(commands.agentProposeChange).not.toHaveBeenCalled();
});

it("拒绝参数截断、无基准的修改和其他区域的删除工具", async () => {
  commands.agentComplete
    .mockResolvedValueOnce(tool("read_file", '{"path":'))
    .mockResolvedValueOnce(
      tool("propose_edit", JSON.stringify({ path, base_hash: hash, content: "改稿" })),
    )
    .mockResolvedValueOnce(tool("propose_trash_file", JSON.stringify({ path, base_hash: hash })))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "缺少原文。" }));

  await runHarness({
    workId: "work",
    area: "outline",
    permission: "trash",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "修改" }],
    isCurrent: () => true,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });
  expect(commands.agentReadFile).not.toHaveBeenCalled();
  expect(commands.agentProposeChange).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining("Help develop the outline"),
    preferences,
    expect.any(Function),
  );
  expect(commands.agentComplete).toHaveBeenNthCalledWith(
    1,
    expect.not.stringContaining('"name":"propose_trash_file"'),
    preferences,
    expect.any(Function),
  );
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
    area: "manuscript",
    permission: "read",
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

it("仅阅读时不会把变更工具交给模型，也不会执行未开放的调用", async () => {
  commands.agentComplete
    .mockResolvedValueOnce(tool("propose_create_file", '{"name":"新稿.md","content":"初稿"}'))
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path })))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已读。" }));
  commands.agentReadFile.mockResolvedValue({ text: "原稿", hash, read_only: false });
  const onTool = vi.fn();
  await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "read",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "阅读第一章" }],
    isCurrent: () => true,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
    onTool,
  });
  expect(commands.agentComplete).toHaveBeenNthCalledWith(
    1,
    expect.not.stringMatching(/"name":"propose_/),
    preferences,
    expect.any(Function),
  );
  expect(commands.agentProposeChange).not.toHaveBeenCalled();
  expect(onTool.mock.calls).toEqual([["read_file"], [null]]);
});

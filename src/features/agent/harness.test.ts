import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import { registerEditorSelectionGetter, useEditorStore } from "../editor/store";
import { runHarness } from "./harness";
import { serializeToolResult } from "./tools/truncate";

const commands = vi.hoisted(() => ({
  agentComplete: vi.fn(),
  agentListFiles: vi.fn(),
  agentListDirectory: vi.fn(),
  agentSearchText: vi.fn(),
  agentGetShellInfo: vi.fn(),
  agentRunCommand: vi.fn(),
  agentCancelCommand: vi.fn(),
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
  commands.agentGetShellInfo.mockResolvedValue(null);
  registerEditorSelectionGetter(null);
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
    permission: "strict",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "帮我修改第一章" }],
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: commands.agentApplyChange,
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
    permission: "strict",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "参考大纲续写" }],
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: commands.agentApplyChange,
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
    permission: "full",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "修改" }],
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: commands.agentApplyChange,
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
    permission: "strict",
    preferences: thinking,
    activePath: null,
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: commands.agentApplyChange,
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

function scenario(permission: "strict" | "auto" | "full") {
  return {
    workId: "work",
    area: "manuscript" as const,
    permission,
    preferences,
    activePath: path,
    history: [{ role: "user" as const, content: "帮我修改第一章" }],
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(false),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  };
}

const read = tool("read_file", JSON.stringify({ path }));
const edit = tool("propose_edit", JSON.stringify({ path, base_hash: hash, content: "改稿" }));
const proposal = { id: "1", kind: "edit", path, before: "原文", after: "改稿" };
const approved = JSON.stringify({
  role: "assistant",
  content: JSON.stringify({ aligned: true, safe: true, reason: "符合要求" }),
});
const done = JSON.stringify({ role: "assistant", content: "完成" });

it("严格模式拒绝命令后立即停止，未执行的命令不会获得授权", async () => {
  const options = scenario("strict");
  commands.agentComplete.mockResolvedValueOnce(read).mockResolvedValueOnce(edit);
  await runHarness(options);
  expect(options.onApproval).toHaveBeenCalledExactlyOnceWith("read_file", path);
  expect(commands.agentReadFile).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenCalledTimes(1);
  expect(options.onNotice).toHaveBeenCalledWith(expect.stringContaining("拒绝"));
});

it("同一批里的每条命令独立审批，拒绝后停止余下调用", async () => {
  const options = scenario("strict");
  options.onApproval.mockResolvedValueOnce(true);
  commands.agentComplete.mockResolvedValueOnce(
    JSON.stringify({
      role: "assistant",
      tool_calls: [path, "正文/第二章.md", "正文/第三章.md"].map((file, index) => ({
        id: String(index),
        type: "function",
        function: { name: "read_file", arguments: JSON.stringify({ path: file }) },
      })),
    }),
  );
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  await runHarness(options);
  expect(options.onApproval.mock.calls).toEqual([
    ["read_file", path],
    ["read_file", "正文/第二章.md"],
  ]);
  expect(commands.agentReadFile).toHaveBeenCalledExactlyOnceWith("work", "manuscript", path);
});

it("自动模式逐项独立审批，核对本轮目标、原文与修改内容，通过后应用", async () => {
  const options = scenario("auto");
  commands.agentComplete
    .mockResolvedValueOnce(read)
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce(edit)
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce(done);
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  commands.agentProposeChange.mockResolvedValue(proposal);
  await runHarness(options);
  expect(options.onApproval).not.toHaveBeenCalled();
  expect(options.onProposal).not.toHaveBeenCalled();
  expect(options.onApply).toHaveBeenCalledExactlyOnceWith(proposal, { kind: "write" });
  const input = z.string().parse(commands.agentComplete.mock.calls[3]?.[0]);
  const message = z.object({ content: z.string() });
  const review = z
    .object({
      tools: z.tuple([]),
      messages: z.tuple([message, message]),
    })
    .parse(JSON.parse(input));
  expect(JSON.parse(review.messages[1].content)).toMatchObject({
    tool: "propose_edit",
    goal: "帮我修改第一章",
    activePath: path,
    before: "原文",
    args: { content: "改稿", base_hash: hash, path },
  });
  expect(commands.agentComplete.mock.calls[4]?.[0]).toContain("applied");
  expect(commands.agentComplete.mock.calls[4]?.[0]).not.toContain("符合要求");
});

it.each([
  { aligned: false, safe: true, reason: "偏离目标" },
  { aligned: true, safe: false, reason: "有风险" },
  { aligned: true, safe: "true", reason: "无效格式" },
  { aligned: true, safe: true, reason: "含多余指令", execute: true },
])("模型未明确批准时交给用户核对，用户拒绝后停止变更 $reason", async (verdict) => {
  const options = scenario("auto");
  commands.agentComplete
    .mockResolvedValueOnce(read)
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce(edit)
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: JSON.stringify(verdict) }));
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  await runHarness(options);
  const expectedReason =
    !verdict.aligned || verdict.safe === false
      ? zhCN.agent.reviewDenied(verdict.reason)
      : zhCN.agent.reviewInvalid;
  expect(options.onApproval).toHaveBeenCalledExactlyOnceWith("propose_edit", path, {
    reason: expectedReason,
    change: { kind: "edit", before: "原文", after: "改稿" },
  });
  expect(commands.agentProposeChange).not.toHaveBeenCalled();
  expect(options.onApply).not.toHaveBeenCalled();
  expect(options.onNotice).toHaveBeenLastCalledWith(expect.stringContaining("停止"));
});

it("自动模式不应用与审批内容不一致的变更", async () => {
  const options = scenario("auto");
  commands.agentComplete
    .mockResolvedValueOnce(read)
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce(edit)
    .mockResolvedValueOnce(approved);
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  commands.agentProposeChange.mockResolvedValue({ ...proposal, after: "其他内容" });
  commands.agentDiscardChange.mockResolvedValue(undefined);
  await runHarness(options);
  expect(commands.agentDiscardChange).toHaveBeenCalledWith(proposal.id);
  expect(options.onApply).not.toHaveBeenCalled();
  expect(options.onNotice).toHaveBeenLastCalledWith(expect.stringContaining("不一致"));
});

it("审批服务异常时禁止读取，不能切换为免审批", async () => {
  const options = scenario("auto");
  commands.agentComplete.mockResolvedValueOnce(read).mockRejectedValueOnce(new Error("offline"));
  await runHarness(options);
  expect(commands.agentReadFile).not.toHaveBeenCalled();
  expect(options.onApproval).toHaveBeenCalledExactlyOnceWith("read_file", path, {
    reason: zhCN.agent.reviewFailed,
  });
  expect(options.onNotice).toHaveBeenCalledWith(expect.stringContaining("你已拒绝"));
});

it("新建测试章允许先核对作品目录，能识别单一 JSON 代码块中的审批", async () => {
  const options = scenario("auto");
  const fenced = JSON.stringify({
    role: "assistant",
    content: '```json\n{"safe":true,"aligned":true,"reason":"检查目录以免重名"}\n```',
  });
  commands.agentComplete
    .mockResolvedValueOnce(tool("list_files", '{"directory":"."}'))
    .mockResolvedValueOnce(fenced)
    .mockResolvedValueOnce(done);
  commands.agentListFiles.mockResolvedValue([]);
  await runHarness({
    ...options,
    activePath: null,
    history: [{ role: "user", content: "创建一个测试章" }],
  });
  expect(commands.agentComplete.mock.calls[1]?.[0]).toContain("查重");
  expect(commands.agentListFiles).toHaveBeenCalledExactlyOnceWith("work", "manuscript", null);
  expect(options.onApproval).not.toHaveBeenCalled();
});

it("切换作品后审批失败也不会在新作品中询问", async () => {
  const options = scenario("auto");
  let current = true;
  commands.agentComplete.mockResolvedValueOnce(read).mockImplementationOnce(() => {
    current = false;
    return Promise.reject(new Error("offline"));
  });
  await runHarness({ ...options, isCurrent: () => current });
  expect(options.onApproval).not.toHaveBeenCalled();
  expect(commands.agentReadFile).not.toHaveBeenCalled();
});

it("完全模式直接创建，应用失败时清理暂存并停止本轮", async () => {
  const options = scenario("full");
  commands.agentComplete.mockResolvedValueOnce(
    tool("propose_create_file", JSON.stringify({ name: "新稿.md", content: "初稿" })),
  );
  const creation = { id: "2", kind: "create", path: "正文/新稿.md", before: null, after: "初稿" };
  commands.agentProposeChange.mockResolvedValue(creation);
  commands.agentApplyChange.mockRejectedValue(new Error("同名文稿"));
  commands.agentDiscardChange.mockResolvedValue(undefined);
  await runHarness(options);
  expect(options.onApply).toHaveBeenCalledExactlyOnceWith(creation, { kind: "write" });
  expect(commands.agentDiscardChange).toHaveBeenCalledWith("2");
  expect(options.onNotice).toHaveBeenCalledWith("同名文稿");
  expect(commands.agentComplete).toHaveBeenCalledTimes(1);
});

it("切换作品后不使用迟到的审批", async () => {
  const options = scenario("auto");
  let current = true;
  commands.agentComplete.mockResolvedValueOnce(read).mockImplementationOnce(() => {
    current = false;
    return Promise.resolve(approved);
  });
  await runHarness({ ...options, isCurrent: () => current });
  expect(commands.agentReadFile).not.toHaveBeenCalled();
});

it("支持分页读取、目录元数据列表、全文检索与编辑器选区上下文", async () => {
  const options = scenario("full");
  commands.agentComplete
    .mockResolvedValueOnce(
      tool("list_directory", JSON.stringify({ directory: "正文", pattern: "*.md", recursive: true })),
    )
    .mockResolvedValueOnce(
      tool("search_text", JSON.stringify({ query: "雨夜", regex: false, directory: "正文" })),
    )
    .mockResolvedValueOnce(
      tool("read_file", JSON.stringify({ path, start_line: 100, end_line: 150 })),
    )
    .mockResolvedValueOnce(tool("get_editor_context", "{}"))
    .mockResolvedValueOnce(done);

  commands.agentListDirectory.mockResolvedValue({
    entries: [{ path, is_dir: false, kind: "manuscript", title: "第一章", word_count: 1200 }],
    truncated: false,
  });
  commands.agentSearchText.mockResolvedValue({
    matches: [{ path, line: 105, column: 3, snippet: "雨夜钟声" }],
    total_matches: 1,
    truncated: false,
  });
  commands.agentReadFile.mockResolvedValue({
    text: "第 100 行内容",
    hash,
    read_only: false,
    total_lines: 300,
    start_line: 100,
    end_line: 150,
    truncated: true,
    entry_refs: [],
  });
  useEditorStore.setState({ activePath: path, editorMode: "source", dirty: true });
  registerEditorSelectionGetter(() => ({
    selection_text: "选中的片段",
    selection_start_line: 12,
    selection_end_line: 14,
    surrounding_context: "上下文片段",
  }));

  const reply = await runHarness(options);
  expect(reply).toBe("完成");
  expect(commands.agentListDirectory).toHaveBeenCalledWith(
    "work",
    "manuscript",
    "正文",
    "*.md",
    true,
    null,
  );
  expect(commands.agentSearchText).toHaveBeenCalledWith(
    "work",
    "manuscript",
    "雨夜",
    false,
    false,
    "正文",
    null,
  );
  expect(commands.agentReadFile).toHaveBeenCalledWith("work", "manuscript", path, 100, 150);
  const lastPayload = JSON.parse(commands.agentComplete.mock.calls[4]?.[0] as string) as {
    messages: { role: string; content: string | null }[];
  };
  const editorToolMsg = lastPayload.messages.at(-1)?.content ?? "";
  expect(JSON.parse(editorToolMsg)).toMatchObject({
    active_path: path,
    mode: "source",
    dirty: true,
    selection_text: "选中的片段",
  });
});

it("支持 propose_patch 局部改稿并校验自动审批一致性和严格审批", async () => {
  const options = scenario("auto");
  const edits = [{ old_text: "旧句。", new_text: "新句。" }];
  const patchProposal = {
    id: "p1",
    kind: "edit",
    path,
    before: "开头。旧句。结尾。",
    after: "开头。新句。结尾。",
    diff: "--- 正文/第一章.md\n+++ 正文/第一章.md\n-旧句。\n+新句。\n",
  };
  commands.agentComplete
    .mockResolvedValueOnce(read)
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce(tool("propose_patch", JSON.stringify({ path, base_hash: hash, edits })))
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce(done);
  commands.agentReadFile.mockResolvedValue({
    text: "开头。旧句。结尾。",
    hash,
    read_only: false,
  });
  commands.agentProposeChange.mockResolvedValue(patchProposal);

  const reply = await runHarness(options);
  expect(reply).toBe("完成");
  expect(commands.agentProposeChange).toHaveBeenCalledWith("work", "manuscript", {
    kind: "patch",
    path,
    base_hash: hash,
    edits,
  });
  expect(options.onApply).toHaveBeenCalledWith(patchProposal, { kind: "write" });
});

it("run_command 按本轮权限执行，并把检测到的 Shell 注入系统提示词与支持中止取消", async () => {
  commands.agentGetShellInfo.mockResolvedValue({
    kind: "git_bash",
    executable: "C:\\Program Files\\Git\\bin\\bash.exe",
    version: "5.2.0",
    display_name: "Git Bash",
  });
  const options = scenario("strict");
  options.onApproval.mockResolvedValueOnce(true);
  const controller = new AbortController();
  commands.agentComplete
    .mockResolvedValueOnce(tool("run_command", JSON.stringify({ command: "wc -l 正文/*.md" })))
    .mockResolvedValueOnce(done);
  commands.agentCancelCommand.mockResolvedValue(true);
  commands.agentRunCommand.mockImplementation(
    (_w: string, _a: string, _c: string, _cwd: string | null, _t: number | null, runId: string) => {
      controller.abort();
      expect(commands.agentCancelCommand).toHaveBeenCalledWith(runId);
      return Promise.resolve({
        shell_kind: "git_bash",
        shell_name: "Git Bash",
        cwd: ".",
        exit_code: null,
        timed_out: false,
        cancelled: true,
        stdout: "",
        stderr: "",
        truncated: false,
      });
    },
  );

  const reply = await runHarness({ ...options, signal: controller.signal });
  expect(reply).toBeNull();
  expect(commands.agentComplete.mock.calls[0]?.[0]).toContain("Git Bash");
  expect(options.onApproval).toHaveBeenCalledWith("run_command", "[Git Bash] .$ wc -l 正文/*.md");
  expect(options.onNotice).toHaveBeenCalledWith(zhCN.agent.stopped);
});

it("工具输出超过预算时按 UTF-8 安全截断", () => {
  const big = { text: "微火".repeat(15000), truncated: false };
  const serialized = serializeToolResult(big, 4096);
  expect(new TextEncoder().encode(serialized).length).toBeLessThanOrEqual(4096);
  expect(JSON.parse(serialized)).toMatchObject({ truncated: true });
});

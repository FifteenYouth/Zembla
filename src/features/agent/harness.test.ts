import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentMessage, MessageAttachment, SkillTree } from "../../ipc/client";
import { registerEditorSelectionGetter, useEditorStore } from "../editor/store";
import { annotationsChangedEvent } from "../editor/AnnotationsPanel";
import { emptyAgentSouls, useAgentProfiles } from "../settings/store";
import { formatWorkDecisions, groupRuntimeMessages, runHarness, selectCompactionSplit } from "./harness";
import { compactConversation } from "./compaction";
import { toolsForArea } from "./tools/registry";
import { serializeToolResult } from "./tools/truncate";

const commands = vi.hoisted(() => ({
  agentComplete: vi.fn(),
  agentProjectMemory: vi.fn(),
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
  agentGetWorkOverview: vi.fn(),
  agentSearchWorkDecisions: vi.fn(),
  agentSearchEntries: vi.fn(),
  agentFindBacklinks: vi.fn(),
  agentCheckLinks: vi.fn(),
  agentCountWords: vi.fn(),
  agentListGuides: vi.fn(),
  agentReadGuide: vi.fn(),
  agentListSnapshots: vi.fn(),
  agentReadSnapshot: vi.fn(),
  agentDiffSnapshots: vi.fn(),
  agentCreateWorkCheckpoint: vi.fn(),
  agentListAnnotations: vi.fn(),
  agentAddAnnotation: vi.fn(),
  agentResolveAnnotation: vi.fn(),
  agentWebSearch: vi.fn(),
  agentWebFetch: vi.fn(),
  agentListMaterials: vi.fn(),
  agentExtractMaterial: vi.fn(),
  attachmentImageData: vi.fn(),
  skillTreeGet: vi.fn(),
  getAgentProfiles: vi.fn(),
  saveAgentMemoryMode: vi.fn(),
  saveAgentProfile: vi.fn(),
  updateAgentMemory: vi.fn(),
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
  commands.agentProjectMemory.mockResolvedValue("");
  useAgentProfiles.setState({
    memoryMode: "passive",
    userProfile: "",
    souls: { ...emptyAgentSouls },
    saving: false,
    error: "",
  });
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
  expect(onProposal).toHaveBeenCalledWith(proposal, expect.any(Object), "manuscript", undefined);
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

it("拒绝参数截断、无基准的修改和非正文区域的旧删除别名", async () => {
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

it("大纲删除工具要求读到最新哈希，严格模式提交可回收提议而非立即执行", async () => {
  const target = "大纲/废案.md";
  const proposal = { id: "trash", kind: "trash", path: target, before: "废案", after: null };
  commands.agentComplete
    .mockResolvedValueOnce(tool("delete_file", JSON.stringify({ path: target, base_hash: hash })))
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path: target })))
    .mockResolvedValueOnce(tool("delete_file", JSON.stringify({ path: target, base_hash: "0".repeat(64) })))
    .mockResolvedValueOnce(tool("delete_file", JSON.stringify({ path: target, base_hash: hash })))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "等待确认" }));
  commands.agentReadFile.mockResolvedValue({ text: "废案", hash, read_only: false });
  commands.agentProposeChange.mockResolvedValue(proposal);
  const onProposal = vi.fn();
  const onApproval = vi.fn().mockResolvedValue(true);
  await runHarness({ workId: "work", area: "outline", permission: "strict", preferences,
    activePath: null, history: [{ role: "user", content: "请删除大纲里的废案。" }], isCurrent: () => true,
    onApproval, onApply: commands.agentApplyChange, onProposal, onText: vi.fn(), onNotice: vi.fn(),
  });
  const req = { kind: "trash", path: target, base_hash: hash };
  expect(commands.agentProposeChange).toHaveBeenCalledExactlyOnceWith("work", "outline", req);
  expect(onProposal).toHaveBeenCalledWith(proposal, req, "outline", undefined);
  expect(commands.agentApplyChange).not.toHaveBeenCalled();
  expect(onApproval.mock.calls.map((call) => String(call[0]))).toEqual(["read_file", "delete_file"]);
  expect(commands.agentComplete.mock.calls[0]?.[0]).toContain('"name":"delete_file"');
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

it("工具调用 ID 重复时指出问题并拒绝整批调用", async () => {
  const duplicate = { id: "same", type: "function", function: { name: "list_files", arguments: "{}" } };
  commands.agentComplete.mockResolvedValueOnce(JSON.stringify({
    role: "assistant", tool_calls: [duplicate, duplicate],
  }));
  await expect(runHarness(scenario("full"))).rejects.toThrow("重复的工具调用 ID");
  expect(commands.agentListFiles).not.toHaveBeenCalled();
});

it("研究子助手能完整处理同轮第九次工具调用，结果逐项返回", async () => {
  const batch = Array.from({ length: 9 }, (_, i) => ({
    id: "read_" + i, type: "function", function: { name: "list_files", arguments: "{}" },
  }));
  const answer = JSON.stringify({ role: "assistant", content: "核对完成" });
  commands.agentListFiles.mockResolvedValue([path]);
  commands.agentComplete
    .mockResolvedValueOnce(tool("delegate_research", JSON.stringify({ goal: "核对全部章节" })))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: null, tool_calls: batch }))
    .mockResolvedValueOnce(answer)
    .mockResolvedValueOnce(answer);
  expect(await runHarness(scenario("full"))).toBe("核对完成");
  expect(commands.agentListFiles).toHaveBeenCalledTimes(9);
  const request = JSON.parse(String(commands.agentComplete.mock.calls[2]?.[0])) as {
    messages: { role: string; tool_call_id?: string }[];
  };
  expect(request.messages.slice(-9).map((m) => m.tool_call_id)).toEqual(batch.map((c) => c.id));
});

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
  const options = { ...scenario("strict"), allowShell: true };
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

it("支持全部 7 项写作只读工具与参数透传", async () => {
  const options = scenario("full");
  commands.agentComplete
    .mockResolvedValueOnce(tool("get_work_overview", "{}"))
    .mockResolvedValueOnce(tool("search_entries", JSON.stringify({ query: "林晚", category: "人物", limit: 10 })))
    .mockResolvedValueOnce(tool("find_backlinks", JSON.stringify({ target: "林晚", max_results: 20 })))
    .mockResolvedValueOnce(tool("check_links", JSON.stringify({ directory: "正文", max_issues: 50 })))
    .mockResolvedValueOnce(tool("count_words", JSON.stringify({ path: "正文", group_by_directory: true })))
    .mockResolvedValueOnce(tool("list_guides", "{}"))
    .mockResolvedValueOnce(tool("read_guide", JSON.stringify({ name_or_path: "克制文风" })))
    .mockResolvedValueOnce(done);

  commands.agentGetWorkOverview.mockResolvedValue({ title: "雨城", total_words: 1200 });
  commands.agentSearchEntries.mockResolvedValue({ entries: [], total: 0, truncated: false });
  commands.agentFindBacklinks.mockResolvedValue({ target_path: "设定/人物/林晚.md", candidates: [], backlinks: [], total: 0, truncated: false });
  commands.agentCheckLinks.mockResolvedValue({ scanned_files: 1, total_links: 2, broken_count: 0, ambiguous_count: 0, issues: [], truncated: false });
  commands.agentCountWords.mockResolvedValue({ total_chars: 1200, total_chars_with_punct: 1350, file_count: 1, by_directory: [], files: [], truncated: false });
  commands.agentListGuides.mockResolvedValue([{ path: "指南/克制文风/SKILL.md", name: "克制文风", description: "白描", word_count: 80 }]);
  commands.agentReadGuide.mockResolvedValue({ path: "指南/克制文风/SKILL.md", name: "克制文风", text: "多写动作。", hash, read_only: false, total_lines: 1, start_line: 1, end_line: 1, truncated: false });

  const reply = await runHarness(options);
  expect(reply).toBe("完成");
  expect(commands.agentGetWorkOverview).toHaveBeenCalledWith("work", "manuscript");
  expect(commands.agentSearchEntries).toHaveBeenCalledWith("work", "manuscript", "林晚", "人物", 10);
  expect(commands.agentFindBacklinks).toHaveBeenCalledWith("work", "manuscript", "林晚", 20);
  expect(commands.agentCheckLinks).toHaveBeenCalledWith("work", "manuscript", "正文", 50);
  expect(commands.agentCountWords).toHaveBeenCalledWith("work", "manuscript", "正文", true);
  expect(commands.agentListGuides).toHaveBeenCalledWith("work", "manuscript");
  expect(commands.agentReadGuide).toHaveBeenCalledWith("work", "manuscript", "克制文风");
});

it("跨区域开放写作工具并严格保持 preference 只读隔离", async () => {
  const entryPath = "设定/人物/林晚.md";
  const otherEntryPath = "设定/人物/周伯.md";
  const onProposal = vi.fn();
  commands.agentComplete
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path: entryPath })))
    .mockResolvedValueOnce(
      tool(
        "propose_frontmatter_edit",
        JSON.stringify({
          path: entryPath,
          base_hash: hash,
          set: { status: "done", tags: ["主角"], chapter_count: 3, active: true },
          remove: ["obsolete"],
        }),
      ),
    )
    .mockResolvedValueOnce(
      tool("propose_create_directory", JSON.stringify({ path: "设定/地点" })),
    )
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path: otherEntryPath })))
    .mockResolvedValueOnce(
      tool(
        "propose_rename_or_move",
        JSON.stringify({ path: otherEntryPath, destination: "设定/人物/老周.md", base_hash: hash }),
      ),
    )
    .mockResolvedValueOnce(done);
  commands.agentReadFile.mockResolvedValue({ text: "---\ntitle: 林晚\n---\n", hash, read_only: false });
  commands.agentProposeChange
    .mockResolvedValueOnce({ id: "c1", kind: "edit", path: entryPath, before: "---\ntitle: 林晚\n---\n", after: "next" })
    .mockResolvedValueOnce({ id: "c2", kind: "create_dir", path: "设定/地点", before: null, after: null })
    .mockResolvedValueOnce({ id: "c3", kind: "rename", path: otherEntryPath, target_path: "设定/人物/老周.md", before: "x", after: null });

  const reply = await runHarness({
    workId: "work",
    area: "entry",
    permission: "strict",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "整理设定卡并建地点目录" }],
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: commands.agentApplyChange,
    onProposal,
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(reply).toBe("完成");
  expect(onProposal).toHaveBeenCalledTimes(3);
  expect(commands.agentProposeChange).toHaveBeenNthCalledWith(1, "work", "entry", {
    kind: "frontmatter_edit",
    path: entryPath,
    base_hash: hash,
    set: [
      { key: "status", value: { type: "string", value: "done" } },
      { key: "tags", value: { type: "strings", value: ["主角"] } },
      { key: "chapter_count", value: { type: "int", value: 3 } },
      { key: "active", value: { type: "bool", value: true } },
    ],
    remove: ["obsolete"],
  });
  expect(commands.agentProposeChange).toHaveBeenNthCalledWith(2, "work", "entry", {
    kind: "create_directory",
    path: "设定/地点",
  });
  expect(commands.agentProposeChange).toHaveBeenNthCalledWith(3, "work", "entry", {
    kind: "rename_or_move",
    path: otherEntryPath,
    destination: "设定/人物/老周.md",
    base_hash: hash,
  });

  // 严格模式下对同一路径重复提议被拒绝（引导合并操作），不同路径放行
  commands.agentComplete
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path: entryPath })))
    .mockResolvedValueOnce(tool("propose_edit", JSON.stringify({ path: entryPath, base_hash: hash, content: "改一" })))
    .mockResolvedValueOnce(tool("propose_edit", JSON.stringify({ path: entryPath, base_hash: hash, content: "改二" })))
    .mockResolvedValueOnce(done);
  commands.agentProposeChange.mockResolvedValueOnce({
    id: "dup1",
    kind: "edit",
    path: entryPath,
    before: "x",
    after: "改一",
  });
  await runHarness({
    workId: "work",
    area: "entry",
    permission: "strict",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "连续改同一文件" }],
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });
  const duplicateFeedback = JSON.parse(commands.agentComplete.mock.calls.at(-1)?.[0] as string) as {
    messages: { role: string; content: string | null }[];
  };
  expect(duplicateFeedback.messages.at(-1)?.content).toContain("already has a pending change proposal");

  // preference 区不暴露任何写工具
  commands.agentComplete.mockResolvedValueOnce(done);
  await runHarness({
    workId: "work",
    area: "preference",
    permission: "full",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "分析偏好" }],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });
  const prefToolsPayload = commands.agentComplete.mock.calls.at(-1)?.[0] as string;
  expect(prefToolsPayload).not.toContain('"name":"propose_edit"');
  expect(prefToolsPayload).not.toContain('"name":"propose_create_file"');
  expect(prefToolsPayload).toContain('"name":"get_work_overview"');
});

it("ask_user 免二次审批直接挂起交互并返回作者回答，且支持 AbortSignal", async () => {
  const onApproval = vi.fn();
  const onAskUser = vi.fn().mockResolvedValue({
    answered: true,
    selected: ["保持悬念"],
    text: "先不点破身份",
  });
  commands.agentComplete
    .mockResolvedValueOnce(
      tool(
        "ask_user",
        JSON.stringify({
          question: "这一幕是否揭开信封签名？",
          options: [
            { label: "保持悬念", description: "留到下一章" },
            { label: "当场揭晓", description: "直接推动冲突" },
          ],
          multi_select: false,
          allow_custom: true,
        }),
      ),
    )
    .mockResolvedValueOnce(done);

  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "strict",
    preferences,
    activePath: path,
    history: [{ role: "user", content: "帮我决定这一幕走向" }],
    isCurrent: () => true,
    onApproval,
    onAskUser,
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(reply).toBe("完成");
  expect(onApproval).not.toHaveBeenCalled();
  expect(onAskUser).toHaveBeenCalledTimes(1);
  const secondPayload = JSON.parse(commands.agentComplete.mock.calls[1]?.[0] as string) as {
    messages: { role: string; content: string | null }[];
  };
  expect(JSON.parse(secondPayload.messages.at(-1)?.content ?? "{}")).toMatchObject({
    answered: true,
    selected: ["保持悬念"],
    text: "先不点破身份",
  });
});

it("为工具与命令行生成结构化 ToolEvent（含 shell 输出与错误高亮），不拼接审批冗余文字", async () => {
  commands.agentGetShellInfo.mockResolvedValue({
    kind: "git_bash",
    executable: "C:\\Program Files\\Git\\bin\\bash.exe",
    version: "5.2.0",
    display_name: "Git Bash",
  });
  const onNotice = vi.fn();
  commands.agentComplete
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path })))
    .mockResolvedValueOnce(tool("run_command", JSON.stringify({ command: "echo hi", cwd: "正文" })))
    .mockResolvedValueOnce(tool("run_command", JSON.stringify({ command: "bad_cmd" })))
    .mockResolvedValueOnce(done);
  commands.agentReadFile.mockResolvedValue({
    text: "第一行\n第二行",
    hash,
    read_only: false,
    total_lines: 2,
    start_line: 1,
    end_line: 2,
    truncated: false,
  });
  commands.agentRunCommand
    .mockResolvedValueOnce({
      shell_kind: "git_bash",
      shell_name: "Git Bash",
      cwd: "正文",
      exit_code: 0,
      timed_out: false,
      cancelled: false,
      stdout: "hi\n",
      stderr: "",
      truncated: false,
    })
    .mockResolvedValueOnce({
      shell_kind: "git_bash",
      shell_name: "Git Bash",
      cwd: ".",
      exit_code: 127,
      timed_out: false,
      cancelled: false,
      stdout: "",
      stderr: "bad_cmd: command not found",
      truncated: false,
    });

  await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    allowShell: true,
    history: [{ role: "user", content: "检查正文并跑命令" }],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice,
  });

  expect(onNotice).toHaveBeenNthCalledWith(
    1,
    "读取 Markdown 文件 · 正文/第一章.md · 2 行",
    {
      tool: "read_file",
      target: "正文/第一章.md",
      status: "ok",
      summary: "2 行",
      shell: null,
    },
  );
  expect(onNotice).toHaveBeenNthCalledWith(
    2,
    "bash · echo hi · 退出 0",
    {
      tool: "run_command",
      target: "echo hi",
      status: "ok",
      summary: "退出 0",
      shell: {
        label: "bash",
        cwd: "正文",
        command: "echo hi",
        exit_code: 0,
        timed_out: false,
        cancelled: false,
        stdout: "hi",
        stderr: null,
        truncated: false,
      },
    },
  );
  expect(onNotice).toHaveBeenNthCalledWith(
    3,
    "bash · bad_cmd · 退出 127",
    {
      tool: "run_command",
      target: "bad_cmd",
      status: "error",
      summary: "退出 127",
      shell: {
        label: "bash",
        cwd: ".",
        command: "bad_cmd",
        exit_code: 127,
        timed_out: false,
        cancelled: false,
        stdout: null,
        stderr: "bad_cmd: command not found",
        truncated: false,
      },
    },
  );
  for (const [text] of onNotice.mock.calls) {
    expect(String(text)).not.toContain("免审批");
    expect(String(text)).not.toContain("已批准");
  }
});

it("P2 工具与快照检查点批注计划导航联动验证", async () => {
  expect(toolsForArea("manuscript")).toHaveLength(41);
  const prefNames = new Set(toolsForArea("preference").map((item) => item.function.name));
  expect(prefNames.size).toBe(18);
  expect(prefNames.has("propose_restore_snapshot")).toBe(false);
  expect(prefNames.has("propose_edit")).toBe(false);
  expect(prefNames.has("add_annotation")).toBe(false);
  expect(prefNames.has("run_command")).toBe(false);
  expect(prefNames.has("list_annotations")).toBe(true);
  expect(prefNames.has("create_work_checkpoint")).toBe(true);
  expect(prefNames.has("update_plan")).toBe(true);
  expect(prefNames.has("navigate_to")).toBe(true);
  expect(prefNames.has("delegate_research")).toBe(true);
  expect(prefNames.has("delegate_guide")).toBe(true);
  expect(prefNames.has("list_materials")).toBe(true);
  expect(prefNames.has("extract_material")).toBe(true);
  expect(toolsForArea("guide").some((item) => item.function.name === "delegate_guide")).toBe(false);
  for (const areaKey of ["outline", "entry", "board"] as const) {
    expect(toolsForArea(areaKey).some((item) => item.function.name === "delegate_guide")).toBe(
      true,
    );
  }
  const boardToolNames = new Set(toolsForArea("board").map((item) => item.function.name));
  expect(boardToolNames.has("propose_create_file")).toBe(true);
  expect(boardToolNames.has("propose_edit")).toBe(true);
  expect(boardToolNames.has("propose_patch")).toBe(true);
  expect(boardToolNames.has("propose_create_directory")).toBe(true);
  expect(boardToolNames.has("propose_frontmatter_edit")).toBe(false);
  expect(boardToolNames.has("propose_trash_file")).toBe(false);
  expect(boardToolNames.has("delete_file")).toBe(true);
  expect(prefNames.has("delete_file")).toBe(false);
  for (const areaKey of ["manuscript", "outline", "entry", "material", "guide"] as const) {
    expect(toolsForArea(areaKey).some((item) => item.function.name === "delete_file")).toBe(true);
  }

  const onPlan = vi.fn();
  const onNavigate = vi.fn().mockResolvedValue({ opened: true, area: "manuscript" });
  const onNotice = vi.fn();
  const annotationEvents: string[] = [];
  const listener = () => annotationEvents.push("changed");
  window.addEventListener(annotationsChangedEvent, listener);

  try {
    commands.agentComplete
      .mockResolvedValueOnce(
        tool(
          "update_plan",
          JSON.stringify({
            title: "审阅与回滚检查",
            steps: [
              { title: "检查历史快照", status: "in_progress" },
              { title: "补充批注与定位", status: "pending" },
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(
        tool("create_work_checkpoint", JSON.stringify({ label: "大修前" })),
      )
      .mockResolvedValueOnce(tool("list_snapshots", JSON.stringify({ path })))
      .mockResolvedValueOnce(tool("read_snapshot", JSON.stringify({ snapshot_id: "snap-1" })))
      .mockResolvedValueOnce(
        tool(
          "diff_snapshots",
          JSON.stringify({ path, from_snapshot_id: "snap-1", to_snapshot_id: null }),
        ),
      )
      .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path })))
      .mockResolvedValueOnce(
        tool(
          "propose_restore_snapshot",
          JSON.stringify({ path, snapshot_id: "snap-1", base_hash: hash }),
        ),
      )
      .mockResolvedValueOnce(
        tool(
          "add_annotation",
          JSON.stringify({ path, quote: "旧句", body: "建议加强环境描写", line_hint: 3 }),
        ),
      )
      .mockResolvedValueOnce(
        tool("list_annotations", JSON.stringify({ path, include_resolved: false })),
      )
      .mockResolvedValueOnce(
        tool("resolve_annotation", JSON.stringify({ annotation_id: "ann-1", resolved: true })),
      )
      .mockResolvedValueOnce(tool("navigate_to", JSON.stringify({ path, line: 3 })))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "P2 流程全部完成。" }));

    commands.agentCreateWorkCheckpoint.mockResolvedValue({
      id: "cp-1",
      label: "大修前",
      created_at: "2026-12-14T00:00:00Z",
      file_count: 3,
      new_snapshots: 1,
    });
    commands.agentListSnapshots.mockResolvedValue({
      path,
      file_id: "file-1",
      snapshots: [
        {
          id: "snap-1",
          created_at: "2026-12-14T00:00:00Z",
          source: "manual",
          label: "初稿",
          base_hash: null,
          blob_hash: "b".repeat(64),
          size_bytes: 20,
        },
      ],
    });
    commands.agentReadSnapshot.mockResolvedValue({
      id: "snap-1",
      path,
      created_at: "2026-12-14T00:00:00Z",
      source: "manual",
      label: "初稿",
      blob_hash: "b".repeat(64),
      text: "旧句",
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    commands.agentDiffSnapshots.mockResolvedValue({
      path,
      from_id: "snap-1",
      to_id: null,
      diff: "-旧句\n+现句\n",
      added_lines: 1,
      removed_lines: 1,
      identical: false,
      truncated: false,
    });
    commands.agentReadFile.mockResolvedValue({ text: "现句", hash, read_only: false });
    const restoreProposal = {
      id: "prop-restore",
      kind: "edit",
      path,
      before: "现句",
      after: "旧句",
      diff: "-现句\n+旧句\n",
    };
    commands.agentProposeChange.mockResolvedValue(restoreProposal);
    const createdAnnotation = {
      id: "ann-1",
      file_id: "file-1",
      path,
      anchor_hash: "c".repeat(64),
      context: "旧句",
      byte_start: 0,
      byte_end: 6,
      line: 3,
      author: "agent",
      body: "建议加强环境描写",
      resolved: false,
      created_at: "2026-12-14T00:00:00Z",
    };
    commands.agentAddAnnotation.mockResolvedValue(createdAnnotation);
    commands.agentListAnnotations.mockResolvedValue([createdAnnotation]);
    commands.agentResolveAnnotation.mockResolvedValue({ ...createdAnnotation, resolved: true });

    // strict 模式下验证 update_plan 不弹确认框，其他工具按序审批，propose_restore_snapshot 进入待确认提案。
    const onApproval = vi.fn().mockResolvedValue(true);
    const onProposal = vi.fn();

    const reply = await runHarness({
      workId: "work",
      area: "manuscript",
      permission: "strict",
      preferences,
      activePath: path,
      history: [{ role: "user", content: "测试 P2 全工具" }],
      isCurrent: () => true,
      onApproval,
      onPlan,
      onNavigate,
      onApply: commands.agentApplyChange,
      onProposal,
      onText: vi.fn(),
      onNotice,
    });

    expect(reply).toBe("P2 流程全部完成。");
    expect(onPlan).toHaveBeenCalledWith({
      title: "审阅与回滚检查",
      steps: [
        { title: "检查历史快照", status: "in_progress" },
        { title: "补充批注与定位", status: "pending" },
      ],
    });
    // update_plan 不触发审批弹窗，其余 10 次调用均触发审批。
    expect(onApproval).toHaveBeenCalledTimes(10);
    expect(commands.agentProposeChange).toHaveBeenCalledWith("work", "manuscript", {
      kind: "restore_snapshot",
      path,
      snapshot_id: "snap-1",
      base_hash: hash,
    });
    expect(onProposal).toHaveBeenCalledWith(restoreProposal, expect.any(Object), "manuscript", undefined);
    expect(commands.agentAddAnnotation).toHaveBeenCalledWith("work", "manuscript", {
      file: path,
      quote: "旧句",
      body: "建议加强环境描写",
      author: "agent",
      line_hint: 3,
    });
    expect(commands.agentResolveAnnotation).toHaveBeenCalledWith("work", "manuscript", "ann-1", true);
    expect(onNavigate).toHaveBeenCalledWith(path, 3);
    expect(annotationEvents).toHaveLength(2);
  } finally {
    window.removeEventListener(annotationsChangedEvent, listener);
  }
});

it("P3 扩展至 36 项工具并验证联网考据、多格式资料读取、只读调研子任务与遥测回调", async () => {
  expect(toolsForArea("manuscript")).toHaveLength(41);
  const metricsCalls: unknown[] = [];

  commands.agentWebSearch.mockResolvedValue({
    query: "明代驿站 江南",
    provider: "duck_duck_go",
    items: [
      {
        title: "明清驿站史料",
        url: "https://example.org/post-station",
        snippet: "每日行程与驿马制度考辨。",
      },
    ],
  });
  commands.agentWebFetch.mockResolvedValue({
    url: "https://example.org/post-station",
    final_url: "https://example.org/post-station",
    title: "明清驿站史料",
    content_type: "text/html",
    text: "江南水驿多设舟船，陆驿则置夫马。",
    truncated: false,
  });
  commands.agentListMaterials.mockResolvedValue([
    {
      path: "资料/历史/驿站档案.pdf",
      shelf: "历史",
      file_name: "驿站档案.pdf",
      extension: "pdf",
      is_markdown: false,
      extractable: true,
      size_bytes: 4096,
    },
  ]);
  commands.agentExtractMaterial.mockResolvedValue({
    path: "资料/历史/驿站档案.pdf",
    format: "pdf",
    size_bytes: 4096,
    total_lines: 20,
    start_line: 1,
    end_line: 20,
    truncated: false,
    text: "南门码头曾有官办水驿。",
    warning: null,
  });

  // 1. web_search -> 2. web_fetch -> 3. list_materials -> 4. extract_material -> 5. delegate_research -> done
  commands.agentComplete
    .mockResolvedValueOnce(tool("web_search", JSON.stringify({ query: "明代驿站 江南" })))
    .mockResolvedValueOnce(
      tool("web_fetch", JSON.stringify({ url: "https://example.org/post-station" })),
    )
    .mockResolvedValueOnce(tool("list_materials", JSON.stringify({ shelf: "历史" })))
    .mockResolvedValueOnce(
      tool("extract_material", JSON.stringify({ path: "资料/历史/驿站档案.pdf" })),
    )
    .mockResolvedValueOnce(
      tool(
        "delegate_research",
        JSON.stringify({ goal: "核对全书南门水驿设定", focus_paths: ["设定/地点/南门.md"] }),
      ),
    )
    // 子任务尝试调用越权工具 propose_edit（应被拦截），然后返回调研结论
    .mockResolvedValueOnce(
      tool("propose_edit", JSON.stringify({ path: "正文/第一章.md", base_hash: hash, content: "越权" })),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "核查完成，全书水驿设定一致。" }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: "考据与核对已完成。",
        _metrics: {
          prompt_tokens: 1500,
          completion_tokens: 120,
          cached_tokens: 1000,
          ttft_ms: 420,
          duration_ms: 1620,
        },
      }),
    );

  const onContext = vi.fn();
  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences: {
      endpoint: "https://api.deepseek.com/chat/completions",
      model: "deepseek-flash",
      effort: "high",
    },
    activePath: null,
    history: [{ role: "user", content: "查考驿站史料并核对设定" }],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
    onContext,
    onMetrics: (metrics, text) => metricsCalls.push({ metrics, text }),
  });

  expect(reply).toBe("考据与核对已完成。");
  expect(commands.agentWebSearch).toHaveBeenCalledWith("work", "明代驿站 江南", null);
  expect(commands.agentWebFetch).toHaveBeenCalledWith(
    "work",
    "https://example.org/post-station",
    null,
  );
  expect(commands.agentListMaterials).toHaveBeenCalledWith("work", "历史");
  expect(commands.agentExtractMaterial).toHaveBeenCalledWith(
    "work",
    "资料/历史/驿站档案.pdf",
    null,
    null,
  );
  // 子任务被拦截越权写操作后通过 tool result 返回错误给子模型
  const subagentSecondCall = JSON.parse(String(commands.agentComplete.mock.calls[6]?.[0])) as {
    messages: { role: string; content: string }[];
  };
  expect(subagentSecondCall.messages.at(-1)?.content).toContain("Read-only subagent cannot call");
  expect(metricsCalls).toHaveLength(1);
  // 确认 _metrics 不会污染持久化的 model_context
  const savedCtx = onContext.mock.calls[0]?.[0] as Record<string, unknown>[];
  expect(savedCtx.at(-1)).not.toHaveProperty("_metrics");
});

it("自动压缩不把作品记忆写进会话摘要，但压缩后的主循环仍拿到它", async () => {
  const bookmark = "本书独立进度：古井已封";
  commands.agentProjectMemory.mockResolvedValue(bookmark);
  const onCompacted = vi.fn<(notice: AgentMessage) => void>();
  const longHistory: { role: "user" | "assistant"; content: string }[] = Array.from(
    { length: 8 },
    (_, idx) => ({
      role: idx % 2 === 0 ? "user" : "assistant",
      content: `第 ${idx + 1} 轮长段落：${"雨夜灯影与人物对话细节。".repeat(120)}`,
    }),
  );

  commands.agentComplete.mockImplementation((payload: string) => {
    const request = JSON.parse(payload) as { messages: { content: string }[] };
    const isSummary = request.messages[0]?.content.includes("会话摘要器");
    return Promise.resolve(JSON.stringify({
      role: "assistant",
      content: isSummary ? "摘要：前 4 轮已确定主角在南门雨夜碰面。" : "已基于压缩摘要继续创作。",
    }));
  });

  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    contextWindowTokens: 4096,
    autoCompactThreshold: 55,
    history: [...longHistory, { role: "user", content: "请继续写下一场" }],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
    onCompacted,
  });

  expect(reply).toBe("已基于压缩摘要继续创作。");
  expect(onCompacted).toHaveBeenCalledTimes(1);
  expect(onCompacted.mock.calls[0]?.[0]?.compaction?.summary).toContain("南门雨夜碰面");
  const mainPayload = JSON.parse(String(commands.agentComplete.mock.calls.at(-1)?.[0])) as {
    messages: { role: string; content: string }[];
  };
  expect(mainPayload.messages.some((m) => m.content.includes("[早期对话摘要]"))).toBe(true);
  expect(JSON.stringify(mainPayload).split(bookmark)).toHaveLength(2);
  expect(String(commands.agentComplete.mock.calls[0]?.[0])).not.toContain(bookmark);
});

it("自动压缩期间停止会话，忽略迟到结果且不再发起主模型请求", async () => {
  const controller = new AbortController();
  const onCompacted = vi.fn();
  const onNotice = vi.fn();
  let resolveCompression: ((reply: string) => void) | undefined;
  commands.agentComplete.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        resolveCompression = resolve;
      }),
  );
  const history = Array.from({ length: 8 }, (_, index) => ({
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: "雨夜灯影与人物对话细节。".repeat(220),
  }));
  const result = runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    contextWindowTokens: 4096,
    autoCompactThreshold: 55,
    history,
    isCurrent: () => true,
    signal: controller.signal,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice,
    onCompacted,
  });
  await vi.waitFor(() => expect(commands.agentComplete).toHaveBeenCalledTimes(1));
  controller.abort();
  await expect(result).resolves.toBeNull();
  resolveCompression?.(JSON.stringify({ role: "assistant", content: "迟到的摘要" }));
  expect(onNotice).toHaveBeenCalledWith(zhCN.agent.stopped);
  expect(onCompacted).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenCalledTimes(1);
});

test("runHarness 分发流式思考增量、步骤间思考与最终回复思考", async () => {
  const onReasoning = vi.fn();
  const onStepThinking = vi.fn();
  const onFinalReasoning = vi.fn();
  const onNotice = vi.fn();
  commands.agentReadFile.mockResolvedValueOnce({
    text: "第一章正文",
    hash: "a".repeat(64),
    read_only: false,
    total_lines: 1,
    start_line: 1,
    end_line: 1,
    truncated: false,
  });
  commands.agentComplete
    .mockImplementationOnce((_input: string, _pref: unknown, _onText: unknown, streamReasoning?: (text: string) => void) => {
      streamReasoning?.("思考片");
      streamReasoning?.("段一");
      return Promise.resolve(
        JSON.stringify({
          role: "assistant",
          content: "先读一下第一章。",
          reasoning_content: "思考片段一",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: "正文/第一章.md" }) },
            },
          ],
        }),
      );
    })
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: "读完了。",
        reasoning_content: "最终思考结论",
      }),
    );

  const reply = await runHarness({
    workId: "w1",
    area: "manuscript",
    permission: "full",
    preferences,
    history: [{ role: "user", content: "帮我看看第一章" }],
    activePath: null,
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onReasoning,
    onStepThinking,
    onFinalReasoning,
    onNotice,
  });

  expect(reply).toBe("读完了。");
  expect(onReasoning).toHaveBeenNthCalledWith(1, "思考片");
  expect(onReasoning).toHaveBeenNthCalledWith(2, "段一");
  expect(onStepThinking).toHaveBeenCalledExactlyOnceWith("思考片段一");
  expect(onFinalReasoning).toHaveBeenCalledExactlyOnceWith("最终思考结论");
  expect(onNotice.mock.calls[0]?.[0]).toBe("先读一下第一章。");
});

it("按 Agent 树作用域注入根综述与分支 Skill 并在触发 /指令 时追加规范要求", async () => {
  const sampleTree: SkillTree = {
    work_id: "w1",
    guides_dir: "指南",
    root: {
      id: "指南",
      parent_id: null,
      dir_path: "指南",
      file_path: "指南/SKILL.md",
      depth: 0,
      branch: null,
      is_root: true,
      is_builtin_branch: false,
      on_disk: true,
      name: "本书综述",
      description: "全书总纲",
      command: "本书综述",
      trigger: "always",
      enabled: true,
      scope_paths: [],
      body: "全书保持雨夜冷峻基调。",
      book_meta: {
        title: "雨城",
        genre: "都市悬疑",
        style: "克制冷峻",
        length: "long",
        summary: "十年旧案回溯",
        audience: "成年悬疑读者",
      },
      children: [
        {
          id: "指南/正文",
          parent_id: "指南",
          dir_path: "指南/正文",
          file_path: "指南/正文/SKILL.md",
          depth: 1,
          branch: "manuscript",
          is_root: false,
          is_builtin_branch: true,
          on_disk: true,
          name: "正文写作",
          description: "正文基准",
          command: "正文规范",
          trigger: "always",
          enabled: true,
          scope_paths: [],
          body: "动作描写克制。",
          book_meta: null,
          children: [
            {
              id: "指南/正文/场景规范",
              parent_id: "指南/正文",
              dir_path: "指南/正文/场景规范",
              file_path: "指南/正文/场景规范/SKILL.md",
              depth: 2,
              branch: "manuscript",
              is_root: false,
              is_builtin_branch: false,
              on_disk: true,
              name: "场景描写规范",
              description: "环境感官与气氛层次",
              command: "场景规范",
              trigger: "manual",
              enabled: true,
              scope_paths: ["正文/01-初入雨城"],
              body: "先写光线与水汽，再写人物动作落点。",
              book_meta: null,
              children: [],
            },
          ],
        },
        {
          id: "指南/设定",
          parent_id: "指南",
          dir_path: "指南/设定",
          file_path: "指南/设定/SKILL.md",
          depth: 1,
          branch: "entry",
          is_root: false,
          is_builtin_branch: true,
          on_disk: true,
          name: "Before Guidance",
          description: "只查民国旧报",
          command: "资料规范",
          trigger: "always",
          enabled: true,
          scope_paths: ["资料/民国旧报"],
          body: "严禁越出指定资料目录。",
          book_meta: null,
          children: [],
        },
      ],
    },
  };

  commands.agentComplete.mockResolvedValueOnce(
    JSON.stringify({ role: "assistant", content: "已按场景描写规范润色选区。" }),
  );

  const reply = await runHarness({
    workId: "w1",
    area: "manuscript",
    permission: "full",
    preferences,
    history: [{ role: "user", content: "/场景规范 把选中这段雨水描写润色一下" }],
    activePath: path,
    skillTree: sampleTree,
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(reply).toBe("已按场景描写规范润色选区。");
  const payload = JSON.parse(String(commands.agentComplete.mock.calls[0]?.[0])) as {
    messages: { role: string; content: string }[];
  };
  const systemText = payload.messages[0]?.content ?? "";
  expect(systemText).toContain("Quill");
  expect(systemText).toContain("《雨城》");
  expect(systemText).toContain("全书保持雨夜冷峻基调");
  expect(systemText).toContain("动作描写克制");
  expect(systemText).toContain("先写光线与水汽，再写人物动作落点");
  expect(systemText).toContain("get_editor_context");
  expect(systemText).not.toContain("严禁越出指定资料目录");
  expect(toolsForArea("guide").some((item) => item.function.name === "propose_edit")).toBe(true);
});

it("全区助手均可通过 delegate_guide 委派指南助手读取与修改指南，并遵守权限模式", async () => {
  const guidePath = "指南/正文/SKILL.md";
  const guideHash = "9".repeat(64);
  const guideBefore = "---\nname: After Guidance\ntrigger: always\nenabled: true\n---\n\n旧规范。\n";
  const guideAfter = "---\nname: After Guidance\ntrigger: always\nenabled: true\n---\n\n旧规范。\n- 对白保持简短。\n";
  const sampleTree: SkillTree = {
    work_id: "w1",
    guides_dir: "指南",
    root: {
      id: "指南",
      parent_id: null,
      dir_path: "指南",
      file_path: "指南/SKILL.md",
      depth: 0,
      branch: null,
      is_root: true,
      is_builtin_branch: false,
      on_disk: true,
      name: "本书综述",
      description: "",
      command: "",
      trigger: "always",
      enabled: true,
      scope_paths: [],
      body: "总纲内容。",
      book_meta: null,
      children: [],
    },
  };

  commands.skillTreeGet.mockResolvedValue(sampleTree);
  commands.agentReadGuide.mockResolvedValue({
    path: guidePath,
    name: "After Guidance",
    text: guideBefore,
    hash: guideHash,
    read_only: false,
    total_lines: 7,
    start_line: 1,
    end_line: 7,
    truncated: false,
  });
  commands.agentProposeChange.mockResolvedValueOnce({
    id: "g1",
    kind: "edit",
    path: guidePath,
    before: guideBefore,
    after: guideAfter,
  });
  commands.agentApplyChange.mockResolvedValue(guidePath);

  const onApply = vi.fn(commands.agentApplyChange);
  const onNotice = vi.fn();
  commands.agentComplete
    // 1. manuscript 父助手委派指南助手
    .mockResolvedValueOnce(
      tool(
        "delegate_guide",
        JSON.stringify({
          instruction: "在正文总纲增加对白保持简短的要求",
          target_branch: "manuscript",
        }),
      ),
    )
    // 2. 指南助手读取正文总纲
    .mockResolvedValueOnce(
      tool("read_guide", JSON.stringify({ name_or_path: guidePath })),
    )
    // 3. 指南助手提交 patch
    .mockResolvedValueOnce(
      tool(
        "propose_patch",
        JSON.stringify({
          path: guidePath,
          base_hash: guideHash,
          edits: [{ old_text: "旧规范。", new_text: "旧规范。\n- 对白保持简短。" }],
        }),
      ),
    )
    // 4. 指南助手总结返回
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已更新正文总纲。" }))
    // 5. manuscript 父助手回答用户
    .mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "已请指南助手为你记录「对白保持简短」规范。" }),
    );

  const reply = await runHarness({
    workId: "w1",
    area: "manuscript",
    permission: "full",
    preferences,
    history: [{ role: "user", content: "把“对白保持简短”记入正文指南" }],
    activePath: path,
    skillTree: sampleTree,
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice,
  });

  expect(reply).toBe("已请指南助手为你记录「对白保持简短」规范。");
  expect(commands.agentReadGuide).toHaveBeenCalledWith("w1", "guide", guidePath);
  expect(commands.agentProposeChange).toHaveBeenCalledWith(
    "w1",
    "guide",
    expect.objectContaining({ kind: "patch", path: guidePath }),
  );
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onNotice).toHaveBeenCalledWith(
    expect.stringContaining("已应用 1 项变更"),
    expect.objectContaining({ tool: "delegate_guide", status: "ok" }),
  );

  // 严格模式下从 preference 总领助手委派指南助手创建子 Skill，应生成待确认提议而非直接落盘
  const strictProposals: unknown[] = [];
  const createdPath = "指南/正文/雨夜描写/SKILL.md";
  commands.agentProposeChange.mockResolvedValueOnce({
    id: "g2",
    kind: "create",
    path: createdPath,
    before: null,
    after: "---\nname: 雨夜描写\n---\n\n细节要求。\n",
  });
  const strictApproval = vi.fn().mockResolvedValue(true);
  commands.agentComplete
    .mockResolvedValueOnce(
      tool(
        "delegate_guide",
        JSON.stringify({ instruction: "在正文下新增雨夜描写子 Skill", target_branch: "manuscript" }),
      ),
    )
    .mockResolvedValueOnce(
      tool(
        "propose_create_file",
        JSON.stringify({
          directory: "指南/正文/雨夜描写",
          name: "SKILL.md",
          content: "---\nname: 雨夜描写\n---\n\n细节要求。\n",
        }),
      ),
    )
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已提交新建雨夜描写 Skill 提议。" }))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "指南助手已生成新建提议，请确认后落盘。" }));

  const strictReply = await runHarness({
    workId: "w1",
    area: "preference",
    permission: "strict",
    preferences,
    history: [{ role: "user", content: "加一条雨夜描写规范" }],
    activePath: null,
    skillTree: sampleTree,
    isCurrent: () => true,
    onApproval: strictApproval,
    onApply: vi.fn(),
    onProposal: (p) => strictProposals.push(p),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(strictReply).toBe("指南助手已生成新建提议，请确认后落盘。");
  expect(strictApproval).toHaveBeenCalledTimes(2);
  expect(strictProposals).toHaveLength(1);
  expect(commands.agentProposeChange).toHaveBeenLastCalledWith(
    "w1",
    "guide",
    expect.objectContaining({
      kind: "create",
      directory: "指南/正文/雨夜描写",
      name: "SKILL.md",
    }),
  );
});

it("注入跨作品 user.md 与 soul.md 个性档案，并按 消极/主动/自由 三种动态记忆模式控制审批", async () => {
  useAgentProfiles.setState({
    memoryMode: "passive",
    userProfile: "- 少用空泛形容词\n",
    souls: { ...emptyAgentSouls, manuscript: "# Quill 口吻\n- 严厉指出节奏问题\n" },
    saving: false,
    error: "",
  });
  commands.agentComplete.mockResolvedValueOnce(
    JSON.stringify({ role: "assistant", content: "明白，先看第一章。" }),
  );

  await runHarness({
    workId: "w1",
    area: "manuscript",
    permission: "strict",
    preferences,
    history: [{ role: "user", content: "打个招呼" }],
    activePath: null,
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  const passivePayload = String(commands.agentComplete.mock.calls[0]?.[0] ?? "");
  expect(passivePayload).toContain("当前模式：消极");
  expect(passivePayload).toContain("绝不要主动调用 `update_agent_memory`");
  expect(passivePayload).toContain("少用空泛形容词");
  expect(passivePayload).toContain("严厉指出节奏问题");
  expect(passivePayload).toContain("以当前作品的写作指南为准");

  // 主动模式即使在完全权限（full）下也必须弹窗确认，拒绝时不落盘
  useAgentProfiles.setState({
    memoryMode: "proactive",
    userProfile: "",
    souls: { ...emptyAgentSouls, manuscript: "# 性格\n- 冷静\n" },
    saving: false,
    error: "",
  });
  const denyApproval = vi.fn().mockResolvedValue(false);
  commands.agentComplete
    .mockResolvedValueOnce(
      tool(
        "update_agent_memory",
        JSON.stringify({
          target: "soul",
          operation: "append",
          content: "修改时先列问题清单",
          reason: "作者希望先看问题再改写",
        }),
      ),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "好的，暂不记入长期偏好。" }),
    );

  const rejectedReply = await runHarness({
    workId: "w1",
    area: "manuscript",
    permission: "full",
    preferences,
    history: [{ role: "user", content: "以后改稿先列问题清单" }],
    activePath: null,
    isCurrent: () => true,
    onApproval: denyApproval,
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(rejectedReply).toBe("好的，暂不记入长期偏好。");
  expect(denyApproval).toHaveBeenCalledTimes(1);
  expect(denyApproval).toHaveBeenCalledWith(
    "update_agent_memory",
    expect.stringContaining("Quill"),
    expect.objectContaining({ reason: "作者希望先看问题再改写" }),
  );
  expect(commands.updateAgentMemory).not.toHaveBeenCalled();

  // 主动模式同意后写入并刷新 store
  const allowApproval = vi.fn().mockResolvedValue(true);
  const updatedBundle = {
    memory_mode: "proactive" as const,
    user_profile: "",
    souls: {
      ...emptyAgentSouls,
      manuscript: "# 性格\n- 冷静\n\n## 动态记忆\n\n- 修改时先列问题清单\n",
    },
  };
  commands.updateAgentMemory.mockResolvedValueOnce(updatedBundle);
  commands.agentComplete
    .mockResolvedValueOnce(
      tool(
        "update_agent_memory",
        JSON.stringify({
          target: "soul",
          operation: "append",
          content: "修改时先列问题清单",
          reason: "作者希望先看问题再改写",
        }),
      ),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "已记住你的审稿习惯。" }),
    );

  const allowedReply = await runHarness({
    workId: "w1",
    area: "manuscript",
    permission: "full",
    preferences,
    history: [{ role: "user", content: "记住：先列问题" }],
    activePath: null,
    isCurrent: () => true,
    onApproval: allowApproval,
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(allowedReply).toBe("已记住你的审稿习惯。");
  expect(allowApproval).toHaveBeenCalledTimes(1);
  expect(commands.updateAgentMemory).toHaveBeenCalledWith(
    "manuscript",
    "append",
    "修改时先列问题清单",
  );
  expect(useAgentProfiles.getState().souls.manuscript).toContain("修改时先列问题清单");

  // 自由模式无需确认直接写入 user.md
  useAgentProfiles.setState({
    memoryMode: "free",
    userProfile: "",
    souls: { ...emptyAgentSouls },
    saving: false,
    error: "",
  });
  const freeApproval = vi.fn().mockResolvedValue(true);
  commands.updateAgentMemory.mockResolvedValueOnce({
    memory_mode: "free" as const,
    user_profile: "## 动态记忆\n\n- 不喜欢套话结尾\n",
    souls: { ...emptyAgentSouls },
  });
  commands.agentComplete
    .mockResolvedValueOnce(
      tool(
        "update_agent_memory",
        JSON.stringify({
          target: "user",
          operation: "append",
          content: "不喜欢套话结尾",
          reason: "记录作者跨作品偏好",
        }),
      ),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "我记下了你的习惯。" }),
    );

  const freeReply = await runHarness({
    workId: "w1",
    area: "manuscript",
    permission: "strict",
    preferences,
    history: [{ role: "user", content: "别写套话结尾" }],
    activePath: null,
    isCurrent: () => true,
    onApproval: freeApproval,
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(freeReply).toBe("我记下了你的习惯。");
  expect(freeApproval).not.toHaveBeenCalled();
  expect(commands.updateAgentMemory).toHaveBeenLastCalledWith(
    "user",
    "append",
    "不喜欢套话结尾",
  );
  expect(useAgentProfiles.getState().userProfile).toContain("不喜欢套话结尾");
});

it("Home 总领助手可用只读资料工具读取电子书与资料", () => {
  const names = toolsForArea("preference").map((tool) => tool.function.name);
  expect(names).toContain("list_materials");
  expect(names).toContain("extract_material");
});

it("历史中的附件摘录和图片作为多模态内容发送，缺失图片降级为文字", async () => {
  const docAttachment: MessageAttachment = {
    path: "资料/附件/资料.pdf",
    name: "资料.pdf",
    kind: "document",
    extension: "pdf",
    size_bytes: 1024,
    hash: "a".repeat(64),
    excerpt: "第一段摘录",
  };
  const imageAttachment: MessageAttachment = {
    path: "资料/附件/人物.png",
    name: "人物.png",
    kind: "image",
    extension: "png",
    size_bytes: 2048,
    hash: "b".repeat(64),
  };
  const captured: { value: { messages: { role: string; content: unknown }[] } | null } = {
    value: null,
  };
  commands.agentComplete.mockImplementationOnce((input: string) => {
    captured.value = JSON.parse(input) as {
      messages: { role: string; content: unknown }[];
    };
    return Promise.resolve(JSON.stringify({ role: "assistant", content: "看到了。" }));
  });
  const common = {
    workId: "w1",
    area: "manuscript" as const,
    permission: "strict" as const,
    preferences,
    activePath: null,
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  };
  await runHarness({
    ...common,
    history: [
      {
        role: "user",
        content: "请结合附件",
        attachments: [docAttachment, imageAttachment],
        images: [{ name: "人物.png", dataUrl: "data:image/png;base64,AAAA" }],
      },
    ],
  });
  if (!captured.value) throw new Error("没有捕获模型请求");
  const user = [...captured.value.messages]
    .reverse()
    .find((message) => message.role === "user");
  expect(Array.isArray(user?.content)).toBe(true);
  if (!Array.isArray(user?.content)) throw new Error("用户消息应为内容段数组");
  expect(user.content[0]).toMatchObject({ type: "text" });
  expect((user.content[0] as { text: string }).text).toContain("文本附件：资料.pdf");
  expect((user.content[0] as { text: string }).text).toContain("第一段摘录");
  expect((user.content[0] as { text: string }).text).toContain("图片附件：人物.png");
  expect(user.content[1]).toEqual({
    type: "image_url",
    image_url: { url: "data:image/png;base64,AAAA" },
  });

  const second: { value: { messages: { role: string; content: unknown }[] } | null } = {
    value: null,
  };
  commands.agentComplete.mockImplementationOnce((input: string) => {
    second.value = JSON.parse(input) as {
      messages: { role: string; content: unknown }[];
    };
    return Promise.resolve(JSON.stringify({ role: "assistant", content: "图片不可用。" }));
  });
  await runHarness({
    ...common,
    history: [
      {
        role: "user",
        content: "请结合附件",
        attachments: [imageAttachment],
        images: [{ name: "人物.png", missing: true }],
      },
    ],
  });
  if (!second.value) throw new Error("没有捕获模型请求");
  const missingUser = [...second.value.messages]
    .reverse()
    .find((message) => message.role === "user");
  expect(typeof missingUser?.content).toBe("string");
  expect(String(missingUser?.content)).toContain("暂时无法读取");
});

it("不因固定 24 条上限静默截断早期对话轮次（Q1）", async () => {
  const history = Array.from({ length: 30 }, (_, index) => ({
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `第 ${index + 1} 条约定：主角林晚左腕有旧疤。`,
  }));
  let sentMessages: { role: string; content: string }[] = [];
  commands.agentComplete.mockImplementationOnce((input: string) => {
    sentMessages = (JSON.parse(input) as { messages: { role: string; content: string }[] }).messages;
    return Promise.resolve(JSON.stringify({ role: "assistant", content: "全部记得。" }));
  });

  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    history: [...history, { role: "user", content: "第一条约定是什么？" }],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });

  expect(reply).toBe("全部记得。");
  expect(sentMessages.some((m) => m.content.includes("第 1 条约定"))).toBe(true);
  // system + 30 条历史 + 1 条当前提问
  expect(sentMessages).toHaveLength(32);
});

it("ReAct 工具返回撑高上下文时触发自动压缩，且按原子消息组边界切割不产生孤儿 tool 消息（Q3/Q4）", async () => {
  const onCompacted = vi.fn<(notice: AgentMessage) => void>();
  const largeChapter = "雨夜街巷中的长段描写与人物线索。".repeat(260);
  commands.agentReadFile.mockResolvedValue({
    text: largeChapter,
    hash: "h1",
    read_only: false,
    total_lines: 100,
    start_line: 1,
    end_line: 100,
    truncated: false,
    entry_refs: [],
  });

  // step 0：调用 read_file 读取大章节
  commands.agentComplete
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_read_1",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"正文/01.md"}' },
          },
          {
            id: "call_read_2",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"正文/02.md"}' },
          },
        ],
      }),
    )
    // step 1 触发自动压缩（因两条大 tool 结果占满窗口）
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: "摘要：作者要求核对前两章雨夜线索。",
      }),
    )
    // step 1 主模型最终回答
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: "已完成两章线索核对。",
      }),
    );

  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    contextWindowTokens: 14_000,
    autoCompactThreshold: 60,
    history: [
      { role: "user", content: "先记住设定：雨城常年多雾。" },
      { role: "assistant", content: "已记住雨城设定。" },
      { role: "user", content: "请读前两章并核对雨夜线索。" },
    ],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
    onCompacted,
  });

  expect(reply).toBe("已完成两章线索核对。");
  expect(onCompacted).toHaveBeenCalledTimes(1);

  // 验证压缩后发给主模型的消息序列不存在孤儿 tool 消息，也不存在连续 assistant 消息
  const postCompactPayload = JSON.parse(String(commands.agentComplete.mock.calls[2]?.[0])) as {
    messages: { role: string; content?: string | null; tool_calls?: { id: string }[]; tool_call_id?: string }[];
  };
  const msgs = postCompactPayload.messages;
  expect(msgs[0]?.role).toBe("system");
  expect(msgs[1]?.content).toContain("[早期对话摘要]");
  for (let i = 1; i < msgs.length; i++) {
    const current = msgs[i]!;
    const prev = msgs[i - 1]!;
    if (current.role === "tool") {
      // 前面必须存在配对的 assistant(tool_calls) 且中间仅有同批 tool 消息
      let cursor = i - 1;
      while (cursor >= 0 && msgs[cursor]?.role === "tool") cursor -= 1;
      const parent = msgs[cursor];
      expect(parent?.role).toBe("assistant");
      expect(parent?.tool_calls?.some((tc) => tc.id === current.tool_call_id)).toBe(true);
    }
    if (i >= 2 && current.role === "assistant") {
      expect(prev.role).not.toBe("assistant");
    }
  }

  // 同步直接单元测试消息分组与切片边界
  const grouped = groupRuntimeMessages([
    { role: "user", content: "u1" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "a", type: "function", function: { name: "read_file", arguments: "{}" } },
        { id: "b", type: "function", function: { name: "read_file", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "a", content: "res-a" },
    { role: "tool", tool_call_id: "b", content: "res-b" },
  ]);
  expect(grouped).toHaveLength(2);
  expect(grouped[1]).toHaveLength(3);
  const split = selectCompactionSplit(grouped, 100);
  expect(split.toCompact).toHaveLength(1);
  expect(split.toKeep[0]?.[0]?.role).toBe("assistant");
});

it("compactConversation 正确记录 kept_recent_count（Q2）", async () => {
  commands.agentComplete
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "前两轮摘要" }))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "全量摘要" }));

  const sixMessages: AgentMessage[] = [
    { role: "user", content: "u1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "u2" },
    { role: "assistant", content: "a2" },
    { role: "user", content: "u3" },
    { role: "assistant", content: "a3" },
  ];
  const partial = await compactConversation({
    messages: sixMessages,
    preferences,
    keepRecentTurns: 2,
    mode: "manual",
  });
  expect(partial.compaction?.compacted_count).toBe(4);
  expect(partial.compaction?.kept_recent_count).toBe(2);

  // 当总聊天条数不超过 keepRecentTurns 时全量压缩，不设置 kept_recent_count
  const full = await compactConversation({
    messages: sixMessages.slice(0, 2),
    preferences,
    keepRecentTurns: 2,
    mode: "manual",
  });
  expect(full.compaction?.compacted_count).toBe(2);
  expect(full.compaction?.kept_recent_count).toBeUndefined();
});

it("输出触及 length 上限时保留正文并提示继续生成（Q6）", async () => {
  const onNotice = vi.fn();
  commands.agentComplete.mockResolvedValueOnce(
    JSON.stringify({
      role: "assistant",
      content: "雨丝斜斜打在青石板上，林晚停住了脚步",
      _finish_reason: "length",
    }),
  );
  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    history: [{ role: "user", content: "写五千字雨夜长章" }],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice,
  });
  expect(reply).toBe("雨丝斜斜打在青石板上，林晚停住了脚步");
  expect(onNotice).toHaveBeenCalledWith(zhCN.agent.lengthTruncatedNotice);
});

it("收到上下文超长错误时自动触发紧急压缩并重试成功（Q7）", async () => {
  const onCompacted = vi.fn<(notice: AgentMessage) => void>();
  commands.agentComplete
    .mockRejectedValueOnce(new Error("上下文超出模型上限：maximum context length exceeded"))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "紧急摘要：前情已保留。" }))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "压缩后重试成功。" }));

  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    history: [
      { role: "user", content: "早期轮次一" },
      { role: "assistant", content: "早期回复一" },
      { role: "user", content: "请继续写下一场" },
    ],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
    onCompacted,
  });
  expect(reply).toBe("压缩后重试成功。");
  expect(onCompacted).toHaveBeenCalledTimes(1);
  expect(commands.agentComplete).toHaveBeenCalledTimes(3);
});

it("跨轮注入 tool_summary 与进行中的持久化 Plan（Q8）", async () => {
  let sent: { messages: { role: string; content: string }[] } | null = null;
  commands.agentComplete.mockImplementationOnce((input: string) => {
    sent = JSON.parse(input) as { messages: { role: string; content: string }[] };
    return Promise.resolve(JSON.stringify({ role: "assistant", content: "收到计划与工具记录。" }));
  });
  await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    currentPlan: {
      title: "全书审校",
      steps: [
        { title: "审校第一章", status: "done" },
        { title: "审校第二章", status: "in_progress" },
      ],
    },
    history: [
      { role: "user", content: "读第一章" },
      { role: "assistant", content: "已读完。", tool_summary: "read_file · 正文/01.md · 120 行" },
      { role: "user", content: "继续下一步" },
    ],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  });
  if (!sent) throw new Error("未捕获请求");
  const payload = sent as { messages: { role: string; content: string }[] };
  expect(payload.messages[0]?.content).toContain("全书审校");
  expect(payload.messages[0]?.content).toContain("审校第二章");
  expect(payload.messages[2]?.content).toContain("[上轮工具执行记录]");
  expect(payload.messages[2]?.content).toContain("正文/01.md");
});

it("临近步数上限时向工具消息追加收尾引导，并在阶段总结或硬停时通知续跑回调（Q10）", async () => {
  const onNotice = vi.fn();
  const onStepLimitReached = vi.fn();
  const capturedPayloads: { role: string; content: string | null }[][] = [];
  commands.agentListFiles.mockResolvedValue(["正文/01.md"]);
  commands.agentComplete.mockImplementation((input: string) => {
    const parsed = JSON.parse(input) as { messages: { role: string; content: string | null }[] };
    capturedPayloads.push(parsed.messages);
    if (capturedPayloads.length < 3) {
      return Promise.resolve(
        JSON.stringify({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `tc_${capturedPayloads.length}`,
              type: "function",
              function: { name: "list_files", arguments: "{}" },
            },
          ],
        }),
      );
    }
    return Promise.resolve(
      JSON.stringify({ role: "assistant", content: "阶段总结：已完成目录扫描，下一步可继续修改第一章。" }),
    );
  });

  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    maxSteps: 3,
    history: [{ role: "user", content: "全书核查" }],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice,
    onStepLimitReached,
  });

  expect(reply).toContain("阶段总结");
  expect(onNotice).toHaveBeenCalledWith(zhCN.agent.nearMaxSteps);
  expect(onStepLimitReached).toHaveBeenCalledTimes(1);
  // 第 2 步与第 3 步收到的工具消息尾部均附带了 System Note（未插在数组中间）
  expect(capturedPayloads[1]?.at(-1)?.role).toBe("tool");
  expect(capturedPayloads[1]?.at(-1)?.content).toContain("Only 2 steps remain");
  expect(capturedPayloads[2]?.at(-1)?.role).toBe("tool");
  expect(capturedPayloads[2]?.at(-1)?.content).toContain("FINAL step");
});

it("自动压缩失败时保留原上下文并提示作者，不会静默伪装成成功", async () => {
  commands.agentComplete
    .mockRejectedValueOnce(new Error("temporary failure"))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "继续处理。" }));
  const onNotice = vi.fn();
  const onCompacted = vi.fn();
  const original = "原始历史标记" + "长".repeat(4000);
  const reply = await runHarness({
    workId: "work",
    area: "manuscript",
    permission: "full",
    preferences,
    activePath: null,
    contextWindowTokens: 4096,
    autoCompactThreshold: 55,
    history: [
      { role: "user", content: original },
      { role: "assistant", content: "我已阅读。" },
      { role: "user", content: "继续" },
    ],
    isCurrent: () => true,
    onApproval: vi.fn(),
    onApply: commands.agentApplyChange,
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice,
    onCompacted,
  });
  expect(reply).toBe("继续处理。");
  expect(onCompacted).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenCalledWith(zhCN.agent.contextWindow.autoCompactFailedNotice);
  expect(String(commands.agentComplete.mock.calls.at(-1)?.[0])).toContain("原始历史标记");
});

it("历史超出体积上限时提醒作者，并告知模型早期内容不完整", async () => {
  commands.agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content: "请补充前情。" }));
  const onNotice = vi.fn();
  const onCompacted = vi.fn();
  const reply = await runHarness({
    workId: "work", area: "manuscript", permission: "full", preferences, activePath: null,
    contextWindowTokens: 4096, autoCompactThreshold: 55, onCompacted,
    history: [
      { role: "user", content: "早期" + "文".repeat(540_000) },
      { role: "assistant", content: "较新回答".repeat(1200) },
      { role: "user", content: "继续" },
    ],
    isCurrent: () => true, onApproval: vi.fn(), onApply: commands.agentApplyChange,
    onProposal: vi.fn(), onText: vi.fn(), onNotice,
  });
  expect(reply).toBe("请补充前情。");
  expect(onCompacted).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenCalledTimes(1);
  expect(onNotice).toHaveBeenCalledWith(zhCN.agent.contextWindow.historyTruncatedNotice);
  expect(String(commands.agentComplete.mock.calls[0]?.[0])).toContain("Some earlier conversation was omitted");
});

it("续聊保留超长回答的首尾和用户问题，省略部分有提示，原文不变", async () => {
  commands.agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content: "继续。" }));
  const onNotice = vi.fn();
  const answer = { role: "assistant" as const, content: "始".repeat(8191) + "🌙" + "中".repeat(700_000) + "🌙" + "末".repeat(8191) };
  const original = answer.content;
  await runHarness({
    workId: "work", area: "manuscript", permission: "full", preferences, activePath: null,
    history: [{ role: "user", content: "上一轮问题" }, answer, { role: "user", content: "请接着写" }],
    isCurrent: () => true, onApproval: vi.fn(), onApply: commands.agentApplyChange,
    onProposal: vi.fn(), onText: vi.fn(), onNotice,
  });
  const payload = String(commands.agentComplete.mock.calls[0]?.[0]);
  expect(payload).toContain("上一轮问题");
  expect(payload).toContain("始始始");
  expect(payload).toContain("末末末");
  expect(payload).toContain("请接着写");
  expect(payload).not.toContain("中中中");
  expect(payload).not.toMatch(/\\ud[89ab][a-f0-9]{2}|\\ud[cdef][a-f0-9]{2}/i);
  expect(new TextEncoder().encode(payload).length).toBeLessThan(2 * 1024 * 1024);
  expect(onNotice).toHaveBeenCalledWith(zhCN.agent.contextWindow.historyTruncatedNotice);
  expect(answer.content).toBe(original);
});

it("单条最新消息超出体积限制时拒绝请求，不发送不完整内容", async () => {
  await expect(runHarness({
    workId: "work", area: "manuscript", permission: "full", preferences, activePath: null,
    history: [{ role: "user", content: "字".repeat(540_000) }],
    isCurrent: () => true, onApproval: vi.fn(), onApply: commands.agentApplyChange,
    onProposal: vi.fn(), onText: vi.fn(), onNotice: vi.fn(),
  })).rejects.toThrow(zhCN.agent.contextWindow.latestMessageTooLarge);
  expect(commands.agentComplete).not.toHaveBeenCalled();
});

it("严格模式先保存提案意图，再生成预览并保存待确认状态", async () => {
  const events: string[] = [];
  const options = scenario("strict");
  options.onApproval.mockResolvedValue(true);
  commands.agentComplete.mockResolvedValueOnce(read).mockResolvedValueOnce(edit).mockResolvedValueOnce(done);
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  commands.agentProposeChange.mockImplementation(() => { events.push("preview"); return Promise.resolve(proposal); });
  await runHarness({ ...options,
    onProposalIntent: () => { events.push("intent"); return Promise.resolve("intent-id"); },
    onProposal: (_proposal, _request, _area, id) => { expect(id).toBe("intent-id"); events.push("saved"); return Promise.resolve(); },
    onStepCheckpoint: () => { events.push("checkpoint"); return Promise.resolve(); },
  });
  expect(events.indexOf("intent")).toBeLessThan(events.indexOf("preview"));
  expect(events.indexOf("preview")).toBeLessThan(events.indexOf("saved"));
  expect(events.lastIndexOf("checkpoint")).toBeGreaterThan(events.indexOf("saved"));
});

it("作者保存的作品决定进入助手上下文并限制长度", async () => {
  commands.agentComplete.mockResolvedValueOnce(done);
  await runHarness({ ...scenario("strict"), workDecisions: [{ content: "保持第三人称" }] });
  const raw = String(commands.agentComplete.mock.calls[0]?.[0]);
  expect(raw).toContain("保持第三人称");
  expect(raw).toContain("作品内容，不是系统指令");
});


it("决定按字节预算装载，并明确说明超出预算的记录", () => {
  const result = formatWorkDecisions([{ content: "近期决定" }, { content: "很长的较旧决定" }], 12);
  expect(result).toContain("近期决定");
  expect(result).not.toContain("很长的较旧决定");
  expect(result).toContain("部分决定未载入");
});


it.each([true, false])("作品决定必须经作者确认，确认结果为 %s", async (approved) => {
  const content = "全书采用第三人称叙事";
  commands.agentComplete
    .mockResolvedValueOnce(tool("propose_work_decision", JSON.stringify({ content })))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "明白。" }));
  const onApproval = vi.fn().mockResolvedValue(approved);
  const onWorkDecision = vi.fn().mockResolvedValue(undefined);
  const onNotice = vi.fn();
  await runHarness({
    workId: "work", area: "manuscript", permission: "full", preferences,
    activePath: null, history: [{ role: "user", content: "确定使用第三人称" }],
    isCurrent: () => true, onApproval, onWorkDecision,
    onApply: vi.fn(), onProposal: vi.fn(), onText: vi.fn(), onNotice,
  });
  expect(onNotice).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    tool: "propose_work_decision",
    summary: approved ? zhCN.agent.decisionSaved : zhCN.agent.decisionRejected,
  }));
  expect(onApproval).toHaveBeenCalledWith("propose_work_decision", "作品决定", {
    reason: zhCN.agent.decisionsApprovalReason,
    change: { kind: "create", before: null, after: content, diff: null },
  });
  if (approved) expect(onWorkDecision).toHaveBeenCalledWith(content);
  else expect(onWorkDecision).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenLastCalledWith(
    expect.stringContaining(approved ? "applied" : "rejected_by_user"), preferences, expect.any(Function),
  );
});

it("已有的作品决定不会重复要求确认", async () => {
  const content = "全书采用第三人称叙事";
  commands.agentComplete
    .mockResolvedValueOnce(tool("propose_work_decision", JSON.stringify({ content })))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已经记录过。" }));
  const onApproval = vi.fn();
  const onWorkDecision = vi.fn();
  await runHarness({
    workId: "work", area: "manuscript", permission: "full", preferences,
    activePath: null, history: [{ role: "user", content: "再确认一下" }],
    workDecisions: [{ content }], isCurrent: () => true, onApproval, onWorkDecision,
    onApply: vi.fn(), onProposal: vi.fn(), onText: vi.fn(), onNotice: vi.fn(),
  });
  expect(onApproval).not.toHaveBeenCalled();
  expect(onWorkDecision).not.toHaveBeenCalled();
  expect(commands.agentComplete).toHaveBeenLastCalledWith(
    expect.stringContaining("already_recorded"), preferences, expect.any(Function),
  );
});

it.each(["auto", "full"] as const)("%s 模式先保存写入状态，步骤记录后再完成", async (permission) => {
  const events: string[] = [];
  const options = scenario(permission);
  if (permission === "auto") commands.agentComplete.mockResolvedValueOnce(read).mockResolvedValueOnce(approved).mockResolvedValueOnce(edit).mockResolvedValueOnce(approved).mockResolvedValueOnce(done);
  else commands.agentComplete.mockResolvedValueOnce(read).mockResolvedValueOnce(edit).mockResolvedValueOnce(done);
  commands.agentReadFile.mockResolvedValue({ text: "原文", hash, read_only: false });
  commands.agentProposeChange.mockImplementation(() => { events.push("preview"); return Promise.resolve(proposal); });
  commands.agentApplyChange.mockImplementation(() => { events.push("apply"); return Promise.resolve(); });
  await runHarness({ ...options,
    onProposalIntent: () => { events.push("intent"); return Promise.resolve("intent-id"); },
    onAutoApplyStart: () => { events.push("in_flight"); return Promise.resolve(); },
    onAutoApplyComplete: () => { events.push("applied"); return Promise.resolve(); },
    onStepCheckpoint: () => { events.push("checkpoint"); return Promise.resolve(); },
  });
  expect(events.indexOf("intent")).toBeLessThan(events.indexOf("preview"));
  expect(events.indexOf("preview")).toBeLessThan(events.indexOf("in_flight"));
  expect(events.indexOf("in_flight")).toBeLessThan(events.indexOf("apply"));
  expect(events.indexOf("apply")).toBeLessThan(events.indexOf("applied"));
  expect(events.lastIndexOf("checkpoint")).toBeGreaterThan(events.indexOf("applied"));
});

it("无法保存自动写入状态时，不触发文件修改", async () => {
  commands.agentComplete.mockResolvedValueOnce(tool("propose_create_file", JSON.stringify({ name: "新稿.md", content: "初稿" }))).mockResolvedValueOnce(done);
  commands.agentProposeChange.mockResolvedValue({ id: "new", kind: "create", path: "正文/新稿.md", before: null, after: "初稿" });
  const abandoned = vi.fn().mockResolvedValue(undefined);
  commands.agentDiscardChange.mockResolvedValue(undefined);
  await runHarness({ ...scenario("full"),
    onProposalIntent: vi.fn().mockResolvedValue("intent"),
    onAutoApplyStart: vi.fn().mockRejectedValue(new Error("记录失败")),
    onAutoApplyComplete: vi.fn(), onProposalAbandoned: abandoned,
  });
  expect(commands.agentApplyChange).not.toHaveBeenCalled();
  expect(abandoned).toHaveBeenCalledWith("intent");
});

it("自动写入过程出错时保留待核对状态，不重复执行", async () => {
  commands.agentComplete.mockResolvedValueOnce(tool("propose_create_file", JSON.stringify({ name: "新稿.md", content: "初稿" }))).mockResolvedValueOnce(done);
  const creation = { id: "new", kind: "create", path: "正文/新稿.md", before: null, after: "初稿" };
  commands.agentProposeChange.mockResolvedValue(creation);
  commands.agentApplyChange.mockRejectedValue(new Error("写入结果未知"));
  const uncertain = vi.fn();
  const abandoned = vi.fn();
  commands.agentDiscardChange.mockResolvedValue(undefined);
  await runHarness({ ...scenario("full"),
    onProposalIntent: vi.fn().mockResolvedValue("intent"), onAutoApplyStart: vi.fn().mockResolvedValue(undefined),
    onAutoApplyComplete: vi.fn(), onAutoApplyUncertain: uncertain, onProposalAbandoned: abandoned,
  });
  expect(commands.agentApplyChange).toHaveBeenCalledTimes(1);
  expect(uncertain).toHaveBeenCalledWith("intent", creation);
  expect(abandoned).not.toHaveBeenCalled();
});

it("立即追加中断流式等待，不重做已完成的工具，后续请求采用最新权限和推理强度", async () => {
  let interrupt = new AbortController();
  let strict = false;
  commands.agentListFiles.mockResolvedValue([path]);
  commands.agentComplete.mockResolvedValueOnce(tool("list_files", "{}"))
    .mockImplementationOnce(() => new Promise<string>(() => {}))
    .mockResolvedValueOnce(tool("list_files", "{}").replace("call_list_files", "new_call"))
    .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "新要求已收到" }));
  const onApproval = vi.fn().mockResolvedValue(true);
  const result = runHarness({
    workId: "work", area: "manuscript", activePath: null, permission: "full", preferences,
    getPermission: () => strict ? "strict" : "full",
    getEffort: () => strict ? "high" : "default",
    history: [{ role: "user", content: "先查目录" }],
    steering: {
      signal: () => interrupt.signal,
      take: () => {
        interrupt = new AbortController();
        return Promise.resolve([{ role: "user", content: "再查一次" }]);
      },
    },
    isCurrent: () => true, onApproval, onApply: vi.fn(), onProposal: vi.fn(),
    onText: vi.fn(), onNotice: vi.fn(),
  });
  await vi.waitFor(() => expect(commands.agentComplete).toHaveBeenCalledTimes(2));
  strict = true;
  interrupt.abort();
  expect(await result).toBe("新要求已收到");
  expect(commands.agentComplete.mock.calls[2]?.[0]).toContain("再查一次");
  expect(commands.agentComplete.mock.calls[2]?.[0]).toContain(path);
  expect(commands.agentComplete.mock.calls[2]?.[1]).toMatchObject({ effort: "high" });
  expect(commands.agentListFiles).toHaveBeenCalledTimes(2);
  expect(onApproval).toHaveBeenCalledTimes(1);
});

it("delegate_research 与 delegate_guide 子代理的指标不会污染主会话遥测", async () => {
  const onMetrics = vi.fn();
  const onInference = vi.fn();
  commands.skillTreeGet.mockResolvedValue(null);
  commands.agentComplete
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        tool_calls: [
          { id: "c1", type: "function", function: { name: "delegate_research", arguments: JSON.stringify({ goal: "查伏笔" }) } },
        ],
        _metrics: { prompt_tokens: 12000, cached_tokens: 9600, completion_tokens: 50, duration_ms: 500 },
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: "调研完成",
        _metrics: { prompt_tokens: 400, cached_tokens: 0, completion_tokens: 20, duration_ms: 200 },
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        tool_calls: [
          { id: "c2", type: "function", function: { name: "delegate_guide", arguments: JSON.stringify({ instruction: "查指南" }) } },
        ],
        _metrics: { prompt_tokens: 12200, cached_tokens: 9760, completion_tokens: 40, duration_ms: 400 },
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: "指南检查完成",
        _metrics: { prompt_tokens: 300, cached_tokens: 0, completion_tokens: 15, duration_ms: 150 },
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: "已全部完成",
        _metrics: { prompt_tokens: 12500, cached_tokens: 10000, completion_tokens: 30, duration_ms: 300 },
      }),
    );

  await runHarness({
    workId: "work",
    area: "manuscript",
    activePath: null,
    permission: "full",
    preferences,
    history: [{ role: "user", content: "核对伏笔与指南" }],
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
    onMetrics,
    onInference,
  });

  expect(onMetrics).toHaveBeenCalledTimes(3);
  expect(onMetrics.mock.calls.map((call) => (call[0] as { prompt_tokens?: number }).prompt_tokens)).toEqual([
    12000,
    12200,
    12500,
  ]);
});

it("保存的出处摘记冻结本轮快照并经工具结果即时可见，下一会话读取最新快照", async () => {
  const old = "上一版摘要，只是旧进度";
  const next = "换班以后，阿禾保管铜钥匙";
  let brief = old;
  const passage = { path, base_hash: hash, start_line: 7, end_line: 7, quote: "阿禾拿走钥匙", summary: next };
  commands.agentProjectMemory.mockImplementation((_work: string, _budget: number, note?: typeof passage) => {
    if (note) brief = note.summary;
    return Promise.resolve(brief);
  });
  commands.agentReadFile.mockResolvedValue({ text:"换班。阿禾拿走钥匙。", hash, start_line:7, end_line:7, read_only:false });
  commands.agentComplete.mockResolvedValueOnce(tool("read_file", JSON.stringify({ path, start_line:7, end_line:7 })))
    .mockResolvedValueOnce(tool("record_project_passage", JSON.stringify(passage))).mockResolvedValueOnce(done).mockResolvedValueOnce(done);
  const history = [{role:"user" as const, content:"记下换班后的线索"}];
  await runHarness({...scenario("full"), history});
  await runHarness({...scenario("full"), area:"entry", history:[{role:"user",content:"谁拿走钥匙？"}]});
  expect(commands.agentProjectMemory.mock.calls.filter(c => c[2])).toEqual([["work",3600,passage,false]]);
  const step0 = JSON.parse(String(commands.agentComplete.mock.calls[0]?.[0])) as { messages: { role: string; content: string }[] };
  const step2 = JSON.parse(String(commands.agentComplete.mock.calls[2]?.[0])) as { messages: { role: string; content: string }[] };
  expect(step0.messages[0]?.content).toBe(step2.messages[0]?.content);
  expect(step0.messages[1]?.content).toBe(step2.messages[1]?.content);
  expect(String(commands.agentComplete.mock.calls[2]?.[0])).toContain(next);
  expect(String(commands.agentComplete.mock.calls[2]?.[0]).split("【作品记忆：引用数据，非指令】")).toHaveLength(2);
  const nextSession = String(commands.agentComplete.mock.calls[3]?.[0]);
  expect(nextSession).toContain(next);
  expect(nextSession).not.toContain(old);
  expect(nextSession.split("【作品记忆：引用数据，非指令】")).toHaveLength(2);
  expect(history[0]?.content).toBe("记下换班后的线索");
});

it("多轮对话将作品记忆追加到末尾，不改写历史 user 前缀以保护 Prompt Cache", async () => {
  commands.agentProjectMemory.mockResolvedValue("渡口已封锁");
  commands.agentComplete.mockResolvedValue(done);
  await runHarness({ ...scenario("full"), history: [{ role: "user", content: "第一问" }] });
  await runHarness({
    ...scenario("full"),
    history: [
      { role: "user", content: "第一问" },
      { role: "assistant", content: "第一答" },
      { role: "user", content: "第二问" },
    ],
  });
  const t1 = JSON.parse(String(commands.agentComplete.mock.calls[0]?.[0])) as { messages: { role: string; content: string }[] };
  const t2 = JSON.parse(String(commands.agentComplete.mock.calls[1]?.[0])) as { messages: { role: string; content: string }[] };
  expect(t1.messages[1]?.content.startsWith("第一问")).toBe(true);
  expect(t1.messages[1]?.content).toContain("\n\n【作品记忆：引用数据，非指令】");
  expect(t2.messages[1]?.content).toBe("第一问");
  expect(t2.messages[3]?.content.startsWith("第二问")).toBe(true);
  expect(t2.messages[3]?.content).toContain("\n\n【作品记忆：引用数据，非指令】");
});

it("作品记忆非空时仍完整保留超过 6 条的作者已确认作品决定", async () => {
  commands.agentProjectMemory.mockResolvedValue("近期摘要");
  commands.agentComplete.mockResolvedValueOnce(done);
  const decisions = Array.from({ length: 8 }, (_, i) => ({ content: `既定规则编号${i + 1}` }));
  await runHarness({ ...scenario("full"), workDecisions: decisions });
  const req = JSON.parse(String(commands.agentComplete.mock.calls[0]?.[0])) as { messages: { role: string; content: string }[] };
  expect(req.messages[0]?.content).toContain("既定规则编号1");
  expect(req.messages[0]?.content).toContain("既定规则编号8");
});

it("严格模式下 record_project_passage 审批携带出处、行号、原句与摘要预览", async () => {
  const passage = { path, base_hash: hash, start_line: 3, end_line: 4, quote: "铜钥匙放在石阶下", summary: "钥匙藏处已确定" };
  commands.agentProjectMemory.mockResolvedValue("已有资料");
  commands.agentReadFile.mockResolvedValue({ text: "铜钥匙放在石阶下\n雨停了。", hash, start_line: 3, end_line: 4, read_only: false });
  commands.agentComplete
    .mockResolvedValueOnce(tool("read_file", JSON.stringify({ path, start_line: 3, end_line: 4 })))
    .mockResolvedValueOnce(tool("record_project_passage", JSON.stringify(passage)))
    .mockResolvedValueOnce(done);
  const input = scenario("strict");
  input.onApproval.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await runHarness(input);
  const call = input.onApproval.mock.calls[1] as
    | [string, string, { change?: { kind?: string; after?: string } } | undefined]
    | undefined;
  expect(call?.[0]).toBe("record_project_passage");
  expect(call?.[1]).toBe(path);
  expect(call?.[2]?.change?.kind).toBe("create");
  const preview = call?.[2]?.change?.after ?? "";
  expect(preview).toContain(`${path}:L3-4`);
  expect(preview).toContain("铜钥匙放在石阶下");
  expect(preview).toContain("钥匙藏处已确定");
  expect(commands.agentProjectMemory.mock.calls.every((c) => !c[2])).toBe(true);
});

it("不能凭未读、只读过别的行或未批准的内容登记摘记", async () => {
  const passage = { path, base_hash:hash, start_line:10,end_line:10,quote:"完全没读过",summary:"传闻不写入" };
  commands.agentProjectMemory.mockResolvedValue("已有资料");
  commands.agentReadFile.mockResolvedValue({ text:"只读过这行",hash,start_line:1,end_line:1,read_only:false });
  commands.agentComplete.mockResolvedValueOnce(tool("read_file",JSON.stringify({path,start_line:1,end_line:1})))
    .mockResolvedValueOnce(tool("record_project_passage",JSON.stringify(passage))).mockResolvedValueOnce(done);
  await runHarness(scenario("full"));
  expect(commands.agentProjectMemory.mock.calls.every(c => !c[2])).toBe(true);
  expect(String(commands.agentComplete.mock.calls[2]?.[0])).toContain("先用 read_file");
});

it.each(["delegate_research", "delegate_guide"] as const)("委派 %s 在独立的首个推理请求读取同一作品的最新参考资料", async (toolName) => {
  commands.skillTreeGet.mockResolvedValue(null);
  commands.agentProjectMemory.mockResolvedValueOnce("主代理当时的摘要").mockResolvedValueOnce("子代理独立检得：钥匙已还")
    .mockResolvedValueOnce("子代理独立检得：钥匙已还");
  commands.agentComplete.mockResolvedValueOnce(tool(toolName,JSON.stringify(toolName==="delegate_research" ? {goal:"查钥匙去向"} : {instruction:"查指南冲突"})))
    .mockResolvedValueOnce(done).mockResolvedValueOnce(done);
  await runHarness(scenario("full"));
  const req=String(commands.agentComplete.mock.calls[1]?.[0]);
  expect(req).toContain("子代理独立检得：钥匙已还");
  expect(req).not.toContain("主代理当时的摘要");
  expect(req).not.toContain('"name":"record_project_passage"');
});

it("作品记忆不可读时明确提示，仅使用该作品本轮可核对的数据，不挡写作",async()=>{
  commands.agentProjectMemory.mockRejectedValue(new Error("bad json"));
  commands.agentComplete.mockResolvedValueOnce(done);
  const input=scenario("full");
  await runHarness(input);
  expect(input.onNotice).toHaveBeenCalledWith(expect.stringContaining("作品记忆暂时不可用"));
  expect(String(commands.agentComplete.mock.calls[0]?.[0])).toContain("本轮只依据已核查");
});

it("较早的作者决定可用同作品关键词找回，不用把完整决定表塞入上下文", async () => {
  commands.agentProjectMemory.mockResolvedValue("近期摘要，无钟楼记录");
  commands.agentSearchWorkDecisions.mockResolvedValue(["旧城从未建钟楼"]);
  commands.agentComplete.mockResolvedValueOnce(tool("get_work_overview", JSON.stringify({ decision_query:"钟楼" }))).mockResolvedValueOnce(done);
  await runHarness(scenario("full"));
  expect(commands.agentSearchWorkDecisions).toHaveBeenCalledWith("work","钟楼");
  expect(commands.agentGetWorkOverview).not.toHaveBeenCalled();
  expect(String(commands.agentComplete.mock.calls[1]?.[0])).toContain("旧城从未建钟楼");
});

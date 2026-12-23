import { beforeEach, expect, it, vi } from "vitest";
import type {
  agentUpdateSession,
  AgentChange,
  AgentMessage,
  AgentRecoveryRecord,
  AgentSession,
  AgentSettingsStatus,
  MessageAttachment,
} from "../../ipc/client";
import { registerEditorSelectionGetter, useEditorStore } from "../editor/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { addReference } from "./composer-attachments";
import { compactConversation } from "./compaction";
import { runHarness } from "./harness";
import { resetAgentPermissions } from "./permissions";
import { createAgentWorkspace } from "./store";

const ipc = vi.hoisted(() => ({
  agentCreateSession: vi.fn(),
  agentDiscardChange: vi.fn(),
  agentListSessions: vi.fn(),
  agentLoadSession: vi.fn(),
  agentLoadSessionMessages: vi.fn(),
  agentProposeChange: vi.fn(),
  agentUpdateSession: vi.fn(),
  getAgentSettings: vi.fn(),
  skillTreeGet: vi.fn(),
  agentExtractMaterial: vi.fn(),
  attachmentImageData: vi.fn(),
  getAgentPermissions: vi.fn(),
  setAgentPermission: vi.fn(),
}));
vi.mock("../../ipc/client", () => ipc);
vi.mock("./harness", () => ({ runHarness: vi.fn() }));
vi.mock("./compaction", () => ({ compactConversation: vi.fn() }));

const harness = vi.mocked(runHarness);
const compact = vi.mocked(compactConversation);
const preferences = {
  endpoint: "https://example.com/v1/chat/completions",
  model: "demo",
  effort: "default",
} as const;
const firstPath = "正文/第一章.md";
const secondPath = "大纲/第二章.md";
const apply = vi.fn();
const sessions = new Map<string, { area: WorkspaceArea; session: AgentSession }>();

function visionStatus(supportsVision: boolean): AgentSettingsStatus {
  return {
    settings: {
      id: "legacy",
      name: "DeepSeek",
      provider: "deep_seek",
      base_url: "",
      model: "demo",
      extra_models: [],
      disabled: false,
      preferred: false,
      advanced: {
        temperature: null,
        max_output_tokens: null,
        timeout_seconds: 90,
        context_window_tokens: null,
        auto_compact_threshold: null,
        supports_vision: supportsVision,
      },
    },
    endpoint: preferences.endpoint,
    has_key: true,
    key_required: true,
  };
}

const documentAttachment: MessageAttachment = {
  path: "资料/附件/资料.pdf",
  name: "资料.pdf",
  kind: "document",
  extension: "pdf",
  size_bytes: 1024,
  hash: "a".repeat(64),
};
const imageAttachment: MessageAttachment = {
  path: "资料/附件/人物.png",
  name: "人物.png",
  kind: "image",
  extension: "png",
  size_bytes: 2048,
  hash: "b".repeat(64),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function saveSession(area: WorkspaceArea) {
  const id = `session-${sessions.size + 1}`;
  const session: AgentSession = {
    summary: { id, title: null, updated_at: "2026-12-16T00:00:00Z" },
    preferences,
    messages: [],
  };
  sessions.set(id, { area, session });
  return session;
}

function runFor(message: string) {
  const call = harness.mock.calls.find(([input]) =>
    input.history.some((entry) => entry.role === "user" && entry.content === message),
  );
  if (!call) throw new Error(`未找到会话请求 ${message}`);
  return call[0];
}

beforeEach(() => {
  resetAgentPermissions();
  vi.resetAllMocks();
  sessions.clear();
  useEditorStore.setState({ activePath: null, dirty: false });
  registerEditorSelectionGetter(null);
  ipc.getAgentSettings.mockResolvedValue([]);
  ipc.getAgentPermissions.mockResolvedValue({});
  ipc.setAgentPermission.mockResolvedValue(undefined);
  ipc.skillTreeGet.mockResolvedValue(null);
  ipc.agentCreateSession.mockImplementation((_workId, area: WorkspaceArea) =>
    Promise.resolve(saveSession(area)),
  );
  ipc.agentListSessions.mockImplementation((_workId, area: WorkspaceArea) =>
    Promise.resolve(
      Array.from(sessions.values())
        .filter((entry) => entry.area === area)
        .map(({ session }) => session.summary),
    ),
  );
  ipc.agentLoadSession.mockImplementation((_workId, _area, id: string) =>
    Promise.resolve(sessions.get(id)?.session),
  );
  ipc.agentUpdateSession.mockImplementation(
    (_workId, area: WorkspaceArea, id: string, update: Parameters<typeof agentUpdateSession>[3]) => {
      const entry = sessions.get(id);
      if (!entry || entry.area !== area) throw new Error("会话已切区");
      if (update.action === "recovery") {
        entry.session = { ...entry.session, recovery: update.records ?? [] };
        return Promise.resolve(entry.session);
      }
      if (update.action === "options") {
        entry.session = { ...entry.session, preferences: {
          ...entry.session.preferences, model: update.model, effort: update.effort, native_effort: true,
          ...(update.provider ? { provider_id: update.provider.id, endpoint: update.provider.endpoint } : {}),
        } };
        return Promise.resolve(entry.session);
      }
      const messages = [...entry.session.messages, ...("messages" in update ? update.messages : [])];
      entry.session = {
        ...entry.session,
        messages,
        summary: {
          ...entry.session.summary,
          title: messages.find(({ role }) => role === "user")?.content ?? null,
        },
      };
      return Promise.resolve(entry.session);
    },
  );
  ipc.agentDiscardChange.mockResolvedValue(undefined);
});

it("仅有引用的草稿可找回，选区与文件引用共享数量和摘录预算", () => {
  const directory = createAgentWorkspace("work").area("manuscript");
  const conversation = directory.getState().active;
  const { store } = conversation;
  const selection: MessageAttachment = {
    path: firstPath, name: "@原稿", extension: "md", kind: "selection",
    hash: "", size_bytes: 0, excerpt: "甲".repeat(4100),
  };
  addReference(store, { ...selection });
  const state = store.getState();
  expect(state.attachments[0]?.excerpt).toHaveLength(4000);
  expect(state.attachmentError).toContain("4000");
  directory.getState().start();
  expect(directory.getState().history).toContain(conversation);
  expect(directory.getState().active.store.getState().attachments).toEqual([]);
  for (const text of ["乙", "丙", "丁"]) {
    addReference(store, { ...selection, excerpt: text.repeat(4000) });
  }
  expect(store.getState().attachments).toHaveLength(3);
  expect(store.getState().attachmentError).toContain("12000");
  for (let index = 0; index < 6; index++) {
    addReference(store, { ...selection, name: String(index), kind: "reference", excerpt: "" });
  }
  expect(store.getState().attachments).toHaveLength(8);
  expect(store.getState().attachmentError).toContain("8");
});

it("新会话落库期间仍能并发启动同区和跨区的会话，刷新历史时保留唯一运行实例", async () => {
  const workspace = createAgentWorkspace("work");
  const manuscript = workspace.area("manuscript").getState();
  const outline = workspace.area("outline").getState();
  const first = manuscript.active;
  const created = deferred<AgentSession>();
  let savedFirst: AgentSession | undefined;
  ipc.agentCreateSession.mockImplementationOnce((_workId, area: WorkspaceArea) => {
    savedFirst = saveSession(area);
    return created.promise;
  });
  const finished = deferred<string>();
  harness.mockReturnValue(finished.promise);

  const sendFirst = first.store.getState().send("第一轮", firstPath, preferences, "strict", apply);
  await vi.waitFor(() => expect(savedFirst).toBeDefined());
  expect(
    await first.store.getState().send("误重复发送", firstPath, preferences, "strict", apply),
  ).toBe(false);
  await manuscript.refresh();
  expect(workspace.area("manuscript").getState().history).toEqual([first]);

  manuscript.start();
  const second = workspace.area("manuscript").getState().active;
  const sendSecond = second.store
    .getState()
    .send("同工作区", firstPath, preferences, "strict", apply);
  const sendOutline = outline.active.store
    .getState()
    .send("跨工作区", secondPath, preferences, "full", apply);
  await vi.waitFor(() => expect(harness).toHaveBeenCalledTimes(2));
  expect(first.store.getState().running).toBe(true);
  expect(workspace.area("manuscript").getState().history).toEqual([second, first]);
  expect(runFor("同工作区").area).toBe("manuscript");
  expect(runFor("跨工作区").area).toBe("outline");

  if (!savedFirst) throw new Error("新会话未落库");
  created.resolve(savedFirst);
  await vi.waitFor(() => expect(harness).toHaveBeenCalledTimes(3));
  await manuscript.refresh();
  expect(workspace.area("manuscript").getState().history).toHaveLength(2);
  expect(workspace.area("manuscript").getState().active).toBe(second);
  expect(ipc.agentCreateSession).toHaveBeenCalledTimes(3);
  expect(ipc.agentLoadSession).not.toHaveBeenCalled();

  runFor("第一轮").onText("仅第一轮可见");
  runFor("同工作区").onReasoning?.("仅第二轮思考");
  await runFor("跨工作区").onPlan?.({ steps: [{ title: "独立计划", status: "pending" }] });
  expect(first.store.getState().streaming).toBe("仅第一轮可见");
  expect(second.store.getState().streaming).toBe("");
  expect(second.store.getState().streamingReasoning).toBe("仅第二轮思考");
  expect(first.store.getState().streamingReasoning).toBe("");
  expect(outline.active.store.getState().plan?.steps[0]?.title).toBe("独立计划");
  expect(first.store.getState().plan).toBeNull();

  finished.resolve("回复已保存");
  expect(await Promise.all([sendFirst, sendSecond, sendOutline])).toEqual([true, true, true]);
  for (const conversation of [first, second, outline.active]) {
    const messages = conversation.store.getState().session?.messages ?? [];
    expect(messages.filter(({ role }) => role !== "notice").map(({ role }) => role)).toEqual(["user", "assistant"]);
  }
});

it("会话的审批、追问、草稿、提案、压缩和停止互不影响", async () => {
  const workspace = createAgentWorkspace("work");
  const areaStore = workspace.area("manuscript");
  const first = areaStore.getState().active;
  const question = {
    question: "谁先出场？",
    options: [],
    multi_select: false,
    allow_custom: true,
  };
  const proposal: AgentChange = {
    id: "change-first",
    kind: "edit",
    path: firstPath,
    before: "原稿",
    after: "提案",
  };
  harness
    .mockImplementationOnce(async (input) => {
      if (await input.onApproval("list_files", "正文")) await input.onProposal(proposal, { kind: "edit", path: firstPath, base_hash: "hash", content: "提案" }, "manuscript");
      return null;
    })
    .mockImplementationOnce(async (input) => {
      await input.onAskUser?.(question);
      return input.signal?.aborted ? null : "已回答";
    });
  const firstSend = first.store
    .getState()
    .send("请求审批", firstPath, preferences, "strict", apply);
  await vi.waitFor(() => expect(first.store.getState().approvalRequest?.target).toBe("正文"));
  first.store.getState().setDraft("正文会话后续草稿");
  areaStore.getState().start("独立草稿");
  const second = areaStore.getState().active;
  const secondSend = second.store
    .getState()
    .send("请求追问", firstPath, preferences, "strict", apply);
  await vi.waitFor(() => expect(second.store.getState().userQuestion?.request).toEqual(question));
  second.store.getState().userQuestion?.setDraft({ customText: "作者的回答草稿" });

  areaStore.getState().select(first);
  expect(first.store.getState().draft).toBe("正文会话后续草稿");
  expect(first.store.getState().userQuestion).toBeNull();
  expect(second.store.getState().approvalRequest).toBeNull();
  expect(second.store.getState().userQuestion?.draft.customText).toBe("作者的回答草稿");
  first.store.getState().approvalRequest?.decide(true);
  await firstSend;
  expect(first.store.getState().proposals).toEqual([proposal]);
  expect(second.store.getState().proposals).toEqual([]);
  expect(second.store.getState().userQuestion).not.toBeNull();
  second.store.getState().stop();
  await secondSend;
  expect(runFor("请求审批").signal?.aborted).toBe(false);
  expect(runFor("请求追问").signal?.aborted).toBe(true);
  expect(second.store.getState().userQuestion).toBeNull();
  await first.store.getState().decide(proposal.id);
  expect(ipc.agentDiscardChange).toHaveBeenCalledWith(proposal.id);

  const summary = deferred<AgentMessage>();
  compact.mockReturnValue(summary.promise);
  const compress = first.store.getState().compact(preferences);
  expect(first.store.getState().compacting).toBe(true);
  expect(second.store.getState().compacting).toBe(false);
  harness.mockRejectedValueOnce(new Error("第二段会话超时"));
  await second.store.getState().send("继续请求", firstPath, preferences, "strict", apply);
  expect(second.store.getState().error).toBe("第二段会话超时");
  expect(first.store.getState().error).toBe("");
  summary.resolve({ role: "notice", content: "第一段会话已压缩" });
  expect(await compress).toBe(true);
  expect(first.store.getState().session?.messages.at(-1)?.content).toBe("第一段会话已压缩");
  expect(second.store.getState().session?.messages.at(-1)?.content).toBe("继续请求");
});

it("只在工作区释放时取消所有会话，失效的审批回调不能继续操作", async () => {
  const workspace = createAgentWorkspace("work");
  const manuscript = workspace.area("manuscript").getState().active;
  const outline = workspace.area("outline").getState().active;
  harness.mockImplementation(async (input) => {
    if (await input.onApproval("list_files", input.area)) {
      await input.onApply(
        { id: "unexpected", kind: "edit", path: firstPath, before: "", after: "" },
        { kind: "write" },
      );
    }
    return null;
  });
  const requests = [
    manuscript.store.getState().send("正文任务", firstPath, preferences, "strict", apply),
    outline.store.getState().send("大纲任务", secondPath, preferences, "strict", apply),
  ];
  await vi.waitFor(() => expect(outline.store.getState().approvalRequest).not.toBeNull());
  const approval = manuscript.store.getState().approvalRequest;
  workspace.reset();
  approval?.decide(true);
  await Promise.all(requests);
  expect(apply).not.toHaveBeenCalled();
  expect(runFor("正文任务").signal?.aborted).toBe(true);
  expect(runFor("大纲任务").signal?.aborted).toBe(true);
  expect(workspace.area("manuscript").getState().history).toEqual([]);
  expect(workspace.area("outline").getState().history).toEqual([]);
});

it("准备 IPC 挂起期间切换文稿仍使用发起时的选区，发送失败后回到原草稿", async () => {
  const workspace = createAgentWorkspace("work");
  const manuscript = workspace.area("manuscript").getState().active;
  const prepare = deferred<[]>();
  ipc.getAgentSettings.mockReturnValueOnce(prepare.promise);
  harness.mockResolvedValueOnce(null);
  useEditorStore.setState({ activePath: firstPath, dirty: true });
  registerEditorSelectionGetter(() => ({
    selection_text: "开场",
    selection_start_line: 2,
    selection_end_line: 2,
    surrounding_context: "开场剧情",
  }));
  const send = manuscript.store
    .getState()
    .send("修改选区", firstPath, preferences, "strict", apply);
  useEditorStore.setState({ activePath: secondPath, dirty: false });
  registerEditorSelectionGetter(null);
  prepare.resolve([]);
  await send;
  expect(runFor("修改选区").editorContext).toMatchObject({
    active_path: firstPath,
    selection_text: "开场",
    dirty: true,
  });

  const outline = workspace.area("outline").getState().active;
  outline.store.getState().setDraft("没有发出去的输入");
  ipc.agentCreateSession.mockRejectedValueOnce(new Error("写入暂不可用"));
  expect(
    await outline.store.getState().send("没有发出去的输入", null, preferences, "strict", apply),
  ).toBe(false);
  expect(outline.store.getState().draft).toBe("没有发出去的输入");
  expect(manuscript.store.getState().draft).toBe("");
  expect(outline.store.getState().error).toBe("写入暂不可用");
  expect(manuscript.store.getState().error).toBe("");
});

it("发送附件时提取摘录、持久化附件并按历史解析图片", async () => {
  const workspace = createAgentWorkspace("work");
  const conversation = workspace.area("manuscript").getState().active;
  ipc.getAgentSettings.mockResolvedValue([visionStatus(true)]);
  ipc.agentExtractMaterial.mockResolvedValue({
    path: documentAttachment.path,
    format: "pdf",
    size_bytes: 1024,
    total_lines: 300,
    start_line: 1,
    end_line: 120,
    truncated: true,
    text: "第一段摘录",
    warning: null,
  });
  ipc.attachmentImageData.mockResolvedValue({
    data_url: "data:image/png;base64,AAAA",
    mime: "image/png",
    width: 8,
    height: 8,
  });
  harness.mockResolvedValueOnce(null);

  const sent = await conversation.store.getState().send(
    "看看附件",
    firstPath,
    preferences,
    "strict",
    apply,
    undefined,
    [documentAttachment, imageAttachment],
  );
  expect(sent).toBe(true);
  expect(ipc.agentExtractMaterial).toHaveBeenCalledWith(
    "work",
    "资料/附件/资料.pdf",
    1,
    120,
  );
  const update = ipc.agentUpdateSession.mock.calls[0]?.[3] as {
    action: string;
    messages: AgentMessage[];
  };
  expect(update.action).toBe("append");
  expect(update.messages[0]?.content).toBe("看看附件");
  expect(update.messages[0]?.attachments?.[0]?.excerpt).toContain("第一段摘录");
  expect(update.messages[0]?.attachments?.[0]?.excerpt).toContain("摘录已截断");
  expect(update.messages[0]?.attachments?.[1]?.kind).toBe("image");

  const input = runFor("看看附件");
  const user = input.history.find(
    (entry) => entry.role === "user" && entry.content === "看看附件",
  );
  expect(user?.attachments?.[0]?.excerpt).toContain("第一段摘录");
  expect(user?.images).toEqual([
    { name: "人物.png", dataUrl: "data:image/png;base64,AAAA" },
  ]);
  expect(ipc.attachmentImageData).toHaveBeenCalledWith("work", "资料/附件/人物.png");
});

it("服务商未开启图片输入时拦截图片附件且不落库", async () => {
  const workspace = createAgentWorkspace("work");
  const conversation = workspace.area("manuscript").getState().active;
  ipc.getAgentSettings.mockResolvedValue([visionStatus(false)]);
  harness.mockResolvedValueOnce(null);
  conversation.store.getState().setDraft("看看图片");
  const sent = await conversation.store.getState().send(
    "看看图片",
    firstPath,
    preferences,
    "strict",
    apply,
    undefined,
    [imageAttachment],
  );
  expect(sent).toBe(false);
  expect(conversation.store.getState().error).toContain("支持图片输入");
  expect(ipc.agentUpdateSession).not.toHaveBeenCalled();
  expect(harness).not.toHaveBeenCalled();
  expect(ipc.agentExtractMaterial).not.toHaveBeenCalled();
  expect(conversation.store.getState().draft).toBe("看看图片");
});

it("手动压缩保留的最近对话在下一轮仍完整送入模型并重置 prompt_tokens 遥测（Q2）", async () => {
  const workspace = createAgentWorkspace("work");
  const conversation = workspace.area("manuscript").getState().active;
  harness.mockResolvedValueOnce("第一轮回复").mockResolvedValueOnce("第二轮回复").mockResolvedValueOnce("第三轮回复");
  await conversation.store.getState().send("第一轮提问", firstPath, preferences, "strict", apply);
  await conversation.store.getState().send("第二轮提问", firstPath, preferences, "strict", apply);
  conversation.store.setState({
    telemetry: { ...conversation.store.getState().telemetry, lastPromptTokens: 90_000, lastCompletionTokens: 500 },
  });

  compact.mockResolvedValueOnce({
    role: "notice",
    content: "已手动压缩 2 条对话",
    compaction: {
      summary: "第一轮已定主角姓名。",
      compacted_count: 2,
      before_tokens: 800,
      after_tokens: 80,
      created_at: "2026-12-16T10:00:00Z",
      kept_recent_count: 2,
    },
  });
  expect(await conversation.store.getState().compact(preferences)).toBe(true);
  expect(conversation.store.getState().telemetry.lastPromptTokens).toBeNull();

  await conversation.store.getState().send("第三轮提问", firstPath, preferences, "strict", apply);
  const input = runFor("第三轮提问");
  expect(input.history.map((m) => m.content)).toEqual([
    "[早期对话摘要]\n第一轮已定主角姓名。",
    "第二轮提问",
    "第二轮回复",
    "第三轮提问",
  ]);
});

it("单轮过程记录超过 48 条时分批 append 落盘且不丢失消息（Q5）", async () => {
  const workspace = createAgentWorkspace("work");
  const conversation = workspace.area("manuscript").getState().active;
  harness.mockImplementationOnce((input) => {
    for (let i = 1; i <= 60; i++) {
      input.onNotice(`步骤记录 ${i}`);
    }
    return Promise.resolve("长任务完成");
  });

  const sent = await conversation.store
    .getState()
    .send("批量审校全书", firstPath, preferences, "strict", apply);
  expect(sent).toBe(true);
  expect(conversation.store.getState().error).toBe("");
  // 第 1 次为 user 消息，之后 61 条 progress 拆为 48 + 13 两批写入
  const appendBatches = ipc.agentUpdateSession.mock.calls
    .map((call) => call[3] as { action: string; messages?: AgentMessage[] })
    .filter((u) => u.action === "append")
    .map((u) => u.messages?.length ?? 0);
  expect(appendBatches).toEqual([1, 48, 13]);
  const savedMessages = conversation.store.getState().session?.messages ?? [];
  expect(savedMessages).toHaveLength(62);
  expect(savedMessages.at(-1)?.content).toBe("长任务完成");
});

it("仅显式继续时恢复未完成计划，普通新一轮保留历史但清空活动计划", async () => {
  const workspace = createAgentWorkspace("work");
  const conversation = workspace.area("manuscript").getState().active;
  const plan = {
    title: "终稿润色",
    steps: [
      { title: "统一人名", status: "done" as const },
      { title: "润色结尾", status: "pending" as const },
    ],
  };
  harness
    .mockImplementationOnce(async (input) => {
      await input.onPlan?.(plan);
      input.onNotice("更新计划 · 终稿润色", {
        tool: "update_plan",
        target: "终稿润色",
        status: "ok",
        summary: "2 步",
        shell: null,
      });
      return "已立好计划";
    })
    .mockResolvedValueOnce("继续润色结尾");

  await conversation.store.getState().send("列个润色计划", firstPath, preferences, "strict", apply);
  const persistedNotice = conversation.store
    .getState()
    .session?.messages.find((m) => m.tool_event?.tool === "update_plan");
  expect(persistedNotice?.plan).toEqual(plan);

  await conversation.store.getState().send("继续执行", firstPath, preferences, "strict", apply, undefined, [], "resume");
  expect(runFor("继续执行").currentPlan).toEqual(plan);
  harness.mockResolvedValueOnce("新问题的回复");
  await conversation.store.getState().send("换个话题", firstPath, preferences, "strict", apply);
  expect(runFor("换个话题").currentPlan).toBeNull();
  expect(conversation.store.getState().plan).toBeNull();
  expect(conversation.store.getState().session?.messages.some((m) => m.plan?.title === plan.title)).toBe(true);
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const reopened = area.getState().history[0]!.store;
  await reopened.getState().load();
  expect(reopened.getState().plan).toBeNull();
  expect(reopened.getState().canContinue).toBe(false);
});

it("支持向前分页加载更早消息并在增量 append 时保留已加载前缀，且记录步数上限续跑状态（Q10）", async () => {
  const workspace = createAgentWorkspace("work");
  const areaStore = workspace.area("manuscript");
  const oldSummary = { id: "long-1", title: "长对话", updated_at: "2026-12-17T00:00:00Z" };
  ipc.agentListSessions.mockResolvedValue([oldSummary]);
  ipc.agentLoadSession.mockResolvedValue({
    summary: oldSummary,
    preferences,
    messages: [
      { role: "user", content: "第 5 问" },
      { role: "assistant", content: "第 5 答" },
    ],
    total_messages: 4,
    oldest_seq: 2,
    has_more: true,
  });
  ipc.agentLoadSessionMessages.mockResolvedValueOnce({
    messages: [
      { role: "user", content: "第 1 问" },
      { role: "assistant", content: "第 1 答" },
    ],
    total_messages: 4,
    oldest_seq: 0,
    has_more: false,
  });

  await areaStore.getState().refresh();
  const conv = areaStore
    .getState()
    .history.find((item) => item.store.getState().summary?.id === "long-1");
  if (!conv) throw new Error("未在历史列表找到 long-1");
  areaStore.getState().select(conv);
  await conv.store.getState().load();
  expect(conv.store.getState().session?.oldest_seq).toBe(2);

  await conv.store.getState().loadOlder();
  expect(ipc.agentLoadSessionMessages).toHaveBeenCalledWith("work", "manuscript", "long-1", 2);
  expect(conv.store.getState().session?.oldest_seq).toBe(0);
  expect(conv.store.getState().session?.has_more).toBe(false);
  expect(conv.store.getState().session?.messages.map((m) => m.content)).toEqual([
    "第 1 问",
    "第 1 答",
    "第 5 问",
    "第 5 答",
  ]);

  // 模拟后端 append 后仅返回最新窗口（oldest_seq = 2），前端合并后应保留更早的 2 条并设置 canContinue
  let appendCallCount = 0;
  ipc.agentUpdateSession.mockImplementation((_workId, _area, _id, update: { action: string; messages?: AgentMessage[] }) => {
    appendCallCount += 1;
    const baseTail: AgentMessage[] = [
      { role: "user", content: "第 5 问" },
      { role: "assistant", content: "第 5 答" },
      { role: "user", content: "继续分析" },
    ];
    if (appendCallCount === 1) {
      return Promise.resolve({
        summary: oldSummary,
        preferences,
        messages: baseTail,
        total_messages: 5,
        oldest_seq: 2,
        has_more: true,
      });
    }
    return Promise.resolve({
      summary: oldSummary,
      preferences,
      messages: [...baseTail, ...(update.messages ?? [])],
      total_messages: 6,
      oldest_seq: 2,
      has_more: true,
    });
  });

  harness.mockImplementationOnce((input) => {
    input.onStepLimitReached?.();
    return Promise.resolve("本段已总结");
  });

  await conv.store.getState().send("继续分析", firstPath, preferences, "strict", apply);
  expect(runFor("继续分析").history.map((m) => m.content)).toEqual([
    "第 1 问", "第 1 答", "第 5 问", "第 5 答", "继续分析",
  ]);
  expect(conv.store.getState().canContinue).toBe(true);
  expect(conv.store.getState().session?.oldest_seq).toBe(0);
  expect(conv.store.getState().session?.messages.map((m) => m.content)).toEqual([
    "第 1 问",
    "第 1 答",
    "第 5 问",
    "第 5 答",
    "继续分析",
    "本段已总结",
  ]);
});

it("严格模式提案先持久化，重开后重新核对，再由作者决定是否应用", async () => {
  const proposal: AgentChange = { id: "old-id", kind: "edit", path: firstPath, before: "原稿", after: "提案" };
  const request = { kind: "edit" as const, path: firstPath, base_hash: "h1", content: "提案" };
  harness.mockImplementationOnce(async (input) => {
    await input.onProposal(proposal, request, "manuscript");
    return "已准备提案";
  });
  const first = createAgentWorkspace("work").area("manuscript").getState().active;
  await first.store.getState().send("修改", firstPath, preferences, "strict", apply);
  const id = first.store.getState().session?.summary.id;
  if (!id) throw new Error("会话未创建");
  expect(sessions.get(id)?.session.recovery?.[0]?.request).toEqual(request);
  expect(first.store.getState().proposals).toEqual([proposal]);

  ipc.agentProposeChange.mockResolvedValue({ ...proposal, id: "new-id" });
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const reloaded = area.getState().history[0];
  if (!reloaded) throw new Error("缺少历史会话");
  await reloaded.store.getState().load();
  expect(ipc.agentProposeChange).toHaveBeenCalledWith("work", "manuscript", request);
  expect(reloaded.store.getState().proposals[0]?.id).toBe("new-id");
  const accept = vi.fn().mockResolvedValue(undefined);
  await reloaded.store.getState().decide("new-id", accept);
  expect(accept).toHaveBeenCalledOnce();
  expect(sessions.get(id)?.session.recovery).toEqual([]);
});

it("恢复时文件变化或上次应用中断，不允许重复应用", async () => {
  const session = saveSession("manuscript");
  const preview: AgentChange = { id: "old", path: firstPath, kind: "edit", before: "原稿", after: "提案" };
  const request = { kind: "edit" as const, path: firstPath, base_hash: "h1", content: "提案" };
  session.recovery = [
    { id: "stale", area: "manuscript", request, preview, state: "pending" },
    { id: "uncertain", area: "manuscript", request, preview, state: "in_flight" },
  ];
  ipc.agentProposeChange.mockResolvedValue({ ...preview, id: "changed", before: "已变化" });
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const conv = area.getState().history[0];
  if (!conv) throw new Error("缺少历史会话");
  await conv.store.getState().load();
  expect(ipc.agentProposeChange).toHaveBeenCalledTimes(1);
  expect(ipc.agentDiscardChange).toHaveBeenCalledWith("changed");
  expect(conv.store.getState().proposals.every((item) => item.recovery_blocked)).toBe(true);
  const accept = vi.fn().mockResolvedValue(undefined);
  await conv.store.getState().decide("recovery:uncertain", accept);
  expect(accept).not.toHaveBeenCalled();
  expect(session.recovery).toHaveLength(2);
  await conv.store.getState().decide("recovery:uncertain");
  expect(sessions.get(session.summary.id)?.session.recovery).toHaveLength(1);
});

it("无法保存待审提案时丢弃内存提案，不向用户展示可审批项", async () => {
  const proposal: AgentChange = { id: "not-saved", path: firstPath, kind: "edit", before: "原稿", after: "提案" };
  const baseUpdate = ipc.agentUpdateSession.getMockImplementation();
  ipc.agentUpdateSession.mockImplementation((...args: unknown[]) => {
    if ((args[3] as { action: string }).action === "recovery") return Promise.reject(new Error("磁盘不可用"));
    if (!baseUpdate) throw new Error("missing mock");
    return baseUpdate(...args) as Promise<AgentSession>;
  });
  harness.mockImplementationOnce(async (input) => {
    await input.onProposal(proposal, { kind: "edit", path: firstPath, base_hash: "h1", content: "提案" }, "manuscript");
    return null;
  });
  const conv = createAgentWorkspace("work").area("manuscript").getState().active;
  await conv.store.getState().send("修改", firstPath, preferences, "strict", apply);
  expect(ipc.agentDiscardChange).toHaveBeenCalledWith("not-saved");
  expect(conv.store.getState().proposals).toEqual([]);
  expect(conv.store.getState().error).toContain("磁盘不可用");
});

it("生成预览前中断时保留原始请求，重开后重新验证并等待审批", async () => {
  const request = { kind: "edit" as const, path: firstPath, base_hash: "h1", content: "提案" };
  const fresh: AgentChange = { id: "verified", path: firstPath, kind: "edit", before: "原稿", after: "提案" };
  harness.mockImplementationOnce(async (input) => {
    await input.onProposalIntent?.(request, "manuscript", firstPath);
    return null;
  });
  const original = createAgentWorkspace("work").area("manuscript").getState().active;
  await original.store.getState().send("修改", firstPath, preferences, "strict", apply);
  const id = original.store.getState().session?.summary.id;
  if (!id) throw new Error("会话未创建");
  expect(sessions.get(id)?.session.recovery?.[0]?.state).toBe("preparing");
  ipc.agentProposeChange.mockResolvedValue(fresh);
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const conv = area.getState().history[0];
  if (!conv) throw new Error("缺少历史会话");
  await conv.store.getState().load();
  expect(conv.store.getState().proposals).toEqual([fresh]);
  expect(sessions.get(id)?.session.recovery?.[0]?.state).toBe("pending");
  expect(apply).not.toHaveBeenCalled();
});

it("写入结果不确定时禁止重复应用", async () => {
  const proposal: AgentChange = { id: "safe", path: firstPath, kind: "edit", before: "原稿", after: "提案" };
  harness.mockImplementationOnce(async (input) => {
    await input.onProposal(proposal, { kind: "edit", path: firstPath, base_hash: "h1", content: "提案" }, "manuscript");
    return null;
  });
  const conv = createAgentWorkspace("work").area("manuscript").getState().active;
  await conv.store.getState().send("修改", firstPath, preferences, "strict", apply);
  const id = conv.store.getState().session?.summary.id;
  if (!id) throw new Error("会话未创建");
  const accept = vi.fn().mockRejectedValue(new Error("连接中断"));
  await conv.store.getState().decide("safe", accept);
  expect(accept).toHaveBeenCalledTimes(1);
  expect(sessions.get(id)?.session.recovery?.[0]?.state).toBe("in_flight");
  expect(conv.store.getState().proposals[0]?.recovery_blocked).toBe(true);
  await conv.store.getState().decide("safe", accept);
  expect(accept).toHaveBeenCalledTimes(1);
});

it("保存处理状态失败时不触发实际写入", async () => {
  const proposal: AgentChange = { id: "safe-write", path: firstPath, kind: "edit", before: "原稿", after: "提案" };
  harness.mockImplementationOnce(async (input) => {
    await input.onProposal(proposal, { kind: "edit", path: firstPath, base_hash: "h1", content: "提案" }, "manuscript");
    return null;
  });
  const conv = createAgentWorkspace("work").area("manuscript").getState().active;
  await conv.store.getState().send("修改", firstPath, preferences, "strict", apply);
  const baseUpdate = ipc.agentUpdateSession.getMockImplementation();
  ipc.agentUpdateSession.mockImplementation((...args: unknown[]) => {
    const update = args[3] as { action: string; records?: AgentRecoveryRecord[] };
    if (update.action === "recovery" && update.records?.some((r) => r.state === "in_flight")) {
      return Promise.reject(new Error("保存失败"));
    }
    if (!baseUpdate) throw new Error("missing mock");
    return baseUpdate(...args) as Promise<AgentSession>;
  });
  const accept = vi.fn().mockResolvedValue(undefined);
  await conv.store.getState().decide("safe-write", accept);
  expect(accept).not.toHaveBeenCalled();
  expect(conv.store.getState().proposals).toEqual([proposal]);
  expect(conv.store.getState().error).toContain("保存失败");
});

it("任务尚未结束时已保存每步进度与计划", async () => {
  const waiting = deferred<string>();
  harness.mockImplementationOnce(async (input) => {
    input.onNotice("已经读取原稿");
    await input.onStepCheckpoint?.();
    await input.onPlan?.({ title: "未完成计划", steps: [{ title: "继续", status: "pending" }] });
    return waiting.promise;
  });
  const conv = createAgentWorkspace("work").area("manuscript").getState().active;
  const sending = conv.store.getState().send("长任务", firstPath, preferences, "strict", apply);
  await vi.waitFor(() => expect(conv.store.getState().session?.messages.some((m) => m.plan?.title === "未完成计划")).toBe(true));
  expect(conv.store.getState().busy).toBe(true);
  expect(conv.store.getState().session?.messages.some((m) => m.content === "已经读取原稿")).toBe(true);
  waiting.resolve("完成");
  await sending;
});

it("最新计划位于分页窗口之外时仍能恢复并继续", async () => {
  const session = saveSession("manuscript");
  session.messages = [{ role: "notice", content: "正在整理本轮资料" }];
  session.oldest_seq = 80;
  session.has_more = true;
  session.latest_plan = { title: "旧页中的计划", steps: [{ title: "后续工作", status: "pending" }] };
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const conv = area.getState().history[0];
  if (!conv) throw new Error("缺少历史会话");
  await conv.store.getState().load();
  expect(conv.store.getState().plan?.title).toBe("旧页中的计划");
  expect(conv.store.getState().canContinue).toBe(true);
});

it("作者保存的决定在下一轮对话交给助手参考", async () => {
  const conv = createAgentWorkspace("work").area("manuscript").getState().active;
  harness.mockResolvedValue("好的");
  await conv.store.getState().send("开始", firstPath, preferences, "strict", apply);
  const base = ipc.agentUpdateSession.getMockImplementation();
  ipc.agentUpdateSession.mockImplementation((...args: unknown[]) => {
    const update = args[3] as { action: string; content?: string };
    if (update.action === "save_decision") {
      const entry = sessions.get(String(args[2]));
      if (!entry) throw new Error("没有会话");
      entry.session = { ...entry.session, decisions: [{ id: "d1", content: update.content ?? "", source_conversation_id: entry.session.summary.id, updated_at: "2026-12-17" }] };
      return Promise.resolve(entry.session);
    }
    if (!base) throw new Error("没有模拟");
    return base(...args) as Promise<AgentSession>;
  });
  expect(await conv.store.getState().saveDecision("固定第三人称")).toBe(true);
  await conv.store.getState().send("继续", firstPath, preferences, "strict", apply);
  expect(runFor("继续").workDecisions?.[0]?.content).toBe("固定第三人称");
});


it("对话中确认的决定通过存储层保存并更新当前会话", async () => {
  const conv = createAgentWorkspace("work").area("manuscript").getState().active;
  const base = ipc.agentUpdateSession.getMockImplementation();
  ipc.agentUpdateSession.mockImplementation((...args: unknown[]) => {
    const update = args[3] as { action: string; content?: string };
    if (update.action === "save_decision") {
      const entry = sessions.get(String(args[2]));
      if (!entry) throw new Error("没有会话");
      entry.session = { ...entry.session, decisions: [{ id: "d1", content: update.content ?? "", source_conversation_id: entry.session.summary.id, updated_at: "2026-12-17" }] };
      return Promise.resolve(entry.session);
    }
    if (!base) throw new Error("没有模拟");
    return base(...args) as Promise<AgentSession>;
  });
  harness.mockImplementationOnce(async (input) => {
    await input.onWorkDecision?.("全书采用第三人称");
    return "已记录";
  });
  await conv.store.getState().send("确定第三人称", firstPath, preferences, "full", apply);
  expect(ipc.agentUpdateSession).toHaveBeenCalledWith("work", "manuscript", expect.any(String), {
    action: "save_decision", id: null, content: "全书采用第三人称",
  });
  expect(conv.store.getState().session?.decisions?.[0]?.content).toBe("全书采用第三人称");
});

it.each(["auto", "full"] as const)("%s 模式修改成功后先保存步骤，再清除恢复记录", async (permission) => {
  const request = { kind: "edit" as const, path: firstPath, base_hash: "h1", content: "提案" };
  const proposal: AgentChange = { id: "auto", path: firstPath, kind: "edit", before: "原稿", after: "提案" };
  harness.mockImplementationOnce(async (input) => {
    const id = await input.onProposalIntent!(request, "manuscript", firstPath);
    await input.onAutoApplyStart!(id, proposal);
    expect(sessions.values().next().value?.session.recovery?.[0]?.state).toBe("in_flight");
    await input.onAutoApplyComplete!(id);
    expect(sessions.values().next().value?.session.recovery).toHaveLength(1);
    input.onNotice("已修改第一章");
    await input.onStepCheckpoint!();
    const session = sessions.values().next().value?.session;
    expect(session?.messages.some((message) => message.content === "已修改第一章")).toBe(true);
    expect(session?.recovery).toEqual([]);
    return "完成";
  });
  const conv = createAgentWorkspace("work").area("manuscript").getState().active;
  await conv.store.getState().send("修改", firstPath, preferences, permission, apply);
  expect(conv.store.getState().proposals).toEqual([]);
});

it("自动修改后、保存进度前中断时重新打开可见且禁止重复应用", async () => {
  const request = { kind: "edit" as const, path: firstPath, base_hash: "h1", content: "提案" };
  const proposal: AgentChange = { id: "auto", path: firstPath, kind: "edit", before: "原稿", after: "提案" };
  harness.mockImplementationOnce(async (input) => {
    const id = await input.onProposalIntent!(request, "manuscript", firstPath);
    await input.onAutoApplyStart!(id, proposal);
    await input.onAutoApplyComplete!(id);
    return null; // 模拟写入后、步骤落盘前中断
  });
  const first = createAgentWorkspace("work").area("manuscript").getState().active;
  await first.store.getState().send("修改", firstPath, preferences, "full", apply);
  expect(first.store.getState().proposals[0]?.recovery_blocked).toBe(true);
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const reopened = area.getState().history[0];
  if (!reopened) throw new Error("缺少历史会话");
  await reopened.store.getState().load();
  const blocked = reopened.store.getState().proposals[0];
  expect(blocked?.recovery_blocked).toBe(true);
  const accept = vi.fn();
  await reopened.store.getState().decide(blocked?.id, accept);
  expect(accept).not.toHaveBeenCalled();
});

async function openPagedSession(messages: AgentMessage[], oldest: number, unanswered = false) {
  const session = saveSession("manuscript");
  Object.assign(session, {
    messages, oldest_seq: oldest, has_more: true, total_messages: oldest + messages.length,
    has_unanswered_user: unanswered,
  });
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const reopened = area.getState().history[0];
  if (!reopened) throw new Error("缺少历史会话");
  await reopened.store.getState().load();
  return reopened.store;
}

it("过程记录占满首屏时仍可手动续跑，发送前按序补齐历史且不展开界面", async () => {
  const notices: AgentMessage[] = Array.from({ length: 80 }, () => ({ role: "notice", content: "检查" }));
  const store = await openPagedSession(notices, 9, true);
  expect(store.getState().canContinue).toBe(true);
  expect(harness).not.toHaveBeenCalled();
  expect(ipc.agentLoadSessionMessages).not.toHaveBeenCalled();
  ipc.agentLoadSessionMessages
    .mockResolvedValueOnce({ oldest_seq: 1, total_messages: 89, has_more: true, messages: notices.slice(0, 8) })
    .mockResolvedValueOnce({ oldest_seq: 0, total_messages: 89, has_more: false, messages: [{ role: "user", content: "检查八十八处" }] });
  harness.mockResolvedValueOnce("已完成");
  await store.getState().send("继续执行", firstPath, preferences, "strict", apply);
  expect(runFor("继续执行").history.map((m) => m.content)).toEqual(["检查八十八处", "继续执行"]);
  expect(store.getState().session?.oldest_seq).toBe(9);
});

it("未翻页时手动压缩也覆盖首条，后续发送复用摘要及保留对话", async () => {
  const messages: AgentMessage[] = Array.from({ length: 92 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user", content: String(i),
  }));
  const store = await openPagedSession(messages.slice(12), 12);
  ipc.agentLoadSessionMessages.mockResolvedValueOnce({
    oldest_seq: 0, total_messages: 92, has_more: false, messages: messages.slice(0, 12),
  });
  compact.mockResolvedValueOnce({
    role: "notice", content: "已压缩",
    compaction: { summary: "早期约束", compacted_count: 90, kept_recent_count: 2,
      before_tokens: 500, after_tokens: 50, created_at: "2026-12-17T00:00:00Z" },
  });
  expect(await store.getState().compact(preferences)).toBe(true);
  expect(compact.mock.calls[0]?.[0].messages).toEqual(messages);
  harness.mockResolvedValueOnce("完成");
  await store.getState().send("接着写", firstPath, preferences, "strict", apply);
  expect(runFor("接着写").history.map((m) => m.content)).toEqual([
    "[早期对话摘要]\n早期约束", "90", "91", "接着写",
  ]);
  expect(ipc.agentLoadSessionMessages).toHaveBeenCalledTimes(1);
});

it("大回复造成摘要和保留轮次跨页时续聊能补齐两轮并停止回溯", async () => {
  const store = await openPagedSession([{
    role: "notice", content: "已压缩",
    compaction: { summary: "前情", compacted_count: 90, kept_recent_count: 2,
      before_tokens: 500, after_tokens: 50, created_at: "2026-12-17T00:00:00Z" },
  }], 93);
  ipc.agentLoadSessionMessages
    .mockResolvedValueOnce({ oldest_seq: 92, total_messages: 94, has_more: true,
      messages: [{ role: "assistant", content: "长回答" }] })
    .mockResolvedValueOnce({ oldest_seq: 90, total_messages: 94, has_more: true,
      messages: [{ role: "user", content: "问题" }, { role: "notice", content: "思考" }] });
  harness.mockResolvedValueOnce("完成");
  await store.getState().send("接着写", firstPath, preferences, "strict", apply);
  expect(runFor("接着写").history.map((m) => m.content)).toEqual([
    "[早期对话摘要]\n前情", "问题", "长回答", "接着写",
  ]);
  expect(ipc.agentLoadSessionMessages).toHaveBeenCalledTimes(2);
});

it("分页缺失时不保存部分摘要或追加用户消息，保留续跑入口和草稿", async () => {
  const store = await openPagedSession([{ role: "user", content: "任务" }], 3, true);
  ipc.agentLoadSessionMessages.mockResolvedValue({
    oldest_seq: 0, total_messages: 4, has_more: false, messages: [{ role: "user", content: "仅一条" }],
  });
  expect(await store.getState().compact(preferences)).toBe(false);
  expect(await store.getState().send("继续", firstPath, preferences, "strict", apply)).toBe(false);
  expect(store.getState()).toMatchObject({ canContinue: true, draft: "继续" });
  expect(store.getState().error).toContain("会话历史不完整");
  expect(compact).not.toHaveBeenCalled();
  expect(harness).not.toHaveBeenCalled();
  expect(ipc.agentUpdateSession).not.toHaveBeenCalled();
});

it("没有计划的任务中断后，重开会话也能手动继续", async () => {
  const session = saveSession("manuscript");
  session.messages = [{ role: "user", content: "检查并修改两章" }, { role: "notice", content: "已检查第一章" }];
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const reopened = area.getState().history[0];
  if (!reopened) throw new Error("缺少历史会话");
  await reopened.store.getState().load();
  expect(reopened.store.getState().canContinue).toBe(true);
});

it("已有最终回复且没有未完成计划时，不误提示继续", async () => {
  const session = saveSession("manuscript");
  session.messages = [{ role: "user", content: "你好" }, { role: "assistant", content: "你好" }];
  const area = createAgentWorkspace("work").area("manuscript");
  await area.getState().refresh();
  const reopened = area.getState().history[0];
  if (!reopened) throw new Error("缺少历史会话");
  await reopened.store.getState().load();
  expect(reopened.store.getState().canContinue).toBe(false);
});

it("切换会话后按顺序发送队列，保留尚未提交的草稿和本轮调整", async () => {
  const directory = createAgentWorkspace("work").area("manuscript");
  const { store } = directory.getState().active;
  const first = deferred<string>();
  harness.mockReturnValueOnce(first.promise).mockResolvedValueOnce("第二轮完成").mockResolvedValueOnce("第三轮完成");
  const run = store.getState().send("第一轮", firstPath, preferences, "full", apply);
  await vi.waitFor(() => expect(harness).toHaveBeenCalledTimes(1));
  const queue = (text: string) => store.getState().send(text, firstPath, preferences, "full", apply, undefined, [], "queue");
  await queue("第二轮");
  await queue("不再需要");
  await queue("第三轮");
  store.getState().removeQueued(store.getState().queue[1]!);
  store.getState().setPermission("strict");
  await store.getState().options("demo", "high");
  expect(runFor("第一轮").getPermission?.()).toBe("strict");
  expect(runFor("第一轮").getEffort?.()).toBe("high");
  store.getState().setDraft("尚未输入完");
  directory.getState().start();
  expect(harness).toHaveBeenCalledTimes(1);
  first.resolve("第一轮完成");
  await run;
  await vi.waitFor(() => expect(harness).toHaveBeenCalledTimes(3));
  expect(harness.mock.calls.map(([input]) => input.history.at(-1)?.content)).toEqual(["第一轮", "第二轮", "第三轮"]);
  expect(runFor("第二轮").permission).toBe("strict");
  expect(runFor("第三轮").preferences.effort).toBe("high");
  expect(store.getState().draft).toBe("尚未输入完");
  expect(store.getState().queue).toHaveLength(0);
});

it("运行中跨服务商切换同名模型，下一条排队消息用新服务商且不沿用未完成计划", async () => {
  const { store } = createAgentWorkspace("work").area("manuscript").getState().active;
  const first = deferred<string>();
  harness.mockImplementationOnce(async (input) => {
    await input.onPlan?.({ title: "初稿", steps: [{ title: "写结尾", status: "pending" }] });
    return first.promise;
  }).mockResolvedValueOnce("第二轮完成");
  const run = store.getState().send("原服务商", firstPath, preferences, "full", apply);
  await vi.waitFor(() => expect(store.getState().plan?.title).toBe("初稿"));
  await store.getState().send("新服务商", firstPath, preferences, "full", apply, undefined, [], "queue");
  const route = { id: "gateway", endpoint: "https://gateway.example/v1/chat/completions" };
  await store.getState().options("demo", "default", route);
  await store.getState().options("demo", "high");
  expect(runFor("原服务商").preferences.endpoint).toBe(preferences.endpoint);
  expect(runFor("原服务商").getEffort?.()).toBe("default");
  first.resolve("尚未完成");
  await run;
  await vi.waitFor(() => expect(harness).toHaveBeenCalledTimes(2));
  expect(runFor("新服务商").preferences).toMatchObject({
    provider_id: route.id, endpoint: route.endpoint, model: "demo", effort: "high",
  });
  expect(runFor("新服务商").currentPlan).toBeNull();
  expect(store.getState().plan).toBeNull();
  expect(ipc.agentCreateSession).toHaveBeenCalledTimes(1);
});

it("停止不会自动发出排队消息，继续后仍留在原会话", async () => {
  const { store } = createAgentWorkspace("work").area("entry").getState().active;
  const pending = deferred<null>();
  harness.mockReturnValueOnce(pending.promise).mockResolvedValueOnce("继续完成");
  const run = store.getState().send("先分析", null, preferences, "strict", apply);
  await vi.waitFor(() => expect(harness).toHaveBeenCalledTimes(1));
  await store.getState().send("继续", null, preferences, "strict", apply, undefined, [], "queue");
  store.getState().stop();
  pending.resolve(null);
  await run;
  expect(store.getState().queuePaused).toBe(true);
  expect(harness).toHaveBeenCalledTimes(1);
  store.getState().resumeQueue();
  await vi.waitFor(() => expect(harness).toHaveBeenCalledTimes(2));
  expect(ipc.agentCreateSession).toHaveBeenCalledTimes(1);
});

it("两条相同文本只提升选中的队列项；重复点击和迟到点击都不会重复发送", async () => {
  const {store}=createAgentWorkspace("steer-race").area("outline").getState().active;
  const deferredReply=deferred<string>();
  harness.mockReturnValueOnce(deferredReply.promise).mockResolvedValue("好");
  const first=store.getState().send("起草",null,preferences,"strict",apply);
  await vi.waitFor(()=>expect(harness).toHaveBeenCalledTimes(1));
  const push=()=>store.getState().send("相同提示",null,preferences,"strict",apply,undefined,[],"queue");
  await push();await push();
  const [a,b]=store.getState().queue;
  store.getState().promoteQueued(b!);
  store.getState().promoteQueued(b!);
  expect(store.getState().queue.map(q=>[q.id,q.mode])).toEqual([[a!.id,"queue"],[b!.id,"steer"]]);
  const steering=harness.mock.calls[0]![0].steering!;
  expect(await steering.take()).toHaveLength(1);
  store.getState().promoteQueued(b!);
  expect(store.getState().queue.map(q=>q.id)).toEqual([a!.id]);
  deferredReply.resolve("本轮完成"); await first;
  await vi.waitFor(()=>expect(harness).toHaveBeenCalledTimes(2));
  expect(store.getState().queue).toHaveLength(0);
});

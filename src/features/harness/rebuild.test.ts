import { F2_TOOLS } from "./desk-tools";
import { stopBranch, compactDeskTicket } from "./desk-run";
import { resolveScopedSkills } from "./runtime-prompt-adapter";
import { usePreferences, useAgentProfiles } from "../settings/store";
import { useHarnessStore } from "./store";
import { buildFolioProactivePlan } from "./folio-protocol";
import { agentRunCommand, agentCancelCommand } from "../../ipc/client";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { agentComplete } from "../../ipc/client";
import {
  advance,
  halt,
  newTicket,
  assembleBeatContext,
  useDesk,
  decideToolApproval,
  type Route,
} from "./desk-run";
import { directRequest } from "./desk-actions";
import { serializeTicket, restoreTicket } from "./desk-history";
import {
  DESK_REVIEW_TOOLS,
  DESK_WRITE_TOOLS,
  executeDeskToolCall,
  evaluateDeskToolPermission,
  type DeskToolName,
} from "./desk-tools";
import { modelOptions } from "./model-options";
vi.mock("../../ipc/client", async (importOriginal) => {
  const original = await importOriginal<object>();
  const names = [
    "agentListFiles",
    "agentListDirectory",
    "agentSearchText",
    "agentGetWorkOverview",
    "agentSearchEntries",
    "agentFindBacklinks",
    "agentCheckLinks",
    "agentCountWords",
    "agentListGuides",
    "agentReadGuide",
    "agentListSnapshots",
    "agentReadSnapshot",
    "agentDiffSnapshots",
    "agentCreateWorkCheckpoint",
    "agentListAnnotations",
    "agentAddAnnotation",
    "agentResolveAnnotation",
    "agentListMaterials",
    "agentExtractMaterial",
    "harnessSearchContextPool",
  ];
  return {
    ...original,
    agentWebFetch: vi.fn().mockResolvedValue({ url: "https://example.com", text: "出处" }),
    agentWebSearch: vi.fn().mockResolvedValue({ items: [] }),
    getWebSearchSettings: vi.fn().mockResolvedValue({ settings: { enabled: true } }),
    agentRunCommand: vi.fn().mockResolvedValue({ exit_code: 0, truncated: false }),
    agentCancelCommand: vi.fn().mockResolvedValue(true),
    harnessSaveStudioMemory: vi.fn().mockResolvedValue({ id: "m", status: "active" }),
    harnessSaveWorkMemory: vi.fn().mockResolvedValue({ id: "w", status: "active" }),
    agentProjectMemory: vi.fn().mockResolvedValue(""),
    ...Object.fromEntries(names.map((k) => [k, vi.fn().mockResolvedValue([])])),
    agentComplete: vi.fn(),
    agentReadFile: vi
      .fn()
      .mockResolvedValue({ hash: "a".repeat(64), text: "稿件", truncated: false }),
    agentProposeChange: vi
      .fn()
      .mockResolvedValue({ id: "test", kind: "patch", path: "a.md", diff: "demo" }),
    attachmentImageData: vi.fn().mockResolvedValue({ data_url: "data:image/png;base64,QUJD" }),
  };
});
const req = () =>
  directRequest(
    "book",
    { id: "temporary:user1", name: "审读员", kind: "temporary", subtitle: "审读" },
    "看看这段",
  );
const route: Route = {
  provider_id: "a",
  model: "same",
  endpoint: "https://a.invalid",
  effort: "high",
};
const model = vi.mocked(agentComplete);
const done = (content: string) => JSON.stringify({ role: "assistant", content });
const tool = (name: string, args: unknown) =>
  JSON.stringify({
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "t1", type: "function", function: { name, arguments: JSON.stringify(args) } },
    ],
  });
beforeEach(() => {
  model.mockReset();
  useDesk.setState({ tickets: {}, current: {} });
});
const path = "a.md",
  base_hash = "a".repeat(64),
  snapshot_id = "s1";
const fixtures: Record<string, object> = {
  read_file: { path },
  search_text: { query: "a" },
  find_backlinks: { target: "a" },
  read_guide: { name_or_path: "a" },
  ask_user: { question: "哪一版？" },
  update_plan: { steps: [{ title: "审读", status: "pending" }] },
  navigate_to: { path },
  list_snapshots: { path },
  read_snapshot: { snapshot_id },
  diff_snapshots: { path, from_snapshot_id: snapshot_id },
  create_work_checkpoint: { label: "审读前" },
  add_annotation: { path, quote: "原文", body: "注" },
  resolve_annotation: { annotation_id: "1" },
  extract_material: { path },
  propose_patch: { path, base_hash, edits: [{ old_text: "原稿", new_text: "草稿" }] },
  propose_edit: { path, base_hash, content: "草稿" },
  propose_frontmatter_edit: { path, base_hash, set: { title: "草稿" } },
  propose_create_file: { name: path, content: "正文" },
  propose_rename_or_move: { path, base_hash, destination: "b.md" },
  propose_create_directory: { path: "作品" },
  propose_restore_snapshot: { path, base_hash, snapshot_id },
  delete_file: { path, base_hash },
};
const f1 = [...DESK_REVIEW_TOOLS, ...DESK_WRITE_TOOLS];
describe("R1 工具逐项回执", () => {
  it("普通话题实发包含 F1 目录", () => {
    const job = newTicket(req());
    const ctx = assembleBeatContext(job, job.steps[0]!);
    expect(f1).toHaveLength(32);
    expect(ctx.tools.map((t) => t.function.name)).toEqual(expect.arrayContaining(f1));
  });
  it.each(f1)("%s 调用、批准、拒绝、参数异常", async (toolName: DeskToolName) => {
    const args = fixtures[toolName] ?? {};
    const op = {
      workId: "book",
      area: "manuscript" as const,
      toolName,
      rawArgs: JSON.stringify(args),
      toolCallId: "call",
      blindRead: false,
      blindCutoffChapter: null,
      readOnly: false,
      allowedTools: f1,
      answer: "一",
      navigate: () => Promise.resolve({ opened: true }),
    };
    const check = { area: op.area, goal: "测试", activePath: path, parsedArgs: args, toolName };
    expect((await evaluateDeskToolPermission({ ...check, permission: "strict" })).allowed).toBe(
      false,
    );
    expect((await evaluateDeskToolPermission({ ...check, permission: "full" })).allowed).toBe(true);
    expect((await executeDeskToolCall({ ...op, allowedTools: [] })).receipt.status).toBe(
      "rejected",
    );
    expect((await executeDeskToolCall({ ...op, rawArgs: '{"invalid":true}' })).receipt.status).toBe(
      "failed",
    );
    const result = await executeDeskToolCall(op);
    expect(result.receipt.ok, result.receipt.error).toBe(true);
    const r = req();
    useDesk.getState().open(r);
    model.mockResolvedValueOnce(tool(toolName, args)).mockResolvedValueOnce(done("完成"));
    await advance(r.id, [], route);
    expect(useDesk.getState().tickets[r.id]?.state).toBe("approval");
    await decideToolApproval(r.id, false, [], route);
    expect(useDesk.getState().tickets[r.id]?.toolTrace[0]?.status).toBe("rejected");
  });
});
it("R1 同名服务商、图片选区、追加后排队、候选与原文跨追问恢复", async () => {
  const choices = modelOptions(
    ["a", "b"].map((id) => ({
      settings: {
        id,
        provider: "compatible",
        name: id,
        model: "same",
        extra_models: [],
        base_url: "",
        advanced: {
          supports_vision: true,
          temperature: null,
          max_output_tokens: null,
          timeout_seconds: 90,
          auto_compact_threshold: 70,
          context_window_tokens: 16000,
        },
        effort_overrides: [
          { model: "same", endpoint: "https://" + id + ".invalid", levels: ["high"] },
        ],
      },
      endpoint: "https://" + id + ".invalid",
      has_key: true,
      key_required: true,
    })),
  );
  expect(choices[0]?.key).not.toBe(choices[1]?.key);
  expect(choices[0]?.levels).toEqual(["default", "high"]);
  const r = req();
  r.intent = "rewrite";
  r.path = path;
  r.materialScope = "file";
  useDesk.getState().open(r);
  const { patch } = useDesk.getState();
  const img = {
    path: "i.png",
    kind: "image" as const,
    name: "i",
    extension: "png",
    hash: "h",
    size_bytes: 8,
  };
  patch(r.id, { attachments: [img, { ...img, path, kind: "selection", excerpt: "引用文字" }] });
  model
    .mockImplementationOnce(() => {
      patch(r.id, {
        additions: [{ text: "保留名字", attachments: [] }],
        queue: [{ text: "解释一下", attachments: [] }],
      });
      return Promise.resolve(done("第一稿"));
    })
    .mockResolvedValueOnce(done("第二稿"))
    .mockResolvedValueOnce(done("解释"));
  await advance(r.id, [path], { ...choices[0]!.route, effort: "high" }, { vision: true });
  expect(model.mock.calls[0]?.[0]).toContain("image_url");
  expect(model.mock.calls[0]?.[0]).toContain("引用文字");
  expect(model.mock.calls[0]?.[1].effort).toBe("high");
  expect(model.mock.calls[1]?.[0]).toContain("保留名字");
  expect(model.mock.calls[2]?.[0]).toContain("解释一下");
  const restored = restoreTicket("book", serializeTicket(useDesk.getState().tickets[r.id]!));
  expect(restored.deliveries[0]).toMatchObject({
    text: "第二稿",
    original: "稿件",
    hash: base_hash,
  });
  expect(restored.deliveries[1]?.kind).toBe("question");
});
it("停止不续发，输入和排队仍可恢复", async () => {
  const r = req();
  useDesk.getState().open(r);
  model.mockImplementationOnce(() => {
    useDesk.getState().patch(r.id, { draft: "未发", queue: [{ text: "排队", attachments: [] }] });
    halt(r.id, "paused");
    return Promise.resolve(done("迟到"));
  });
  await advance(r.id, [], route);
  const j = restoreTicket("book", serializeTicket(useDesk.getState().tickets[r.id]!));
  expect([j.draft, j.queue[0]?.text, j.queuePaused, j.turns.length]).toEqual([
    "未发",
    "排队",
    true,
    0,
  ]);
});

const extended = {
  web_search: { query: "年代" },
  web_fetch: { url: "https://example.com" },
  run_command: { command: "echo test" },
  delegate_agents: {
    tasks: [
      { name: "甲", task: "核对甲" },
      { name: "乙", task: "核对乙" },
    ],
  },
  delegate_research: { goal: "核对事件" },
  delegate_guide: { instruction: "检查指南" },
  record_project_passage: {
    path,
    base_hash,
    start_line: 1,
    end_line: 1,
    quote: "保留原句",
    summary: "原句",
  },
  propose_work_decision: { content: "作者决定" },
  update_agent_memory: { target: "user", operation: "append", reason: "偏好", content: "简短回复" },
};
const assistant = {
  id: "a",
  status: "active",
  display_name: "改名后的主编",
  personal_instructions: "简洁",
  persona_doc_path: "",
};
const studio = {
  studio_id: "s",
  studio_name: "编辑室",
  assistants: [assistant],
  memories: [],
  works: [],
  skills: [],
};
const prepare = () => {
  useHarnessStore.setState({
    studio,
    loadStudio: () => Promise.resolve(),
    loadWork: () => Promise.resolve(),
  });
  usePreferences.setState((s) => ({ prefs: { ...s.prefs, shell: true } }));
  const r = directRequest(
    "book",
    {
      id: "assistant:a",
      kind: "assistant",
      assistantId: "a",
      name: assistant.display_name,
      subtitle: "",
    },
    "请核对",
  );
  useDesk.getState().open(r);
  return r;
};
const ticket = (id: string) => useDesk.getState().tickets[id]!;
describe("R2 受控扩展工具", () => {
  it.each(F2_TOOLS)("%s 经严格审批、拒绝、参数拦截、执行回执", async (name) => {
    const r = prepare();
    const args = extended[name];
    const op = {
      workId: "book",
      area: "manuscript" as const,
      toolName: name,
      rawArgs: JSON.stringify(args),
      toolCallId: "test",
      blindRead: false,
      blindCutoffChapter: null,
      readOnly: false,
      allowedTools: F2_TOOLS,
      authorConfirmed: true,
      assistantId: "a",
      signal: new AbortController().signal,
      delegate: () => Promise.resolve([]),
      observed: [{ path, hash: base_hash, first: 1, last: 1 }],
    };
    expect((await executeDeskToolCall({ ...op, rawArgs: "{}" })).receipt.status).toBe("failed");
    expect((await executeDeskToolCall({ ...op, readOnly: true })).receipt.status).toBe("rejected");
    expect((await executeDeskToolCall({ ...op, blindRead: true })).receipt.status).toBe("rejected");
    const ok = await executeDeskToolCall(op);
    expect(ok.receipt.ok, ok.receipt.error).toBe(true);
    model.mockResolvedValueOnce(tool(name, args)).mockResolvedValueOnce(done("已拒绝"));
    await advance(r.id, [], route);
    expect(ticket(r.id).pendingApproval?.toolName).toBe(name);
    await decideToolApproval(r.id, false, [], route);
    expect(ticket(r.id).toolTrace[0]?.status).toBe("rejected");
  });
  it("取消命令只发送对应进程树的运行 ID", async () => {
    const r = prepare();
    model.mockResolvedValueOnce(tool("run_command", extended.run_command));
    let finish!: () => void;
    vi.mocked(agentRunCommand).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          finish = () => reject(Error("cancelled"));
        }),
    );
    const run = advance(r.id, [], route, { permission: "full" });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    halt(r.id, "paused");
    finish();
    await run;
    expect(agentCancelCommand).toHaveBeenCalledWith(
      vi.mocked(agentRunCommand).mock.calls.at(-1)?.[5],
    );
    expect(ticket(r.id).state).toBe("paused");
  });
  it("委派释放待批槽，另一支独立交付，父任务可继续", async () => {
    const r = prepare();
    model
      .mockResolvedValueOnce(tool("delegate_agents", extended.delegate_agents))
      .mockResolvedValueOnce(tool("list_files", {}))
      .mockResolvedValueOnce(done("乙交付"))
      .mockResolvedValueOnce(done("仍待甲核对"));
    await advance(r.id, [], route);
    await decideToolApproval(r.id, true, [], route);
    const children = Object.values(useDesk.getState().tickets).filter((v) => v.parentId === r.id);
    expect(children.map((v) => v.state)).toEqual(["approval", "done"]);
    expect(children[1]?.output[0]?.text).toBe("乙交付");
    expect(restoreTicket("book", serializeTicket(children[0]!)).state).toBe("approval");
    expect(ticket(r.id).state).toBe("done");
  });
});
it("三支同时工作，保留两条待批与第三份交付，恢复后单停不重跑", async () => {
  const r = req();
  r.participants = ["甲", "乙", "丙"].map((name) => ({
    id: "temporary:" + name,
    name,
    subtitle: "",
    kind: "temporary",
  }));
  r.participantIds = r.participants.map((p) => p.id);
  r.collaboration = "independent_review";
  useDesk.getState().open(r);
  model
    .mockResolvedValueOnce(tool("list_files", {}))
    .mockResolvedValueOnce(tool("count_words", {}))
    .mockResolvedValueOnce(done("丙交付"))
    .mockResolvedValueOnce(done("乙交付"));
  await advance(r.id, [], route);
  const job = restoreTicket("book", serializeTicket(ticket(r.id)));
  expect(job.attempts.map((a) => a.state)).toEqual(["approval", "approval", "completed"]);
  expect(job.output[0]?.text).toBe("丙交付");
  useDesk.setState({ tickets: { [r.id]: job } });
  stopBranch(r.id, 0);
  expect(ticket(r.id).pendingApproval?.toolName).toBe("count_words");
  await decideToolApproval(r.id, true, [], route);
  expect(ticket(r.id).state).toBe("done");
  expect(ticket(r.id).absentMembers[0]?.name).toBe("甲");
  expect(ticket(r.id).output.map((v) => v.text)).toEqual([
    expect.stringContaining("缺席"),
    "乙交付",
    "丙交付",
  ]);
  expect(model).toHaveBeenCalledTimes(4);
});
it("主编改名后只按有效模型提议生成分工，尊重锁空、自任与拒绝", async () => {
  const r = prepare();
  const proposal = {
    intent: "deliver_book",
    firstDeliverable: "第一版",
    roles: [
      {
        key: "structure",
        name: "统筹",
        responsibilities: "结构",
        deliverable: "梗概",
        assistantName: "顾问",
      },
    ],
    steps: [{ title: "梗概", roleKey: "structure" }],
  };
  model.mockResolvedValueOnce(done("先聊聊")).mockResolvedValue(done(JSON.stringify(proposal)));
  await advance(r.id, [], route);
  expect(ticket(r.id).team).toBeNull();
  useDesk.getState().patch(r.id, { draft: "开始驻场创作" });
  await advance(r.id, [], route);
  const team = ticket(r.id).team;
  expect(team?.firstDeliverable).toBe("第一版");
  const data = {
    prompt: r.instruction ?? "",
    workId: "book",
    studio,
    overview: undefined,
    allowAutoStaffing: false,
    hasConfiguredModel: true,
    proposal: team,
  };
  expect(buildFolioProactivePlan(data).missingRoles).toHaveLength(1);
  expect(buildFolioProactivePlan({ ...data, lockedRoles: ["统筹"] }).missingRoles).toHaveLength(0);
  expect(
    buildFolioProactivePlan({ ...data, authorKeepsRoles: ["structure"] }).missingRoles,
  ).toHaveLength(0);
  useDesk.getState().patch(r.id, { draft: "再聊聊", teamState: "declined" });
  await advance(r.id, [], route);
  expect(ticket(r.id).teamState).toBe("declined");
});
it("八种绑定按对象过滤、按稳定 ID 选修订，而非按同名去重", () => {
  const ids = {
    studio: "s",
    assistant: "a",
    work: "book",
    role_template: "rt",
    work_role: "role",
    assignment: "asg",
    step: "st",
    thread: "th",
  };
  const skills = Object.entries(ids).map(([scope, id]) => ({
    name: "同名",
    id,
    owner_scope_kind: scope,
    owner_scope_id: id,
    enabled: true,
    revision: 1,
    trigger_mode: "always",
    description: "说明",
    source_kind: "studio",
    command_slug: null,
  }));
  const rows = resolveScopedSkills({
    workId: "book",
    roleId: "role",
    assignmentId: "asg",
    studioId: "s",
    assistantId: "a",
    roleTemplateId: "rt",
    stepId: "st",
    threadId: "th",
    skills: [
      ...skills,
      ...skills.map((v) => ({ ...v, revision: 3, owner_scope_id: "other" })),
      { ...skills[0]!, revision: 2 },
    ],
  });
  expect(rows).toHaveLength(8);
  expect(rows.map((v) => v.revision)).toEqual([2, 1, 1, 1, 1, 1, 1, 1]);
});
it("输出触顶保留正文并继续，不执行残缺工具", async () => {
  const r = prepare();
  model
    .mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "上半句", _finish_reason: "length" }),
    )
    .mockResolvedValueOnce(done("下半句"));
  await advance(r.id, [], route);
  expect(ticket(r.id).partial).toBe("上半句");
  await advance(r.id, [], route);
  expect(ticket(r.id).output[0]?.text).toBe("上半句下半句");
});
it("压缩五次后保留原始轮次和禁改原句、作者否定与预算", async () => {
  const r = prepare();
  useDesk.getState().patch(r.id, { route });
  for (let i = 0; i < 5; i++) {
    if (i === 1) model.mockRejectedValueOnce(Error("摘要暂时不可用"));
    else model.mockResolvedValueOnce(done(i >= 3 ? "改口，不要改结尾" : "保留原文"));
    const j = ticket(r.id);
    useDesk.getState().patch(r.id, {
      immutableConstraints: ["不能删去这句话"],
      turns: [
        ...j.turns,
        ...Array.from({ length: 3 }, () => ({
          goal: i === 2 ? "改口，不要改结尾" : "初稿",
          replies: [{ by: "甲", text: "审读" }],
        })),
      ],
    });
    const result = await compactDeskTicket(r.id);
    if (i === 1) {
      expect(result?.levelReached).toBe("structured_handoff");
      expect(ticket(r.id).turns).toHaveLength(j.turns.length + 3);
    }
  }
  const j = restoreTicket("book", serializeTicket(ticket(r.id)));
  expect(j.compactionCount).toBe(5);
  expect(j.archivedTurns.concat(j.turns)).toHaveLength(15);
  expect(j.handoff?.immutableAuthorQuotes).toContain("不能删去这句话");
  expect(j.handoff?.nextStepAndStopCondition).toContain("60");
  expect(JSON.stringify(j.compactionSummaries)).toContain("不要改结尾");
});

it.each(["passive", "proactive", "free"] as const)(
  "记忆学习 %s 与完全工具权限分别判定",
  async (mode) => {
    const r = prepare();
    useAgentProfiles.setState({ memoryMode: mode });
    try {
      model
        .mockResolvedValueOnce(tool("update_agent_memory", extended.update_agent_memory))
        .mockResolvedValueOnce(done("已核对"));
      await advance(r.id, [], route, { permission: "full" });
      expect(ticket(r.id).state).toBe(mode === "free" ? "done" : "approval");
      if (mode !== "free") await decideToolApproval(r.id, false, [], route);
      expect(ticket(r.id).toolTrace[0]?.status).toBe(mode === "free" ? "executed" : "rejected");
    } finally {
      useAgentProfiles.setState({ memoryMode: "passive" });
    }
  },
);
it("模型实报用量与耗时可在恢复后核对", async () => {
  const r = prepare();
  model.mockResolvedValueOnce(
    JSON.stringify({
      role: "assistant",
      content: "完成",
      _metrics: { prompt_tokens: 30, completion_tokens: 8, duration_ms: 780 },
    }),
  );
  await advance(r.id, [], route);
  const restored = restoreTicket("book", serializeTicket(ticket(r.id)));
  expect(restored.usage).toEqual({ inputTokens: 30, outputTokens: 8, real: true });
  expect(restored.metrics.at(-1)?.duration_ms).toBe(780);
});

it("七层记忆、人格、个人指令与任职指令按身份同时装配，排除同名他人", () => {
  const r = prepare();
  r.participants = [
    {
      kind: "assignment",
      id: "assignment:as",
      name: "同名",
      subtitle: "核对",
      assignmentId: "as",
      roleId: "role",
      assistantId: "a",
    },
  ];
  r.participantIds = ["assignment:as"];
  r.goalId = "goal-1";
  const rows = Object.entries({
    author: "s",
    assistant: "a",
    work: "book",
    work_role: "role",
    assignment: "as",
    goal: "goal-1",
    thread: r.id,
  }).map(([scope_kind, owner_id]) => ({
    id: "m-" + scope_kind,
    scope_kind,
    owner_id,
    statement: "有效-" + scope_kind,
    topic: scope_kind,
    status: "active",
    revision: 1,
  }));
  useHarnessStore.setState({
    studio: {
      ...studio,
      assistants: [
        { ...assistant, personal_persona: "人格内容", personal_instructions: "个人指令内容" },
      ],
      memories: rows.slice(0, 2),
    },
    workOverviews: {
      book: {
        work_id: "book",
        assignments: [
          {
            id: "as",
            work_role_id: "role",
            assistant_id: "a",
            custom_instructions: "任职指令内容",
            slot_key: "main",
            status: "active",
            display_alias: null,
          },
        ],
        roles: [
          {
            id: "role",
            kind: "standard",
            name: "审读",
            responsibilities: "核对",
            custom_prompt: "",
            status: "active",
            parent_work_role_id: null,
            deliverable_spec: "意见",
          },
        ],
        runs: [],
        skill_bindings: [],
        forge_plugins: [],
        forge_record_count: 0,
        forge_event_count: 0,
        memories: [
          ...rows.slice(2),
          { ...rows[4]!, id: "other", owner_id: "other", statement: "别人的内容" },
        ],
      },
    },
  });
  const j = newTicket(r);
  const assembled = assembleBeatContext(j, j.steps[0]!);
  const wire = JSON.stringify(assembled.messages);
  expect(assembled.memoryKeys).toHaveLength(7);
  for (const m of rows) expect(wire).toContain(m.statement);
  for (const field of ["人格内容", "个人指令内容", "任职指令内容"]) expect(wire).toContain(field);
  expect(wire).not.toContain("别人的内容");
});

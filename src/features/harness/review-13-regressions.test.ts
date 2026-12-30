/**
 * 对应 docs/redesign/harness-foundation-review.md（01–13 全部问题）的回归测试套件。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as client from "../../ipc/client";

const mocks = vi.hoisted(() => ({
  agentComplete: vi.fn(),
  agentReadFile: vi.fn(),
  agentListFiles: vi.fn(),
  agentListDirectory: vi.fn(),
  agentSearchText: vi.fn(),
  agentCountWords: vi.fn(),
  agentProposeChange: vi.fn(),
  agentDiscardChange: vi.fn(),
  harnessStartStepAttempt: vi.fn(),
  harnessFinishStepAttempt: vi.fn(),
  harnessRecordChangeSet: vi.fn(),
  harnessUpdateChangeSet: vi.fn(),
  harnessSearchContextPool: vi.fn(),
}));

vi.mock("../../ipc/client", async (importOriginal) => {
  const actual = await importOriginal<typeof client>();
  return {
    ...actual,
    agentComplete: mocks.agentComplete,
    agentReadFile: mocks.agentReadFile,
    agentListFiles: mocks.agentListFiles,
    agentListDirectory: mocks.agentListDirectory,
    agentSearchText: mocks.agentSearchText,
    agentCountWords: mocks.agentCountWords,
    agentProposeChange: mocks.agentProposeChange,
    agentDiscardChange: mocks.agentDiscardChange,
    harnessStartStepAttempt: mocks.harnessStartStepAttempt,
    harnessFinishStepAttempt: mocks.harnessFinishStepAttempt,
    harnessRecordChangeSet: mocks.harnessRecordChangeSet,
    harnessUpdateChangeSet: mocks.harnessUpdateChangeSet,
    harnessSearchContextPool: mocks.harnessSearchContextPool,
  };
});

import {
  advance,
  assembleBeatContext,
  compactDeskTicket,
  confirmDeskChange,
  dispatchWorkflowStep,
  extractImmutableConstraints,
  halt,
  inferDeliveryKind,
  newTicket,
  parseSlashPacket,
  reconcileDeskTicketWrites,
  stricterPermission,
  useDesk,
} from "./desk-run";
import { directRequest } from "./desk-actions";
import { restoreTicket, serializeTicket } from "./desk-history";
import { executeDeskToolCall, isPathBlockedByCutoff, truncateAtCutoffAnchor } from "./desk-tools";
import { attemptSchema, freshAttempt } from "./attempts";
import { resolveScopedSkills } from "./runtime-prompt-adapter";
import { useHarnessStore } from "./store";

const workId = "wrk_rev13";
const assistant = {
  id: "ast_1",
  display_name: "林夕",
  persona_doc_path: "assistants/ast_1/PERSONA.md",
  personal_persona: "克制精准",
  personal_instructions: "先给原句出处",
  status: "active",
};
const routeA = {
  provider_id: "prov_a",
  endpoint: "https://a.example.com/v1",
  model: "model-x",
  effort: "default" as const,
  native_effort: true,
};
const routeB = {
  provider_id: "prov_b",
  endpoint: "https://b.example.com/v1",
  model: "model-x",
  effort: "high" as const,
  native_effort: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  useDesk.setState({ drafts: {}, tickets: {}, current: {}, composer: {} });
  useHarnessStore.setState({
    studio: {
      studio_id: "stu_rev13",
      studio_name: "微火测试室",
      default_assistant_id: assistant.id,
      assistants: [assistant],
      works: [],
      skills: [],
      memories: [],
    },
    workOverviews: {
      [workId]: {
        work_id: workId,
        roles: [
          {
            id: "wrl_rev",
            parent_work_role_id: null,
            name: "审读",
            kind: "standard",
            responsibilities: "逐章核对",
            custom_prompt: "",
            deliverable_spec: "证据清单",
            status: "active",
          },
        ],
        assignments: [
          {
            id: "asg_rev",
            work_role_id: "wrl_rev",
            assistant_id: assistant.id,
            slot_key: "main",
            display_alias: "林夕",
            custom_instructions: "",
            status: "active",
          },
        ],
        runs: [],
        skill_bindings: [],
        memories: [],
        forge_plugins: [],
        forge_record_count: 0,
        forge_event_count: 0,
      },
    },
    studioPrefs: {},
    bookPrefsByWork: {},
  });
});

describe("harness-foundation-review 01–13 回归测试", () => {
  it("01：自动出队使用队列包自己的路由/强度/严格权限与 /plan 只读解析", async () => {
    expect(stricterPermission("full", "strict")).toBe("strict");
    expect(parseSlashPacket("/plan 只列计划")).toEqual({ kind: "plan", body: "只列计划" });

    const req = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "第一轮",
    );
    useDesk.getState().open(req);

    const captured: { endpoint: string; effort: string; tools: string[] }[] = [];
    mocks.agentComplete.mockImplementation((payload: string, route: typeof routeA) => {
      const parsed = JSON.parse(payload) as { tools: { function: { name: string } }[] };
      captured.push({
        endpoint: route.endpoint,
        effort: route.effort,
        tools: parsed.tools.map((t) => t.function.name),
      });
      if (captured.length === 1) {
        // 生成中排入第二轮：切换为乙服务、高强度、严格权限、/plan 只列计划
        useDesk.getState().patch(req.id, {
          queue: [
            {
              text: "/plan 只列计划",
              attachments: [],
              route: routeB,
              permission: "strict",
            },
          ],
        });
      }
      return Promise.resolve(JSON.stringify({ role: "assistant", content: "ok" }));
    });

    await advance(req.id, [], routeA, { permission: "full" });
    expect(captured).toHaveLength(2);
    expect(captured[0]!.endpoint).toBe(routeA.endpoint);
    expect(captured[1]!.endpoint).toBe(routeB.endpoint);
    expect(captured[1]!.effort).toBe("high");
    expect(captured[1]!.tools).not.toContain("propose_edit");
    expect(useDesk.getState().tickets[req.id]!.activePermission).toBe("strict");
    expect(useDesk.getState().tickets[req.id]!.onlyPlan).toBe(true);

    // 生成中立即追加（插话）应在下一条未执行工具之前生效，跳过剩余工具
    const steerReq = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "列文件",
    );
    useDesk.getState().open(steerReq);
    let steerTurn = 0;
    let sawSkipped = false;
    mocks.agentComplete.mockImplementation((payload: string) => {
      steerTurn += 1;
      if (steerTurn === 1) {
        useDesk.getState().patch(steerReq.id, {
          additions: [{ text: "不要再查文件", attachments: [] }],
        });
        return Promise.resolve(
          JSON.stringify({
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_list",
                type: "function",
                function: { name: "list_files", arguments: "{}" },
              },
            ],
          }),
        );
      }
      sawSkipped = payload.includes("author_steered");
      return Promise.resolve(JSON.stringify({ role: "assistant", content: "已停查" }));
    });
    await advance(steerReq.id, [], routeA, { permission: "full" });
    expect(mocks.agentListFiles).not.toHaveBeenCalled();
    expect(sawSkipped).toBe(true);
  });

  it("03：重启恢复将旧 pending 临时提案降级为 stale，禁止直接再次确认", () => {
    const req = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "改稿",
    );
    const ticket = newTicket(req);
    ticket.pendingChanges = [
      {
        change: {
          id: "1",
          path: "正文/01.md",
          kind: "edit",
          before: "旧",
          after: "新",
          preview_hash: "ph_abc",
        },
        area: "manuscript",
        toolCallId: "tc_1",
        toolName: "propose_edit",
        status: "pending",
      },
    ];
    const restored = restoreTicket(workId, serializeTicket(ticket));
    expect(restored.pendingChanges[0]!.status).toBe("stale");
    expect(restored.pendingChanges[0]!.change.preview_hash).toBe("ph_abc");
  });

  it("04：尝试登记失败不调用模型；关联 Run 取消后禁止 confirmDeskChange 写入", async () => {
    mocks.harnessStartStepAttempt.mockRejectedValueOnce(new Error("conflict: 代次冲突"));
    await dispatchWorkflowStep({
      workId,
      runId: "run_1",
      stepId: "stp_1",
      stepTitle: "核对",
      goalText: "检查第 1 章",
      participant: {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      files: [],
      route: routeA,
    });
    expect(mocks.agentComplete).not.toHaveBeenCalled();

    const req = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "修改",
    );
    useDesk.getState().open(req);
    useDesk.getState().patch(req.id, {
      runId: "run_cancelled",
      pendingChanges: [
        {
          change: { id: "chg_x", path: "正文/01.md", kind: "edit", before: "a", after: "b" },
          area: "manuscript",
          toolCallId: "tc_x",
          toolName: "propose_edit",
          changeSetId: "cs_x",
          status: "pending",
        },
      ],
    });
    useHarnessStore.setState((s) => ({
      workOverviews: {
        ...s.workOverviews,
        [workId]: {
          ...s.workOverviews[workId]!,
          runs: [
            {
              id: "run_cancelled",
              work_id: workId,
              goal_text: "旧目标",
              status: "cancelled",
              checkpoint_seq: 1,
              steps: [],
              open_questions: [],
              updated_at: "ts-1",
            },
          ],
        },
      },
    }));
    const apply = vi.fn();
    const res = await confirmDeskChange(req.id, "chg_x", apply);
    expect(res.ok).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it("05：count_words 在截止点下过滤未来章标题与无编号尾声；同章锚点截断正文", async () => {
    expect(isPathBlockedByCutoff("正文/尾声.md", 14, { strictUnnumbered: true })).toBe(true);
    expect(isPathBlockedByCutoff("正文/无章号番外.md", 14, { strictUnnumbered: true })).toBe(true);
    expect(truncateAtCutoffAnchor("前半段锚点后半段秘密", "锚点").text).not.toContain("后半段秘密");

    mocks.agentCountWords.mockResolvedValueOnce({
      total_chars: 300,
      total_chars_with_punct: 320,
      file_count: 3,
      files: [
        { path: "正文/第14章.md", title: "第14章 雨夜", chars: 100, chars_with_punct: 110 },
        { path: "正文/第18章.md", title: "第18章 凶手现身", chars: 100, chars_with_punct: 105 },
        { path: "正文/尾声.md", title: "尾声 结局", chars: 100, chars_with_punct: 105 },
      ],
      directories: [],
      truncated: false,
    });
    const res = await executeDeskToolCall({
      workId,
      area: "manuscript",
      toolCallId: "tc_cw",
      toolName: "count_words",
      rawArgs: "{}",
      allowedTools: ["count_words"],
      blindRead: true,
      blindCutoffChapter: 14,
      readOnly: true,
    });
    expect(res.toolMessageContent).toContain("第14章");
    expect(res.toolMessageContent).not.toContain("凶手现身");
    expect(res.toolMessageContent).not.toContain("尾声");
    const parsed = JSON.parse(res.toolMessageContent) as { total_chars: number; file_count: number };
    expect(parsed.total_chars).toBe(100);
    expect(parsed.file_count).toBe(1);
  });

  it("06：完全模式自动写入后模型收到真实 applied 回执；有工具时不出现无工具权限文案；rename/trash 可对账", async () => {
    const req = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "把旧改为新",
    );
    useDesk.getState().open(req);
    const ticket = useDesk.getState().tickets[req.id]!;
    const assembled = assembleBeatContext(ticket, ticket.steps[0]!, "", {
      readOnly: false,
      permission: "full",
    });
    expect(assembled.allowedTools.length).toBeGreaterThan(0);
    expect(assembled.messages[0]!.content).not.toContain("没有工具权限");

    mocks.agentProposeChange.mockResolvedValueOnce({
      id: "chg_auto_1",
      path: "正文/第1章.md",
      kind: "edit",
      before: "旧",
      after: "新",
      diff: "-旧\n+新",
    });
    const toolPayloadsSeen: string[] = [];
    let turn = 0;
    mocks.agentComplete.mockImplementation((payload: string) => {
      turn += 1;
      if (turn === 1) {
        return Promise.resolve(
          JSON.stringify({
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_w",
                type: "function",
                function: {
                  name: "propose_edit",
                  arguments: JSON.stringify({
                    path: "正文/第1章.md",
                    base_hash: "a".repeat(64),
                    content: "新",
                  }),
                },
              },
            ],
          }),
        );
      }
      const msgs = (JSON.parse(payload) as { messages: { role: string; content: string }[] }).messages;
      toolPayloadsSeen.push(...msgs.filter((m) => m.role === "tool").map((m) => m.content));
      return Promise.resolve(JSON.stringify({ role: "assistant", content: "已写入" }));
    });

    await advance(req.id, ["正文/第1章.md"], routeA, {
      permission: "full",
      applyChange: vi.fn().mockResolvedValue(undefined),
    });
    expect(toolPayloadsSeen[0]).toContain('"status":"applied"');
    expect(toolPayloadsSeen[0]).not.toContain("pending_user_approval");

    // 非文本对账：rename + trash
    useDesk.getState().patch(req.id, {
      pendingChanges: [
        {
          change: {
            id: "chg_ren",
            path: "正文/旧名.md",
            target_path: "正文/新名.md",
            kind: "rename",
            before: null,
            after: null,
          },
          area: "manuscript",
          toolCallId: "tc_r",
          toolName: "propose_rename_or_move",
          status: "reconciling",
        },
        {
          change: { id: "chg_tr", path: "正文/已删.md", kind: "trash", before: null, after: null },
          area: "manuscript",
          toolCallId: "tc_t",
          toolName: "delete_file",
          status: "reconciling",
        },
      ],
      unknownWriteChangeIds: ["chg_ren", "chg_tr"],
    });
    const fakeRead = vi.fn((_w: string, _a: string, p: string) => {
      if (p === "正文/新名.md") {
        return Promise.resolve({
          text: "内容",
          hash: "hn",
          read_only: false,
          entry_refs: [],
          total_lines: 1,
          start_line: 1,
          end_line: 1,
          truncated: false,
        });
      }
      return Promise.reject(new Error("文件不存在"));
    });
    const rec = await reconcileDeskTicketWrites(req.id, { readDiskFile: fakeRead });
    expect(rec.applied).toBe(2);
  });

  it("07：普通消息中的禁改原句自动固化并在摘要遗漏时仍保留在交接与下一次请求中", async () => {
    const quote = "绝不改动这句原文『青石桥下第九盏灯』";
    expect(extractImmutableConstraints(quote)).toContain(quote);

    const req = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      quote,
    );
    useDesk.getState().open(req);
    mocks.agentComplete.mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "明白" }));
    await advance(req.id, [], routeA, { permission: "strict" });
    mocks.agentComplete.mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已记下" }));
    useDesk.getState().patch(req.id, { draft: "第二轮短问" });
    await advance(req.id, [], routeA, { permission: "strict" });
    mocks.agentComplete.mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "第三轮" }));
    useDesk.getState().patch(req.id, { draft: "第三轮短问" });
    await advance(req.id, [], routeA, { permission: "strict" });

    // 摘要模型故意遗漏禁改句
    mocks.agentComplete.mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "已经选定第二个标题" }),
    );
    const compacted = await compactDeskTicket(req.id, true);
    expect(compacted?.handoff.immutableAuthorQuotes.join(" ")).toContain("青石桥下第九盏灯");
  });

  it("08 & 09：50 轮 28k 字普通问答序列化远小于 4 MiB；后续显式改稿识别为 rewrite", () => {
    expect(inferDeliveryKind("请帮我改一版开头", "question", true, true)).toBe("rewrite");
    expect(inferDeliveryKind("再聊聊这个人物", "question", true, true)).toBe("question");

    const bigText = "雨".repeat(28_000);
    const req = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "简评",
    );
    const t = newTicket(req);
    t.material = { text: bigText, hash: "h_big" };
    t.deliveries = Array.from({ length: 50 }, (_, i) => ({
      id: `d_${i}`,
      kind: "question" as const,
      by: "林夕",
      text: "好",
      path: "正文/大章.md",
      original: bigText,
      hash: "h_big",
      status: "ready" as const,
    }));
    const bytes = new TextEncoder().encode(serializeTicket(t)).length;
    expect(bytes).toBeLessThan(200_000);
  });

  it("10：15,000 字超长单行可通过 char_offset 续读到末尾；search_text 区分共享池不可用", async () => {
    const longLine = "甲".repeat(15_000) + "【唯一结尾标记】";
    mocks.agentReadFile.mockResolvedValueOnce({
      text: longLine,
      hash: "h_long",
      read_only: false,
      entry_refs: [],
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    const first = await executeDeskToolCall({
      workId,
      area: "manuscript",
      toolCallId: "tc_l1",
      toolName: "read_file",
      rawArgs: JSON.stringify({ path: "正文/长行.md", char_offset: 12_000, max_chars: 4_000 }),
      allowedTools: ["read_file"],
      blindRead: false,
      blindCutoffChapter: null,
      readOnly: true,
    });
    expect(first.toolMessageContent).toContain("【唯一结尾标记】");
    expect(JSON.parse(first.toolMessageContent)).toMatchObject({
      char_offset: 12_000,
      next_char_offset: null,
    });

    mocks.agentSearchText.mockResolvedValueOnce([]);
    mocks.harnessSearchContextPool.mockRejectedValueOnce(new Error("pool down"));
    const searchRes = await executeDeskToolCall({
      workId,
      area: "manuscript",
      toolCallId: "tc_s",
      toolName: "search_text",
      rawArgs: JSON.stringify({ query: "借书卡" }),
      allowedTools: ["search_text"],
      blindRead: false,
      blindCutoffChapter: null,
      readOnly: true,
    });
    expect(JSON.parse(searchRes.toolMessageContent)).toMatchObject({
      pool_status: "unavailable",
    });
  });

  it("11 & 12：ask_user 参数错误提示清晰；/goal pause 识别为控制动作；attempt 保留审批 ID；halt 级联子任务", async () => {
    expect(parseSlashPacket("/goal pause")).toEqual({
      kind: "goal",
      body: "",
      goalAction: "pause",
    });
    const askErr = await executeDeskToolCall({
      workId,
      area: "manuscript",
      toolCallId: "tc_ask",
      toolName: "ask_user",
      rawArgs: "{}",
      allowedTools: ["ask_user"],
      blindRead: false,
      blindCutoffChapter: null,
      readOnly: true,
    });
    expect(askErr.toolMessageContent).toContain("ask_user 参数错误");

    const parsedAttempt = attemptSchema.parse({
      ...freshAttempt(0),
      state: "approval",
      approval: {
        toolName: "propose_edit",
        toolCallId: "tc_a",
        rawArgs: "{}",
        argsSummary: "edit",
        risk: "workspace_write",
        approvalDecisionId: "apr_123",
        reviewReason: "需人工核验",
      },
    });
    expect(parsedAttempt.approval?.approvalDecisionId).toBe("apr_123");
    expect(parsedAttempt.approval?.reviewReason).toBe("需人工核验");

    const parentReq = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "父任务",
    );
    const childReq = directRequest(
      workId,
      {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      "子任务",
    );
    useDesk.getState().open(parentReq);
    useDesk.getState().open(childReq);
    useDesk.getState().patch(childReq.id, { parentId: parentReq.id, state: "paused" });
    halt(parentReq.id, "cancelled");
    expect(useDesk.getState().tickets[childReq.id]!.state).toBe("cancelled");

    // 核查型任务零核读证据不得上报 completed，应上报 awaiting_review
    mocks.harnessStartStepAttempt.mockResolvedValueOnce({ id: "att_v1" });
    mocks.harnessFinishStepAttempt.mockResolvedValueOnce(null);
    mocks.agentComplete.mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "我已完成" }),
    );
    await dispatchWorkflowStep({
      workId,
      runId: "run_v1",
      stepId: "stp_v1",
      stepTitle: "逐章核查",
      goalText: "逐章核查前十四章",
      participant: {
        id: "assistant:" + assistant.id,
        kind: "assistant",
        name: assistant.display_name,
        subtitle: "助手",
        assistantId: assistant.id,
      },
      files: [],
      route: routeA,
      opts: { permission: "strict" },
    });
    expect(mocks.harnessFinishStepAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "awaiting_review", evidence_ids: [] }),
    );
  });

  it("13：技能规范化去重排序保留必需项与优先级；岗位记忆按 work_role 准确召回", () => {
    const manySkills = Array.from({ length: 14 }, (_, i) => ({
      id: `sk_${i}`,
      name: `技能${i}`,
      description: `desc ${i}`,
      source_kind: "work_binding",
      owner_scope_kind: "work",
      owner_scope_id: workId,
      command_slug: null,
      trigger_mode: "on_demand",
      enabled: true,
      required: i === 13,
      priority: i === 13 ? 1 : 100 - i,
      revision: 1,
    }));
    manySkills.push({
      id: "sk_0",
      name: "岗位覆盖技能0",
      description: "role override",
      source_kind: "work_binding",
      owner_scope_kind: "workrole",
      owner_scope_id: "wrl_rev",
      command_slug: null,
      trigger_mode: "on_demand",
      enabled: true,
      required: false,
      priority: 200,
      revision: 1,
    });
    const resolved = resolveScopedSkills({
      skills: manySkills,
      workId,
      roleId: "wrl_rev",
    });
    expect(resolved.some((s) => s.skillId === "sk_13" && s.required)).toBe(true);
    expect(resolved.find((s) => s.skillId === "sk_0")?.body).toBe("role override");
    expect(resolved.length).toBe(12);

    // 岗位记忆（work_role）正常召回
    useHarnessStore.setState((s) => ({
      workOverviews: {
        ...s.workOverviews,
        [workId]: {
          ...s.workOverviews[workId]!,
          memories: [
            {
              id: "mem_wr",
              scope_kind: "work_role",
              owner_id: "wrl_rev",
              topic: "审读口径",
              statement: "先列原句再谈判断",
              status: "active",
              revision: 1,
            },
          ],
        },
      },
    }));
    const req = directRequest(
      workId,
      {
        id: "assignment:asg_rev",
        kind: "assignment",
        name: "林夕",
        subtitle: "审读",
        assistantId: assistant.id,
        roleId: "wrl_rev",
        assignmentId: "asg_rev",
      },
      "开始审读",
    );
    const t = newTicket(req);
    const ctx = assembleBeatContext(t, t.steps[0]!, "", { readOnly: true, permission: "strict" });
    expect(ctx.memoryKeys).toContain("memory:mem_wr");
    expect(ctx.messages[0]!.content).toContain("先列原句再谈判断");
  });
});

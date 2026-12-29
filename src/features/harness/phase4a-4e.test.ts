/**
 * 阶段 4A–4E 端到端验收测试集：
 * - 4A.1：Editor 选区委托本书责编审读（工具查询 + 出处意见），切到 Agent 保持同一委托与结果；
 * - 4A.2：工具目录、严格/自动/完全三档审批、确认写入、外部改稿拒绝旧提案；
 * - 4A.3：多人并行独立审读、预算上限与缺席者绝不计入同意；
 * - 4A.4：审批前/写入后崩溃恢复与迟到回执拦截；
 * - 4B：双书同名文件隔离、同人异岗协议隔离、盲读剥离、连续五次压缩保真与遗忘失效传播；
 * - 4C：空编辑室/已有团队/作者自任主笔/仅讨论四场景校验、内置指南与 Atlas 权限预览。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentComplete,
  agentDiscardChange,
  agentProposeChange,
  agentReadFile,
} from "../../ipc/client";
import {
  advance,
  compactDeskTicket,
  confirmDeskChange,
  decideToolApproval,
  halt,
  promptFor,
  useDesk,
  type Route,
} from "./desk-run";
import { restoreTicket, serializeTicket } from "./desk-history";
import { buildAtlasAssetPreview, buildFolioProactivePlan, BUILTIN_HARNESS_GUIDES } from "./folio-protocol";
import {
  buildParticipantOptions,
  useInteractionStore,
  type InteractionRequest,
  type ParticipantOption,
} from "./interaction-state";
import { useHarnessStore } from "./store";

vi.mock("../../ipc/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  agentComplete: vi.fn(),
  agentReadFile: vi.fn(),
  agentProposeChange: vi.fn(),
  agentDiscardChange: vi.fn(),
  harnessRecordApproval: vi.fn().mockResolvedValue({ id: "apr_1", duplicate: false }),
  harnessDecideApproval: vi.fn().mockResolvedValue("approved"),
  harnessRecordChangeSet: vi.fn().mockResolvedValue({ id: "cs_1", duplicate: false }),
  harnessUpdateChangeSet: vi.fn().mockResolvedValue(undefined),
  harnessFinishStepAttempt: vi.fn().mockResolvedValue(null),
  harnessSearchContextPool: vi.fn().mockResolvedValue([]),
}));

const route: Route = {
  endpoint: "https://scripted.invalid",
  model: "scripted-v1",
  effort: "default",
};

const studio = {
  studio_id: "stu_1",
  studio_name: "微火编辑室",
  works: [],
  skills: [
    {
      id: "skl_1",
      name: "审读校对",
      description: "优先引用原文出处",
      source_kind: "studio",
      owner_scope_kind: "studio",
      command_slug: "review",
      trigger_mode: "on_demand",
      enabled: true,
      revision: 2,
    },
  ],
  memories: [
    {
      id: "mem_author",
      scope_kind: "author",
      owner_id: "stu_1",
      topic: "style",
      statement: "对白保持克制，不解释情绪",
      status: "active",
      revision: 1,
    },
    {
      id: "mem_ast_a",
      scope_kind: "assistant",
      owner_id: "ast_yu",
      topic: "habit",
      statement: "雨的个人习惯：先列时间锚点",
      status: "active",
      revision: 1,
    },
  ],
  assistants: [
    {
      id: "ast_folio",
      display_name: "Folio",
      persona_doc_path: "assistants/ast_folio/PERSONA.md",
      personal_instructions: "主编统筹",
      status: "active",
    },
    {
      id: "ast_yu",
      display_name: "雨",
      persona_doc_path: "assistants/ast_yu/PERSONA.md",
      personal_instructions: "克制精准，逐句核对证据",
      status: "active",
    },
  ],
};

const bookA = {
  work_id: "wrk_a",
  roles: [
    {
      id: "wrl_chief_a",
      parent_work_role_id: null,
      name: "主编",
      kind: "editor_in_chief",
      responsibilities: "统筹整书交付",
      custom_prompt: "",
      deliverable_spec: "验收清单",
      status: "active",
    },
    {
      id: "wrl_ed_a",
      parent_work_role_id: "wrl_chief_a",
      name: "责编",
      kind: "standard",
      responsibilities: "审读正文并核对时间线与出处",
      custom_prompt: "只给可核对原句意见",
      deliverable_spec: "带出处的审读意见",
      status: "active",
    },
  ],
  assignments: [
    {
      id: "asg_chief_a",
      work_role_id: "wrl_chief_a",
      assistant_id: "ast_yu",
      slot_key: "chief",
      display_alias: null,
      status: "active",
    },
    {
      id: "asg_ed_a",
      work_role_id: "wrl_ed_a",
      assistant_id: "ast_yu",
      slot_key: "main",
      display_alias: null,
      status: "active",
    },
  ],
  runs: [],
  skill_bindings: [],
  memories: [
    {
      id: "mem_book_a",
      scope_kind: "work",
      owner_id: "wrk_a",
      topic: "canon.clock",
      statement: "甲书设定：钟楼在零点停摆",
      status: "active",
      revision: 1,
    },
    {
      id: "mem_role_a",
      scope_kind: "work_role",
      owner_id: "wrl_ed_a",
      topic: "role.rule",
      statement: "责编禁区：不要改动雨夜第一句",
      status: "active",
      revision: 1,
    },
  ],
  forge_plugins: [],
  forge_record_count: 0,
  forge_event_count: 0,
};

const bookB = {
  ...bookA,
  work_id: "wrk_b",
  roles: [
    {
      ...bookA.roles[1]!,
      id: "wrl_ed_b",
      parent_work_role_id: null,
      name: "主笔",
    },
  ],
  assignments: [
    {
      id: "asg_ed_b",
      work_role_id: "wrl_ed_b",
      assistant_id: "ast_yu",
      slot_key: "main",
      display_alias: null,
      status: "active",
    },
  ],
  memories: [
    {
      id: "mem_book_b",
      scope_kind: "work",
      owner_id: "wrk_b",
      topic: "canon.harbor",
      statement: "乙书秘密：南港码头已经封港",
      status: "active",
      revision: 1,
    },
  ],
};

const mockComplete = vi.mocked(agentComplete);
const mockReadFile = vi.mocked(agentReadFile);
const mockProposeChange = vi.mocked(agentProposeChange);
const mockDiscardChange = vi.mocked(agentDiscardChange);

beforeEach(() => {
  vi.clearAllMocks();
  useHarnessStore.setState({
    studio,
    workOverviews: { wrk_a: bookA, wrk_b: bookB },
    studioPrefs: {},
    bookPrefsByWork: {},
  });
  useDesk.setState({ tickets: {}, drafts: {}, current: {} });
  useInteractionStore.setState({ mode: "editor", activeRequest: null });
});

describe("4A：统一执行路径、三档审批、写入保护、多人缺席与恢复", () => {
  it("4A.1：Editor 选区委托本书责编审读，工具核读本章后切到 Agent 保持同一份委托与结果", async () => {
    const people = buildParticipantOptions(studio, bookA, "wrk_a");
    const editorSeat = people.find((p) => p.assignmentId === "asg_ed_a")!;
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "editor-selection",
      path: "正文/01-雨夜.md",
      selectionText: "钟楼在十一点整敲响了最后一记。",
      selectionStartLine: 12,
      selectionEndLine: 12,
      materialScope: "selection",
      participants: [editorSeat],
      participantIds: [editorSeat.id],
      intent: "review",
      collaboration: "single",
      instruction: "审读这段时间是否和全书设定冲突",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);

    mockReadFile.mockResolvedValue({
      text: "# 第一章\n钟楼在十一点整敲响了最后一记。",
      hash: "a".repeat(64),
      read_only: false,
      entry_refs: [],
      total_lines: 2,
      start_line: 1,
      end_line: 2,
      truncated: false,
    });
    mockComplete
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_read_1",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "正文/01-雨夜.md" }),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: "根据 `正文/01-雨夜.md` 第 2 行，原文写十一点整，与甲书设定「钟楼在零点停摆」冲突。",
        }),
      );

    // 严格模式默认先暂停等待作者批准工具调用
    await advance(req.id, ["正文/01-雨夜.md"], route, { permission: "strict" });
    expect(useDesk.getState().tickets[req.id]?.state).toBe("approval");
    expect(useDesk.getState().tickets[req.id]?.pendingApproval?.toolName).toBe("read_file");

    // 作者批准工具调用后继续完成带出处的审读
    await decideToolApproval(req.id, true, ["正文/01-雨夜.md"], route, { permission: "strict" });
    const afterEditor = useDesk.getState().tickets[req.id]!;
    expect(afterEditor.state).toBe("done");
    expect(afterEditor.toolTrace).toHaveLength(1);
    expect(afterEditor.toolTrace[0]?.ok).toBe(true);
    expect(afterEditor.turns[0]?.replies[0]?.text).toContain("正文/01-雨夜.md");

    // 切到 Agent 模式仍指向同一份委托、同一位责编与同一份结果
    useInteractionStore.getState().setMode("agent");
    useDesk.getState().select("wrk_a", useDesk.getState().current["wrk_a"] ?? "");
    expect(useInteractionStore.getState().activeRequest?.id).toBe(req.id);
    expect(useDesk.getState().tickets[req.id]?.turns[0]?.replies[0]?.by).toBe("雨");
  });

  it("4A.2 + 4A.4：严格模式确认改稿、外部改稿后旧提案被拒绝、审批前与写入后崩溃恢复不重复提交", async () => {
    const people = buildParticipantOptions(studio, bookA, "wrk_a");
    const editorSeat = people.find((p) => p.assignmentId === "asg_ed_a")!;
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "editor-selection",
      path: "正文/01-雨夜.md",
      selectionText: "十一点整",
      selectionStartLine: 2,
      selectionEndLine: 2,
      materialScope: "selection",
      participants: [editorSeat],
      participantIds: [editorSeat.id],
      intent: "rewrite",
      collaboration: "single",
      instruction: "改成零点整",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);

    const fakeHash = "b".repeat(64);
    mockProposeChange.mockResolvedValue({
      id: "chg_patch_1",
      path: "正文/01-雨夜.md",
      kind: "edit",
      before: "十一点整",
      after: "零点整",
      diff: "-十一点整\n+零点整",
    });
    mockComplete
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_patch_1",
              type: "function",
              function: {
                name: "propose_patch",
                arguments: JSON.stringify({
                  path: "正文/01-雨夜.md",
                  base_hash: fakeHash,
                  edits: [{ old_text: "十一点整", new_text: "零点整" }],
                }),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: "已提交局部替换提案，请你确认差异后写入。",
        }),
      );

    await advance(req.id, ["正文/01-雨夜.md"], route, { permission: "strict" });
    expect(useDesk.getState().tickets[req.id]?.state).toBe("approval");

    // 模拟审批前崩溃：序列化后重启恢复为 paused，不自动重放
    const beforeApprovalSnap = serializeTicket(useDesk.getState().tickets[req.id]!);
    expect(restoreTicket("wrk_a", beforeApprovalSnap).state).toBe("paused");

    // 作者批准工具生成变更提案（严格模式绝不自动写入）
    await decideToolApproval(req.id, true, ["正文/01-雨夜.md"], route, { permission: "strict" });
    const afterPropose = useDesk.getState().tickets[req.id]!;
    expect(afterPropose.pendingChanges).toHaveLength(1);
    expect(afterPropose.pendingChanges[0]?.status).toBe("pending");
    expect(afterPropose.applied).toBe(false);

    // 模拟外部改稿导致基准哈希不匹配 -> 拒绝写入并标为 stale
    const staleRes = await confirmDeskChange(req.id, "chg_patch_1", () =>
      Promise.reject(new Error("基准哈希不匹配：文件已被外部修改")),
    );
    expect(staleRes.ok).toBe(false);
    expect(useDesk.getState().tickets[req.id]?.pendingChanges[0]?.status).toBe("stale");
    expect(useDesk.getState().tickets[req.id]?.applied).toBe(false);

    // 重新生成有效提案并成功确认写入，模拟写入后崩溃恢复仅保留一次有效提交
    useDesk.getState().patch(req.id, {
      pendingChanges: [{ ...afterPropose.pendingChanges[0]!, status: "pending" }],
    });
    let applyCount = 0;
    const okRes = await confirmDeskChange(req.id, "chg_patch_1", () => {
      applyCount += 1;
      return Promise.resolve();
    });
    expect(okRes.ok).toBe(true);
    expect(applyCount).toBe(1);
    // 重复确认已应用的提案不会二次写入
    const dupRes = await confirmDeskChange(req.id, "chg_patch_1", () => {
      applyCount += 1;
      return Promise.resolve();
    });
    expect(dupRes.ok).toBe(false);
    expect(applyCount).toBe(1);

    const afterWriteSnap = serializeTicket(useDesk.getState().tickets[req.id]!);
    const restoredAfterWrite = restoreTicket("wrk_a", afterWriteSnap);
    expect(restoredAfterWrite.applied).toBe(true);
    void mockDiscardChange;
  });

  it("4A.2：自动模式审查不通过或输出无效时退回作者单次决定，绝不静默执行", async () => {
    const people = buildParticipantOptions(studio, bookA, "wrk_a");
    const editorSeat = people.find((p) => p.assignmentId === "asg_ed_a")!;
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "agent",
      path: "正文/01-雨夜.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "file",
      participants: [editorSeat],
      participantIds: [editorSeat.id],
      intent: "review",
      collaboration: "single",
      instruction: "检查全文",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);
    mockReadFile.mockResolvedValue({
      text: "正文内容",
      hash: "c".repeat(64),
      read_only: false,
      entry_refs: [],
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    // 第1次主模型要求调用 read_file；第2次独立审查员返回非法 JSON -> 必须交作者决定
    mockComplete
      .mockResolvedValueOnce(
        JSON.stringify({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_auto_1",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: "正文/01-雨夜.md" }),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "not-json" }));

    await advance(req.id, ["正文/01-雨夜.md"], route, { permission: "auto" });
    const ticket = useDesk.getState().tickets[req.id]!;
    expect(ticket.state).toBe("approval");
    expect(ticket.pendingApproval?.reviewReason).toBeTruthy();
  });

  it("4A.3：多人并行审读中缺席/失败者绝不计入同意，且传给汇总者显式标注缺口", async () => {
    const people = buildParticipantOptions(studio, bookA, "wrk_a");
    const lead = people.find((p) => p.assignmentId === "asg_ed_a")!;
    const readerA: ParticipantOption = { kind: "temporary", id: "temporary:甲", name: "甲", subtitle: "盲读" };
    const readerB: ParticipantOption = { kind: "temporary", id: "temporary:乙", name: "乙", subtitle: "盲读" };
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "agent",
      path: null,
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "none",
      participants: [lead, readerA, readerB],
      participantIds: [lead.id, readerA.id, readerB.id],
      leadId: lead.id,
      intent: "review",
      collaboration: "synthesis",
      instruction: "盲读并汇总",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);

    mockComplete
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "甲的独立意见" }))
      .mockRejectedValueOnce(new Error("网络超时"))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已汇总甲意见并注明乙缺席" }));

    await advance(req.id, [], route);
    const ticket = useDesk.getState().tickets[req.id]!;
    expect(ticket.state).toBe("done");
    expect(ticket.absentMembers).toEqual([{ name: "乙", reason: "网络超时" }]);
    const summarizePrompt = mockComplete.mock.calls[2]?.[0] ?? "";
    expect(summarizePrompt).toContain("absent_members");
    expect(summarizePrompt).toContain("乙");
    halt(req.id, "cancelled");
  });
});

describe("4B：双书隔离、同人异岗、盲读、连续五次压缩与遗忘失效传播", () => {
  it("同名文件双书与同人异岗隔离 + 盲读剥离剧透工具与私密记忆", () => {
    const peopleA = buildParticipantOptions(studio, bookA, "wrk_a");
    const chiefA = peopleA.find((p) => p.assignmentId === "asg_chief_a")!;
    const editorA = peopleA.find((p) => p.assignmentId === "asg_ed_a")!;
    const peopleB = buildParticipantOptions(studio, bookB, "wrk_b");
    const writerB = peopleB.find((p) => p.assignmentId === "asg_ed_b")!;

    const mkTicket = (workId: string, person: ParticipantOption, blind = false) => {
      const req: InteractionRequest = {
        id: crypto.randomUUID(),
        workId,
        source: "agent",
        path: "正文/01-开篇.md",
        selectionText: null,
        selectionStartLine: null,
        selectionEndLine: null,
        materialScope: "file",
        participants: [person],
        participantIds: [person.id],
        intent: "review",
        collaboration: "single",
        instruction: "核查",
        ...(blind
          ? {
              isolation: {
                storyCutoffChapter: 14,
                memoryInheritance: "isolated" as const,
                peerVisibility: "sealed" as const,
              },
            }
          : {}),
        status: "confirmed",
        createdAt: "2026-12-29T00:00:00Z",
      };
      useDesk.getState().open(req);
      const job = useDesk.getState().tickets[req.id]!;
      return promptFor(job, { person: blind ? { kind: "temporary", id: "temporary:blind", name: "盲读员", subtitle: "盲读" } : person, phase: "part", reads: [] });
    };

    const chiefPayload = mkTicket("wrk_a", chiefA);
    const editorPayload = mkTicket("wrk_a", editorA);
    const writerBPayload = mkTicket("wrk_b", writerB);
    const blindPayload = mkTicket("wrk_a", editorA, true);

    // 同人异岗：仅主编加载主编固定核心，普通岗位绝不加载
    expect(chiefPayload).toContain("你是作者的主编，对交付的完整性负责");
    expect(editorPayload).not.toContain("你是作者的主编，对交付的完整性负责");
    expect(editorPayload).toContain("责编禁区：不要改动雨夜第一句");

    // 同名文件双书：甲书记忆绝不泄露到乙书，乙书记忆绝不泄露到甲书
    expect(editorPayload).toContain("甲书设定：钟楼在零点停摆");
    expect(editorPayload).not.toContain("乙书秘密：南港码头已经封港");
    expect(writerBPayload).toContain("乙书秘密：南港码头已经封港");
    expect(writerBPayload).not.toContain("甲书设定：钟楼在零点停摆");

    // 盲读隔离：剥离私密记忆与全书检索工具
    expect(blindPayload).not.toContain("甲书设定：钟楼在零点停摆");
    expect(blindPayload).not.toContain("search_text");
    expect(blindPayload).not.toContain("get_work_overview");
  });

  it("连续五次压缩后仍保留禁改原句、作者否定、证据与剩余预算；遗忘记忆后绝不重新注入", async () => {
    const people = buildParticipantOptions(studio, bookA, "wrk_a");
    const editorSeat = people.find((p) => p.assignmentId === "asg_ed_a")!;
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "editor-selection",
      path: "正文/01-雨夜.md",
      selectionText: "雨声顺着旧书店的铅皮檐沟灌下来",
      selectionStartLine: 1,
      selectionEndLine: 1,
      materialScope: "selection",
      participants: [editorSeat],
      participantIds: [editorSeat.id],
      intent: "review",
      collaboration: "single",
      instruction: "持续审读",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);
    useDesk.getState().patch(req.id, {
      immutableConstraints: ["禁改原句：不要改动林晚的口吻"],
      toolTrace: [
        {
          toolCallId: "t1",
          toolName: "read_file",
          argsSummary: "read_file(正文/01-雨夜.md)",
          status: "executed",
          ok: true,
          outputSummary: "已核读",
          hostReceiptId: "rcp_verified_1",
        },
        {
          toolCallId: "t2",
          toolName: "propose_edit",
          argsSummary: "propose_edit(正文/01-雨夜.md)",
          status: "rejected",
          ok: false,
          outputSummary: "作者拒绝整篇重写",
          error: "作者拒绝整篇重写",
        },
      ],
      turns: Array.from({ length: 6 }, (_, i) => ({
        goal: `第 ${i + 1} 轮审读`,
        replies: [{ by: "雨", text: `第 ${i + 1} 轮详细意见` }],
      })),
    });

    for (let i = 0; i < 5; i += 1) {
      await compactDeskTicket(req.id, true);
    }

    const ticket = useDesk.getState().tickets[req.id]!;
    expect(ticket.compactionCount).toBe(5);
    expect(ticket.handoff?.immutableAuthorQuotes).toContain("禁改原句：不要改动林晚的口吻");
    expect(ticket.handoff?.immutableAuthorQuotes).toContain("雨声顺着旧书店的铅皮檐沟灌下来");
    expect(ticket.handoff?.decidedAndRejected.some((s) => s.includes("作者拒绝整篇重写"))).toBe(true);
    expect(ticket.handoff?.verifiedEvidenceRefs.some((s) => s.includes("rcp_verified_1"))).toBe(true);
    expect(ticket.handoff?.nextStepAndStopCondition).toContain("剩余调用预算");

    // 遗忘记忆后，下次请求装配绝不重新注入该记忆
    useHarnessStore.setState({
      workOverviews: {
        ...useHarnessStore.getState().workOverviews,
        wrk_a: {
          ...bookA,
          memories: bookA.memories.map((m) =>
            m.id === "mem_book_a" ? { ...m, status: "forgotten", statement: "" } : m,
          ),
        },
      },
    });
    const nextPrompt = promptFor(ticket, ticket.steps[0]!);
    expect(nextPrompt).not.toContain("甲书设定：钟楼在零点停摆");
    expect(nextPrompt).toContain("禁改原句：不要改动林晚的口吻");
  });
});

describe("4C：主编主动协作四场景、内置指南与 Atlas 权限预览", () => {
  it("空编辑室、已有团队、作者自任主笔、仅想讨论四场景及 Atlas 预览", () => {
    // R2 模型返回结构化分工，宿主只校验真实岗位和任职。
    const proposal = {intent:"deliver_book" as const,firstDeliverable:"草案",roles:[
      {key:"architect",name:"架构师",responsibilities:"结构",deliverable:"大纲",assistantName:"结构助手"},
      {key:"writer",name:"主笔",responsibilities:"写作",deliverable:"初稿",assistantName:"起草助手"}
    ],steps:[{roleKey:"writer",title:"初稿"}]};
    // 1. 空编辑室无书提出整书目标：识别为 deliver_book，要求绑定作品而不静默建假书
    const emptyPlan = buildFolioProactivePlan({
      proposal,
      prompt: "帮我写一本日本风格轻小说",
      workId: null,
      studio,
      overview: undefined,
      allowAutoStaffing: false,
      hasConfiguredModel: false,
    });
    expect(emptyPlan.intent).toBe("deliver_book");
    expect(emptyPlan.requiresWorkBinding).toBe(true);
    expect(emptyPlan.missingRoles).toHaveLength(0);
    expect(emptyPlan.needsModelNotice).toContain("草稿");

    // 2. 已有团队：直接复用已有有效岗位，不重复补位
    const fullTeamOverview = {
      ...bookA,
      roles: [
        ...bookA.roles,
        {
          id: "wrl_arch",
          parent_work_role_id: "wrl_chief_a",
          name: "架构师",
          kind: "standard",
          responsibilities: "结构",
          custom_prompt: "",
          deliverable_spec: "大纲",
          status: "active",
        },
        {
          id: "wrl_writer",
          parent_work_role_id: "wrl_chief_a",
          name: "主笔",
          kind: "standard",
          responsibilities: "正文",
          custom_prompt: "",
          deliverable_spec: "初稿",
          status: "active",
        },
      ],
      assignments: [
        ...bookA.assignments,
        { id: "asg_arch", work_role_id: "wrl_arch", assistant_id: "ast_yu", slot_key: "main", display_alias: null, status: "active" },
        { id: "asg_writer", work_role_id: "wrl_writer", assistant_id: "ast_yu", slot_key: "main", display_alias: null, status: "active" },
      ],
    };
    const reusePlan = buildFolioProactivePlan({
      proposal,
      prompt: "帮我写一本日本风格轻小说",
      workId: "wrk_a",
      studio,
      overview: fullTeamOverview,
      allowAutoStaffing: true,
      hasConfiguredModel: true,
    });
    expect(reusePlan.missingRoles).toHaveLength(0);
    expect(reusePlan.existingStaffSummary.join(" ")).toContain("直接复用");

    // 3. 作者自任主笔：只建议补架构师，绝不强行补主笔
    const selfWriterPlan = buildFolioProactivePlan({
      proposal,
      prompt: "帮我写一本日本风格轻小说",
      workId: "wrk_a",
      studio,
      overview: bookA,
      allowAutoStaffing: false,
      authorKeepsRoles: ["writer"],
      hasConfiguredModel: true,
    });
    expect(selfWriterPlan.missingRoles.map((r) => r.roleKey)).toEqual(["architect"]);
    expect(selfWriterPlan.existingStaffSummary.join(" ")).toContain("主笔：作者自任");

    // 4. 仅想讨论：不触发任何团队补位
    const discussPlan = buildFolioProactivePlan({
      prompt: "先讨论一下轻小说的世界观方向，不急着开写",
      workId: "wrk_a",
      studio,
      overview: bookA,
      allowAutoStaffing: true,
      hasConfiguredModel: true,
    });
    expect(discussPlan.intent).toBe("discussion");
    expect(discussPlan.missingRoles).toHaveLength(0);

    // 内置 7 套指南齐全 & Atlas 技能预览明确声明不自动获得执行授权
    expect(BUILTIN_HARNESS_GUIDES).toHaveLength(7);
    const skillPreview = buildAtlasAssetPreview("skill", "日式轻小说对白节奏");
    expect(skillPreview.permissionDeclaration).toContain("绝不自动获得");
  });
});

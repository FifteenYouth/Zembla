/**
 * R0 安全基线、数据隔离与执行契约验收测试：
 * 1. 同名文件双书 + 外部改稿/撤权/切书拒绝 + editorFocus 跨书泄漏拦截；
 * 2. 写前 reconciling 崩溃恢复对账（不重复写入/不重发模型）、迟到回执拦截与诚实降级状态；
 * 3. 同书互斥分支（goal/thread 记忆严格按 ID 隔离）+ 遗忘记忆清空 memories/handoff/compacted_summaries；
 * 4. 盲读截止点 ch.14（拦截 ch.18/ch.19 正文、标题、记忆、摘要与全书检索工具）vs 全书独立审读（同行不可见但保留记忆与全书工具）。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentComplete,
  agentListDirectory,
  agentListFiles,
  agentReadFile,
  harnessFinishStepAttempt,
  harnessStartStepAttempt,
  harnessUpdateChangeSet,
  type HarnessWorkOverview,
} from "../../ipc/client";
import { registerEditorContentGetter, useEditorStore } from "../editor/store";
import {
  advance,
  assembleBeatContext,
  confirmDeskChange,
  compactDeskTicket,
  decideToolApproval,
  dispatchWorkflowStep,
  halt,
  reconcileDeskTicketWrites,
  resolveBeatIsolation,
  useDesk,
  type Route,
} from "./desk-run";
import { restoreTicket, serializeTicket } from "./desk-history";
import { executeDeskToolCall, resolveDeskTools } from "./desk-tools";
import {
  buildParticipantOptions,
  useInteractionStore,
  type InteractionRequest,
} from "./interaction-state";
import { useHarnessStore } from "./store";

vi.mock("../../ipc/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  agentComplete: vi.fn(),
  agentReadFile: vi.fn(),
  agentListFiles: vi.fn(),
  agentListDirectory: vi.fn(),
  agentProposeChange: vi.fn(),
  agentDiscardChange: vi.fn(),
  harnessRecordApproval: vi.fn().mockResolvedValue({ id: "apr_r0", duplicate: false }),
  harnessDecideApproval: vi.fn().mockResolvedValue("approved"),
  harnessRecordChangeSet: vi.fn().mockResolvedValue({ id: "cs_r0", duplicate: false }),
  harnessUpdateChangeSet: vi.fn().mockResolvedValue(undefined),
  harnessStartStepAttempt: vi.fn().mockResolvedValue({ id: "att_r0" }),
  harnessFinishStepAttempt: vi.fn().mockResolvedValue(null),
  harnessSearchContextPool: vi.fn().mockResolvedValue([]),
}));

const route: Route = {
  endpoint: "https://scripted.invalid",
  model: "scripted-r0",
  effort: "default",
};

const baseStudio = {
  studio_id: "stu_r0",
  studio_name: "微火编辑室",
  works: [],
  skills: [],
  memories: [
    {
      id: "mem_author",
      scope_kind: "author",
      owner_id: "stu_r0",
      topic: "style",
      statement: "作者全局风格：避免解释情绪",
      status: "active",
      revision: 1,
    },
  ],
  assistants: [
    {
      id: "ast_a",
      display_name: "林校",
      persona_doc_path: "assistants/ast_a/PERSONA.md",
      personal_instructions: "林校人格：只依据核读原文",
      status: "active",
    },
    {
      id: "ast_b",
      display_name: "周审",
      persona_doc_path: "assistants/ast_b/PERSONA.md",
      personal_instructions: "周审人格：注重结构与节奏",
      status: "active",
    },
  ],
};

function makeBookA(overrides: Partial<HarnessWorkOverview> = {}): HarnessWorkOverview {
  return { ...defaultBookA, ...overrides };
}

const defaultBookA: HarnessWorkOverview = {
  work_id: "wrk_a",
  roles: [
    {
      id: "wrl_ed_a",
      parent_work_role_id: null,
      name: "责编",
      kind: "standard",
      responsibilities: "审读正文并核对前后设定",
      custom_prompt: "",
      deliverable_spec: "带出处审读意见",
      status: "active",
    },
  ],
  assignments: [
    {
      id: "asg_a1",
      work_role_id: "wrl_ed_a",
      assistant_id: "ast_a",
      slot_key: "reviewer-1",
      display_alias: "林校",
      status: "active",
    },
    {
      id: "asg_a2",
      work_role_id: "wrl_ed_a",
      assistant_id: "ast_b",
      slot_key: "reviewer-2",
      display_alias: "周审",
      status: "active",
    },
  ],
  runs: [],
  skill_bindings: [],
  memories: [
    {
      id: "mem_ch14",
      scope_kind: "work",
      owner_id: "wrk_a",
      topic: "ch14",
      statement: "第14章已知：灯塔熄灭了",
      status: "active",
      revision: 1,
      disclosure_chapter_order: 14,
      spoiler_sensitive: false,
    },
    {
      id: "mem_ch18_secret",
      scope_kind: "work",
      owner_id: "wrk_a",
      topic: "ch18",
      statement: "第18章剧透：凶手就是灯塔看守",
      status: "active",
      revision: 1,
      disclosure_chapter_order: 18,
      spoiler_sensitive: true,
    },
    {
      id: "mem_goal_1",
      scope_kind: "goal",
      owner_id: "goal_1",
      topic: "branch.one",
      statement: "分支一专属线索：钥匙在井底",
      status: "active",
      revision: 1,
    },
    {
      id: "mem_goal_2",
      scope_kind: "goal",
      owner_id: "goal_2",
      topic: "branch.two",
      statement: "分支二专属线索：钥匙在阁楼",
      status: "active",
      revision: 1,
    },
  ],
  forge_plugins: [],
  forge_record_count: 0,
  forge_event_count: 0,
};

const bookB: HarnessWorkOverview = {
  work_id: "wrk_b",
  roles: [
    {
      id: "wrl_ed_b",
      parent_work_role_id: null,
      name: "责编",
      kind: "standard",
      responsibilities: "审读乙书",
      custom_prompt: "",
      deliverable_spec: "审读报告",
      status: "active",
    },
  ],
  assignments: [
    {
      id: "asg_b1",
      work_role_id: "wrl_ed_b",
      assistant_id: "ast_a",
      slot_key: "main",
      display_alias: "林校",
      status: "active",
    },
  ],
  runs: [],
  skill_bindings: [],
  memories: [
    {
      id: "mem_work_b",
      scope_kind: "work",
      owner_id: "wrk_b",
      topic: "canon",
      statement: "乙书独有设定：列车从南站始发",
      status: "active",
      revision: 1,
    },
  ],
  forge_plugins: [],
  forge_record_count: 0,
  forge_event_count: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  registerEditorContentGetter(null);
  useEditorStore.setState({
    activePath: null,
    initialContent: null,
    baseHash: null,
    dirty: false,
    loading: false,
    conflictMessage: null,
    fileReadOnly: false,
    workReadOnly: false,
    editorMode: "edit",
  });
  useInteractionStore.setState({
    mode: "editor",
    editorFocus: null,
    agentFocus: { workId: null, participantIds: [] },
    activeRequest: null,
  });
  useDesk.setState({ drafts: {}, tickets: {}, current: {} });
  useHarnessStore.setState({
    studio: structuredClone(baseStudio),
    workOverviews: {
      wrk_a: structuredClone(defaultBookA),
      wrk_b: structuredClone(bookB),
    },
    lastAssembly: null,
  });
});

describe("R0 门禁 1：同名文件双书防串书与写入边界复核", () => {
  it("editorFocus 指向甲书时，乙书读取同名文件绝不泄漏甲书缓冲区且 get_editor_context 被隔离", async () => {
    useInteractionStore.setState({
      editorFocus: { workId: "wrk_a", path: "正文/01-开篇.md" },
    });
    useEditorStore.setState({
      activePath: "正文/01-开篇.md",
      initialContent: "甲书未保存机密草稿",
      baseHash: "hash_a",
      dirty: true,
    });
    registerEditorContentGetter(() => "甲书未保存机密草稿");

    const mockRead = vi.mocked(agentReadFile).mockResolvedValue({
      text: "乙书磁盘正文内容",
      hash: "hash_b",
      read_only: false,
      entry_refs: [],
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    const mockComplete = vi
      .mocked(agentComplete)
      .mockResolvedValue(JSON.stringify({ role: "assistant", content: "已审读乙书" }));

    const personB = buildParticipantOptions(baseStudio, bookB, "wrk_b").find(
      (p) => p.assignmentId === "asg_b1",
    )!;
    const reqB: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_b",
      source: "agent",
      path: "正文/01-开篇.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "file",
      participants: [personB],
      participantIds: [personB.id],
      intent: "review",
      collaboration: "single",
      instruction: "审读乙书开篇",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(reqB);
    await advance(reqB.id, ["正文/01-开篇.md"], route);

    expect(mockRead).toHaveBeenCalledWith("wrk_b", "manuscript", "正文/01-开篇.md");
    const sentPayload = mockComplete.mock.calls[0]?.[0] ?? "";
    expect(sentPayload).toContain("乙书磁盘正文内容");
    expect(sentPayload).not.toContain("甲书未保存机密草稿");

    const ctxResult = await executeDeskToolCall({
      workId: "wrk_b",
      area: "manuscript",
      toolCallId: "tc_ctx_b",
      toolName: "get_editor_context",
      rawArgs: "{}",
      allowedTools: ["get_editor_context"],
      blindRead: false,
      blindCutoffChapter: null,
      readOnly: true,
    });
    const parsed = JSON.parse(ctxResult.toolMessageContent) as {
      active_path: string | null;
      cross_work_isolated?: boolean;
    };
    expect(parsed.cross_work_isolated).toBe(true);
    expect(parsed.active_path).toBeNull();
  });

  it("confirmDeskChange 拒绝外部改稿冲突、已撤权任职与已切换作品上下文", async () => {
    const personA = buildParticipantOptions(baseStudio, defaultBookA, "wrk_a").find(
      (p) => p.assignmentId === "asg_a1",
    )!;
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "agent",
      path: "正文/01-开篇.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "file",
      participants: [personA],
      participantIds: [personA.id],
      intent: "rewrite",
      collaboration: "single",
      instruction: "润色",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);
    const makeChange = (id: string) => ({
      change: {
        id,
        path: "正文/01-开篇.md",
        kind: "edit" as const,
        before: "旧稿",
        after: "新稿",
      },
      area: "manuscript" as const,
      toolCallId: `tc_${id}`,
      toolName: "propose_edit" as const,
      baseHash: "h_old",
      status: "pending" as const,
    });
    useDesk.getState().patch(req.id, {
      pendingChanges: [makeChange("chg_stale"), makeChange("chg_revoked"), makeChange("chg_switched")],
    });

    // 1. 外部改稿 base_hash 冲突 -> stale
    const conflictRes = await confirmDeskChange(req.id, "chg_stale", () =>
      Promise.reject(new Error("base_hash 冲突：文件已被外部修改")),
    );
    expect(conflictRes.ok).toBe(false);
    expect(
      useDesk.getState().tickets[req.id]!.pendingChanges.find((c) => c.change.id === "chg_stale")
        ?.status,
    ).toBe("stale");

    // 2. 任职撤权 -> 拒绝执行写入
    const applyAfterRevoke = vi.fn();
    useHarnessStore.setState({
      workOverviews: {
        ...useHarnessStore.getState().workOverviews,
        wrk_a: makeBookA({
          assignments: defaultBookA.assignments.map((a) =>
            a.id === "asg_a1" ? { ...a, status: "revoked" } : a,
          ),
        }),
      },
    });
    const revokedRes = await confirmDeskChange(req.id, "chg_revoked", applyAfterRevoke);
    expect(revokedRes.ok).toBe(false);
    expect(applyAfterRevoke).not.toHaveBeenCalled();

    // 3. 作品上下文错配 -> 拒绝执行写入
    const applyAfterSwitch = vi.fn();
    useHarnessStore.setState({
      workOverviews: {
        ...useHarnessStore.getState().workOverviews,
        wrk_a: { ...defaultBookA, work_id: "wrk_other" },
      },
    });
    const switchedRes = await confirmDeskChange(req.id, "chg_switched", applyAfterSwitch);
    expect(switchedRes.ok).toBe(false);
    expect(applyAfterSwitch).not.toHaveBeenCalled();
  });
});

describe("R0 门禁 2：崩溃前 reconciling 对账、迟到回执拦截与诚实降级", () => {
  it("未知写入错误保持 reconciling，序列化恢复后对账确认已写入且不重复写盘或重发模型", async () => {
    const personA = buildParticipantOptions(baseStudio, defaultBookA, "wrk_a").find(
      (p) => p.assignmentId === "asg_a1",
    )!;
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "agent",
      path: "正文/01-开篇.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "file",
      participants: [personA],
      participantIds: [personA.id],
      intent: "rewrite",
      collaboration: "single",
      instruction: "改写一段",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);
    useDesk.getState().patch(req.id, {
      runId: "run_1",
      stepId: "stp_1",
      attemptId: "att_1",
      pendingChanges: [
        {
          change: {
            id: "chg_crash",
            path: "正文/01-开篇.md",
            kind: "edit",
            before: "旧句子",
            after: "新句子",
          },
          area: "manuscript",
          toolCallId: "tc_crash",
          toolName: "propose_edit",
          changeSetId: "cs_r0",
          baseHash: "hash_before",
          status: "pending",
        },
      ],
    });

    const applyMock = vi.fn().mockRejectedValueOnce(new Error("IPC channel timeout"));
    const res = await confirmDeskChange(req.id, "chg_crash", applyMock);
    expect(res.ok).toBe(false);
    const afterCrash = useDesk.getState().tickets[req.id]!;
    expect(afterCrash.persistenceState).toBe("reconcile_required");
    expect(afterCrash.unknownWriteChangeIds).toContain("chg_crash");
    expect(afterCrash.pendingChanges[0]?.status).toBe("reconciling");

    // 模拟重开应用：序列化并还原
    const raw = serializeTicket(afterCrash);
    useDesk.setState({ tickets: {} });
    const restored = restoreTicket("wrk_a", raw);
    expect(restored.persistenceState).toBe("reconcile_required");
    expect(restored.unknownWriteChangeIds).toContain("chg_crash");
    useDesk.setState({ tickets: { [restored.req.id]: restored } });

    // 只读对账：磁盘已是 after 内容 -> 标记 applied，不重新调用 applyMock 或模型
    const readDisk = vi.fn().mockResolvedValue({
      text: "新句子",
      hash: "hash_after",
      read_only: false,
      entry_refs: [],
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    const rec = await reconcileDeskTicketWrites(restored.req.id, { readDiskFile: readDisk });
    expect(rec).toEqual({ applied: 1, stale: 0, pending: 0, failed: 0 });
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(agentComplete).not.toHaveBeenCalled();

    const finalTicket = useDesk.getState().tickets[restored.req.id]!;
    expect(finalTicket.pendingChanges[0]?.status).toBe("applied");
    expect(finalTicket.unknownWriteChangeIds).toEqual([]);
    expect(finalTicket.persistenceState).toBe("durable");

    // 也验证外部修改 (-> stale) 与未落盘 (-> pending)
    useDesk.getState().patch(restored.req.id, {
      pendingChanges: [
        {
          change: { id: "chg_ext", path: "a.md", kind: "edit", before: "1", after: "2" },
          area: "manuscript",
          toolCallId: "tc_ext",
          toolName: "propose_edit",
          baseHash: "h1",
          status: "reconciling",
        },
        {
          change: { id: "chg_none", path: "b.md", kind: "edit", before: "1", after: "2" },
          area: "manuscript",
          toolCallId: "tc_none",
          toolName: "propose_edit",
          baseHash: "h1",
          status: "reconciling",
        },
      ],
      unknownWriteChangeIds: ["chg_ext", "chg_none"],
    });
    const rec2 = await reconcileDeskTicketWrites(restored.req.id, {
      readDiskFile: vi
        .fn()
        .mockResolvedValueOnce({
          text: "外部改稿",
          hash: "h_external",
          read_only: false,
          entry_refs: [],
          total_lines: 1,
          start_line: 1,
          end_line: 1,
          truncated: false,
        })
        .mockResolvedValueOnce({
          text: "1",
          hash: "h1",
          read_only: false,
          entry_refs: [],
          total_lines: 1,
          start_line: 1,
          end_line: 1,
          truncated: false,
        }),
    });
    expect(rec2).toEqual({ applied: 0, stale: 1, pending: 1, failed: 0 });
  });

  it("取消后的迟到工具回执被拦截，持久化冲突与失败诚实反映为 reconcile_required / degraded", async () => {
    const personA = buildParticipantOptions(baseStudio, defaultBookA, "wrk_a").find(
      (p) => p.assignmentId === "asg_a1",
    )!;
    const req: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "agent",
      path: "正文/01-开篇.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "file",
      participants: [personA],
      participantIds: [personA.id],
      intent: "review",
      collaboration: "single",
      instruction: "检查",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(req);

    let resolveLateRead:
      | ((v: {
          text: string;
          hash: string;
          read_only: boolean;
          entry_refs: { field: string; target: string; candidates: string[] }[];
          total_lines: number;
          start_line: number;
          end_line: number;
          truncated: boolean;
        }) => void)
      | null = null;
    vi.mocked(agentReadFile)
      .mockResolvedValueOnce({
        text: "首读正文",
        hash: "h_init",
        read_only: false,
        entry_refs: [],
        total_lines: 1,
        start_line: 1,
        end_line: 1,
        truncated: false,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLateRead = resolve;
          }),
      );
    vi.mocked(agentComplete).mockResolvedValueOnce(
      JSON.stringify({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "tc_late",
            type: "function",
            function: { name: "read_file", arguments: JSON.stringify({ path: "正文/01-开篇.md" }) },
          },
        ],
      }),
    );

    await advance(req.id, ["正文/01-开篇.md"], route, { permission: "strict" });
    expect(useDesk.getState().tickets[req.id]!.state).toBe("approval");

    const approvalPromise = decideToolApproval(req.id, true, ["正文/01-开篇.md"], route, {
      permission: "strict",
    });
    // 在工具返回前取消委托
    halt(req.id, "cancelled");
    resolveLateRead!({
      text: "迟到正文",
      hash: "h_late",
      read_only: false,
      entry_refs: [],
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    await approvalPromise;

    const cancelledTicket = useDesk.getState().tickets[req.id]!;
    expect(cancelledTicket.lateReceiptsBlocked).toBe(1);
    expect(cancelledTicket.toolTrace).toHaveLength(0);
    expect(agentComplete).toHaveBeenCalledTimes(1);

    // dispatchWorkflowStep 遇到 harnessStartStepAttempt 失败时诚实置为 degraded
    vi.mocked(harnessStartStepAttempt).mockRejectedValueOnce(new Error("sqlite busy"));
    const dispatchedId = await dispatchWorkflowStep({
      workId: "wrk_a",
      runId: "run_deg",
      stepId: "stp_deg",
      stepTitle: "核查",
      goalText: "检查设定",
      participant: personA,
      files: [],
    });
    expect(useDesk.getState().tickets[dispatchedId]!.persistenceState).toBe("degraded");
    expect(useDesk.getState().tickets[dispatchedId]!.persistenceNotice).toContain("sqlite busy");

    // confirmDeskChange 写盘成功但 harnessUpdateChangeSet 失败时 receiptConfirmed=false + degraded
    useDesk.getState().patch(dispatchedId, {
      pendingChanges: [
        {
          change: { id: "chg_deg", path: "x.md", kind: "edit", before: "a", after: "b" },
          area: "manuscript",
          toolCallId: "tc_deg",
          toolName: "propose_edit",
          changeSetId: "cs_deg",
          baseHash: "ha",
          status: "pending",
        },
      ],
    });
    vi.mocked(harnessUpdateChangeSet)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("ledger locked"));
    const degConfirm = await confirmDeskChange(dispatchedId, "chg_deg", async () => {});
    expect(degConfirm.ok).toBe(true);
    const degTicket = useDesk.getState().tickets[dispatchedId]!;
    expect(degTicket.pendingChanges[0]?.receiptConfirmed).toBe(false);
    expect(degTicket.persistenceState).toBe("degraded");

    // advance 完成时遇到 harnessFinishStepAttempt 冲突 -> reconcile_required & lateReceiptsBlocked++
    vi.mocked(harnessFinishStepAttempt).mockRejectedValueOnce(
      new Error("实例代次冲突，尝试已过期"),
    );
    useDesk.getState().patch(dispatchedId, { attemptId: "att_exp", state: "ready", draft: "继续" });
    vi.mocked(agentComplete).mockResolvedValueOnce(
      JSON.stringify({ role: "assistant", content: "交付" }),
    );
    await advance(dispatchedId, [], route);
    const conflictTicket = useDesk.getState().tickets[dispatchedId]!;
    expect(conflictTicket.persistenceState).toBe("reconcile_required");
    expect(conflictTicket.lateReceiptsBlocked).toBeGreaterThanOrEqual(1);
  });
});

describe("R0 门禁 3：同书互斥分支隔离与遗忘失效传播", () => {
  it("goal 与 thread 记忆严格按 ID 隔离，遗忘后从 memories/handoff/compacted_summaries 全量清除", async () => {
    const personA = buildParticipantOptions(baseStudio, defaultBookA, "wrk_a").find(
      (p) => p.assignmentId === "asg_a1",
    )!;
    const req1: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      goalId: "goal_1",
      source: "agent",
      path: null,
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "none",
      participants: [personA],
      participantIds: [personA.id],
      intent: "question",
      collaboration: "single",
      instruction: "检查分支一",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    const req2: InteractionRequest = {
      ...req1,
      id: crypto.randomUUID(),
      goalId: "goal_2",
      instruction: "检查分支二",
    };

    // 加入两条 thread 记忆验证话题严格隔离
    useHarnessStore.setState({
      workOverviews: {
        ...useHarnessStore.getState().workOverviews,
        wrk_a: makeBookA({
          memories: [
            ...defaultBookA.memories,
            {
              id: "mem_thr_1",
              scope_kind: "thread",
              owner_id: req1.id,
              topic: "thread.one",
              statement: "话题一私密备注",
              status: "active",
              revision: 1,
            },
            {
              id: "mem_thr_2",
              scope_kind: "thread",
              owner_id: req2.id,
              topic: "thread.two",
              statement: "话题二私密备注",
              status: "active",
              revision: 1,
            },
          ],
        }),
      },
    });

    useDesk.getState().open(req1);
    useDesk.getState().open(req2);
    const mockComplete = vi
      .mocked(agentComplete)
      .mockResolvedValue(JSON.stringify({ role: "assistant", content: "已核查" }));

    await advance(req1.id, [], route);
    await advance(req2.id, [], route);
    const p1 = mockComplete.mock.calls[0]?.[0] ?? "";
    const p2 = mockComplete.mock.calls[1]?.[0] ?? "";
    expect(p1).toContain("钥匙在井底");
    expect(p1).not.toContain("钥匙在阁楼");
    expect(p1).toContain("话题一私密备注");
    expect(p1).not.toContain("话题二私密备注");
    expect(p2).toContain("钥匙在阁楼");
    expect(p2).not.toContain("钥匙在井底");
    expect(p2).toContain("话题二私密备注");
    expect(p2).not.toContain("话题一私密备注");

    // 追加两轮并执行压缩，使第一轮依赖 memory:mem_goal_1 的内容进入摘要
    useDesk.getState().patch(req1.id, {
      turns: [
        {
          goal: "第1轮涉及分支一",
          replies: [{ by: "林校", text: "引用了钥匙在井底" }],
          memoryKeys: ["memory:mem_goal_1"],
        },
        { goal: "第2轮", replies: [{ by: "林校", text: "继续" }] },
        { goal: "第3轮", replies: [{ by: "林校", text: "收尾" }] },
      ],
      handoff: {
        goalRevision: 1,
        immutableAuthorQuotes: ["保留原句", "引用 memory:mem_goal_1 的旧约束"],
        scopeSummary: "分支一",
        decidedAndRejected: ["memory:mem_goal_1 已决定保留井底设定"],
        verifiedEvidenceRefs: ["memory:mem_goal_1@v1"],
        pendingQuestionIds: [],
        pendingApprovalIds: [],
        appliedChangeSetIds: [],
        nextStepAndStopCondition: "继续",
        estimatedTokens: 120,
      },
    });
    await compactDeskTicket(req1.id, true);

    // 遗忘 mem_goal_1 后再次装配：memories、handoff、compacted_summaries 均不得再出现
    useHarnessStore.setState({
      workOverviews: {
        ...useHarnessStore.getState().workOverviews,
        wrk_a: makeBookA({
          memories: useHarnessStore.getState().workOverviews.wrk_a!.memories.map((m) =>
            m.id === "mem_goal_1" ? { ...m, status: "forgotten" } : m,
          ),
        }),
      },
    });

    const ticketAfterForget = useDesk.getState().tickets[req1.id]!;
    const ctxAfterForget = assembleBeatContext(ticketAfterForget, ticketAfterForget.steps[0]!);
    const wireAfterForget = JSON.stringify(ctxAfterForget.messages);
    expect(wireAfterForget).not.toContain("钥匙在井底");
    expect(wireAfterForget).not.toContain("memory:mem_goal_1");
    expect(wireAfterForget).toContain("保留原句");
  });
});

describe("R0 门禁 4：盲读截止点 ch.14 与全书独立审读正交隔离", () => {
  it("盲读 ch.14 允许读第14章，拦截 ch.18/ch.19 标题、正文、记忆、摘要与全书检索", async () => {
    const personA = buildParticipantOptions(baseStudio, defaultBookA, "wrk_a").find(
      (p) => p.assignmentId === "asg_a1",
    )!;
    const blindReq: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "agent",
      path: "正文/第14章-暗灯.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "work",
      participants: [personA],
      participantIds: [personA.id],
      intent: "review",
      collaboration: "single",
      isolation: {
        peerVisibility: "sealed",
        storyCutoffChapter: 14,
        memoryInheritance: "isolated",
      },
      instruction: "盲读至第14章",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };

    const allowed = resolveDeskTools({
      workId: "wrk_a",
      studioId: "@studio",
      req: blindReq,
      person: personA,
      blindRead: true,
      storyCutoffChapter: 14,
      readOnly: true,
    });
    expect(allowed).toContain("read_file");
    expect(allowed).toContain("list_files");
    expect(allowed).not.toContain("search_text");
    expect(allowed).not.toContain("get_work_overview");

    useDesk.getState().open(blindReq);
    useDesk.getState().patch(blindReq.id, {
      material: {
        text: "正文/第14章-暗灯.md\n正文/第十八章-真相.md\n正文/19-终局.md",
        hash: null,
      },
      compactionSummaries: [
        {
          segmentId: "cmp_old",
          coveredGroupIds: ["g0"],
          summaryText: "旧摘要含第18章凶手真相",
          estimatedTokens: 30,
          invalidatedBy: [],
        },
      ],
    });
    const ctx = assembleBeatContext(
      useDesk.getState().tickets[blindReq.id]!,
      useDesk.getState().tickets[blindReq.id]!.steps[0]!,
    );
    const wire = JSON.stringify(ctx.messages);
    expect(wire).toContain("第14章-暗灯.md");
    expect(wire).not.toContain("第十八章-真相");
    expect(wire).not.toContain("19-终局");
    expect(wire).not.toContain("凶手就是灯塔看守");
    expect(wire).not.toContain("旧摘要含第18章凶手真相");

    // 工具执行层复验：放行 ch.14，过滤 list_files/list_directory，拦截 ch.18/ch.19 与剧透工具、editorFocus
    vi.mocked(agentReadFile).mockResolvedValueOnce({
      text: "第14章正文",
      hash: "h14",
      read_only: false,
      entry_refs: [],
      total_lines: 1,
      start_line: 1,
      end_line: 1,
      truncated: false,
    });
    const ok14 = await executeDeskToolCall({
      workId: "wrk_a",
      area: "manuscript",
      toolCallId: "tc_14",
      toolName: "read_file",
      rawArgs: JSON.stringify({ path: "正文/第14章-暗灯.md" }),
      allowedTools: allowed,
      blindRead: true,
      blindCutoffChapter: 14,
      readOnly: true,
    });
    expect(ok14.receipt.ok).toBe(true);

    const blk18 = await executeDeskToolCall({
      workId: "wrk_a",
      area: "manuscript",
      toolCallId: "tc_18",
      toolName: "read_file",
      rawArgs: JSON.stringify({ path: "正文/第十八章-真相.md" }),
      allowedTools: allowed,
      blindRead: true,
      blindCutoffChapter: 14,
      readOnly: true,
    });
    expect(blk18.receipt.status).toBe("rejected");

    const blkSearch = await executeDeskToolCall({
      workId: "wrk_a",
      area: "manuscript",
      toolCallId: "tc_search",
      toolName: "search_text",
      rawArgs: JSON.stringify({ query: "凶手" }),
      allowedTools: ["search_text"],
      blindRead: true,
      blindCutoffChapter: 14,
      readOnly: true,
    });
    expect(blkSearch.receipt.status).toBe("rejected");

    vi.mocked(agentListFiles).mockResolvedValueOnce([
      "正文/第14章-暗灯.md",
      "正文/第十八章-真相.md",
      "正文/19-终局.md",
    ]);
    const listFilesRes = await executeDeskToolCall({
      workId: "wrk_a",
      area: "manuscript",
      toolCallId: "tc_lf",
      toolName: "list_files",
      rawArgs: "{}",
      allowedTools: allowed,
      blindRead: true,
      blindCutoffChapter: 14,
      readOnly: true,
    });
    expect(listFilesRes.toolMessageContent).toContain("第14章-暗灯.md");
    expect(listFilesRes.toolMessageContent).not.toContain("第十八章");
    expect(listFilesRes.toolMessageContent).not.toContain("19-终局");

    vi.mocked(agentListDirectory).mockResolvedValueOnce({
      entries: [
        { path: "正文/第14章-暗灯.md", is_dir: false, kind: "markdown", title: "第14章 暗灯" },
        { path: "正文/第十八章-真相.md", is_dir: false, kind: "markdown", title: "第18章 真相" },
      ],
      truncated: false,
    });
    const listDirRes = await executeDeskToolCall({
      workId: "wrk_a",
      area: "manuscript",
      toolCallId: "tc_ld",
      toolName: "list_directory",
      rawArgs: "{}",
      allowedTools: allowed,
      blindRead: true,
      blindCutoffChapter: 14,
      readOnly: true,
    });
    expect(listDirRes.toolMessageContent).toContain("第14章");
    expect(listDirRes.toolMessageContent).not.toContain("第十八章");
    expect(listDirRes.toolMessageContent).not.toContain("真相");

    useInteractionStore.setState({
      editorFocus: { workId: "wrk_a", path: "正文/第十八章-真相.md" },
    });
    useEditorStore.setState({ activePath: "正文/第十八章-真相.md" });
    const edCtx = await executeDeskToolCall({
      workId: "wrk_a",
      area: "manuscript",
      toolCallId: "tc_ed_cutoff",
      toolName: "get_editor_context",
      rawArgs: "{}",
      allowedTools: allowed,
      blindRead: true,
      blindCutoffChapter: 14,
      readOnly: true,
    });
    expect(edCtx.toolMessageContent).toContain("story_cutoff_isolated");
    expect(edCtx.toolMessageContent).not.toContain("第十八章");
  });

  it("全书独立审读（peerVisibility: sealed, cutoff: null, inherit）保留人格、记忆、ch.18 与全书工具，但互不可见", () => {
    const people = buildParticipantOptions(baseStudio, defaultBookA, "wrk_a");
    const r1 = people.find((p) => p.assignmentId === "asg_a1")!;
    const r2 = people.find((p) => p.assignmentId === "asg_a2")!;
    const reviewReq: InteractionRequest = {
      id: crypto.randomUUID(),
      workId: "wrk_a",
      source: "agent",
      path: "正文/第十八章-真相.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "file",
      participants: [r1, r2],
      participantIds: [r1.id, r2.id],
      intent: "review",
      collaboration: "independent_review",
      isolation: {
        peerVisibility: "sealed",
        storyCutoffChapter: null,
        memoryInheritance: "inherit",
      },
      instruction: "全书独立审读",
      status: "confirmed",
      createdAt: "2026-12-29T00:00:00Z",
    };
    useDesk.getState().open(reviewReq);
    useDesk.getState().patch(reviewReq.id, {
      material: { text: "第18章完整终局正文", hash: "h18" },
      output: [{ by: "林校", text: "林校的保密首轮意见" }],
      turns: [
        {
          goal: "上一轮独立审读",
          replies: [
            { by: "林校", text: "林校的历史独立意见" },
            { by: "周审", text: "周审自己的历史意见" },
          ],
        },
      ],
    });
    const ticket = useDesk.getState().tickets[reviewReq.id]!;
    const beat2 = ticket.steps[1]!;
    expect(resolveBeatIsolation(reviewReq, beat2)).toEqual({
      peerVisibility: "sealed",
      storyCutoffChapter: null,
      storyCutoffAnchor: null,
      memoryInheritance: "inherit",
    });

    const ctx2 = assembleBeatContext(ticket, beat2);
    const wire2 = JSON.stringify(ctx2.messages);
    expect(ctx2.allowedTools).toContain("search_text");
    expect(ctx2.allowedTools).toContain("get_work_overview");
    expect(wire2).toContain("周审人格：注重结构与节奏");
    expect(wire2).toContain("凶手就是灯塔看守");
    expect(wire2).toContain("第18章完整终局正文");
    expect(wire2).toContain("周审自己的历史意见");
    expect(wire2).not.toContain("林校的保密首轮意见");
    expect(wire2).not.toContain("林校的历史独立意见");
  });
});

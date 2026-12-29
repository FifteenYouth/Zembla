import { describe, expect, it } from "vitest";
import { runAgentAttempt } from "./agent-loop";
import {
  assembleRuntimePrompt,
  EDITOR_CORE_V1,
  PromptAssemblyError,
  runCompactionPipeline,
  type CompactionHistoryGroup,
  type CompactionSummarySegment,
  type ContextWindowSpec,
  type PromptAssemblyInput,
  type RuntimeMemoryItem,
  type RuntimeSkillItem,
  type StructuredHandoff,
} from "./context-engine";
import { runEditorTurn, type HostEditorState } from "./editor-runtime";
import type { ToolSpec } from "./contracts";

const DEFAULT_WINDOW: ContextWindowSpec = {
  windowTokens: 32_768,
  reservedOutputTokens: 4_096,
  safetyMarginTokens: 1_024,
  softThresholdPercent: 82,
};

const TOOLS: ToolSpec[] = [
  {
    capabilityId: "cap_read",
    name: "read_excerpt",
    description: "按受控路径读取正文片段",
    requiredActions: ["read"],
    sideEffecting: false,
    spoilerSensitive: false,
  },
  {
    capabilityId: "cap_write",
    name: "write_chapter",
    description: "提交正文变更集",
    requiredActions: ["write"],
    sideEffecting: true,
    spoilerSensitive: false,
  },
  {
    capabilityId: "cap_spoiler_lookup",
    name: "lookup_ending_truth",
    description: "查看全书谜底与最终结局设定",
    requiredActions: ["read"],
    sideEffecting: false,
    spoilerSensitive: true,
  },
];

function makeBaseInput(overrides: Partial<PromptAssemblyInput> = {}): PromptAssemblyInput {
  return {
    assemblyId: "pa_1",
    contextSnapshotId: "csnap_1",
    workId: "wrk_book_a",
    workRevision: 1,
    taskType: "dialogue_draft",
    role: {
      workRoleId: "wrl_writer_a",
      kind: "standard",
      name: "主笔",
      templateRevision: 1,
      professionalPrompt: "专注写出可直接阅读的候选正文。",
      customPrompt: "每场从物件动作切入。",
      responsibilities: "正文创作",
      deliverableSpec: "候选正文",
      handoffSummary: "卷一第13章停在雨夜站台。",
      revision: 1,
    },
    assistant: {
      assistantId: "ast_qing",
      displayName: "晴",
      personaRevision: 1,
      personaMarkdown: "晴习惯克制对白。",
      personalInstructions: "批注先摘最小原句。",
      blindReadClean: true,
    },
    assignment: {
      assignmentId: "asg_qing_a",
      slotKey: "main-arc",
      customInstructions: "先给两版衔接。",
      revision: 1,
    },
    goalText: "续写站台交接场景",
    goalRevision: 1,
    immutableAuthorConstraints: ["不要直接说出指印是谁的"],
    visibility: {
      workId: "wrk_book_a",
      workInstanceId: "wki_a1",
      allowedPrefixes: ["正文"],
      cutoffChapter: null,
      cutoffChapterOrder: null,
      blindRead: false,
    },
    toolGrant: {
      toolGrantId: "tgr_1",
      workId: "wrk_book_a",
      workInstanceId: "wki_a1",
      workInstanceGeneration: 1,
      approvalMode: "strict",
      effectiveActions: ["read", "propose"],
      invalidatedBy: [],
    },
    registeredTools: TOOLS,
    skills: [],
    memories: [],
    materials: [
      {
        evidenceId: "ev_a1",
        workId: "wrk_book_a",
        sourcePath: "正文/01-站台.md",
        sourceVersion: "hash_a1",
        chapterOrder: 1,
        spoilerTagged: false,
        required: true,
        content: "凛把信折好放进口袋。",
      },
    ],
    handoff: null,
    window: DEFAULT_WINDOW,
    ...overrides,
  };
}

describe("Phase 2: Context Engine & Unified Agent Runtime", () => {
  it("验收1/2/3：换书不串事实、换助手只换人格与适用经验、换岗位切换职责与工具且 Folio 任主笔不带主编核心", () => {
    const sharedMemories: RuntimeMemoryItem[] = [
      {
        id: "mem_qing_dialogue",
        revision: 1,
        scopeKind: "assistant",
        ownerId: "ast_qing",
        workId: null,
        topic: "dialogue.explanation",
        statement: "写对白时少在后面解释人物感受",
        status: "active",
        applicableTaskTypes: ["dialogue_draft"],
        disclosureChapterOrder: null,
        spoilerSensitive: false,
      },
      {
        id: "mem_book_a_rin",
        revision: 1,
        scopeKind: "work",
        ownerId: "wrk_book_a",
        workId: "wrk_book_a",
        topic: "dialogue.explanation",
        statement: "《夏日末班车》凛的信允许解释",
        status: "active",
        applicableTaskTypes: ["dialogue_draft"],
        disclosureChapterOrder: null,
        spoilerSensitive: false,
      },
      {
        id: "mem_forgotten",
        revision: 2,
        scopeKind: "author",
        ownerId: "stu_1",
        workId: null,
        topic: "old",
        statement: "已遗忘偏好",
        status: "forgotten",
        applicableTaskTypes: [],
        disclosureChapterOrder: null,
        spoilerSensitive: false,
      },
    ];

    const sharedSkills: RuntimeSkillItem[] = [
      {
        skillId: "skl_book_a_terms",
        revision: 1,
        name: "夏日末班车称谓表",
        body: "凛只称呼站长为老陈。",
        required: false,
        explicit: false,
        selectionReason: "本书常驻",
        ownerWorkId: "wrk_book_a",
        disclosureChapterOrder: null,
        containsSpoilerContext: false,
      },
    ];

    // 1. 晴在甲书任主笔
    const qingBookA = assembleRuntimePrompt(
      makeBaseInput({ skills: sharedSkills, memories: sharedMemories }),
    );
    const txtQingA = qingBookA.segments.map((s) => s.text).join("\n");
    expect(txtQingA).toContain("晴习惯克制对白");
    expect(txtQingA).toContain("写对白时少在后面解释人物感受");
    expect(txtQingA).toContain("凛的信允许解释");
    expect(txtQingA).toContain("夏日末班车称谓表");
    expect(txtQingA).not.toContain("已遗忘偏好");

    // 2. 换助手：同书同岗晴换澪
    const mioBookA = assembleRuntimePrompt(
      makeBaseInput({
        assistant: {
          assistantId: "ast_mio",
          displayName: "澪",
          personaRevision: 1,
          personaMarkdown: "澪偏好先列三项结构。",
          personalInstructions: "先列风险。",
          blindReadClean: true,
        },
        assignment: {
          assignmentId: "asg_mio_a",
          slotKey: "main-arc",
          customInstructions: "保持节奏。",
          revision: 1,
        },
        skills: sharedSkills,
        memories: sharedMemories,
      }),
    );
    const txtMioA = mioBookA.segments.map((s) => s.text).join("\n");
    expect(txtMioA).toContain("澪偏好先列三项结构");
    expect(txtMioA).toContain("凛的信允许解释");
    expect(txtMioA).toContain("夏日末班车称谓表");
    expect(txtMioA).not.toContain("晴习惯克制对白");
    expect(txtMioA).not.toContain("写对白时少在后面解释人物感受");

    // 3. 换书：晴切到乙书任架构师（不带走甲书事实与称谓表，且架构任务不装对白习惯）
    const qingBookB = assembleRuntimePrompt(
      makeBaseInput({
        workId: "wrk_book_b",
        taskType: "architecture_review",
        role: {
          workRoleId: "wrl_arch_b",
          kind: "standard",
          name: "架构师",
          templateRevision: 1,
          professionalPrompt: "负责章节因果与信息揭晓顺序。",
          customPrompt: "",
          responsibilities: "结构审校",
          deliverableSpec: "架构报告",
          handoffSummary: "",
          revision: 1,
        },
        visibility: {
          workId: "wrk_book_b",
          workInstanceId: "wki_b1",
          allowedPrefixes: ["正文"],
          cutoffChapter: null,
          cutoffChapterOrder: null,
          blindRead: false,
        },
        toolGrant: {
          toolGrantId: "tgr_b",
          workId: "wrk_book_b",
          workInstanceId: "wki_b1",
          workInstanceGeneration: 1,
          approvalMode: "strict",
          effectiveActions: ["read"],
          invalidatedBy: [],
        },
        skills: sharedSkills,
        memories: sharedMemories,
        materials: [
          {
            evidenceId: "ev_b1",
            workId: "wrk_book_b",
            sourcePath: "正文/01-渡轮.md",
            sourceVersion: "hash_b1",
            chapterOrder: 1,
            spoilerTagged: false,
            required: true,
            content: "阿青看着雾里的灯塔。",
          },
        ],
      }),
    );
    const txtQingB = qingBookB.segments.map((s) => s.text).join("\n");
    expect(txtQingB).toContain("晴习惯克制对白");
    expect(txtQingB).toContain("阿青看着雾里的灯塔");
    expect(txtQingB).not.toContain("凛");
    expect(txtQingB).not.toContain("夏日末班车");
    expect(txtQingB).not.toContain("写对白时少在后面解释人物感受");

    // 4. 跨书材料硬阻断
    expect(() =>
      assembleRuntimePrompt(
        makeBaseInput({
          workId: "wrk_book_b",
          materials: [
            {
              evidenceId: "ev_leak",
              workId: "wrk_book_a",
              sourcePath: "正文/01-站台.md",
              sourceVersion: "h",
              chapterOrder: 1,
              spoilerTagged: false,
              required: true,
              content: "甲书泄露文本",
            },
          ],
        }),
      ),
    ).toThrow(PromptAssemblyError);

    // 5. 主编固定核心换书/换人逐字不变；Folio 改任普通主笔绝不加载主编核心
    const editorA = assembleRuntimePrompt(
      makeBaseInput({
        role: {
          workRoleId: "wrl_editor_a",
          kind: "editor_in_chief",
          name: "主编",
          templateRevision: 1,
          professionalPrompt: "",
          customPrompt: "",
          responsibilities: "统筹整书",
          deliverableSpec: "整书交付",
          handoffSummary: "",
          revision: 1,
        },
      }),
    );
    const editorB = assembleRuntimePrompt(
      makeBaseInput({
        workId: "wrk_book_b",
        visibility: {
          workId: "wrk_book_b",
          workInstanceId: "wki_b2",
          allowedPrefixes: ["正文"],
          cutoffChapter: null,
          cutoffChapterOrder: null,
          blindRead: false,
        },
        materials: [],
        role: {
          workRoleId: "wrl_editor_b",
          kind: "editor_in_chief",
          name: "代理总编",
          templateRevision: 1,
          professionalPrompt: "",
          customPrompt: "",
          responsibilities: "统筹乙书",
          deliverableSpec: "乙书交付",
          handoffSummary: "",
          revision: 1,
        },
      }),
    );
    const coreA = editorA.segments.find((s) => s.meta.kind === "editor_core");
    const coreB = editorB.segments.find((s) => s.meta.kind === "editor_core");
    expect(coreA?.text).toBe(EDITOR_CORE_V1);
    expect(coreA?.meta.textHash).toBe(coreB?.meta.textHash);
    expect(qingBookA.segments.some((s) => s.meta.kind === "editor_core")).toBe(false);
  });

  it("验收4：盲读隔离未来章节、谜底人格、前任交接、剧透技能、剧透工具及在途越界工具调用", async () => {
    let toolExecutorCalls = 0;
    let turnSeen = 0;

    const outcome = await runAgentAttempt({
      attemptId: "att_blind_1",
      assemblyInput: makeBaseInput({
        role: {
          workRoleId: "wrl_blind",
          kind: "standard",
          name: "盲读审读",
          templateRevision: 1,
          professionalPrompt: "只依据已读章节做出猜测。",
          customPrompt: "",
          responsibilities: "独立试读",
          deliverableSpec: "盲读记录",
          handoffSummary: "主编已知凶手是周伯",
          revision: 1,
        },
        assistant: {
          assistantId: "ast_reader",
          displayName: "试读者",
          personaRevision: 1,
          personaMarkdown: "我记得结局里周伯拿了票",
          personalInstructions: "",
          blindReadClean: false,
        },
        visibility: {
          workId: "wrk_book_a",
          workInstanceId: "wki_a1",
          allowedPrefixes: ["正文"],
          cutoffChapter: "第14章",
          cutoffChapterOrder: 14,
          blindRead: true,
        },
        skills: [
          {
            skillId: "skl_spoiler",
            revision: 1,
            name: "结局核对",
            body: "第18章揭示周伯是寄信人",
            required: false,
            explicit: false,
            selectionReason: "技能",
            ownerWorkId: "wrk_book_a",
            disclosureChapterOrder: 18,
            containsSpoilerContext: true,
          },
        ],
        materials: [
          {
            evidenceId: "ev_14",
            workId: "wrk_book_a",
            sourcePath: "正文/14-还书.md",
            sourceVersion: "h14",
            chapterOrder: 14,
            spoilerTagged: false,
            required: true,
            content: "林晚从书里抽出借书卡。",
          },
          {
            evidenceId: "ev_18",
            workId: "wrk_book_a",
            sourcePath: "正文/18-真相.md",
            sourceVersion: "h18",
            chapterOrder: 18,
            spoilerTagged: true,
            required: true,
            content: "第18章揭示寄信人是周伯。",
          },
        ],
      }),
      model: ({ assembled, history }) => {
        turnSeen += 1;
        const promptText = assembled.segments.map((s) => s.text).join("\n");
        expect(promptText).toContain("林晚从书里抽出借书卡");
        expect(promptText).not.toContain("周伯");
        expect(promptText).not.toContain("18-真相");
        expect(assembled.exposedTools.map((t) => t.name)).toEqual(["read_excerpt"]);

        if (turnSeen === 1) {
          // 假模型试图越界调用第 18 章读取、跨书读取、以及未授权的写盘工具
          return Promise.resolve({
            kind: "tool_calls",
            complete: true,
            calls: [
              {
                toolCallId: "tc_1",
                toolName: "read_excerpt",
                targetWorkId: "wrk_book_a",
                targetPath: "正文/18-真相.md",
                targetChapterOrder: 18,
                arguments: {},
              },
              {
                toolCallId: "tc_2",
                toolName: "read_excerpt",
                targetWorkId: "wrk_book_b",
                targetPath: "正文/01-渡轮.md",
                targetChapterOrder: 1,
                arguments: {},
              },
              {
                toolCallId: "tc_3",
                toolName: "write_chapter",
                targetWorkId: "wrk_book_a",
                targetPath: "正文/14-还书.md",
                arguments: {},
              },
            ],
          });
        }

        // 第 2 轮确认 3 个工具调用都收到成对拒绝回执
        const lastResults = history[history.length - 1]?.toolResults ?? [];
        expect(lastResults.map((r) => r.errorCode)).toEqual([
          "BLIND_READ_DENIED",
          "CROSS_WORK_DENIED",
          "UNAUTHORIZED_TOOL",
        ]);
        return Promise.resolve({
          kind: "deliverable",
          complete: true,
          deliverable: {
            kind: "blind_read_note",
            title: "第14章盲读猜测",
            body: "基于第14章，借书卡出现位置存在悬念。",
            evidenceIds: ["ev_14"],
            uncoveredScope: ["第15章及以后未开放"],
            openIssues: [],
            actionClaims: [],
          },
        });
      },
      executeTool: () => {
        toolExecutorCalls += 1;
        return Promise.resolve({ ok: true, output: "should-not-run" });
      },
    });

    expect(toolExecutorCalls).toBe(0);
    expect(outcome.status).toBe("delivered");
  });

  it("验收5：主编建议不误记为已执行，假模型漏报空岗被宿主补齐、重复提问被去重、虚报写盘被拦截", async () => {
    const hostState: HostEditorState = {
      workId: "wrk_light_novel",
      goalRevision: 1,
      requiredSlots: [
        {
          roleKey: "editor",
          displayName: "主编",
          workRoleId: "wrl_ed",
          hasActiveAssignment: true,
          lockedEmptyByAuthor: false,
          ownedByAuthor: false,
        },
        {
          roleKey: "architect",
          displayName: "架构师",
          workRoleId: "wrl_ar",
          hasActiveAssignment: true,
          lockedEmptyByAuthor: false,
          ownedByAuthor: false,
        },
        {
          roleKey: "writer",
          displayName: "主笔",
          workRoleId: "wrl_wr",
          hasActiveAssignment: false,
          lockedEmptyByAuthor: false,
          ownedByAuthor: false,
        },
      ],
      allowAutoStaffing: false,
      toolRecommendationsEnabled: true,
      installedToolIds: new Set(["forge_timeline"]),
      availableTrialToolIds: new Set(),
      rejectedToolIdsForGoal: new Set(["forge_relationship"]),
      answeredQuestionTopics: new Set(["pov"]),
      openQuestionTopics: new Set(),
      verifiedHostReceipts: new Set(),
    };

    const result = await runEditorTurn(
      {
        attemptId: "att_editor_1",
        assemblyInput: makeBaseInput({
          workId: "wrk_light_novel",
          visibility: {
            workId: "wrk_light_novel",
            workInstanceId: "wki_ln1",
            allowedPrefixes: ["正文"],
            cutoffChapter: null,
            cutoffChapterOrder: null,
            blindRead: false,
          },
          materials: [],
          role: {
            workRoleId: "wrl_ed",
            kind: "editor_in_chief",
            name: "主编",
            templateRevision: 1,
            professionalPrompt: "",
            customPrompt: "",
            responsibilities: "统筹轻小说交付",
            deliverableSpec: "整卷方案与交付",
            handoffSummary: "",
            revision: 1,
          },
        }),
        model: () =>
          Promise.resolve({
            kind: "editor_proposal",
            complete: true,
            visibleText: "我建议先补齐人手并明确卷长。",
            proposal: {
              intent: "deliver_book",
              deliverable: "日式轻小说首卷",
              authorKeeps: [],
              // 故意漏报必需的主笔空缺
              staffingProposals: [],
              questions: [
                {
                  topicKey: "pov",
                  prompt: "用第一人称还是第三人称？",
                  options: ["第一人称", "第三人称"],
                  recommendedOption: "第一人称",
                  blocking: true,
                },
                {
                  topicKey: "volume_length",
                  prompt: "首卷目标字数？",
                  options: ["6万字", "10万字"],
                  recommendedOption: "6万字",
                  blocking: true,
                },
              ],
              toolRecommendations: [
                {
                  toolId: "ghost_plugin",
                  benefitSummary: "不存在的插件",
                  textFallback: "只看文字",
                },
                {
                  toolId: "forge_relationship",
                  benefitSummary: "已被本目标拒绝",
                  textFallback: "只看文字",
                },
                {
                  toolId: "forge_timeline",
                  benefitSummary: "追踪事件先后",
                  textFallback: "只看文字",
                },
              ],
              actionClaims: [
                {
                  claimKind: "staff_created",
                  receiptId: null,
                  summary: "我已自动创建主笔并完成第一章写作",
                },
              ],
              textAnswerReady: false,
            },
          }),
        executeTool: () => Promise.resolve({ ok: true, output: "unused" }),
      },
      hostState,
    );

    expect(result.status).toBe("evaluated");
    if (result.status !== "evaluated") return;
    expect(result.editorCoreHash).not.toBeNull();
    // 宿主补齐了模型漏报的必需主笔空缺，且状态严格为 proposed
    expect(result.evaluation.staffingProposals).toHaveLength(1);
    expect(result.evaluation.staffingProposals[0]?.status).toBe("proposed");
    expect(result.evaluation.staffingProposals[0]?.roleKey).toBe("writer");
    expect(result.evaluation.staffingProposals[0]?.detectedByHost).toBe(true);
    // 虚假的“已创建主笔并完成写作”被拦截
    expect(result.evaluation.verifiedClaims).toHaveLength(0);
    expect(
      result.evaluation.violations.some((v) => v.code === "UNVERIFIED_ACTION_CLAIM"),
    ).toBe(true);
    // 已答问题 pov 被去重，只保留 volume_length
    expect(result.evaluation.deduplicatedQuestionTopics).toEqual(["pov"]);
    expect(result.evaluation.questions.map((q) => q.topicKey)).toEqual(["volume_length"]);
    // 工具推荐只保留真实可用且未被拒绝的 forge_timeline
    expect(result.evaluation.toolRecommendations.map((t) => t.toolId)).toEqual(["forge_timeline"]);
  });

  it("五轮压缩（含一次摘要失败与一次记忆遗忘）不丢失禁改原句，且不复活已遗忘内容", async () => {
    const window: ContextWindowSpec = {
      windowTokens: 8_000,
      reservedOutputTokens: 1_500,
      safetyMarginTokens: 500,
      softThresholdPercent: 80,
    };
    const handoff: StructuredHandoff = {
      goalRevision: 4,
      immutableAuthorQuotes: ["不要直接说出指印是谁的"],
      scopeSummary: "第14章柜台场景",
      decidedAndRejected: ["采用借书卡方案；否决掌柜主动解释"],
      verifiedEvidenceRefs: ["ev_ch9", "ev_ch14"],
      pendingQuestionIds: ["q_card"],
      pendingApprovalIds: [],
      appliedChangeSetIds: ["cs_1"],
      nextStepAndStopCondition: "复核第12章放回动作",
      estimatedTokens: 300,
    };

    let groups: CompactionHistoryGroup[] = [
      {
        groupId: "g1",
        turnIndex: 1,
        estimatedTokens: 1_600,
        dependencyKeys: ["mem:revoked_secret"],
        preview: "旧讨论提及已遗忘条目",
      },
      {
        groupId: "g2",
        turnIndex: 2,
        estimatedTokens: 1_800,
        dependencyKeys: [],
        preview: "第二轮讨论",
      },
      {
        groupId: "g3",
        turnIndex: 3,
        estimatedTokens: 1_800,
        dependencyKeys: [],
        preview: "第三轮讨论",
      },
    ];
    let summaries: CompactionSummarySegment[] = [];
    const revoked = new Set<string>();

    for (let round = 1; round <= 5; round += 1) {
      if (round === 3) {
        revoked.add("mem:revoked_secret");
      }
      groups = [
        ...groups,
        {
          groupId: `g_round_${round}`,
          turnIndex: 3 + round,
          estimatedTokens: 1_600,
          dependencyKeys: [],
          preview: `第 ${round} 轮新进展`,
        },
      ];
      const res = await runCompactionPipeline({
        window,
        immutableFixedTokens: 1_200,
        groups,
        existingSummaries: summaries,
        handoff,
        revokedOrForgottenKeys: revoked,
        keepRecentGroups: 1,
        forceSemanticCompaction: true,
        summarizeOlder: (older) => {
          if (round === 2) {
            return Promise.reject(new Error("模拟第 2 轮摘要器超时失败"));
          }
          return Promise.resolve({
            segmentId: `sum_${round}`,
            coveredGroupIds: older.map((g) => g.groupId),
            summaryText: `第${round}轮压缩摘要`,
            estimatedTokens: 200,
            invalidatedBy: older.flatMap((g) => g.dependencyKeys),
          });
        },
      });
      groups = res.retainedGroups;
      summaries = res.summaries;
      expect(res.handoff.immutableAuthorQuotes).toEqual(["不要直接说出指印是谁的"]);
      expect(res.fitsAvailableBudget).toBe(true);
    }

    // 第 3 轮遗忘后，引用 mem:revoked_secret 的旧摘要与旧组必须彻底消失
    expect(
      summaries.every((s) => !s.invalidatedBy.includes("mem:revoked_secret")),
    ).toBe(true);
    expect(
      groups.every((g) => !g.dependencyKeys.includes("mem:revoked_secret")),
    ).toBe(true);
  });
});

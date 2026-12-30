/**
 * 阶段 4 编辑室与 Harness 运行态前端 Store（Zustand）。
 *
 * 严格落实核心约束：
 * 1. Editor 焦点（`editorWork`）与 Agent 任务绑定（`agentTargetWork`）完全分离：
 *    切换 Editor 作品绝不静默改写 Agent 任务目标。
 * 2. 编辑室默认偏好（`studioPrefs`）与单书覆盖偏好（`bookPrefs[workId]`）完全分离，
 *    均经由 `studio.db` / `project.db` 持久化，绝不落 `localStorage`。
 * 3. 所有 Workflow / Step 状态映射为作者清晰可辨的五态：
 *    建议 / 已创建 / 已安排 / 已执行 / 已验收。
 */

import { create } from "zustand";
import { z } from "zod";
import {
  harnessAnswerQuestion,
  harnessControlRun,
  harnessCreateAssistant,
  harnessCreateAssignment,
  harnessCreateOpenQuestion,
  harnessCreateRoleTemplate,
  harnessCreateWorkflowRun,
  harnessCreateWorkRole,
  harnessExecuteMigration,
  harnessForgeReverseLookup,
  harnessForgetStudioMemory,
  harnessGetPreferences,
  harnessInstallOfficialForge,
  harnessListForgeItems,
  harnessListMigrationRuns,
  harnessListRoleTemplates,
  harnessListRunRecords,
  harnessPreviewMigration,
  harnessReassignStep,
  harnessRollbackMigration,
  harnessSaveBookPreferences,
  harnessSaveForgeEvent,
  harnessSaveStudioMemory,
  harnessSaveStudioPreferences,
  harnessSaveStudioSkill,
  harnessSaveWorkMemory,
  harnessStaffRoleIdempotent,
  harnessStudioOverview,
  harnessToggleStudioSkill,
  harnessUpdateAssistant,
  harnessUpdateMemoryStatus,
  harnessUpdateWorkRole,
  harnessUpsertWorkSkillBinding,
  harnessWorkOverview,
  type HarnessForgeItems,
  type HarnessForgeProvenance,
  type HarnessMigrationExecuteResult,
  type HarnessMigrationPreview,
  type HarnessMigrationRunSummary,
  type HarnessRoleTemplate,
  type HarnessRunRecords,
  type HarnessStudioOverview,
  type HarnessWorkOverview,
} from "../../ipc/client";

export type AuthorLifecycleStage = "suggested" | "created" | "scheduled" | "executed" | "accepted";

export interface AgentTargetWork {
  workId: string;
  title: string;
  path: string;
}

export type StudioAssetTab = "assistants" | "roles" | "skills" | "memory" | "forge";
export type AgentStageView =
  | "chat"
  | "inbox"
  | "roles"
  | "team"
  | "tasks"
  | "records"
  | "skills"
  | "memory"
  | "forge"
  | "tools";

/** 编辑室级与单书可覆盖的协作/技能/Forge 偏好集合。 */
export const harnessPreferenceValuesSchema = z.object({
  // 主编与分工
  fillVacancies: z.enum(["auto", "ask", "existing_only"]).default("auto"),
  newAssistantScope: z.enum(["book_only", "studio_favorite"]).default("book_only"),
  confirmOutlineFirst: z.boolean().default(false),
  reportCadence: z.enum(["volume", "chapter", "needed"]).default("volume"),
  recommendTools: z.boolean().default(true),
  independentReview: z.enum(["before_delivery", "chapter", "off"]).default("before_delivery"),
  candidateCount: z.enum(["1", "2", "3"]).default("1"),
  // 对话与任务
  followUpMode: z.enum(["next_step", "queue"]).default("next_step"),
  expandToolTrace: z.boolean().default(false),
  maxParallelRoles: z.enum(["1", "2", "3"]).default("2"),
  maxReworkRounds: z.enum(["0", "1", "2"]).default("1"),
  maxModelCalls: z.enum(["20", "60", "120"]).default("60"),
  // 记忆与材料
  adjacentScenes: z.enum(["selection", "prev_one", "prev_two"]).default("prev_one"),
  citeOriginal: z.boolean().default(true),
  spoilerCutoff: z.enum(["current_section", "chapter_end", "custom"]).default("current_section"),
  // 方法与技能
  extractSkills: z.boolean().default(true),
  extractThreshold: z.number().int().min(1).max(10).default(5),
  extractAutoDraft: z.boolean().default(false),
  discoverSkills: z.boolean().default(true),
  skillConflict: z.enum(["ask", "prefer_book"]).default("ask"),
  // Forge 工具
  timelineOrder: z.enum(["story", "narrative"]).default("story"),
  showObjectOwner: z.boolean().default(true),
  highlightGaps: z.boolean().default(true),
  // 隐私（本机/编辑室级）
  hideTitleInNotify: z.boolean().default(true),
});

// 保留旧值兼容读取。只有已绑定执行器的偏好能显示在表单与搜索中。
export const activeHarnessPrefs = new Set<string>([
  "fillVacancies",
  "followUpMode",
  "expandToolTrace",
  "maxParallelRoles",
  "maxModelCalls",
  "citeOriginal",
]);
export type HarnessPreferenceValues = z.infer<typeof harnessPreferenceValuesSchema>;
export type HarnessPreferenceKey = keyof HarnessPreferenceValues;
export type PartialHarnessPreferences = {
  [K in HarnessPreferenceKey]?: HarnessPreferenceValues[K] | undefined;
};

export const DEFAULT_HARNESS_PREFS: HarnessPreferenceValues = harnessPreferenceValuesSchema.parse(
  {},
);

/** 支持按本书独立覆盖的偏好键（不含本机隐私项）。 */
export const BOOK_OVERRIDABLE_HARNESS_KEYS: readonly HarnessPreferenceKey[] = [
  "fillVacancies",
  "newAssistantScope",
  "confirmOutlineFirst",
  "reportCadence",
  "recommendTools",
  "independentReview",
  "candidateCount",
  "followUpMode",
  "expandToolTrace",
  "maxParallelRoles",
  "maxReworkRounds",
  "maxModelCalls",
  "adjacentScenes",
  "citeOriginal",
  "spoilerCutoff",
  "extractSkills",
  "extractThreshold",
  "extractAutoDraft",
  "discoverSkills",
  "skillConflict",
  "timelineOrder",
  "showObjectOwner",
  "highlightGaps",
];

function parsePartialHarnessPrefs(raw: string | null | undefined): PartialHarnessPreferences {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    const res = harnessPreferenceValuesSchema.partial().safeParse(parsed);
    return res.success ? res.data : {};
  } catch {
    return {};
  }
}

export function resolveEffectiveHarnessPref<K extends HarnessPreferenceKey>(
  key: K,
  studioPrefs: PartialHarnessPreferences,
  bookPrefs?: PartialHarnessPreferences,
): {
  value: HarnessPreferenceValues[K];
  source: "book" | "studio" | "default";
} {
  if (bookPrefs && key in bookPrefs && bookPrefs[key] !== undefined) {
    return { value: bookPrefs[key], source: "book" };
  }
  if (key in studioPrefs && studioPrefs[key] !== undefined) {
    return { value: studioPrefs[key], source: "studio" };
  }
  return { value: DEFAULT_HARNESS_PREFS[key], source: "default" };
}

export interface LiveAssemblyPreview {
  workId: string;
  roleName: string;
  assistantName: string;
  protocolRevision: string;
  segments: { label: string; summary: string }[];
  visibleMaterials: string[];
  excludedMaterials: string[];
  activeTools: string[];
  activeMemories: string[];
  updatedAt: string;
}

export function mapStatusToAuthorStage(status: string): AuthorLifecycleStage {
  switch (status) {
    case "draft":
    case "proposed":
      return "suggested";
    case "planned":
    case "pending":
      return "created";
    case "ready":
    case "running":
    case "waiting":
    case "waiting_author":
    case "waiting_approval":
    case "waiting_tool":
    case "waiting_children":
    case "paused":
    case "needs_reconcile":
      return "scheduled";
    case "reviewing":
    case "awaiting_review":
    case "applied":
    case "completed":
      return "executed";
    case "accepted":
      return "accepted";
    default:
      return "suggested";
  }
}

interface HarnessStoreState {
  studio: HarnessStudioOverview | null;
  workOverviews: Record<string, HarnessWorkOverview>;
  forgeItemsByWork: Record<string, HarnessForgeItems>;
  studioPrefs: PartialHarnessPreferences;
  bookPrefsByWork: Record<string, PartialHarnessPreferences>;
  agentTargetWork: AgentTargetWork | null;
  agentTargetPinned: boolean;
  activeStudioMember: "folio" | "atlas";
  agentStageView: AgentStageView;
  assetDrawerTab: StudioAssetTab | null;
  migrationPreview: HarnessMigrationPreview | null;
  migrationRunsByWork: Record<string, HarnessMigrationRunSummary[]>;
  lastMigrationResult: HarnessMigrationExecuteResult | null;
  roleTemplates: HarnessRoleTemplate[];
  runRecordsByRunId: Record<string, HarnessRunRecords>;
  activePathProvenance: HarnessForgeProvenance[];
  lastAssembly: LiveAssemblyPreview | null;
  loading: boolean;
  prefsSaving: boolean;
  error: string;

  loadStudio: () => Promise<void>;
  loadWork: (workId: string) => Promise<void>;
  loadPreferences: () => Promise<void>;
  loadForgeItems: (workId: string) => Promise<void>;
  syncDefaultAgentTargetIfUnbound: (work: AgentTargetWork | null) => void;
  selectAgentTargetWork: (target: AgentTargetWork | null) => void;
  setActiveStudioMember: (member: "folio" | "atlas") => void;
  setAgentStageView: (view: AgentStageView) => void;
  openAssetDrawer: (tab: StudioAssetTab | null) => void;
  loadPathProvenance: (sourcePath: string | null) => Promise<void>;
  recordLiveAssembly: (preview: LiveAssemblyPreview) => void;

  updateStudioPref: <K extends HarnessPreferenceKey>(
    key: K,
    value: HarnessPreferenceValues[K] | null,
  ) => Promise<void>;
  updateBookPref: <K extends HarnessPreferenceKey>(
    workId: string,
    key: K,
    value: HarnessPreferenceValues[K] | null,
  ) => Promise<void>;

  addAssistant: (displayName: string, personalInstructions: string) => Promise<string | null>;
  editAssistant: (
    assistantId: string,
    displayName: string,
    personalInstructions: string,
    personalPersona?: string,
  ) => Promise<void>;
  addWorkRole: (
    workId: string,
    name: string,
    kind: "editor_in_chief" | "standard",
    responsibilities: string,
    deliverableSpec: string,
    parentWorkRoleId?: string | null,
  ) => Promise<void>;
  editWorkRole: (
    workId: string,
    roleId: string,
    name: string,
    responsibilities: string,
    deliverableSpec: string,
    customPrompt: string,
    parentWorkRoleId: string | null,
  ) => Promise<void>;
  addAssignment: (
    workId: string,
    workRoleId: string,
    assistantId: string,
    slotKey: string,
    displayAlias: string | null,
  ) => Promise<void>;
  bootstrapBasicRoles: (workId: string) => Promise<void>;
  addStudioSkill: (
    name: string,
    description: string,
    body: string,
    commandSlug: string | null,
  ) => Promise<void>;
  addStudioMemory: (
    scopeKind: "author" | "assistant",
    ownerId: string,
    topic: string,
    statement: string,
  ) => Promise<void>;
  forgetStudioMemory: (memoryId: string) => Promise<void>;
  saveWorkMemory: (
    workId: string,
    scopeKind: "work" | "work_role" | "assignment" | "goal" | "thread",
    ownerId: string,
    topic: string,
    statement: string,
    status?: "active" | "candidate" | "excluded" | "needs_review",
    supersedesId?: string | null,
  ) => Promise<void>;
  updateMemoryStatus: (
    layer: "studio" | "work",
    workId: string | null,
    memoryId: string,
    nextStatus: "active" | "candidate" | "excluded" | "needs_review" | "superseded" | "forgotten",
    statementOverride?: string | null,
  ) => Promise<void>;
  toggleStudioSkill: (skillId: string, enabled: boolean) => Promise<void>;
  bindSkillToWork: (
    workId: string,
    skillId: string,
    skillRevision: number,
    targetKind: "work" | "work_role" | "assignment",
    targetId: string,
  ) => Promise<void>;
  loadRoleTemplates: () => Promise<void>;
  addRoleTemplate: (
    name: string,
    kind: "editor_in_chief" | "standard",
    responsibilities: string,
    rolePrompt: string,
    deliverableSpec: string,
  ) => Promise<void>;
  staffRoleIdempotent: (
    workId: string,
    needId: string,
    roleName: string,
    roleKind: "editor_in_chief" | "standard",
    responsibilities: string,
    deliverableSpec: string,
    assistantId: string,
    slotKey: string,
    parentWorkRoleId?: string | null,
    displayAlias?: string | null,
  ) => Promise<{ deduplicated: boolean; roleId: string; assignmentId: string } | null>;
  createOpenQuestion: (
    workId: string,
    runId: string,
    topicKey: string,
    prompt: string,
    options: string[],
    blocking?: boolean,
  ) => Promise<boolean>;
  reassignRunStep: (workId: string, stepId: string, newAssignmentId: string) => Promise<void>;
  loadRunRecords: (workId: string, runId: string) => Promise<void>;
  executeMigration: (workId: string) => Promise<HarnessMigrationExecuteResult | null>;
  rollbackMigration: (workId: string, migrationId: string) => Promise<void>;
  loadMigrationRuns: (workId: string) => Promise<void>;
  createRun: (
    workId: string,
    goalText: string,
    steps?: {
      step_key: string;
      title: string;
      work_role_id: string | null;
      assignment_id: string | null;
    }[],
  ) => Promise<string | null>;
  controlRun: (
    workId: string,
    runId: string,
    action: "pause" | "resume" | "cancel",
  ) => Promise<void>;
  answerQuestion: (workId: string, questionId: string, answerText: string) => Promise<void>;
  previewMigration: () => Promise<void>;
  installOfficialForge: (workId: string) => Promise<void>;
  saveForgeEvent: (
    workId: string,
    title: string,
    storyOrder: number | null,
    narrativeChapterOrder: number | null,
    sourcePath: string | null,
    excerptText: string | null,
  ) => Promise<void>;
}

let provenanceRequest = 0;
export const useHarnessStore = create<HarnessStoreState>((set, get) => ({
  studio: null,
  workOverviews: {},
  forgeItemsByWork: {},
  studioPrefs: {},
  bookPrefsByWork: {},
  agentTargetWork: null,
  agentTargetPinned: false,
  activeStudioMember: "folio",
  agentStageView: "chat",
  assetDrawerTab: null,
  migrationPreview: null,
  migrationRunsByWork: {},
  lastMigrationResult: null,
  roleTemplates: [],
  runRecordsByRunId: {},
  activePathProvenance: [],
  lastAssembly: null,
  loading: false,
  prefsSaving: false,
  error: "",

  async loadStudio() {
    try {
      const studio = await harnessStudioOverview();
      set({ studio, error: "" });
    } catch {
      // 无 Tauri 环境的测试中静默保持默认状态
    }
  },

  async loadWork(workId) {
    try {
      const overview = await harnessWorkOverview();
      if (overview.work_id !== workId) return;
      set((state) => ({
        workOverviews: { ...state.workOverviews, [workId]: overview },
        error: "",
      }));
    } catch {
      // 无 Tauri 测试中保持现有投影
    }
  },

  async loadPreferences() {
    try {
      const payload = await harnessGetPreferences();
      const studioPrefs = parsePartialHarnessPrefs(payload.studio_prefs_json);
      set((state) => {
        const nextBook = { ...state.bookPrefsByWork };
        if (payload.active_work_id && payload.book_prefs_json !== null) {
          nextBook[payload.active_work_id] = parsePartialHarnessPrefs(payload.book_prefs_json);
        }
        return { studioPrefs, bookPrefsByWork: nextBook, error: "" };
      });
    } catch {
      // 无 Tauri 环境静默保留当前内存值
    }
  },

  async loadForgeItems(workId) {
    try {
      const items = await harnessListForgeItems();
      if (items.work_id !== workId) return;
      set((state) => ({
        forgeItemsByWork: { ...state.forgeItemsByWork, [workId]: items },
      }));
    } catch {
      // 无 Tauri 环境忽略
    }
  },

  syncDefaultAgentTargetIfUnbound(work) {
    const state = get();
    if (state.agentTargetPinned && state.agentTargetWork !== null) {
      return;
    }
    set({ agentTargetWork: work });
  },

  selectAgentTargetWork(target) {
    set({
      agentTargetWork: target,
      agentTargetPinned: target !== null,
    });
  },

  setActiveStudioMember(member) {
    set({ activeStudioMember: member });
  },

  setAgentStageView(view) {
    set({ agentStageView: view });
  },

  openAssetDrawer(tab) {
    set({ assetDrawerTab: tab });
    if (tab !== null) {
      void get().loadStudio();
    }
  },

  async loadPathProvenance(sourcePath) {
    const request = ++provenanceRequest;
    set({ activePathProvenance: [] });
    if (!sourcePath) return;
    try {
      const rows = await harnessForgeReverseLookup(sourcePath, null);
      if (request === provenanceRequest) set({ activePathProvenance: rows });
    } catch {
      // 查询失败时保持空列表，不能展示上一稿的引用。
    }
  },

  recordLiveAssembly(preview) {
    set({ lastAssembly: preview });
  },

  async updateStudioPref(key, value) {
    const prev = get().studioPrefs;
    const next: PartialHarnessPreferences = { ...prev };
    if (value === null || value === DEFAULT_HARNESS_PREFS[key]) {
      delete next[key];
    } else {
      (next as Record<string, unknown>)[key] = value;
    }
    set({ studioPrefs: next, prefsSaving: true, error: "" });
    try {
      await harnessSaveStudioPreferences(JSON.stringify(next));
    } catch (err) {
      set({
        studioPrefs: prev,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      set({ prefsSaving: false });
    }
  },

  async updateBookPref(workId, key, value) {
    const prevMap = get().bookPrefsByWork;
    const prev = prevMap[workId] ?? {};
    const next: PartialHarnessPreferences = { ...prev };
    if (value === null) {
      delete next[key];
    } else {
      (next as Record<string, unknown>)[key] = value;
    }
    set({
      bookPrefsByWork: { ...prevMap, [workId]: next },
      prefsSaving: true,
      error: "",
    });
    try {
      await harnessSaveBookPreferences(workId, JSON.stringify(next));
    } catch (err) {
      set({
        bookPrefsByWork: prevMap,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      set({ prefsSaving: false });
    }
  },

  async addAssistant(displayName, personalInstructions) {
    set({ loading: true, error: "" });
    try {
      const receipt = await harnessCreateAssistant(displayName, personalInstructions);
      await get().loadStudio();
      return receipt.id;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    } finally {
      set({ loading: false });
    }
  },

  async editAssistant(assistantId, displayName, personalInstructions, personalPersona) {
    set({ loading: true, error: "" });
    try {
      await harnessUpdateAssistant(assistantId, displayName, personalInstructions, personalPersona);
      await get().loadStudio();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async addWorkRole(
    workId,
    name,
    kind,
    responsibilities,
    deliverableSpec,
    parentWorkRoleId = null,
  ) {
    set({ loading: true, error: "" });
    try {
      await harnessCreateWorkRole(
        workId,
        name,
        kind,
        responsibilities,
        deliverableSpec,
        parentWorkRoleId,
      );
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async editWorkRole(
    workId,
    roleId,
    name,
    responsibilities,
    deliverableSpec,
    customPrompt,
    parentWorkRoleId,
  ) {
    set({ loading: true, error: "" });
    try {
      await harnessUpdateWorkRole(
        workId,
        roleId,
        name,
        responsibilities,
        deliverableSpec,
        customPrompt,
        parentWorkRoleId,
      );
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async addAssignment(workId, workRoleId, assistantId, slotKey, displayAlias) {
    set({ loading: true, error: "" });
    try {
      await harnessCreateAssignment(workId, workRoleId, assistantId, slotKey, displayAlias);
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async bootstrapBasicRoles(workId) {
    set({ loading: true, error: "" });
    try {
      await get().loadStudio();
      await get().loadWork(workId);
      let studio = get().studio;
      const overview = get().workOverviews[workId];
      const existingRoles = overview?.roles ?? [];

      let chief = existingRoles.find((r) => r.kind === "editor_in_chief");
      if (!chief) {
        chief = await harnessCreateWorkRole(
          workId,
          "主编",
          "editor_in_chief",
          "统筹创作目标、核对基本岗位与分工、汇总审读并向作者交付。",
          "整合全稿候选与验收回执。",
          null,
        );
      }

      let architect = existingRoles.find((r) => r.name.includes("架构"));
      if (!architect) {
        architect = await harnessCreateWorkRole(
          workId,
          "架构师",
          "standard",
          "梳理章节结构、人物动机、世界设定与时间线连续性。",
          "章纲与连续性核对建议，交主笔与主编衔接。",
          chief.id,
        );
      }

      let writer = existingRoles.find((r) => r.name.includes("主笔"));
      if (!writer) {
        writer = await harnessCreateWorkRole(
          workId,
          "主笔",
          "standard",
          "把确认的场景意图写成可直接阅读的正文，保持本书叙述声音。",
          "候选正文与未决疑点，交主编审读。",
          chief.id,
        );
      }

      const currentAssignments = overview?.assignments ?? [];
      const hasAssistant = (name: string) =>
        studio?.assistants.find((a) => a.display_name === name);

      if (!currentAssignments.some((a) => a.work_role_id === chief.id)) {
        const folio = studio?.assistants.find(
          (a) => a.status === "active" && a.id === studio?.default_assistant_id,
        );
        if (folio) {
          await harnessCreateAssignment(workId, chief.id, folio.id, "chief", null);
        }
      }

      if (!currentAssignments.some((a) => a.work_role_id === architect.id)) {
        let mio = hasAssistant("澪");
        if (!mio) {
          mio = await harnessCreateAssistant(
            "澪",
            "先看整体结构再落局部细节，区分已写事实与推测，给出影响最小的替代方案。",
          );
          await get().loadStudio();
          studio = get().studio;
        }
        await harnessCreateAssignment(workId, architect.id, mio.id, "main-arc", null);
      }

      if (!currentAssignments.some((a) => a.work_role_id === writer.id)) {
        let haru = hasAssistant("晴");
        if (!haru) {
          haru = await harnessCreateAssistant(
            "晴",
            "承接上文声线与人物视角，善用具体动作和克制对白推进情绪，不擅自改动既定设定。",
          );
          await get().loadStudio();
        }
        await harnessCreateAssignment(workId, writer.id, haru.id, "main-draft", null);
      }

      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async addStudioSkill(name, description, body, commandSlug) {
    set({ loading: true, error: "" });
    try {
      await harnessSaveStudioSkill(name, description, body, commandSlug);
      await get().loadStudio();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async addStudioMemory(scopeKind, ownerId, topic, statement) {
    set({ loading: true, error: "" });
    try {
      await harnessSaveStudioMemory(scopeKind, ownerId, topic, statement);
      await get().loadStudio();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async forgetStudioMemory(memoryId) {
    set({ loading: true, error: "" });
    try {
      await harnessForgetStudioMemory(memoryId);
      await get().loadStudio();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async saveWorkMemory(
    workId,
    scopeKind,
    ownerId,
    topic,
    statement,
    status = "active",
    supersedesId = null,
  ) {
    set({ loading: true, error: "" });
    try {
      await harnessSaveWorkMemory({
        expected_work_id: workId,
        scope_kind: scopeKind,
        owner_id: ownerId,
        topic,
        statement,
        status,
        disclosure_chapter_order: null,
        spoiler_sensitive: false,
        supersedes_id: supersedesId,
      });
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async updateMemoryStatus(layer, workId, memoryId, nextStatus, statementOverride = null) {
    set({ loading: true, error: "" });
    try {
      await harnessUpdateMemoryStatus(layer, workId, memoryId, nextStatus, statementOverride);
      if (layer === "studio") await get().loadStudio();
      else if (workId) await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async toggleStudioSkill(skillId, enabled) {
    set({ loading: true, error: "" });
    try {
      await harnessToggleStudioSkill(skillId, enabled);
      await get().loadStudio();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async bindSkillToWork(workId, skillId, skillRevision, targetKind, targetId) {
    set({ loading: true, error: "" });
    try {
      await harnessUpsertWorkSkillBinding({
        expected_work_id: workId,
        skill_id: skillId,
        skill_revision: skillRevision,
        target_kind: targetKind,
        target_id: targetId,
        trigger_mode: "on_demand",
        enabled: true,
        required: false,
        priority: 10,
      });
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async loadRoleTemplates() {
    try {
      const roleTemplates = await harnessListRoleTemplates();
      set({ roleTemplates });
    } catch {
      // 无 Tauri 环境忽略
    }
  },

  async addRoleTemplate(name, kind, responsibilities, rolePrompt, deliverableSpec) {
    set({ loading: true, error: "" });
    try {
      await harnessCreateRoleTemplate(name, kind, responsibilities, rolePrompt, deliverableSpec);
      await get().loadRoleTemplates();
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async staffRoleIdempotent(
    workId,
    needId,
    roleName,
    roleKind,
    responsibilities,
    deliverableSpec,
    assistantId,
    slotKey,
    parentWorkRoleId = null,
    displayAlias = null,
  ) {
    set({ loading: true, error: "" });
    try {
      const res = await harnessStaffRoleIdempotent({
        expected_work_id: workId,
        need_id: needId,
        role_name: roleName,
        role_kind: roleKind,
        responsibilities,
        deliverable_spec: deliverableSpec,
        parent_work_role_id: parentWorkRoleId,
        assistant_id: assistantId,
        slot_key: slotKey,
        display_alias: displayAlias,
      });
      await get().loadWork(workId);
      return {
        deduplicated: res.deduplicated,
        roleId: res.role.id,
        assignmentId: res.assignment.id,
      };
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    } finally {
      set({ loading: false });
    }
  },

  async createOpenQuestion(workId, runId, topicKey, prompt, options, blocking = true) {
    set({ loading: true, error: "" });
    try {
      const created = await harnessCreateOpenQuestion({
        expected_work_id: workId,
        run_id: runId,
        step_id: null,
        topic_key: topicKey,
        prompt,
        options,
        recommended_option: options[0] ?? null,
        blocking,
      });
      await get().loadWork(workId);
      return created;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return false;
    } finally {
      set({ loading: false });
    }
  },

  async reassignRunStep(workId, stepId, newAssignmentId) {
    set({ loading: true, error: "" });
    try {
      await harnessReassignStep(workId, stepId, newAssignmentId);
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async loadRunRecords(workId, runId) {
    try {
      const records = await harnessListRunRecords(workId, runId);
      set((state) => ({
        runRecordsByRunId: { ...state.runRecordsByRunId, [runId]: records },
      }));
    } catch {
      // 无 Tauri 环境忽略
    }
  },

  async executeMigration(workId) {
    set({ loading: true, error: "" });
    try {
      const result = await harnessExecuteMigration(workId);
      set({ lastMigrationResult: result });
      await Promise.all([
        get().loadStudio(),
        get().loadWork(workId),
        get().loadMigrationRuns(workId),
      ]);
      return result;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    } finally {
      set({ loading: false });
    }
  },

  async rollbackMigration(workId, migrationId) {
    set({ loading: true, error: "" });
    try {
      await harnessRollbackMigration(workId, migrationId);
      set({ lastMigrationResult: null });
      await Promise.all([
        get().loadStudio(),
        get().loadWork(workId),
        get().loadMigrationRuns(workId),
      ]);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async loadMigrationRuns(workId) {
    try {
      const rows = await harnessListMigrationRuns(workId);
      set((state) => ({
        migrationRunsByWork: { ...state.migrationRunsByWork, [workId]: rows },
      }));
    } catch {
      // 无 Tauri 环境忽略
    }
  },

  async createRun(workId, goalText, steps) {
    set({ loading: true, error: "" });
    try {
      const overview = get().workOverviews[workId];
      const defaultSteps = steps ?? [
        {
          step_key: "outline-and-check",
          title: "核对前文与拟定方案",
          work_role_id: overview?.roles.find((r) => r.name.includes("架构"))?.id ?? null,
          assignment_id: null,
        },
        {
          step_key: "draft-and-review",
          title: "起草候选与主编验收",
          work_role_id: overview?.roles.find((r) => r.name.includes("主笔"))?.id ?? null,
          assignment_id: null,
        },
      ];
      const receipt = await harnessCreateWorkflowRun(workId, goalText, defaultSteps);
      await get().loadWork(workId);
      return receipt.id;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    } finally {
      set({ loading: false });
    }
  },

  async controlRun(workId, runId, action) {
    set({ loading: true, error: "" });
    try {
      await harnessControlRun(workId, runId, action);
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async answerQuestion(workId, questionId, answerText) {
    set({ loading: true, error: "" });
    try {
      await harnessAnswerQuestion(workId, questionId, answerText);
      await get().loadWork(workId);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async previewMigration() {
    set({ loading: true, error: "" });
    try {
      const preview = await harnessPreviewMigration();
      set({ migrationPreview: preview });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async installOfficialForge(workId) {
    set({ loading: true, error: "" });
    try {
      await harnessInstallOfficialForge();
      await Promise.all([get().loadWork(workId), get().loadForgeItems(workId)]);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },

  async saveForgeEvent(workId, title, storyOrder, narrativeChapterOrder, sourcePath, excerptText) {
    set({ loading: true, error: "" });
    try {
      await harnessSaveForgeEvent(
        workId,
        title,
        storyOrder,
        narrativeChapterOrder,
        sourcePath,
        excerptText,
      );
      await Promise.all([get().loadWork(workId), get().loadForgeItems(workId)]);
    } catch (err) {
      await get().loadForgeItems(workId);
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ loading: false });
    }
  },
}));

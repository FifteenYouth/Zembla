import { pick } from "./desk-actions";
/**
 * 本书分工与请求装配工作台（交互逻辑取自 `role-lab.html` / `studio-experience-lab.html` / `memory-lab.html`，
 * 视觉严格沿用微火原生 Mac 实色层级与语义变量）。
 *
 * 所有修改全部经由 `useHarnessStore` 持久化到 `studio.db` 与 `project.db`，
 * 右侧实时使用阶段二 `assemblePrompt` 计算下一轮真实请求装配（含换书与盲读隔离预览）。
 */

import { useMemo, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  EyeOff,
  Maximize2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserPlus,
  Users,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkInfo } from "../../ipc/bindings";
import type { HarnessAssistant, HarnessWorkRole } from "../../ipc/client";
import { buildLiveRuntimePrompt } from "./runtime-prompt-adapter";
import { useHarnessStore } from "./store";

const trw = zhCN.harness.roleWorkbench;

type WorkbenchTab = "role" | "assistant" | "assignment" | "materials";

export function RoleWorkbench({
  work,
  onBackToChat,
  floating = false,
  onToggleFullscreen,
}: {
  work: WorkInfo;
  onBackToChat: () => void;
  floating?: boolean;
  onToggleFullscreen?: (() => void) | undefined;
}) {
  const studio = useHarnessStore((s) => s.studio);
  const overview = useHarnessStore((s) => s.workOverviews[work.id]);
  const loading = useHarnessStore((s) => s.loading);
  const error = useHarnessStore((s) => s.error);
  const addAssistant = useHarnessStore((s) => s.addAssistant);
  const editAssistant = useHarnessStore((s) => s.editAssistant);
  const addWorkRole = useHarnessStore((s) => s.addWorkRole);
  const editWorkRole = useHarnessStore((s) => s.editWorkRole);
  const addAssignment = useHarnessStore((s) => s.addAssignment);
  const bootstrapBasicRoles = useHarnessStore((s) => s.bootstrapBasicRoles);

  const roles = useMemo(() => overview?.roles ?? [], [overview]);
  const assignments = useMemo(() => overview?.assignments ?? [], [overview]);
  const assistants = useMemo(() => studio?.assistants ?? [], [studio]);
  const studioMemories = useMemo(
    () => (studio?.memories ?? []).filter((m) => m.status === "active"),
    [studio],
  );
  const workMemories = useMemo(
    () => (overview?.memories ?? []).filter((m) => m.status === "active"),
    [overview],
  );

  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [selectedAssistantId, setSelectedAssistantId] = useState<string | null>(null);
  const [tab, setTab] = useState<WorkbenchTab>("role");
  const [stage, setStage] = useState<"draft" | "review">("draft");
  const [simulateCrossBook, setSimulateCrossBook] = useState(false);
  const [simulateBlindRead, setSimulateBlindRead] = useState(false);
  const [addingRoleParentId, setAddingRoleParentId] = useState<string | null | undefined>(
    undefined,
  );
  const [addingAssistant, setAddingAssistant] = useState(false);
  const [previewVisible, showPreview] = useState(false);
  const [notice, setNotice] = useState("");

  const activeRole: HarnessWorkRole | null =
    roles.find((r) => r.id === selectedRoleId) ?? roles[0] ?? null;

  const roleAssignments = useMemo(
    () => (activeRole ? assignments.filter((a) => a.work_role_id === activeRole.id) : []),
    [assignments, activeRole],
  );

  const activeAssistant: HarnessAssistant | null =
    assistants.find((a) => a.id === selectedAssistantId) ??
    (roleAssignments[0]
      ? assistants.find((a) => a.id === roleAssignments[0]?.assistant_id)
      : null) ??
    assistants[0] ??
    null;

  // 表单草稿状态（以选中对象 key 重置）
  const roleFormKey = activeRole
    ? `${activeRole.id}:${activeRole.name}:${activeRole.responsibilities}`
    : "none";
  const [draftRoleKey, setDraftRoleKey] = useState(roleFormKey);
  const [roleName, setRoleName] = useState(activeRole?.name ?? "");
  const [roleResp, setRoleResp] = useState(activeRole?.responsibilities ?? "");
  const [roleDeliv, setRoleDeliv] = useState(activeRole?.deliverable_spec ?? "");
  const [rolePrompt, setRolePrompt] = useState(activeRole?.custom_prompt ?? "");
  const [roleParent, setRoleParent] = useState(activeRole?.parent_work_role_id ?? "");
  if (draftRoleKey !== roleFormKey) {
    setDraftRoleKey(roleFormKey);
    setRoleName(activeRole?.name ?? "");
    setRoleResp(activeRole?.responsibilities ?? "");
    setRoleDeliv(activeRole?.deliverable_spec ?? "");
    setRolePrompt(activeRole?.custom_prompt ?? "");
    setRoleParent(activeRole?.parent_work_role_id ?? "");
  }

  const astFormKey = activeAssistant
    ? `${activeAssistant.id}:${activeAssistant.display_name}:${activeAssistant.personal_instructions}`
    : "none";
  const [draftAstKey, setDraftAstKey] = useState(astFormKey);
  const [astName, setAstName] = useState(activeAssistant?.display_name ?? "");
  const [persona, setPersona] = useState(activeAssistant?.personal_persona ?? "");
  const [astInst, setAstInst] = useState(activeAssistant?.personal_instructions ?? "");
  if (draftAstKey !== astFormKey) {
    setDraftAstKey(astFormKey);
    setAstName(activeAssistant?.display_name ?? "");
    setPersona(activeAssistant?.personal_persona ?? "");
    setAstInst(activeAssistant?.personal_instructions ?? "");
  }

  // 新增岗位 / 新增助手 / 新增任职表单
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleKind, setNewRoleKind] = useState<"standard" | "editor_in_chief">("standard");
  const [newRoleResp, setNewRoleResp] = useState("");
  const [newRoleDeliv, setNewRoleDeliv] = useState("");
  const [newAstName, setNewAstName] = useState("");
  const [newAstInst, setNewAstInst] = useState("");
  const [seatAstId, setSeatAstId] = useState("");
  const [seatSlot, setSeatSlot] = useState("");
  const [seatAlias, setSeatAlias] = useState("");

  // 使用阶段二真实 `assemblePrompt` 生成实时请求预览
  const previewAssembly = useMemo(() => {
    const isChief = activeRole?.kind === "editor_in_chief";
    const effectiveWorkId = simulateCrossBook ? "wrk_simulated_other_book" : work.id;
    const effectiveRoleName = simulateCrossBook
      ? `${activeRole?.name ?? "主笔"}（新书模板）`
      : (activeRole?.name ?? "主笔");
    const availableTools = simulateBlindRead
      ? ["read_manuscript_until_cutoff", "submit_blind_guess"]
      : isChief
        ? ["get_work_overview", "list_work_roles", "delegate_step", "ask_user", "check_timeline"]
        : stage === "review"
          ? ["read_file", "search_entries", "check_links", "add_annotation"]
          : ["read_file", "search_entries", "propose_patch", "get_editor_context"];

    const matchedMemories = simulateBlindRead
      ? []
      : [
          ...studioMemories.map((m) => ({
            id: m.id,
            scope: m.scope_kind === "assistant" ? ("assistant" as const) : ("author" as const),
            statement: m.statement,
          })),
          ...(simulateCrossBook
            ? []
            : workMemories.map((m) => ({
                id: m.id,
                scope: "work" as const,
                statement: m.statement,
              }))),
        ];

    const result = buildLiveRuntimePrompt({
      workId: effectiveWorkId,
      roleKind: isChief ? "editor_in_chief" : "standard",
      role: activeRole
        ? {
            id: activeRole.id,
            name: effectiveRoleName,
            responsibilities: simulateCrossBook ? "沿用通用岗位职责模板" : roleResp,
            custom_prompt: simulateCrossBook ? "" : rolePrompt,
            deliverable_spec: roleDeliv,
          }
        : null,
      fallbackRoleName: effectiveRoleName,
      assistant: activeAssistant
        ? {
            id: activeAssistant.id,
            display_name: astName || activeAssistant.display_name,
            personal_instructions: astInst,
          }
        : null,
      persona,
      fallbackAssistantName: "未指派",
      assignment: simulateCrossBook ? null : (roleAssignments[0] ?? null),
      taskType: stage === "review" ? "review" : "draft",
      goalText:
        stage === "review"
          ? `核对《${simulateCrossBook ? "另一部新书" : work.title}》交稿一致性并列出未决项`
          : `推进《${simulateCrossBook ? "另一部新书" : work.title}》当前章节场景起草`,
      blindRead: simulateBlindRead,
      blindCutoffChapter: simulateBlindRead ? 1 : null,
      studioMemories,
      workMemories: simulateCrossBook ? [] : workMemories,
      skills: studio?.skills ?? [],
      toolNames: availableTools,
      evidenceSummary: simulateBlindRead
        ? "仅提供截至第 1 章的读者可见原文片段"
        : simulateCrossBook
          ? "新书当前选区与设定摘要（不含原书记录）"
          : "当前章节选区与已授权设定条目",
    });

    const visibleMaterials = simulateBlindRead
      ? ["截止点前读者可见原文", "中性审读问题"]
      : simulateCrossBook
        ? ["助手跨书个人指令与个人偏好", "新书正文与设定"]
        : ["当前书稿与相邻场景", "已授权设定与双链", "本书岗位要求与交接"];

    const excludedMaterials = simulateBlindRead
      ? ["后续未揭晓章节", "主编私聊与作者谜底意图", "助手自由文本人格", "全书搜索工具"]
      : simulateCrossBook
        ? [`《${work.title}》的正文、线索、记忆与任职槽位`]
        : ["其他作品的正文、记忆与对话记录"];

    return {
      result,
      visibleMaterials,
      excludedMaterials,
      availableTools,
      matchedMemories,
    };
  }, [
    activeRole,
    activeAssistant,
    roleAssignments,
    roleResp,
    rolePrompt,
    roleDeliv,
    astName,
    astInst,
    persona,
    stage,
    simulateCrossBook,
    simulateBlindRead,
    studioMemories,
    workMemories,
    studio?.skills,
    work.id,
    work.title,
  ]);

  function renderRoleTree(parentId: string | null, depth: number): React.ReactNode {
    const children = roles.filter((r) => (r.parent_work_role_id ?? null) === parentId);
    return children.map((role) => {
      const seats = assignments.filter((a) => a.work_role_id === role.id);
      const seatNames = seats
        .map((s) => {
          const ast = assistants.find((a) => a.id === s.assistant_id);
          return s.display_alias || ast?.display_name || s.slot_key;
        })
        .join("、");
      const selected = activeRole?.id === role.id;
      return (
        <div key={role.id} className="space-y-1">
          <div
            className="flex items-center gap-1 rounded-[8px] pr-1"
            style={{ paddingLeft: depth * 14 }}
          >
            <button
              type="button"
              onClick={() => {
                setSelectedRoleId(role.id);
                setAddingRoleParentId(undefined);
                setAddingAssistant(false);
                if (tab === "assistant") setTab("role");
              }}
              className={`flex min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                selected
                  ? "bg-surface font-medium text-ink shadow-xs ring-1 ring-line"
                  : "text-ink-soft hover:bg-row-hover hover:text-ink"
              }`}
            >
              <span className="grid size-6 shrink-0 place-items-center rounded-[7px] bg-accent-soft text-[11px] font-semibold text-accent">
                {role.name.slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ink">{role.name}</span>
                <span className="block truncate text-[11px] text-ink-faint">
                  {seatNames || "空缺"}
                </span>
              </span>
            </button>
            {!work.read_only && (
              <button
                type="button"
                title={trw.addSubRoleTitle(role.name)}
                aria-label={trw.addSubRoleTitle(role.name)}
                onClick={() => {
                  setAddingRoleParentId(role.id);
                  setAddingAssistant(false);
                  setNewRoleName("");
                  setNewRoleKind("standard");
                  setNewRoleResp("");
                  setNewRoleDeliv("");
                }}
                className="grid size-6 shrink-0 place-items-center rounded-[6px] text-ink-faint hover:bg-row-hover hover:text-ink"
              >
                <Plus size={13} />
              </button>
            )}
          </div>
          {renderRoleTree(role.id, depth + 1)}
        </div>
      );
    });
  }

  return (
    <section
      className="flex min-h-0 flex-1 flex-col bg-bg text-ink"
      data-role-workbench=""
      data-floating-workbench={floating ? "" : undefined}
      data-workbench-mode={tab}
    >
      <header
        className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-panel/60 px-5 py-3"
        data-workbench-header=""
      >
        <div className="flex min-w-0 items-center gap-3">
          {!floating && (
            <button type="button" onClick={onBackToChat} className="agent-btn agent-btn-sm">
              <ArrowLeft size={13} />
              {trw.backToChat}
            </button>
          )}
          <div className="min-w-0">
            <h2 className="truncate text-[14px] font-semibold text-ink">
              {work.title} · {zhCN.desk.pages.roles}
            </h2>
            {activeRole && activeAssistant && (
              <p className="truncate text-[11.5px] text-ink-soft">
                {zhCN.harness.r3.staffingPreviewLead(
                  activeAssistant.display_name,
                  roleAssignments[0]?.display_alias ?? null,
                  activeRole.name,
                  activeRole.responsibilities,
                )}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {floating && onToggleFullscreen && (
            <button
              type="button"
              className="agent-btn agent-btn-sm"
              title={zhCN.harness.r3.staffingFullscreen}
              onClick={onToggleFullscreen}
            >
              <Maximize2 size={12} />
              {zhCN.harness.r3.staffingFullscreen}
            </button>
          )}
          <button
            className="agent-btn agent-btn-sm"
            aria-pressed={previewVisible}
            onClick={() => showPreview(!previewVisible)}
          >
            {trw.preview.heading}
          </button>
        </div>
        {notice && (
          <span role="status" className="agent-pill agent-pill-accent">
            {notice}
          </span>
        )}
      </header>

      {error && (
        <div
          role="alert"
          className="border-b border-line bg-panel px-5 py-2 text-[12px] text-danger"
        >
          {error}
        </div>
      )}

      <div className="grid min-h-0 flex-1 wb-role-grid divide-x divide-line">
        {/* 左栏：本书岗位树 + 编辑室助手库 */}
        <aside
          className="flex min-h-0 flex-col gap-4 overflow-y-auto bg-panel/50 p-3"
          data-workbench-tree=""
        >
          <div>
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-[11.5px] font-semibold text-ink-soft">{trw.rolesHeading}</span>
              {!work.read_only && (
                <button
                  type="button"
                  onClick={() => {
                    setAddingRoleParentId(null);
                    setAddingAssistant(false);
                  }}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-accent-soft"
                >
                  <Plus size={12} />
                  {trw.addRoleBtn}
                </button>
              )}
            </div>
            {roles.length === 0 ? (
              <div className="rounded-[10px] border border-line bg-surface p-3 text-[12px] text-ink-soft">
                <p className="leading-relaxed">{trw.noRolesYet}</p>
                {!work.read_only && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() =>
                      void bootstrapBasicRoles(work.id).then(() =>
                        setNotice(trw.fields.savedNotice),
                      )
                    }
                    className="agent-btn-primary mt-2.5 w-full justify-center text-[12px]"
                  >
                    <Sparkles size={13} />
                    {trw.initDefaultRolesBtn}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1">{renderRoleTree(null, 0)}</div>
            )}
          </div>

          <div className="border-t border-line pt-3">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-[11.5px] font-semibold text-ink-soft">
                {trw.assistantsHeading}
              </span>
              <button
                type="button"
                onClick={() => {
                  setAddingAssistant(true);
                  setAddingRoleParentId(undefined);
                }}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-accent-soft"
              >
                <UserPlus size={12} />
                {trw.addAssistantBtn}
              </button>
            </div>
            <div className="space-y-1">
              {assistants.map((a) => {
                const count = assignments.filter((asg) => asg.assistant_id === a.id).length;
                const active = tab === "assistant" && activeAssistant?.id === a.id;
                return (
                  <button
                    type="button"
                    key={a.id}
                    onClick={() => {
                      setSelectedAssistantId(a.id);
                      setTab("assistant");
                      setAddingAssistant(false);
                      setAddingRoleParentId(undefined);
                    }}
                    className={`flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                      active
                        ? "bg-surface font-medium text-ink shadow-xs ring-1 ring-line"
                        : "text-ink-soft hover:bg-row-hover hover:text-ink"
                    }`}
                  >
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-bg-muted text-[11px] font-medium text-ink">
                      {a.display_name.slice(0, 1)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{a.display_name}</span>
                    <small className="text-[10.5px] text-ink-faint">{count} 任职</small>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* 中栏：岗位 / 助手 / 分工与技能 / 工具与资料 编辑器 */}
        <div
          className="min-h-0 overflow-y-auto p-5"
          data-workbench-editor=""
          hidden={previewVisible}
        >
          {!activeRole && tab === "role" && addingRoleParentId === undefined && (
            <div className="wb-intro">
              <h1>{zhCN.desk.pages.roles}</h1>
              <p>{zhCN.desk.unassigned}</p>
              {!work.read_only && (
                <button className="wb-primary" onClick={() => setAddingRoleParentId(null)}>
                  {zhCN.desk.newRole}
                </button>
              )}
            </div>
          )}
          {addingRoleParentId !== undefined ? (
            <form
              className="mx-auto max-w-lg space-y-3 rounded-[12px] border border-line bg-surface p-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newRoleName.trim()) return;
                void addWorkRole(
                  work.id,
                  newRoleName,
                  newRoleKind,
                  newRoleResp,
                  newRoleDeliv,
                  addingRoleParentId,
                ).then(() => {
                  setAddingRoleParentId(undefined);
                  setNotice(trw.fields.savedNotice);
                });
              }}
            >
              <h3 className="text-[14px] font-semibold text-ink">{trw.addRoleBtn}</h3>
              <label className="block text-[12px] text-ink-soft">
                {trw.fields.roleName}
                <input
                  required
                  value={newRoleName}
                  onChange={(e) => setNewRoleName(e.target.value)}
                  placeholder="例如：伏笔审读 / 副线主笔"
                  className="studio-dialog-input"
                />
              </label>
              <label className="block text-[12px] text-ink-soft">
                {trw.fields.roleKind}
                <select
                  value={newRoleKind}
                  onChange={(e) =>
                    setNewRoleKind(
                      e.target.value === "editor_in_chief" ? "editor_in_chief" : "standard",
                    )
                  }
                  className="studio-dialog-input"
                >
                  <option value="standard">{zhCN.harness.assets.roleKindStandard}</option>
                  <option value="editor_in_chief">{zhCN.harness.assets.roleKindEditor}</option>
                </select>
              </label>
              <label className="block text-[12px] text-ink-soft">
                {trw.fields.roleResp}
                <textarea
                  rows={2}
                  value={newRoleResp}
                  onChange={(e) => setNewRoleResp(e.target.value)}
                  className="mt-1 w-full rounded-[8px] border border-line bg-bg px-2.5 py-2 text-[12.5px] text-ink"
                />
              </label>
              <label className="block text-[12px] text-ink-soft">
                {trw.fields.roleDeliverable}
                <input
                  value={newRoleDeliv}
                  onChange={(e) => setNewRoleDeliv(e.target.value)}
                  className="studio-dialog-input"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  className="agent-btn"
                  onClick={() => setAddingRoleParentId(undefined)}
                >
                  {zhCN.workActions.cancel}
                </button>
                <button type="submit" disabled={loading} className="agent-btn-primary">
                  {trw.fields.createRole}
                </button>
              </div>
            </form>
          ) : addingAssistant ? (
            <form
              className="mx-auto max-w-lg space-y-3 rounded-[12px] border border-line bg-surface p-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newAstName.trim()) return;
                void addAssistant(newAstName, newAstInst).then(() => {
                  setNewAstName("");
                  setNewAstInst("");
                  setAddingAssistant(false);
                  setNotice(trw.fields.savedNotice);
                });
              }}
            >
              <h3 className="text-[14px] font-semibold text-ink">{trw.addAssistantBtn}</h3>
              <label className="block text-[12px] text-ink-soft">
                {trw.fields.assistantName}
                <input
                  required
                  value={newAstName}
                  onChange={(e) => setNewAstName(e.target.value)}
                  placeholder="允许重名，每位助手拥有独立 PERSONA.md"
                  className="studio-dialog-input"
                />
              </label>
              <label className="block text-[12px] text-ink-soft">
                {trw.fields.assistantInst}
                <textarea
                  rows={4}
                  value={newAstInst}
                  onChange={(e) => setNewAstInst(e.target.value)}
                  className="mt-1 w-full rounded-[8px] border border-line bg-bg px-2.5 py-2 text-[12.5px] text-ink"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  className="agent-btn"
                  onClick={() => setAddingAssistant(false)}
                >
                  {zhCN.workActions.cancel}
                </button>
                <button type="submit" disabled={loading} className="agent-btn-primary">
                  {trw.addAssistantBtn}
                </button>
              </div>
            </form>
          ) : (
            <div className="mx-auto max-w-xl space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[16px] font-semibold text-ink">
                  {tab === "assistant"
                    ? (activeAssistant?.display_name ?? trw.assistantsHeading)
                    : (activeRole?.name ?? trw.rolesHeading)}
                </h3>
                <div
                  role="tablist"
                  className="inline-flex rounded-[8px] border border-line bg-panel p-0.5 text-[12px]"
                >
                  {(["role", "assistant", "assignment", "materials"] as const).map((key) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={tab === key}
                      onClick={() => setTab(key)}
                      className={`rounded-[6px] px-2.5 py-1 transition-colors ${
                        tab === key
                          ? "bg-surface font-medium text-ink shadow-xs"
                          : "text-ink-soft hover:text-ink"
                      }`}
                    >
                      {trw.tabs[key]}
                    </button>
                  ))}
                </div>
              </div>

              {tab === "role" && activeRole && (
                <form
                  className="space-y-3 rounded-[12px] border border-line bg-surface p-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void editWorkRole(
                      work.id,
                      activeRole.id,
                      roleName,
                      roleResp,
                      roleDeliv,
                      rolePrompt,
                      roleParent || null,
                    ).then(() => setNotice(trw.fields.savedNotice));
                  }}
                >
                  <label className="block text-[12px] text-ink-soft">
                    {trw.fields.roleName}
                    <input
                      value={roleName}
                      disabled={work.read_only}
                      onChange={(e) => setRoleName(e.target.value)}
                      className="studio-dialog-input"
                    />
                  </label>
                  <label className="block text-[12px] text-ink-soft">
                    {trw.fields.roleParent}
                    <select
                      value={roleParent}
                      disabled={work.read_only}
                      onChange={(e) => setRoleParent(e.target.value)}
                      className="studio-dialog-input"
                    >
                      <option value="">{trw.fields.noParent}</option>
                      {roles
                        .filter((r) => r.id !== activeRole.id)
                        .map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="block text-[12px] text-ink-soft">
                    {trw.fields.roleResp}
                    <textarea
                      rows={2}
                      value={roleResp}
                      disabled={work.read_only}
                      onChange={(e) => setRoleResp(e.target.value)}
                      className="mt-1 w-full rounded-[8px] border border-line bg-bg px-2.5 py-2 text-[12.5px] text-ink"
                    />
                  </label>
                  <label className="block text-[12px] text-ink-soft">
                    {trw.fields.roleDeliverable}
                    <input
                      value={roleDeliv}
                      disabled={work.read_only}
                      onChange={(e) => setRoleDeliv(e.target.value)}
                      className="studio-dialog-input"
                    />
                  </label>
                  <label className="block text-[12px] text-ink-soft">
                    {trw.fields.rolePrompt}
                    <textarea
                      rows={4}
                      value={rolePrompt}
                      disabled={work.read_only}
                      onChange={(e) => setRolePrompt(e.target.value)}
                      placeholder="本书专属岗位要求（换人时保留，换书时不带走）"
                      className="mt-1 w-full rounded-[8px] border border-line bg-bg px-2.5 py-2 text-[12.5px] text-ink"
                    />
                  </label>
                  {!work.read_only && (
                    <div className="flex justify-end">
                      <button type="submit" disabled={loading} className="agent-btn-primary">
                        {trw.fields.saveRole}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {tab === "assistant" && activeAssistant && (
                <form
                  className="space-y-3 rounded-[12px] border border-line bg-surface p-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void editAssistant(activeAssistant.id, astName, astInst, persona).then(() =>
                      setNotice(trw.fields.savedNotice),
                    );
                  }}
                >
                  <div className="flex items-center justify-between text-[11.5px] text-ink-faint">
                    <span>独立人格档案</span>
                    <span className="font-mono">{activeAssistant.persona_doc_path}</span>
                  </div>
                  <label className="block text-[12px] text-ink-soft">
                    {trw.fields.assistantName}
                    <input
                      value={astName}
                      onChange={(e) => setAstName(e.target.value)}
                      className="studio-dialog-input"
                    />
                  </label>
                  <label className="block text-[12px] text-ink-soft">
                    {zhCN.desk.persona}
                    <textarea
                      rows={4}
                      value={persona}
                      onChange={(e) => setPersona(e.target.value)}
                      className="studio-dialog-input"
                    />
                  </label>
                  <label className="block text-[12px] text-ink-soft">
                    {trw.fields.assistantInst}
                    <textarea
                      rows={5}
                      value={astInst}
                      onChange={(e) => setAstInst(e.target.value)}
                      className="mt-1 w-full rounded-[8px] border border-line bg-bg px-2.5 py-2 text-[12.5px] text-ink"
                    />
                  </label>
                  <div className="flex justify-end">
                    <button type="submit" disabled={loading} className="agent-btn-primary">
                      {trw.fields.saveAssistant}
                    </button>
                  </div>
                </form>
              )}

              {tab === "assignment" && activeRole && (
                <div className="space-y-3">
                  <div className="rounded-[12px] border border-line bg-surface p-4">
                    <div className="mb-2 flex items-center justify-between">
                      <strong className="text-[13px] text-ink">
                        <Users size={13} className="mr-1.5 inline" />
                        当前任职（{roleAssignments.length}）
                      </strong>
                    </div>
                    {roleAssignments.length === 0 ? (
                      <p className="text-[12px] text-ink-faint">该岗位尚未指派助手。</p>
                    ) : (
                      <ul className="divide-y divide-line">
                        {roleAssignments.map((asg) => {
                          const ast = assistants.find((a) => a.id === asg.assistant_id);
                          return (
                            <li
                              key={asg.id}
                              className="flex items-center justify-between py-2 text-[12.5px]"
                            >
                              <span>
                                <strong className="font-medium text-ink">
                                  {asg.display_alias || ast?.display_name || asg.assistant_id}
                                </strong>
                                <span className="ml-2 text-[11.5px] text-ink-faint">
                                  槽位：{asg.slot_key}
                                </span>
                              </span>
                              {asg.status === "active" && ast ? (
                                <button
                                  className="agent-btn"
                                  type="button"
                                  onClick={() => pick(work.id, "agent", "assignment:" + asg.id)}
                                >
                                  {zhCN.desk.ask}
                                </button>
                              ) : (
                                <span className="agent-pill">{asg.status}</span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  {!work.read_only && assistants.length > 0 && (
                    <form
                      className="space-y-2.5 rounded-[12px] border border-line bg-surface p-4"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const targetAst = seatAstId || assistants[0]?.id || "";
                        if (!targetAst || !seatSlot.trim()) return;
                        void addAssignment(
                          work.id,
                          activeRole.id,
                          targetAst,
                          seatSlot,
                          seatAlias || null,
                        ).then(() => {
                          setSeatSlot("");
                          setSeatAlias("");
                          setNotice(trw.fields.savedNotice);
                        });
                      }}
                    >
                      <strong className="text-[12.5px] text-ink">{trw.addPeerSeatBtn}</strong>
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          aria-label={trw.fields.seatAssignee}
                          value={seatAstId || assistants[0]?.id || ""}
                          onChange={(e) => setSeatAstId(e.target.value)}
                          className="studio-dialog-input mt-0"
                        >
                          {assistants.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.display_name}
                            </option>
                          ))}
                        </select>
                        <input
                          value={seatSlot}
                          onChange={(e) => setSeatSlot(e.target.value)}
                          placeholder={trw.fields.seatSlot}
                          className="studio-dialog-input mt-0"
                        />
                      </div>
                      <input
                        value={seatAlias}
                        onChange={(e) => setSeatAlias(e.target.value)}
                        placeholder={trw.fields.seatAlias}
                        className="studio-dialog-input"
                      />
                      <div className="flex justify-end">
                        <button type="submit" disabled={loading} className="agent-btn-primary">
                          {trw.fields.assignSeat}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {tab === "materials" && (
                <div className="space-y-3 rounded-[12px] border border-line bg-surface p-4 text-[12.5px]">
                  <div>
                    <strong className="text-ink">{trw.preview.toolsHeading}</strong>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {previewAssembly.availableTools.map((tool) => (
                        <span key={tool} className="agent-pill font-mono">
                          {tool}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="border-t border-line pt-3">
                    <strong className="text-ink">{zhCN.harness.inspector.visibleMaterials}</strong>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-ink-soft">
                      {previewAssembly.visibleMaterials.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="border-t border-line pt-3">
                    <strong className="text-ink">{zhCN.harness.inspector.excludedMaterials}</strong>
                    <ul className="mt-1.5 list-disc space-y-1 pl-4 text-ink-faint">
                      {previewAssembly.excludedMaterials.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 右栏：实时「本次请求预览」（真实调用 Phase 2 assemblePrompt） */}
        <aside
          className="min-h-0 overflow-y-auto bg-panel/35 p-4 text-[12px]"
          hidden={!previewVisible}
          data-workbench-preview=""
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <strong className="text-[13px] text-ink">{trw.preview.heading}</strong>
            <select
              aria-label={trw.preview.heading}
              value={stage}
              onChange={(e) => setStage(e.target.value === "review" ? "review" : "draft")}
              className="rounded-[7px] border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
            >
              <option value="draft">{trw.preview.stageDraft}</option>
              <option value="review">{trw.preview.stageReview}</option>
            </select>
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSimulateCrossBook((v) => !v)}
              className={`agent-btn agent-btn-sm ${simulateCrossBook ? "border-accent text-accent" : ""}`}
            >
              <RefreshCw size={12} />
              {simulateCrossBook ? trw.preview.returnCurrentBook : trw.preview.simulateCrossBook}
            </button>
            <button
              type="button"
              onClick={() => setSimulateBlindRead((v) => !v)}
              className={`agent-btn agent-btn-sm ${simulateBlindRead ? "border-accent text-accent" : ""}`}
            >
              <EyeOff size={12} />
              {simulateBlindRead ? trw.preview.exitBlindRead : trw.preview.simulateBlindRead}
            </button>
          </div>

          {simulateCrossBook && (
            <div className="mb-3 rounded-[9px] border border-accent/30 bg-accent-soft px-3 py-2 text-[11.5px] text-ink">
              <BookOpen size={12} className="mr-1 inline text-accent" />
              {trw.preview.crossBookNotice}
            </div>
          )}

          {simulateBlindRead && (
            <div className="mb-3 rounded-[9px] border border-accent/30 bg-accent-soft px-3 py-2 text-[11.5px] text-ink">
              <ShieldCheck size={12} className="mr-1 inline text-accent" />
              {trw.preview.blindReadNotice}
            </div>
          )}

          <div className="space-y-3">
            <div className="rounded-[10px] border border-line bg-surface p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-faint">
                <span>{trw.preview.segmentsHeading}</span>
                <span className="font-mono">
                  {previewAssembly.result.manifest.protocolRevision}
                </span>
              </div>
              <div className="space-y-2">
                {previewAssembly.result.segments.map((seg) => (
                  <div
                    key={seg.meta.segmentId}
                    className="border-t border-line/70 pt-2 first:border-0 first:pt-0"
                  >
                    <span className="text-[11px] font-medium text-accent">{seg.meta.kind}</span>
                    <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap text-[11.5px] leading-relaxed text-ink-soft">
                      {seg.text}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-[10px] border border-line bg-surface p-3">
              <div className="mb-1.5 text-[11px] font-medium text-ink-soft">
                {trw.preview.memoriesHeading}（{previewAssembly.matchedMemories.length}）
              </div>
              {previewAssembly.matchedMemories.length === 0 ? (
                <p className="text-[11.5px] text-ink-faint">{trw.preview.noItems}</p>
              ) : (
                <ul className="space-y-1">
                  {previewAssembly.matchedMemories.map((m) => (
                    <li key={m.id} className="text-[11.5px] text-ink-soft">
                      <span className="agent-pill mr-1">{m.scope}</span>
                      {m.statement}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-[10px] border border-line bg-surface p-3">
              <div className="mb-1.5 text-[11px] font-medium text-ink-soft">
                {trw.preview.toolsHeading}（{previewAssembly.availableTools.length}）
              </div>
              <div className="flex flex-wrap gap-1">
                {previewAssembly.availableTools.map((tool) => (
                  <span key={tool} className="agent-pill font-mono">
                    {tool}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}

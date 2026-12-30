import {
  agentListSessions,
  agentLoadSession,
  agentLoadSessionMessages,
  reviseGoal,
  studioSkillBody,
  type AgentMessage,
  type AgentSessionSummary,
} from "../../ipc/client";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronRight,
  Circle,
  FileText,
  HelpCircle,
  Inbox,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { type WorkInfo } from "../../ipc/bindings";
import { pick } from "./desk-actions";
import { FolioWorkflowStrip } from "./FolioWorkflowStrip";
import { dispatchWorkflowStep, useDesk, studioId } from "./desk-run";
import { buildAtlasAssetPreview, BUILTIN_HARNESS_GUIDES } from "./folio-protocol";
import { mapStatusToAuthorStage, useHarnessStore, type AgentStageView, type AgentTargetWork } from "./store";
import { ForgeInspector } from "../forge/forge-inspector";
import { buildParticipantOptions } from "./interaction-state";

const t = zhCN.desk;
const th = zhCN.harness;

export function TicketList({ id, records = false }: { id: string; records?: boolean }) {
  const { tickets, select, current } = useDesk();
  const go = useHarnessStore((s) => s.setAgentStageView);
  const [query, filter] = useState("");
  const list = Object.values(tickets)
    .filter(
      (j) =>
        j.req.workId === id &&
        j.visibility === "normal" &&
        (!records || j.turns.length > 0 || j.toolTrace.length > 0) &&
        [
          j.title,
          j.goal,
          j.draft,
          j.req.path,
          ...j.req.participants.map((p) => p.name),
          ...j.turns.map((turn) => turn.goal),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .reverse()
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  return (
    <div className="wb-list">
      {(records || list.length > 5 || query) && (
        <input
          value={query}
          onChange={(e) => filter(e.target.value)}
          placeholder={t.searchTickets}
        />
      )}
      {list.map((j) => (
        <button
          key={j.req.id}
          aria-pressed={current[id] === j.req.id}
          onClick={() => {
            select(id, j.req.id);
            go("chat");
          }}
        >
          <span>
            <b>{j.title || j.goal || j.draft || t.intents[j.req.intent]}</b>
            <small>
              {j.req.participants.map((p) => p.name).join(" · ")}
              {j.toolTrace.length > 0 ? ` · ${j.toolTrace.length} 回执` : ""}
            </small>
          </span>
          <small>{t[j.state]}</small>
        </button>
      ))}
      {!list.length && <p>{query ? t.noResults : t.noHistory}</p>}
    </div>
  );
}

export function RunList({
  id,
  local = false,
  files = [],
}: {
  id: string;
  local?: boolean;
  files?: string[];
}) {
  const book = useHarnessStore((s) => s.workOverviews[id]);
  const rows = book?.runs;
  const { controlRun, loadWork } = useHarnessStore();
  const [editError, setEditError] = useState("");
  const studio = useHarnessStore((s) => s.studio);
  const runRecordsByRunId = useHarnessStore((s) => s.runRecordsByRunId);
  const loadRunRecords = useHarnessStore((s) => s.loadRunRecords);
  const reassignRunStep = useHarnessStore((s) => s.reassignRunStep);
  const setAgentStageView = useHarnessStore((s) => s.setAgentStageView);
  const people = buildParticipantOptions(studio, book, id);
  const activeAssignments = people.filter((p) => p.kind === "assignment");

  return (
    <section data-harness-workflow-inspector="">
      {rows?.map((run) => {
        const records = runRecordsByRunId[run.id];
        return (
          <details
            key={run.id}
            className="wb-run"
            open={run.status === "running"}
            onToggle={(e) => {
              if (e.currentTarget.open && id !== studioId) {
                void loadRunRecords(id, run.id);
              }
            }}
          >
            <summary>
              {run.goal_text}{" "}
              <small>
                {run.status === "cancelled"
                  ? t.cancelled
                  : run.status === "paused"
                    ? t.paused
                    : th.stages[mapStatusToAuthorStage(run.status)]}
              </small>
            </summary>
            {local && !["cancelled", "completed"].includes(run.status) && (
              <div className="wb-controls">
                {["paused", "planned"].includes(run.status) && (
                  <button
                    onClick={() => {
                      const next = window.prompt(t.reviseGoal, run.goal_text)?.trim();
                      if (!next || next === run.goal_text) return;
                      setEditError("");
                      void reviseGoal(id, run.id, run.goal_text, next)
                        .then(() => loadWork(id))
                        .catch((e: unknown) => setEditError(String(e)));
                    }}
                  >
                    {t.reviseGoal}
                  </button>
                )}
                <button
                  onClick={() =>
                    void controlRun(id, run.id, run.status === "paused" ? "resume" : "pause")
                  }
                >
                  {run.status === "paused" ? t.resume : t.pause}
                </button>
                <button
                  onClick={() => {
                    if (window.confirm(t.exitGoal)) void controlRun(id, run.id, "cancel");
                  }}
                >
                  {t.cancel}
                </button>
                {editError && <small role="alert">{editError}</small>}
              </div>
            )}
            {run.steps.map((s) => {
              const member = people.find(
                (p) =>
                  p.kind === "assignment" &&
                  p.assignmentId === s.assignment_id &&
                  p.roleId === s.work_role_id,
              );
              const finishedStep =
                ["cancelled", "completed"].includes(run.status) ||
                ["cancelled", "completed"].includes(s.status);
              return (
                <div key={s.id}>
                  <Circle size={9} />
                  <span>{s.title}</span>
                  <small>
                    {s.status === "failed"
                      ? t.failed
                      : s.status === "cancelled"
                        ? t.cancelled
                        : th.stages[mapStatusToAuthorStage(s.status)]}
                  </small>
                  {local && !finishedStep && member && (
                    <button
                      title={t.goStep}
                      onClick={() => {
                        void dispatchWorkflowStep({
                          workId: id,
                          runId: run.id,
                          stepId: s.id,
                          stepTitle: s.title,
                          goalText: run.goal_text,
                          participant: member,
                          files,
                        }).then(() => setAgentStageView("chat"));
                      }}
                    >
                      <Users size={14} />
                      {t.goStep}
                    </button>
                  )}
                  {local && !finishedStep && activeAssignments.length > 1 && (
                    <select
                      aria-label={t.reassign}
                      defaultValue={s.assignment_id ?? ""}
                      onChange={(e) => {
                        if (e.target.value && e.target.value !== s.assignment_id) {
                          void reassignRunStep(id, s.id, e.target.value);
                        }
                      }}
                    >
                      <option value="">{t.reassign}</option>
                      {activeAssignments.map((p) => (
                        <option key={p.assignmentId} value={p.assignmentId}>
                          {p.name} · {p.roleName}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              );
            })}
            {records &&
              (records.artifacts.length > 0 ||
                records.approvals.length > 0 ||
                records.change_sets.length > 0) && (
                <div className="mt-2 space-y-1 border-t border-line/60 pt-2 text-[11.5px] text-ink-soft">
                  <div>
                    尝试 {records.attempts.length} · 交付 {records.artifacts.length} · 审批{" "}
                    {records.approvals.length} · 变更集 {records.change_sets.length} · 事件{" "}
                    {records.events.length}
                  </div>
                  {records.artifacts.map((art) => (
                    <div key={art.id}>
                      交付：{art.title}（{art.kind} · {art.evidence_ids.length} 证据）
                    </div>
                  ))}
                  {records.change_sets.map((cs) => (
                    <div key={cs.id}>
                      变更：{cs.target_path} [{cs.status}]
                    </div>
                  ))}
                </div>
              )}
          </details>
        );
      })}
    </section>
  );
}

export function Inspector({
  id,
  files,
  open,
}: {
  id: string;
  files: string[];
  open: (path: string) => void;
}) {
  const { current, tickets } = useDesk();
  const job = tickets[current[id] ?? ""];
  const go = useHarnessStore((s) => s.setAgentStageView);
  const [query, set] = useState("");
  return (
    <aside className="wb-inspector">
      <header>
        {t.metadata}
        <button title={t.newRequest} onClick={() => pick(id, "agent")}>
          <Plus size={16} />
        </button>
      </header>
      {job && (
        <section>
          <strong>
            {t.intents[job.req.intent]} · {t[job.state]}
          </strong>
          <p>{t.visibility[job.req.collaboration]}</p>
          {job.steps.map((b, i) => (
            <div key={i}>
              {i < job.output.length ? <Check size={13} /> : <Circle size={10} />} {b.person.name} ·{" "}
              {t[b.phase]}
            </div>
          ))}
          <p>
            {t.scope[job.req.materialScope]} {job.req.materialScope !== "none" && job.req.path}
          </p>
          {job.route && (
            <p>
              {t.model} · {job.route.model}
            </p>
          )}
          {job.skill && (
            <p>
              {t.skill} ·{" "}
              {useHarnessStore.getState().studio?.skills.find((s) => s.id === job.skill)?.name ??
                t.unavailable}
            </p>
          )}
          {job.lastAssembly && (
            <p>
              装配 {job.lastAssembly.protocolRevision} · {job.lastAssembly.segmentCount} 段 · 工具{" "}
              {job.lastAssembly.exposedTools.length} · 估算 {job.lastAssembly.estimatedInputTokens}{" "}
              tok
            </p>
          )}
          {job.compactionCount > 0 && <p>已压缩 {job.compactionCount} 次</p>}
          {job.usage && (
            <p>
              用量（{job.usage.real ? t.realUsage : t.estimatedUsage}）：{job.usage.inputTokens} /{" "}
              {job.usage.outputTokens}
            </p>
          )}
          <small>{id === studioId ? t.draftOnly : t.snapshotHelp}</small>
        </section>
      )}
      <button onClick={() => go("tasks")}>
        {t.pages.tasks}
        <ChevronRight size={13} />
      </button>
      {id !== studioId && (
        <button onClick={() => go("records")}>
          {zhCN.studio.agentRight.review}
          <ChevronRight size={13} />
        </button>
      )}
      <RunList id={id} files={files} />
      <details open>
        <summary>{t.turns}</summary>
        <TicketList id={id} />
      </details>
      <details>
        <summary>{zhCN.studio.agentRight.filesSection}</summary>
        <input placeholder={t.filter} value={query} onChange={(e) => set(e.target.value)} />
        {files
          .filter((f) => f.toLowerCase().includes(query.toLowerCase()))
          .slice(0, 100)
          .map((f) => (
            <button key={f} title={f} onClick={() => open(f)}>
              <FileText size={13} />
              <span>{f.split("/").at(-1)}</span>
            </button>
          ))}
      </details>
    </aside>
  );
}

function Goals({
  work,
  initial,
  clear,
  files,
}: {
  work: WorkInfo;
  initial: string | null;
  clear: () => void;
  files: string[];
}) {
  const { workOverviews, createRun, loading, setAgentStageView } = useHarnessStore();
  const [goal, set] = useState(initial ?? "");
  const [output, spec] = useState("");
  const [selected, choose] = useState<string[]>([]);
  const { studio } = useHarnessStore();
  const people = buildParticipantOptions(studio, workOverviews[work.id], work.id).filter(
    (o) => o.kind === "assignment",
  );
  const members = selected.flatMap((id) => people.filter((p) => p.id === id));
  return (
    <>
      <FolioWorkflowStrip
        workId={work.id}
        readOnly={work.read_only}
        onOpenRoleWorkbench={() => setAgentStageView("roles")}
      />
      {!work.read_only && (
        <details open={initial !== null} className="wb-block">
          <summary>
            <Plus size={14} />
            {t.newGoal}
          </summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void createRun(
                work.id,
                goal.trim() + "\n" + t.output + " · " + output.trim(),
                members.map((p, i) => ({
                  step_key: "step-" + i,
                  title: p.name + " · " + p.subtitle,
                  work_role_id: p.roleId ?? null,
                  assignment_id: p.assignmentId ?? null,
                })),
              ).then(() => {
                if (!useHarnessStore.getState().error) {
                  set("");
                  spec("");
                  choose([]);
                  clear();
                }
              });
            }}
          >
            <textarea
              required
              value={goal}
              placeholder={t.goal}
              onChange={(e) => set(e.target.value)}
            />
            <input
              required
              value={output}
              placeholder={t.output}
              onChange={(e) => spec(e.target.value)}
            />
            <div className="wb-controls">
              {people.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={selected.includes(p.id)}
                  onClick={() =>
                    choose((xs) =>
                      xs.includes(p.id) ? xs.filter((x) => x !== p.id) : [...xs, p.id],
                    )
                  }
                >
                  {p.name} · {p.roleName}
                </button>
              ))}
              {!people.length && (
                <button type="button" onClick={() => setAgentStageView("roles")}>
                  {t.newRole}
                </button>
              )}
            </div>
            <button
              className="wb-primary"
              disabled={loading || !goal.trim() || !output.trim() || !members.length}
            >
              {t.confirm}
            </button>
          </form>
        </details>
      )}
      <RunList id={work.id} local files={files} />
    </>
  );
}

function SkillActions({
  skillId,
  skillRevision,
  enabled,
  id,
  remote,
}: {
  skillId: string;
  skillRevision: number;
  enabled: boolean;
  id: string;
  remote: boolean;
}) {
  const [body, show] = useState("");
  const toggleStudioSkill = useHarnessStore((s) => s.toggleStudioSkill);
  const bindSkillToWork = useHarnessStore((s) => s.bindSkillToWork);
  const loading = useHarnessStore((s) => s.loading);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {enabled && (
        <details
          onToggle={(e) => {
            if (e.currentTarget.open)
              void studioSkillBody(skillId)
                .then(show)
                .catch(() => show(t.unavailable));
          }}
        >
          <summary>{t.body}</summary>
          <pre className="selectable">{body}</pre>
        </details>
      )}
      <button
        type="button"
        disabled={loading}
        onClick={() => void toggleStudioSkill(skillId, !enabled)}
      >
        {enabled ? t.skillToggleOff : t.skillToggleOn}
      </button>
      {enabled && (
        <button
          type="button"
          disabled={remote}
          onClick={() => pick(id, "agent", undefined, undefined, undefined, skillId)}
        >
          {t.useSkill}
        </button>
      )}
      {enabled && !remote && id !== studioId && (
        <button
          type="button"
          disabled={loading}
          onClick={() => void bindSkillToWork(id, skillId, skillRevision, "work", id)}
        >
          {t.skillBindBook}
        </button>
      )}
    </div>
  );
}

function Library({ id, view, remote }: { id: string; view: AgentStageView; remote: boolean }) {
  const h = useHarnessStore();
  const people = h.studio?.assistants ?? [];
  const [query, filter] = useState("");
  const [edit, setEdit] = useState<string | null>(null);
  const [createKind, setCreateKind] = useState<"assistant" | "role_template" | "skill">(
    view === "skills" ? "skill" : "assistant",
  );
  const [name, setName] = useState("");
  const [body, write] = useState("");
  const [description, describe] = useState("");
  const [owner, setOwner] = useState("");
  const [memScope, setMemScope] = useState<
    "author" | "assistant" | "work" | "work_role" | "assignment" | "goal" | "thread"
  >("author");

  const loadRoleTemplates = useHarnessStore((s) => s.loadRoleTemplates);

  useEffect(() => {
    if (view === "team") {
      void loadRoleTemplates();
    }
  }, [view, loadRoleTemplates]);

  const memory = view === "memory",
    team = view === "team";
  const label = memory ? t.note : team ? t.createAssistant : t.createSkill;
  const rows = team
    ? people.map((p) => ({
        id: p.id,
        title: p.display_name,
        body: p.personal_instructions,
        meta: t.studioMember,
        enabled: true,
        revision: 1,
        status: p.status,
      }))
    : memory
      ? (h.studio?.memories ?? [])
          .filter((m) => m.status !== "forgotten")
          .map((m) => ({
            id: m.id,
            title: m.topic,
            body: m.statement,
            meta: `${t.memoryLayers[m.scope_kind as keyof typeof t.memoryLayers] ?? m.scope_kind} · ${
              people.find((a) => a.id === m.owner_id)?.display_name ?? t.global
            } · ${m.status}`,
            enabled: m.status === "active",
            revision: m.revision,
            status: m.status,
          }))
      : (h.studio?.skills ?? []).map((s) => ({
          id: s.id,
          title: s.name,
          body: s.description,
          meta: `${s.command_slug ? "/" + s.command_slug : s.source_kind} · v${s.revision}${s.enabled ? "" : " · 已停用"}`,
          enabled: s.enabled,
          revision: s.revision,
          status: s.enabled ? "active" : "disabled",
        }));

  function begin(
    key: string | null,
    title = "",
    content = "",
    kind: "assistant" | "role_template" | "skill" = view === "skills" ? "skill" : "assistant",
  ) {
    setCreateKind(kind);
    setName(title);
    write(content);
    describe("");
    setEdit(key);
  }

  async function save() {
    if (team && createKind === "role_template") {
      await h.addRoleTemplate(
        name,
        "standard",
        description || name,
        body,
        description || "结构化交付",
      );
    } else if (team) {
      if (edit) await h.editAssistant(edit, name, body);
      else await h.addAssistant(name, body);
    } else if (memory) {
      if (memScope === "author" || memScope === "assistant") {
        await h.addStudioMemory(
          memScope === "assistant" && owner ? "assistant" : "author",
          memScope === "assistant" && owner ? owner : h.studio?.studio_id || "",
          name,
          body,
        );
      } else if (id !== studioId && !remote) {
        await h.saveWorkMemory(id, memScope, owner || id, name, body, "active", null);
      }
    } else {
      await h.addStudioSkill(name, description, body, null);
    }
    if (!useHarnessStore.getState().error) begin(null);
  }

  const matches = rows.filter((r) =>
    (r.title + r.body + r.meta).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const atlasPreview = edit !== null && !memory ? buildAtlasAssetPreview(createKind, name) : null;

  return (
    <>
      <div className="wb-filter">
        <label>
          <Search size={14} />
          <input value={query} placeholder={t.filter} onChange={(e) => filter(e.target.value)} />
        </label>
        <button
          className="wb-primary"
          onClick={() => begin("", "", "", view === "skills" ? "skill" : "assistant")}
        >
          <Plus size={14} />
          {label}
        </button>
        {team && (
          <button onClick={() => begin("", "", "", "role_template")}>
            <Sparkles size={14} />
            {t.atlasCreateRoleTemplate}
          </button>
        )}
      </div>

      {edit !== null && (
        <form
          className="wb-block"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {memory && (
            <div className="flex flex-wrap gap-2">
              <select
                aria-label={t.memoryOwner}
                value={memScope}
                onChange={(e) => {
                  const next = e.target.value as typeof memScope;
                  setMemScope(next);
                  setOwner("");
                }}
              >
                <option value="author">{t.memoryLayers.author}</option>
                <option value="assistant">{t.memoryLayers.assistant}</option>
                {id !== studioId && !remote && (
                  <>
                    <option value="work">{t.memoryLayers.work}</option>
                    <option value="work_role">{t.memoryLayers.work_role}</option>
                    <option value="assignment">{t.memoryLayers.assignment}</option>
                    <option value="goal">{t.memoryLayers.goal}</option>
                    <option value="thread">{t.memoryLayers.thread}</option>
                  </>
                )}
              </select>
              {memScope === "assistant" && (
                <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">{t.global}</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.display_name}
                    </option>
                  ))}
                </select>
              )}
              {memScope === "work_role" && id !== studioId && (
                <select
                  aria-label={t.memoryLayers.work_role}
                  required
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                >
                  <option value="">{t.memoryLayers.work_role}</option>
                  {(h.workOverviews[id]?.roles ?? [])
                    .filter((r) => r.status === "active")
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                </select>
              )}
              {memScope === "assignment" && id !== studioId && (
                <select
                  aria-label={t.memoryLayers.assignment}
                  required
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                >
                  <option value="">{t.memoryLayers.assignment}</option>
                  {(h.workOverviews[id]?.assignments ?? [])
                    .filter((a) => a.status === "active")
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.display_alias || a.slot_key}
                      </option>
                    ))}
                </select>
              )}
              {memScope === "goal" && id !== studioId && (
                <select
                  aria-label={t.memoryLayers.goal}
                  required
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                >
                  <option value="">{t.memoryLayers.goal}</option>
                  {(h.workOverviews[id]?.runs ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.goal_text}
                    </option>
                  ))}
                </select>
              )}
              {memScope === "thread" && id !== studioId && (
                <select
                  aria-label={t.memoryLayers.thread}
                  required
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                >
                  <option value="">{t.memoryLayers.thread}</option>
                  {Object.values(useDesk.getState().tickets)
                    .filter((tk) => tk.req.workId === id)
                    .map((tk) => (
                      <option key={tk.req.id} value={tk.req.id}>
                        {tk.title || tk.goal || tk.req.id}
                      </option>
                    ))}
                </select>
              )}
            </div>
          )}
          <input
            required
            placeholder={
              memory
                ? t.topic
                : createKind === "role_template"
                  ? zhCN.harness.roleWorkbench.fields.roleName
                  : team
                    ? t.personName
                    : t.skillName
            }
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {((!team && !memory) || createKind === "role_template") && (
            <input
              required
              placeholder={
                createKind === "role_template"
                  ? zhCN.harness.roleWorkbench.fields.roleResp
                  : t.description
              }
              value={description}
              onChange={(e) => describe(e.target.value)}
            />
          )}
          <textarea
            rows={5}
            placeholder={memory ? t.note : team ? t.voice : t.body}
            value={body}
            onChange={(e) => write(e.target.value)}
          />
          {atlasPreview && (
            <div
              className="rounded border border-line bg-surface/80 p-2.5 text-[12px]"
              data-atlas-preview=""
            >
              <strong>
                <ShieldCheck size={13} /> {t.atlasPreviewTitle} · {atlasPreview.title}
              </strong>
              <p className="mt-1 text-ink-soft">{atlasPreview.scopeLabel}</p>
              <p className="text-ink-soft">{atlasPreview.inputsOutputs}</p>
              <p className="text-ink-faint">{atlasPreview.permissionDeclaration}</p>
            </div>
          )}
          <div className="wb-controls">
            <button type="button" onClick={() => begin(null)}>
              {t.cancel}
            </button>
            <button
              className="wb-primary"
              disabled={!name.trim() || (!team && !body.trim()) || h.loading}
            >
              {t.save}
            </button>
          </div>
        </form>
      )}

      <div className="wb-library">
        {matches.map((r) => (
          <article key={r.id}>
            <i>{r.title.slice(0, 1)}</i>
            <div>
              <strong>{r.title}</strong>
              <small>{r.meta}</small>
              <p>{r.body}</p>
            </div>
            {view === "skills" && (
              <SkillActions
                id={id}
                skillId={r.id}
                skillRevision={r.revision}
                enabled={r.enabled}
                remote={remote}
              />
            )}
            {team && (
              <>
                <button title={t.edit} onClick={() => begin(r.id, r.title, r.body, "assistant")}>
                  <Pencil size={14} />
                </button>
                <button
                  disabled={remote}
                  title={remote ? t.other : t.ask}
                  onClick={() => pick(id, "agent", "assistant:" + r.id)}
                >
                  {t.ask}
                </button>
              </>
            )}
            {memory && (
              <div className="flex flex-wrap gap-1">
                {r.status !== "active" && (
                  <button
                    disabled={h.loading}
                    onClick={() => void h.updateMemoryStatus("studio", null, r.id, "active")}
                  >
                    {t.memoryAdopt}
                  </button>
                )}
                {r.status === "active" && (
                  <button
                    disabled={h.loading}
                    onClick={() => void h.updateMemoryStatus("studio", null, r.id, "excluded")}
                  >
                    {t.memoryExclude}
                  </button>
                )}
                <button
                  disabled={h.loading}
                  onClick={() => {
                    if (window.confirm(t.forget + " · " + r.title + "?"))
                      void h.forgetStudioMemory(r.id);
                  }}
                >
                  {t.forget}
                </button>
              </div>
            )}
          </article>
        ))}
        {!matches.length && <p>{query ? t.noResults : team ? t.noPeople : t.noHistory}</p>}
      </div>

      {team && h.roleTemplates.length > 0 && (
        <section className="mt-4">
          <h3>{t.atlasRoleTemplatesTitle}</h3>
          <div className="wb-library">
            {h.roleTemplates.map((tpl) => (
              <article key={tpl.id}>
                <i>{tpl.name.slice(0, 1)}</i>
                <div>
                  <strong>{tpl.name}</strong>
                  <small>
                    {tpl.source} · v{tpl.revision}
                  </small>
                  <p>{tpl.responsibilities}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {view === "skills" && (
        <section className="mt-4" data-builtin-guides="">
          <h3>{t.folioGuidesTitle}</h3>
          <div className="wb-library">
            {BUILTIN_HARNESS_GUIDES.map((g) => (
              <article key={g.id}>
                <i>指</i>
                <div>
                  <strong>{g.name}</strong>
                  <small>{g.category}</small>
                  <p>{g.description}</p>
                  <details>
                    <summary>{t.body}</summary>
                    <pre className="selectable whitespace-pre-wrap">{g.body}</pre>
                  </details>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {(memory || view === "skills") && id !== studioId && (
        <>
          <h3>{t.book}</h3>
          {memory
            ? h.workOverviews[id]?.memories
                .filter((m) => m.status !== "forgotten")
                .map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 py-1 text-[12.5px]"
                  >
                    <span>
                      <strong>
                        [
                        {t.memoryLayers[m.scope_kind as keyof typeof t.memoryLayers] ??
                          m.scope_kind}
                        ]
                      </strong>{" "}
                      {m.topic} · {m.statement} <small>({m.status})</small>
                    </span>
                    {!remote && (
                      <div className="flex gap-1">
                        {m.status !== "active" && (
                          <button
                            disabled={h.loading}
                            onClick={() => void h.updateMemoryStatus("work", id, m.id, "active")}
                          >
                            {t.memoryAdopt}
                          </button>
                        )}
                        <button
                          disabled={h.loading}
                          onClick={() => void h.updateMemoryStatus("work", id, m.id, "forgotten")}
                        >
                          {t.forget}
                        </button>
                      </div>
                    )}
                  </div>
                ))
            : h.workOverviews[id]?.skill_bindings.map((s) => (
                <p key={s.id}>
                  {s.name} · {s.description}（{s.trigger_mode}）
                </p>
              ))}
        </>
      )}
    </>
  );
}

export function MigrationPanel({ work }: { work: WorkInfo }) {
  const {
    migrationPreview,
    migrationRunsByWork,
    lastMigrationResult,
    loading,
    previewMigration,
    executeMigration,
    rollbackMigration,
    loadMigrationRuns,
  } = useHarnessStore();
  const [notice, setNotice] = useState("");
  const runs = migrationRunsByWork[work.id] ?? [];

  useEffect(() => {
    void loadMigrationRuns(work.id);
  }, [work.id, loadMigrationRuns]);

  return (
    <section className="wb-block mt-4 space-y-2 text-[12.5px]" data-legacy-migration-panel="">
      <strong>{th.assets.migrationHeading}</strong>
      <div className="wb-controls">
        <button type="button" disabled={loading} onClick={() => void previewMigration()}>
          {th.assets.previewMigrationBtn}
        </button>
        {!work.read_only && (
          <button
            type="button"
            className="wb-primary"
            disabled={loading}
            onClick={() =>
              void executeMigration(work.id).then((res) => {
                if (res) {
                  setNotice(
                    t.migrationDone(
                      res.markdown_files_verified,
                      res.roles_migrated,
                      res.decisions_migrated,
                      res.deduplicated,
                    ),
                  );
                }
              })
            }
          >
            {t.migrationExecuteBtn}
          </button>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {migrationPreview && migrationPreview.work_id === work.id && (
        <p className="text-ink-soft">
          预览：Markdown {migrationPreview.markdown_file_count} 篇 · 旧人格{" "}
          {migrationPreview.legacy_profile_count} · 旧技能 {migrationPreview.legacy_skill_count} ·
          旧会话 {migrationPreview.legacy_conversation_count} · 旧决定{" "}
          {migrationPreview.legacy_decision_count} · 待审记忆 {migrationPreview.review_item_count}
        </p>
      )}
      {lastMigrationResult && lastMigrationResult.work_id === work.id && (
        <p className="text-ink-soft">
          批次 {lastMigrationResult.migration_id} · 已验证{" "}
          {lastMigrationResult.markdown_files_verified} 篇 Markdown 零字节改动 · 迁入决定{" "}
          {lastMigrationResult.decisions_migrated} 条
          {lastMigrationResult.backup_checkpoint_id
            ? ` · 迁移前快照 ${lastMigrationResult.backup_checkpoint_id}`
            : ""}
        </p>
      )}
      {runs.length > 0 && (
        <div className="space-y-1">
          {runs.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-2">
              <span>
                {r.id} · {r.status} · 待审 {r.review_item_count}
              </span>
              {r.status === "completed" && !work.read_only && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() =>
                    void rollbackMigration(work.id, r.id).then(() =>
                      setNotice(t.migrationRolledBack),
                    )
                  }
                >
                  <RotateCcw size={12} /> {t.migrationRollbackBtn}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const LEGACY_AREAS = [
  "preference",
  "manuscript",
  "outline",
  "entry",
  "board",
  "guide",
] as const;
type LegacyAreaKey = (typeof LEGACY_AREAS)[number];

type LegacyArchiveEntry = {
  area: LegacyAreaKey;
  summary: AgentSessionSummary;
};

type LegacyLoadedSession = {
  area: LegacyAreaKey;
  summary: AgentSessionSummary;
  messages: AgentMessage[];
  oldestSeq: number;
  hasMore: boolean;
  totalMessages: number;
};

export function LegacyConversationsArchive({ workId }: { workId: string }) {
  const [open, setOpen] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState("");
  const [entries, setEntries] = useState<LegacyArchiveEntry[] | null>(null);
  const [active, setActive] = useState<LegacyLoadedSession | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  async function loadAll() {
    setLoadingList(true);
    setListError("");
    try {
      const grouped = await Promise.all(
        LEGACY_AREAS.map(async (area) => {
          const items = await agentListSessions(workId, area);
          return items.map((summary) => ({ area, summary }));
        }),
      );
      const merged = grouped
        .flat()
        .sort((a, b) => b.summary.updated_at.localeCompare(a.summary.updated_at));
      setEntries(merged);
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingList(false);
    }
  }

  async function openSession(entry: LegacyArchiveEntry) {
    setLoadingSession(true);
    setListError("");
    try {
      const loaded = await agentLoadSession(workId, entry.area, entry.summary.id);
      setActive({
        area: entry.area,
        summary: loaded.summary,
        messages: loaded.messages,
        oldestSeq: loaded.oldest_seq ?? 0,
        hasMore: Boolean(loaded.has_more),
        totalMessages: loaded.total_messages ?? loaded.messages.length,
      });
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingSession(false);
    }
  }

  async function loadOlder() {
    if (!active || !active.hasMore || loadingMore) return;
    setLoadingMore(true);
    setListError("");
    try {
      const page = await agentLoadSessionMessages(
        workId,
        active.area,
        active.summary.id,
        active.oldestSeq,
      );
      setActive((prev) =>
        prev && prev.summary.id === active.summary.id
          ? {
              ...prev,
              messages: [...page.messages, ...prev.messages],
              oldestSeq: page.oldest_seq,
              hasMore: page.has_more,
              totalMessages: page.total_messages,
            }
          : prev,
      );
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="wb-block mt-4 space-y-2 text-[12.5px]" data-legacy-history-archive="">
      <div className="wb-controls">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next && entries === null && !loadingList) {
              void loadAll();
            }
          }}
        >
          {open ? t.legacyHistoryToggleClose : t.legacyHistoryToggleOpen}
        </button>
      </div>
      {open && (
        <div className="space-y-2">
          <p className="text-ink-soft">{t.legacyHistoryHint}</p>
          {listError && <p role="alert">{listError}</p>}
          {loadingList && <p className="text-ink-faint">{t.legacyHistoryLoading}</p>}
          {!loadingList && entries && entries.length === 0 && (
            <p className="text-ink-faint">{t.legacyHistoryEmpty}</p>
          )}
          {entries && entries.length > 0 && (
            <div className="wb-list">
              {entries.map((entry) => {
                const selected =
                  active?.area === entry.area && active.summary.id === entry.summary.id;
                return (
                  <button
                    key={`${entry.area}:${entry.summary.id}`}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => void openSession(entry)}
                  >
                    <span>
                      <b>{entry.summary.title || entry.summary.id}</b>
                      <small>
                        {t.legacyHistoryAreas[entry.area]} · {entry.summary.updated_at}
                      </small>
                    </span>
                    <small>{entry.summary.archived ? "已归档" : "只读"}</small>
                  </button>
                );
              })}
            </div>
          )}
          {loadingSession && <p className="text-ink-faint">{t.legacyHistoryLoading}</p>}
          {active && !loadingSession && (
            <div
              className="space-y-2 rounded-lg border border-line bg-bg/60 p-3"
              data-legacy-session-detail=""
            >
              <div className="flex items-center justify-between gap-2">
                <strong>
                  {active.summary.title || active.summary.id} ·{" "}
                  {t.legacyHistoryAreas[active.area]}
                </strong>
                <small className="text-ink-faint">共 {active.totalMessages} 条</small>
              </div>
              {active.hasMore && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadOlder()}
                >
                  {t.legacyHistoryLoadMore}
                </button>
              )}
              {active.messages.length === 0 ? (
                <p className="text-ink-faint">{t.legacyHistoryMessagesEmpty}</p>
              ) : (
                <div className="space-y-2">
                  {active.messages.map((msg, idx) => (
                    <article
                      key={`${active.summary.id}:${idx}`}
                      className="rounded border border-line bg-surface px-2.5 py-2"
                    >
                      <small className="block text-[11px] text-ink-faint">
                        {msg.role === "user"
                          ? "作者"
                          : msg.role === "assistant"
                            ? t.legacyHistoryAreas[active.area]
                            : "记录"}
                      </small>
                      <p className="mt-1 whitespace-pre-wrap break-words text-[12px] text-ink">
                        {msg.content}
                      </p>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function InboxPage({
  works,
  onJumpToTicket,
  onOpenGoal,
}: {
  works: AgentTargetWork[];
  onJumpToTicket: (workId: string, ticketId: string, target?: AgentTargetWork) => void;
  onOpenGoal: (workId: string, target?: AgentTargetWork) => void;
}) {
  const tr = zhCN.harness.r3;
  const tickets = useDesk((s) => s.tickets);
  const workOverviews = useHarnessStore((s) => s.workOverviews);
  const go = useHarnessStore((s) => s.setAgentStageView);

  type InboxEntry = {
    key: string;
    workId: string;
    workTitle: string;
    badge: string;
    tone: "approval" | "reconcile" | "change" | "candidate" | "question";
    title: string;
    detail: string;
    action: () => void;
  };

  const bookMap = new Map(works.map((w) => [w.workId, w]));
  const items: InboxEntry[] = [];

  for (const j of Object.values(tickets)) {
    if (j.visibility !== "normal") continue;
    const book = bookMap.get(j.req.workId);
    const workTitle = j.req.workId === studioId ? tr.freeTalkSection : (book?.title ?? j.req.workId);
    const topicName = j.title || j.goal || j.draft || t.intents[j.req.intent];

    if (j.state === "approval" || j.state === "waiting") {
      items.push({
        key: `apr-${j.req.id}`,
        workId: j.req.workId,
        workTitle,
        badge: tr.inboxApproval,
        tone: "approval",
        title: topicName,
        detail: j.pendingApproval?.argsSummary ?? t.waiting,
        action: () => onJumpToTicket(j.req.workId, j.req.id, book),
      });
    }
    for (const c of j.pendingChanges) {
      if (c.status === "reconciling") {
        items.push({
          key: `rec-${j.req.id}-${c.change.id}`,
          workId: j.req.workId,
          workTitle,
          badge: tr.inboxReconcile,
          tone: "reconcile",
          title: c.change.path,
          detail: topicName,
          action: () => onJumpToTicket(j.req.workId, j.req.id, book),
        });
      } else if (c.status === "pending") {
        items.push({
          key: `chg-${j.req.id}-${c.change.id}`,
          workId: j.req.workId,
          workTitle,
          badge: tr.inboxChange,
          tone: "change",
          title: c.change.path,
          detail: topicName,
          action: () => onJumpToTicket(j.req.workId, j.req.id, book),
        });
      }
    }
    for (const d of j.deliveries) {
      if ((d.kind === "rewrite" || d.kind === "continue") && d.status === "ready") {
        items.push({
          key: `cand-${j.req.id}-${d.id}`,
          workId: j.req.workId,
          workTitle,
          badge: tr.inboxCandidate,
          tone: "candidate",
          title: d.path ?? topicName,
          detail: `${d.by} · ${topicName}`,
          action: () => onJumpToTicket(j.req.workId, j.req.id, book),
        });
      }
    }
  }

  for (const [workId, overview] of Object.entries(workOverviews)) {
    const book = bookMap.get(workId);
    const workTitle = book?.title ?? workId;
    for (const run of overview.runs) {
      for (const q of run.open_questions) {
        if (q.status !== "open") continue;
        items.push({
          key: `oq-${workId}-${q.id}`,
          workId,
          workTitle,
          badge: tr.inboxQuestion,
          tone: "question",
          title: q.prompt,
          detail: run.goal_text,
          action: () => onOpenGoal(workId, book),
        });
      }
    }
  }

  const grouped = new Map<string, { title: string; entries: InboxEntry[] }>();
  for (const entry of items) {
    const existing = grouped.get(entry.workId);
    if (existing) existing.entries.push(entry);
    else grouped.set(entry.workId, { title: entry.workTitle, entries: [entry] });
  }

  return (
    <main className="wb-page" data-inbox-page="">
      <div>
        <header>
          <div>
            <small>{tr.inboxSubtitle}</small>
            <h1>{tr.inboxLabel}</h1>
          </div>
          <button type="button" onClick={() => go("chat")}>
            <Users size={15} />
            {t.pages.chat}
          </button>
        </header>

        {grouped.size === 0 ? (
          <div className="wb-inbox-empty">
            <Inbox size={26} />
            <p>{tr.inboxEmpty}</p>
          </div>
        ) : (
          <div className="wb-inbox-groups">
            {[...grouped.entries()].map(([workId, group]) => (
              <section key={workId} className="wb-inbox-group">
                <h3>
                  <BookOpen size={13} />
                  <span>{group.title}</span>
                  <small>{group.entries.length}</small>
                </h3>
                <div className="wb-list">
                  {group.entries.map((entry) => (
                    <button key={entry.key} type="button" onClick={entry.action}>
                      <span className="wb-inbox-icon">
                        {entry.tone === "reconcile" ? (
                          <AlertTriangle size={14} />
                        ) : entry.tone === "question" ? (
                          <HelpCircle size={14} />
                        ) : entry.tone === "approval" ? (
                          <ShieldCheck size={14} />
                        ) : (
                          <FileText size={14} />
                        )}
                      </span>
                      <span>
                        <b>{entry.title}</b>
                        <small>{entry.detail}</small>
                      </span>
                      <em className={`wb-status-pill is-${entry.tone}`}>{entry.badge}</em>
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

export function WorkbenchPage({
  view,
  work,
  id,
  files,
  open,
  seed,
  initial,
  clear,
}: {
  initial: string | null;
  clear: () => void;
  view: AgentStageView;
  work: WorkInfo | null;
  id: string;
  files: string[];
  open: (path: string) => void;
  seed: { text: string; path: string | null } | null;
}) {
  const { error, workOverviews, agentTargetWork, setAgentStageView: go } = useHarnessStore();
  const global = ["team", "skills", "memory"].includes(view);
  const remote = id !== studioId && work?.id !== id;
  return (
    <main className="wb-page">
      <div>
        <header>
          <div>
            <small>{global ? t.noWork : (agentTargetWork?.title ?? t.noWork)}</small>
            <h1>{t.pages[view]}</h1>
          </div>
          <button onClick={() => go("chat")}>
            <Users size={15} />
            {t.pages.chat}
          </button>
        </header>
        {error && view !== "forge" && <p role="alert">{error}</p>}
        {global ? (
          <Library remote={remote} view={view} id={id} />
        ) : view === "records" ? (
          <>
            {id !== studioId && <RunList id={id} local={!remote} files={files} />}
            <TicketList id={id} records />
            {work && !remote && <LegacyConversationsArchive workId={work.id} />}
          </>
        ) : remote ? (
          <>
            <p>{t.other}</p>
            <RunList id={id} />
            <TicketList id={id} />
          </>
        ) : !work ? (
          <p>{t.noBook}</p>
        ) : view === "tasks" ? (
          <>
            <Goals work={work} initial={initial} clear={clear} files={files} />
            <h3>{t.local}</h3>
            <TicketList id={id} />
          </>
        ) : view === "forge" ? (
          <>
            <div className="wb-plugins">
              {workOverviews[work.id]?.forge_plugins.map((p) => (
                <article key={p.plugin_id}>
                  <BookOpen size={18} />
                  <strong>{p.name}</strong>
                  <small>v{p.version}</small>
                  <p>{p.description}</p>
                </article>
              ))}
            </div>
            <ForgeInspector
              workId={work.id}
              files={files}
              readOnly={work.read_only}
              openFile={open}
              seed={seed?.text ?? ""}
              seedPath={seed?.path ?? null}
              ask={(text) => pick(id, "forge", undefined, text)}
            />
            <MigrationPanel work={work} />
          </>
        ) : null}
      </div>
    </main>
  );
}

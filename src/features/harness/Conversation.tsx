import { HarnessBranches } from "../agent/PapyrusPanel";
import { nextIndex } from "./attempts";
import { modelOptions } from "./model-options";
import { suggestOrganization, type Organization } from "../agent/organize";
import { OrganizePanel } from "../agent/organize-panel";
import type { WorkFolder, OrganizeMove } from "../../ipc/client";
import { HarnessComposer } from "./HarnessComposer";
import { History, Question, Plan } from "./chat-panels";
import { Clock, Ellipsis } from "lucide-react";
import { useEditorStore } from "../editor/store";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Expand,
  FileText,
  MessagesSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentProposeChange,
  type MessageAttachment,
  type AgentEffort,
  getAgentSettings,
  type AgentSettingsStatus,
  type AgentChange,
} from "../../ipc/client";
import type { AgentPermission } from "../agent/types";
import { readPermission, savePermission, useAgentPermissions } from "../agent/permissions";
import { MessageMarkdown } from "../agent/message-markdown";
import { ContextWindowPopover } from "../agent/context-window-popover";
import { computeContextBreakdown, emptyTelemetry, recordStepMetrics } from "../agent/context";
import { agentSettingsChanged } from "../agent/settings-events";
import { pick, directRequest, repeatRequest } from "./desk-actions";
import { buildParticipantOptions } from "./interaction-state";
import {
  advance,
  compactDeskTicket,
  confirmDeskChange,
  decideToolApproval,
  discardDeskChange,
  halt,
  parseSlashPacket,
  reconcileDeskTicketWrites,
  stopBranch,
  stricterPermission,
  studioId,
  useDesk,
  type Ticket,
} from "./desk-run";
import { openSettingsDialogEvent } from "../settings/settings-controls";
import { buildFolioProactivePlan } from "./folio-protocol";
import { useDraggableFloat } from "./use-draggable-float";
import { resolveEffectiveHarnessPref, useHarnessStore } from "./store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

const t = zhCN.desk;

type Props = {
  workId: string;
  title: string;
  files: string[];
  path: string | null;
  editor: boolean;
  readOnly: boolean;
  modelSettings: () => void;
  folders: WorkFolder[];
  organize: (moves: OrganizeMove[]) => Promise<void>;
  expand: () => void;
  closePanel?: () => void;
  navigate: (
    path: string,
    line?: number,
  ) => Promise<{ opened: boolean; error?: string | undefined }>;
  area: (path: string) => WorkspaceArea;
  apply: (
    area: WorkspaceArea,
    p: AgentChange,
    signal?: AbortSignal,
    changeSetId?: string,
  ) => Promise<void>;
  goal: (text: string) => void;
  forge: (title: string, path: string | null) => void;
};

function Candidate({ item, index, area }: { item: Ticket; index: number; area: WorkspaceArea }) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const d = item.deliveries[index]!;
  const stale = useEditorStore(
    (s) => s.activePath === d.path && (s.dirty || s.baseHash !== d.hash),
  );
  if (!d.path || !d.hash || !d.original || d.status === "proposed") return null;
  if (stale || d.status === "stale") return <small>{t.staleReference}</small>;
  async function preview() {
    if (!d.path || !d.hash || busy) return;
    wait(true);
    const { patch } = useDesk.getState();
    try {
      const change = await agentProposeChange(item.req.workId, area, {
        kind: "patch",
        path: d.path,
        base_hash: d.hash,
        edits: [
          {
            old_text: d.original,
            new_text: d.kind === "rewrite" ? d.text : d.original + "\n\n" + d.text,
          },
        ],
      });
      const now = useDesk.getState().tickets[item.req.id];
      if (!now) return;
      patch(item.req.id, {
        deliveries: now.deliveries.map((v) => (v.id === d.id ? { ...v, status: "proposed" } : v)),
        pendingChanges: [
          ...now.pendingChanges,
          {
            change,
            area,
            baseHash: d.hash,
            toolCallId: d.id,
            toolName: "propose_patch",
            status: "pending",
          },
        ],
      });
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div>
      <button disabled={busy} onClick={() => void preview()}>
        {t.preview} · {d.by}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function HarnessChatView(props: Props) {
  const topic = useDesk((s) => s.current[props.workId]);
  return <Topic key={topic || props.workId} {...props} />;
}
function Topic({
  workId,
  title,
  files,
  path,
  editor,
  readOnly,
  modelSettings,
  expand,
  closePanel,
  navigate,
  folders,
  organize,
  area,
  apply,
  forge,
  goal,
}: Props) {
  const {
    studio,
    workOverviews,
    studioPrefs,
    bookPrefsByWork,
    addAssistant,
    staffRoleIdempotent,
    createRun,
  } = useHarnessStore();
  const { tickets, current, open, select, patch } = useDesk();
  const permEntries = useAgentPermissions((s) => s.entries);
  const id = current[workId] ?? "";
  const item = tickets[id];
  const req = item?.req;
  const [providers, load] = useState<AgentSettingsStatus[]>([]);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const organizer = useRef<AbortController | null>(null);
  useEffect(() => () => organizer.current?.abort(), []);
  const [panel, setPanel] = useState("");
  const chatCard = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest(".hc-history, .wb-heading");
      if (!target || !chatCard.current?.contains(target)) setPanel("");
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPanel("");
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [panel]);
  const [person, setPerson] = useState("");
  const settingsKey = id || workId;
  const prefs = useDesk((s) => s.composer[settingsKey]);
  const choice = prefs?.key;
  function choose(key: string, effort: AgentEffort) {
    useDesk.setState((s) => ({
      composer: { ...s.composer, [settingsKey]: { ...s.composer[settingsKey], key, effort } },
    }));
  }
  const attachments = item?.attachments ?? prefs?.attachments ?? [];
  function attach(v: MessageAttachment[]) {
    if (id) patch(id, { attachments: v });
    else
      useDesk.setState((s) => ({
        composer: { ...s.composer, [settingsKey]: { ...s.composer[settingsKey], attachments: v } },
      }));
  }
  const [compacting, setCompacting] = useState(false);
  const [compactNotice, setCompactNotice] = useState("");
  const [reconciling, setReconciling] = useState(false);
  const [reconcileNotice, setReconcileNotice] = useState("");
  const [folioBusy, setFolioBusy] = useState(false);
  const [folioNotice, setFolioNotice] = useState("");
  const [confirmedFormerId, setConfirmedFormerId] = useState<string | null>(null);
  const draft = useDesk((s) => s.drafts[workId] ?? "");
  function write(text: string) {
    useDesk.setState((s) => ({ drafts: { ...s.drafts, [workId]: text } }));
  }
  const [skill, setSkill] = useState("");

  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    let live = true;
    function refresh() {
      void getAgentSettings()
        .then((ps) => {
          if (live) load(ps.filter((p) => !p.settings.disabled));
        })
        .catch(() => {});
    }
    refresh();
    window.addEventListener(agentSettingsChanged, refresh);
    return () => {
      live = false;
      window.removeEventListener(agentSettingsChanged, refresh);
    };
  }, []);
  useEffect(() => {
    follow.current = true;
  }, [id]);
  useEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [item?.stream, item?.reasoning, item?.turns, item?.state, item?.toolTrace.length]);

  const members = buildParticipantOptions(studio, workOverviews[workId], workId);
  const chiefRole = workOverviews[workId]?.roles.find(
    (r) => r.kind === "editor_in_chief" && r.status === "active",
  );
  const chief = chiefRole ? members.find((o) => o.roleId === chiefRole.id) : undefined;
  const defaultId =
    studio?.default_assistant_id ?? studio?.assistants.find((a) => a.status === "active")?.id;
  const def =
    members.find((o) => o.id === person) ??
    chief ??
    members.find((o) => o.kind === "assistant" && o.assistantId === defaultId);
  const options = modelOptions(providers);
  const selected = choice
    ? options.find((o) => o.key === choice)
    : item?.route
      ? options.find(
          (o) =>
            o.route.provider_id === item.route?.provider_id &&
            o.route.endpoint === item.route.endpoint &&
            o.route.model === item.route.model,
        )
      : item?.restored
        ? undefined
        : (options.find((o) => o.ready && o.preferred) ?? options.find((o) => o.ready));
  const effort = prefs?.effort ?? item?.route?.effort;
  const model =
    selected && (!effort || selected.levels.includes(effort))
      ? { ...selected, route: { ...selected.route, effort: effort ?? selected.route.effort } }
      : undefined;
  const waiting = item?.state === "waiting",
    running = item?.state === "busy",
    awaitingApproval = item?.state === "approval";
  const finished = item?.state === "accepted" || item?.state === "cancelled";
  const retry = item?.state === "paused" || item?.state === "failed";
  const text = !item ? draft : waiting ? item.authorDraft : item.draft;
  const needsModel = req ? req.participants.some((p) => p.kind !== "author") : true;
  const config = needsModel && !model?.ready && !waiting;
  const names =
    req?.participants.map((p) => (p.roleName ? p.name + " · " + p.roleName : p.name)).join("、") ??
    def?.name ??
    t.find;

  const bookPrefs = bookPrefsByWork[workId];
  const expandTraceByDefault = resolveEffectiveHarnessPref(
    "expandToolTrace",
    studioPrefs,
    bookPrefs,
  ).value;
  const fillPolicy = resolveEffectiveHarnessPref("fillVacancies", studioPrefs, bookPrefs).value;

  const activeArea = req?.path ? area(req.path) : "manuscript";
  const permission: AgentPermission = useMemo(() => {
    void permEntries;
    return id ? readPermission(workId, activeArea, id) : (prefs?.permission ?? "strict");
  }, [permEntries, workId, activeArea, id, prefs?.permission]);

  const folioPlan =
    item?.team && ["suggested", "created"].includes(item.teamState)
      ? buildFolioProactivePlan({
          proposal: item.team,
          prompt: item.goal,
          workId: workId === studioId ? null : workId,
          studio,
          overview: workOverviews[workId],
          allowAutoStaffing: fillPolicy === "auto",
          authorKeepsRoles: item.selfRoles,
          lockedRoles: item.lockedRoles,
          hasConfiguredModel: !!model?.ready,
        })
      : null;
  const teamRun = item?.teamRunId
    ? workOverviews[workId]?.runs.find((run) => run.id === item.teamRunId)
    : undefined;
  const executed = teamRun?.steps.length && teamRun.steps.every((s) => s.status === "completed");
  const teamStage =
    item?.teamState === "accepted" ? "accepted" : executed ? "executed" : item?.teamState;
  const confirming = useRef(false);
  function invite(initialId?: string) {
    if (req && !initialId) {
      repeatRequest(req, item?.draft || item?.goal || "");
      return;
    }
    pick(workId, editor ? "editor-file" : "agent", initialId, text, undefined, skill);
  }

  function advanceOpts() {
    return {
      readOnly,
      navigate,
      vision: model?.advanced.supports_vision ?? false,
      threshold: model?.advanced.auto_compact_threshold ?? null,
      windowTokens: model?.advanced.context_window_tokens ?? null,
      reservedOutput: model?.advanced.max_output_tokens ?? null,
      permission,
      areaForPath: area,
      applyChange: apply,
    };
  }

  function edit(value: string) {
    if (item) patch(id, waiting ? { authorDraft: value } : { draft: value });
    else write(value);
  }
  async function compact() {
    if (!item || compacting) return;
    if (
      item.route &&
      item.route.endpoint !== model?.route.endpoint &&
      !window.confirm(t.changeEndpoint + "\n" + item.route.endpoint)
    )
      return;
    setCompacting(true);
    try {
      const result = await compactDeskTicket(id, true);
      setCompactNotice(
        result?.scopeSplitReason ??
          (!result || result.levelReached === "structured_handoff"
            ? t.compactFallback
            : t.compactDone),
      );
    } catch (e) {
      setCompactNotice(String(e));
    } finally {
      setCompacting(false);
    }
  }
  function send() {
    if (text.trim() === "/compact") {
      if (!item?.turns.length || running || awaitingApproval) setCompactNotice(t.compactEmpty);
      else {
        edit("");
        void compact();
      }
      return;
    }
    if (/^\/organize(?:\s|$)/.test(text)) {
      if (
        !model?.ready ||
        readOnly ||
        workId === studioId ||
        req?.isolation?.storyCutoffChapter ||
        running ||
        organizing ||
        awaitingApproval
      ) {
        setCompactNotice(t.invalidCommand);
        return;
      }
      if (!window.confirm(t.organizeConfirm + "\n" + model.route.endpoint)) return;
      const ctrl = new AbortController();
      organizer.current = ctrl;
      setOrganizing(true);
      void suggestOrganization(workId, text.slice(9).trim(), model.route, ctrl.signal, {
        contextWindow: model.advanced.context_window_tokens,
        maxOutput: model.advanced.max_output_tokens,
      })
        .then((r) => {
          if (!ctrl.signal.aborted) {
            setOrganization(r.plan);
            setCompactNotice(r.text);
          }
        })
        .catch((err: unknown) => setCompactNotice(String(err)))
        .finally(() => setOrganizing(false));
      return;
    }
    const parsedCmd = parseSlashPacket(text);
    const plan = parsedCmd.kind === "plan";
    const instruction = plan ? parsedCmd.body : text;
    if (!plan && text.startsWith("/") && parsedCmd.kind !== "goal") {
      setCompactNotice(t.invalidCommand);
      return;
    }

    if (parsedCmd.kind === "goal" && parsedCmd.goalAction) {
      if (workId === studioId || readOnly) {
        setCompactNotice(t.noBookPermission);
        return;
      }
      const runs = workOverviews[workId]?.runs ?? [];
      const activeRun =
        (item?.runId ? runs.find((r) => r.id === item.runId) : undefined) ??
        runs.find((r) =>
          parsedCmd.goalAction === "pause"
            ? r.status === "running" || r.status === "planned"
            : parsedCmd.goalAction === "resume"
              ? r.status === "paused"
              : r.status !== "cancelled" && r.status !== "completed",
        );
      if (!activeRun) {
        setCompactNotice(t.missing);
        return;
      }
      edit("");
      void useHarnessStore.getState().controlRun(workId, activeRun.id, parsedCmd.goalAction);
      return;
    }

    if (
      !running &&
      !awaitingApproval &&
      !finished &&
      !waiting &&
      !retry &&
      !readOnly &&
      workId !== studioId &&
      parsedCmd.kind === "goal"
    ) {
      goal(parsedCmd.body);
      return;
    }
    if (config && item?.restored && !model && options.length) {
      setCompactNotice(t.chooseModel);
      return;
    }
    if (config) {
      modelSettings();
      return;
    }
    if (!item && !def) {
      invite();
      return;
    }
    if (
      running ||
      awaitingApproval ||
      finished ||
      (!instruction.trim() && !retry && !attachments.length)
    )
      return;
    let target = id;
    if (!item && def) {
      const r = directRequest(workId, def, instruction);
      if (editor) r.source = "editor-file";
      open(r);
      if (skill) patch(r.id, { skill });
      setSkill("");
      target = r.id;
      write("");
      patch(target, { attachments });
      useDesk.setState((s) => ({
        composer: { ...s.composer, [target]: { ...prefs, attachments: [] }, [workId]: {} },
      }));
      if (workId !== studioId) void savePermission(workId, activeArea, target, permission, false);
    }
    if (!retry && !waiting) patch(target, { draft: instruction, onlyPlan: plan });
    void advance(target, files, model?.route, advanceOpts());
  }

  async function confirmFolioPlan() {
    if (
      useDesk.getState().tickets[id]?.teamRunId ||
      !item?.team ||
      !folioPlan ||
      folioBusy ||
      confirming.current ||
      workId === studioId ||
      readOnly
    )
      return;
    confirming.current = true;
    setFolioBusy(true);
    setFolioNotice("");
    try {
      const createdStepAssignments: Record<string, { roleId: string; assignmentId: string }> = {};
      for (const missing of folioPlan.missingRoles) {
        if (fillPolicy === "existing_only") continue;
        // 重试补位时先按显示名复用已存在的活跃助手，避免第二步失败重试后创建重名助手（问题 13）
        const existingAssistant = useHarnessStore
          .getState()
          .studio?.assistants.find(
            (a) => a.status === "active" && a.display_name === missing.suggestedAssistantName,
          );
        const assistantId =
          existingAssistant?.id ??
          (await addAssistant(
            missing.suggestedAssistantName,
            missing.suggestedAssistantInstructions,
          ));
        if (!assistantId) throw Error(useHarnessStore.getState().error || t.missing);
        if (useDesk.getState().tickets[id]?.req.workId !== workId) throw Error(t.stale);
        const receipt = await staffRoleIdempotent(
          workId,
          missing.needId,
          missing.roleName,
          "standard",
          missing.responsibilities,
          missing.deliverableSpec,
          assistantId,
          missing.slotKey,
        );
        if (!receipt) throw Error(useHarnessStore.getState().error || t.missing);
        if (receipt) {
          patch(id, { teamState: "created" });
          createdStepAssignments[missing.roleKey] = {
            roleId: receipt.roleId,
            assignmentId: receipt.assignmentId,
          };
        }
      }

      const freshOverview = useHarnessStore.getState().workOverviews[workId];
      const steps = folioPlan.suggestedSteps.map((s) => {
        const direct = createdStepAssignments[s.roleKey];
        const proposed = item.team?.roles.find((r) => r.key === s.roleKey);
        const fallbackRole =
          s.roleKey === "chief"
            ? freshOverview?.roles.find((r) => r.kind === "editor_in_chief")
            : freshOverview?.roles.find(
                (r) =>
                  r.status === "active" &&
                  (proposed?.existingRoleId
                    ? r.id === proposed.existingRoleId
                    : r.name === proposed?.name),
              );
        const fallbackAsg = fallbackRole
          ? freshOverview?.assignments.find(
              (a) => a.work_role_id === fallbackRole.id && a.status === "active",
            )
          : null;
        return {
          step_key: s.stepKey,
          title: s.title,
          work_role_id: direct?.roleId ?? fallbackRole?.id ?? null,
          assignment_id: direct?.assignmentId ?? fallbackAsg?.id ?? null,
        };
      });

      const teamRunId = await createRun(workId, item.goal, steps);
      const err = useHarnessStore.getState().error;
      if (!teamRunId) throw Error(err || t.missing);
      patch(id, { teamRunId, teamState: "scheduled" });
      setFolioNotice(zhCN.harness.stages.scheduled);
    } catch (e) {
      setFolioNotice(String(e));
    } finally {
      confirming.current = false;
      setFolioBusy(false);
    }
  }

  const recap =
    item?.turns.flatMap((turn) => [
      { role: "user" as const, content: turn.goal, attachments: turn.attachments ?? [] },
      ...turn.replies.map((r) => ({ role: "assistant" as const, content: r.text })),
    ]) ?? [];
  const pairs = item
    ? [
        ...item.turns,
        ...(item.goal && item.state !== "done" && item.state !== "accepted"
          ? [{ goal: item.goal, replies: item.output }]
          : []),
      ]
    : [];
  const tr = zhCN.harness.r3;
  const { cardRef: agentFloatRef, dragging: agentDragging, transformStyle: agentTransform, handleProps: agentDragProps } =
    useDraggableFloat({ enabled: !editor, padding: 12 });
  const latestMetric = item?.metrics.at(-1);
  const lastElapsedSec = latestMetric?.duration_ms
    ? Math.max(1, Math.round(latestMetric.duration_ms / 1000))
    : undefined;
  const formerSeat = useMemo(() => {
    if (!item || workId === studioId) return null;
    const overview = workOverviews[workId];
    if (!overview) return null;
    return (
      item.req.participants.find(
        (p) =>
          p.kind === "assignment" &&
          p.assignmentId &&
          !overview.assignments.some((a) => a.id === p.assignmentId && a.status === "active"),
      ) ?? null
    );
  }, [item, workId, workOverviews]);

  const card = (by: string, content: string, isLatest = false) => (
    <article className="wb-reply-card">
      <header className="wb-reply-head">
        <b>{by}</b>
      </header>
      <MessageMarkdown content={content} />
      <footer className="wb-reply-foot">
        <div className="wb-reply-actions">
          <button
            type="button"
            className="wb-icon-btn"
            title={t.copy}
            aria-label={t.copy}
            onClick={() => void navigator.clipboard?.writeText(content)}
          >
            <Copy size={13} />
          </button>
          {isLatest && item && !running && !awaitingApproval && model?.ready && (
            <button
              type="button"
              className="wb-icon-btn"
              title={t.retry}
              aria-label={t.retry}
              onClick={() => {
                if (item.goal) {
                  patch(id, { draft: item.goal, state: "ready" });
                  void advance(id, files, model.route, advanceOpts());
                }
              }}
            >
              <RotateCcw size={13} />
            </button>
          )}
        </div>
        {isLatest && (lastElapsedSec || model?.route.model) && (
          <small className="wb-reply-meta">
            {[
              lastElapsedSec ? tr.elapsedLabel(lastElapsedSec) : "",
              model?.route.model ?? "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        )}
      </footer>
    </article>
  );

  function renderDiff(diff: string) {
    return (
      <pre className="wb-diff-pre">
        {diff.split("\n").map((line, i) => {
          const cls = line.startsWith("+") && !line.startsWith("+++")
            ? "is-add"
            : line.startsWith("-") && !line.startsWith("---")
              ? "is-del"
              : line.startsWith("@@")
                ? "is-hunk"
                : "";
          return (
            <span key={i} className={`wb-diff-line ${cls}`.trim()}>
              {line}
            </span>
          );
        })}
      </pre>
    );
  }

  const baseTelemetry = emptyTelemetry();
  const telemetry = item?.metrics.length
    ? item.metrics.reduce((acc, m) => recordStepMetrics(acc, m, ""), baseTelemetry)
    : item?.usage
      ? {
          ...baseTelemetry,
          totalTokens: item.usage.inputTokens + item.usage.outputTokens,
          requests: item.modelCallsUsed || 1,
          reported: item.usage.real ? item.modelCallsUsed || 1 : 0,
          lastPromptTokens: item.usage.inputTokens,
          lastCompletionTokens: item.usage.outputTokens,
        }
      : baseTelemetry;

  return (
    <section
      id="writing-assistant"
      ref={!editor ? agentFloatRef : undefined}
      className={editor ? "wb-conversation" : "wb-conversation wb-conversation-floating"}
      data-compact={editor}
      data-dragging={!editor && agentDragging ? "true" : "false"}
      style={!editor ? agentTransform : undefined}
    >
      <div className="wb-chat-card" ref={chatCard}>
      <header
        className="wb-heading"
        title={!editor ? tr.dragHint : undefined}
        {...(!editor ? agentDragProps : {})}
      >
        <button
          className="wb-avatar-btn"
          title={t.profile}
          aria-label={t.profile}
          onClick={() => setPanel(panel === "profile" ? "" : "profile")}
        >
          {names.slice(0, 1)}
        </button>
        <button
          className="wb-recipients"
          aria-expanded={panel === "person"}
          aria-label={`${t.recipient} · ${names}`}
          onClick={() => setPanel(panel === "person" ? "" : "person")}
          title={t.recipient}
        >
          <strong>{names}</strong>
          <ChevronDown size={13} />
        </button>
        <small>{title}</small>
        <button title={t.method} aria-label={t.method} onClick={() => invite()}>
          <Users size={16} />
        </button>
        <button
          className="hc-wide"
          title={t.threadHistory}
          aria-label={t.threadHistory}
          onClick={() => setPanel(panel === "history" ? "" : "history")}
        >
          <Clock size={16} />
        </button>
        <button
          className="hc-wide"
          title={t.new}
          aria-label={t.new}
          onClick={() => {
            select(workId, "");
            setPerson("");
          }}
        >
          <Plus size={16} />
        </button>
        <button
          className="hc-small"
          title={t.more}
          aria-label={t.more}
          onClick={() => setPanel(panel === "more" ? "" : "more")}
        >
          <Ellipsis size={16} />
        </button>
        {editor && (
          <button title={t.view} aria-label={t.view} onClick={expand}>
            <Expand size={15} />
          </button>
        )}
        {editor && closePanel && (
          <button
            type="button"
            aria-label={zhCN.studio.closePanel}
            title={zhCN.studio.closePanel}
            onClick={closePanel}
          >
            <X size={15} />
          </button>
        )}
      </header>
      {panel === "history" ? (
        <History workId={workId} close={() => setPanel("")} />
      ) : (
        panel && (
          <div className="hc-menu hc-history wb-popover-card" role="dialog">
            <div className="wb-history-head">
              <strong>
                {panel === "profile" ? tr.profileCardTitle : panel === "person" ? t.recipient : t.more}
              </strong>
              <button type="button" className="wb-icon-btn" aria-label={t.cancel} onClick={() => setPanel("")}>
                ×
              </button>
            </div>
            {panel === "more" && (
              <>
                <button type="button" onClick={() => setPanel("history")}>
                  {t.threadHistory}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    select(workId, "");
                    setPanel("");
                  }}
                >
                  {t.new}
                </button>
              </>
            )}
            {panel === "profile" &&
              (req?.participants ?? (def ? [def] : [])).map((p) => {
                const ast = studio?.assistants.find((a) => a.id === p.assistantId);
                return (
                  <div key={p.id} className="wb-profile-card">
                    <div className="wb-profile-head">
                      <span className="wb-avatar-lg">{p.name.slice(0, 1)}</span>
                      <div>
                        <strong>{p.name}</strong>
                        <p>{p.subtitle}</p>
                      </div>
                    </div>
                    <p className="wb-profile-bio">
                      {ast?.personal_persona || ast?.personal_instructions || tr.noBioYet}
                    </p>
                    <button
                      type="button"
                      className="wb-profile-edit-btn"
                      onClick={() => {
                        setPanel("");
                        window.dispatchEvent(
                          new CustomEvent(openSettingsDialogEvent, {
                            detail: { section: "assistant_lib", scope: "studio" },
                          }),
                        );
                      }}
                    >
                      {tr.editAssistantProfile}
                    </button>
                  </div>
                );
              })}
            {panel === "person" && (
              <>
                {!item && (
                  <button
                    type="button"
                    onClick={() => {
                      setPerson("");
                      setPanel("");
                    }}
                  >
                    {tr.restoreDefaultRecipient}
                  </button>
                )}
                {members
                  .filter((p) => p.kind !== "author")
                  .map((p) => (
                    <button
                      key={p.id}
                      className="wb-person-row"
                      type="button"
                      disabled={running || awaitingApproval}
                      onClick={() => {
                        if (item) {
                          const r = directRequest(workId, p, text);
                          open(r);
                          patch(r.id, { attachments, skill: item.skill });
                          useDesk.setState((s) => ({
                            composer: { ...s.composer, [r.id]: { ...prefs } },
                          }));
                          if (workId !== studioId)
                            void savePermission(workId, activeArea, r.id, permission, false);
                        } else setPerson(p.id);
                        setPanel("");
                      }}
                    >
                      <span className="wb-person-initial">{p.name.slice(0, 1)}</span>
                      <span className="wb-person-name">
                        <strong>{p.name}</strong>
                        {p.subtitle && <small>{p.subtitle}</small>}
                      </span>
                      {(req ? req.participants.some((v) => v.id === p.id) : def?.id === p.id) && (
                        <Check className="hc-check-icon" size={14} />
                      )}
                    </button>
                  ))}
                <button
                  type="button"
                  className="wb-person-collab-btn"
                  onClick={() => {
                    setPanel("");
                    invite();
                  }}
                >
                  <Users size={13} />
                  <span>{tr.openCollabOption}</span>
                </button>
              </>
            )}
          </div>
        )
      )}
      <div
        className="wb-feed"
        ref={feed}
        onScroll={(e) => {
          const n = e.currentTarget;
          follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 80;
        }}
      >
        <div>
          {!pairs.length && (
            <div className="wb-intro">
              <div className="wb-glyph">
                <MessagesSquare size={24} />
              </div>
              <h1>{req ? t.intents[req.intent] : editor ? t.who : t.intro}</h1>
              <p>{req ? t.visibility[req.collaboration] : editor ? t.help : t.chatHint}</p>
              {req?.path && (
                <p className="wb-reference">
                  <FileText size={14} />
                  {req.path}
                </p>
              )}
              {!req && (
                <div className="wb-suggestions">
                  <button onClick={() => invite()}>
                    <Users size={15} />
                    {t.find}
                  </button>
                  {members
                    .filter((p) => p.kind === "assignment")
                    .slice(0, 3)
                    .map((p) => (
                      <button key={p.id} onClick={() => invite(p.id)}>
                        {p.name} · {p.roleName}
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}

          {organizing && <button onClick={() => organizer.current?.abort()}>{t.stop}</button>}
          {organization && (
            <OrganizePanel
              plan={organization}
              folders={folders}
              busy={organizing}
              onRevise={() => {
                edit("/organize " + organization.request);
                setOrganization(null);
              }}
              onChange={setOrganization}
              onConfirm={(moves) => {
                setOrganizing(true);
                void organize(moves)
                  .then(() => {
                    setOrganization(null);
                    edit("");
                  })
                  .catch((e: unknown) => setCompactNotice(String(e)))
                  .finally(() => setOrganizing(false));
              }}
            />
          )}
          {folioNotice && <p role="status">{folioNotice}</p>}
          {teamRun && teamStage && teamStage !== "none" && teamStage !== "declined" && (
            <div className="wb-controls" data-lifecycle-stage={teamStage}>
              {teamRun.goal_text} ·{" "}
              {teamRun.status === "cancelled" ? t.cancelled : zhCN.harness.stages[teamStage]}
              {teamStage === "executed" && !readOnly && teamRun.status !== "cancelled" && (
                <button onClick={() => patch(id, { teamState: "accepted" })}>{t.accept}</button>
              )}
            </div>
          )}
          {compactNotice && <p role="status">{compactNotice}</p>}

          {item?.archivedTurns.length ? (
            <details>
              <summary>{t.historySource}</summary>
              {item.archivedTurns.map((v, i) => (
                <div key={i}>
                  {v.goal}
                  {v.replies.map((r, k) => (
                    <div key={k}>{card(r.by, r.text)}</div>
                  ))}
                </div>
              ))}
            </details>
          ) : null}
          {item && (item.persistenceState !== "durable" || item.unknownWriteChangeIds.length > 0) && (
            <div
              className={`wb-status-banner is-${item.persistenceState}`}
              role="status"
              data-persistence-banner={item.persistenceState}
            >
              <AlertTriangle size={14} />
              <div className="wb-status-banner-copy">
                <strong>
                  {item.persistenceState === "reconcile_required" ||
                  item.unknownWriteChangeIds.length > 0
                    ? tr.persistenceReconcileTitle
                    : tr.persistenceDegradedTitle}
                </strong>
                <span>
                  {item.persistenceNotice || reconcileNotice}
                  {item.lateReceiptsBlocked > 0
                    ? ` · ${tr.lateBlockedLabel(item.lateReceiptsBlocked)}`
                    : ""}
                </span>
              </div>
              {item.unknownWriteChangeIds.length > 0 && (
                <button
                  type="button"
                  disabled={reconciling}
                  onClick={() => {
                    setReconciling(true);
                    void reconcileDeskTicketWrites(id)
                      .then((res) =>
                        setReconcileNotice(
                          tr.reconcileResult(res.applied, res.stale, res.pending, res.failed),
                        ),
                      )
                      .finally(() => setReconciling(false));
                  }}
                >
                  <RefreshCw size={12} className={reconciling ? "wb-spin" : ""} />
                  {reconciling ? tr.reconcilingBtn : tr.reconcileNowBtn}
                </button>
              )}
            </div>
          )}
          {reconcileNotice && item?.persistenceState === "durable" && (
            <p role="status" className="wb-inline-notice">
              {reconcileNotice}
            </p>
          )}
          {formerSeat && confirmedFormerId !== item?.req.id && (
            <div className="wb-status-banner is-degraded" role="status" data-seat-ended-banner="">
              <AlertTriangle size={14} />
              <div className="wb-status-banner-copy">
                <strong>{tr.seatEndedTitle}</strong>
                <span>
                  {formerSeat.name} · {tr.seatEndedDesc}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setConfirmedFormerId(item?.req.id ?? null)}
              >
                {tr.confirmSendFormer}
              </button>
            </div>
          )}
          {pairs.map((turn, i) => (
            <div key={i} className="wb-turn">
              <div className="wb-user">{turn.goal}</div>
              {turn.replies.map((r, j) => (
                <div key={j}>
                  {card(
                    r.by,
                    r.text,
                    i === pairs.length - 1 && j === turn.replies.length - 1,
                  )}
                </div>
              ))}
            </div>
          ))}

          {item && <Plan trace={item.toolTrace} />}
          {item && item.toolTrace.length > 0 && (
            <details className="wb-block" open={expandTraceByDefault} data-desk-tool-trace="">
              <summary>
                <Wrench size={13} />
                {t.toolTraceTitle}（{item.toolTrace.length}）
              </summary>
              <div className="space-y-1.5 pt-2 text-[12px]">
                {item.toolTrace.map((rcp, idx) => (
                  <div
                    key={`${rcp.toolCallId}-${idx}`}
                    className="rounded border border-line/70 bg-surface/80 px-2.5 py-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <code className="text-[11.5px]">{rcp.argsSummary}</code>
                      <small>{rcp.status}</small>
                    </div>
                    <p className="mt-0.5 text-ink-soft">{rcp.outputSummary}</p>
                    {rcp.hostReceiptId && (
                      <small className="text-ink-faint">回执：{rcp.hostReceiptId}</small>
                    )}
                  </div>
                ))}
              </div>
            </details>
          )}

          {item && item.absentMembers.length > 0 && (
            <div className="wb-block" role="status" data-desk-absent-warning="">
              <strong>
                <AlertTriangle size={13} /> {t.absentWarning}
              </strong>
              <ul>
                {item.absentMembers.map((m, idx) => (
                  <li key={idx}>
                    {m.name}：{m.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {item && (
            <HarnessBranches
              owner={id}
              branches={Object.values(tickets).filter(
                (j) => j.req.workId === workId && j.req.id !== id,
              )}
              open={(target) => select(workId, target)}
              stop={(target) => halt(target, "paused")}
              edit={patch}
              dispatch={(target, task) => {
                const j = tickets[target];
                if (!j) return;
                if (j.state === "busy" || j.state === "approval")
                  patch(target, { additions: [...j.additions, { text: task, attachments: [] }] });
                else if (model?.ready) {
                  patch(target, { draft: task, state: "ready" });
                  void advance(target, files, model.route, {
                    ...advanceOpts(),
                    permission: "strict",
                  });
                }
              }}
            />
          )}
          {item?.lastAssembly?.skillReasons?.length ? (
            <details>
              <summary>{t.skill}</summary>
              {item.lastAssembly.skillReasons.map((v, i) => (
                <p key={i}>{v}</p>
              ))}
            </details>
          ) : null}
          {item &&
            item.steps.length > 1 &&
            item.attempts.map((a) => (
              <div key={a.id} className="wb-controls">
                {item.steps[a.index]?.person.name} · {t.branchState[a.state]}
                {["approval", "running", "ready"].includes(a.state) && (
                  <button onClick={() => stopBranch(id, a.index)}>{t.stop}</button>
                )}
              </div>
            ))}
          {awaitingApproval && item?.pendingApproval && !item.route && !model?.ready && (
            <p role="alert">{t.chooseModel}</p>
          )}
          {awaitingApproval && item?.pendingApproval && (item.route || model?.ready) && (
            <div className="wb-block" role="alertdialog" data-desk-tool-approval="">
              <strong>
                <ShieldCheck size={14} /> {t.toolApprovalTitle}
              </strong>
              <p>
                <code>{item.pendingApproval.argsSummary}</code>
              </p>
              {item.pendingApproval.reviewReason && (
                <p className="text-ink-soft">{item.pendingApproval.reviewReason}</p>
              )}
              <pre>{item.pendingApproval.rawArgs}</pre>
              <div className="wb-controls">
                {item.pendingApproval.toolName === "ask_user" ? (
                  <Question
                    key={item.pendingApproval.toolCallId}
                    args={item.pendingApproval.rawArgs}
                    answer={(value) =>
                      void decideToolApproval(
                        id,
                        true,
                        files,
                        item.route ?? model?.route,
                        advanceOpts(),
                        undefined,
                        value,
                      )
                    }
                  />
                ) : (
                  <button
                    type="button"
                    className="wb-primary"
                    onClick={() =>
                      void decideToolApproval(id, true, files, model?.route, advanceOpts())
                    }
                  >
                    {t.approveTool}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void decideToolApproval(id, false, files, model?.route, advanceOpts())
                  }
                >
                  {t.denyTool}
                </button>
              </div>
            </div>
          )}

          {item && item.pendingChanges.length > 0 && (
            <div className="space-y-2" data-desk-pending-changes="">
              {!readOnly &&
                item.pendingChanges.filter(
                  (c) => c.status === "pending" && c.change.kind !== "trash",
                ).length > 1 && (
                  <button
                    onClick={() =>
                      void (async () => {
                        for (const c of item.pendingChanges)
                          if (c.status === "pending" && c.change.kind !== "trash")
                            await confirmDeskChange(id, c.change.id, apply);
                      })()
                    }
                  >
                    {t.batchApply}
                  </button>
                )}
              {item.pendingChanges.map((entry) => (
                <div key={entry.change.id} className="wb-candidate">
                  <div className="flex items-center justify-between gap-2">
                    <strong>
                      {t.pendingChangesTitle} · {entry.change.path}
                    </strong>
                    <small>{t.changeState[entry.status]}</small>
                  </div>
                  {entry.change.diff && renderDiff(entry.change.diff)}
                  {entry.status === "pending" && !readOnly && (
                    <div className="wb-controls">
                      <button
                        type="button"
                        onClick={() => void discardDeskChange(id, entry.change.id)}
                      >
                        {t.discard}
                      </button>
                      <button
                        type="button"
                        className="wb-primary"
                        onClick={() => {
                          if (
                            entry.change.kind !== "trash" ||
                            window.confirm(t.confirmTrash + "\n" + entry.change.path)
                          )
                            void confirmDeskChange(id, entry.change.id, apply);
                        }}
                      >
                        {t.apply}
                      </button>
                    </div>
                  )}
                  {entry.error && <p role="alert">{entry.error}</p>}
                </div>
              ))}
            </div>
          )}

          {running && (
            <div role="status" className="wb-running-wrap">
              {item.reasoning && (
                <details className="wb-reasoning-strip" open>
                  <summary>{tr.thoughtLabel(lastElapsedSec)}</summary>
                  <pre className="whitespace-pre-wrap text-[11.5px] text-ink-soft">
                    {item.reasoning}
                  </pre>
                </details>
              )}
              {card(item.steps[nextIndex(item)]?.person.name ?? names, item.stream || t.working)}
            </div>
          )}
          {item?.partial && (
            <>
              {card(names, item.partial)}
              <button
                onClick={() => void advance(id, files, item.route ?? model?.route, advanceOpts())}
              >
                {t.interrupted}
              </button>
            </>
          )}
          {item?.error && <p role="alert">{item.error}</p>}
          {item && (
            <div className="wb-controls">
              {running && <button onClick={() => halt(id, "paused")}>{t.pause}</button>}
              {(retry || waiting || awaitingApproval) && (
                <button onClick={() => halt(id, "cancelled")}>{t.cancel}</button>
              )}
              {waiting && (
                <strong>
                  {t.waiting} · {t[item.steps[nextIndex(item)]!.phase]}
                </strong>
              )}
              {item.state === "done" && (
                <>
                  {!readOnly &&
                    item.deliveries.map((d, i) =>
                      d.path && (d.kind === "rewrite" || d.kind === "continue") ? (
                        <Candidate key={d.id} item={item} index={i} area={area(d.path)} />
                      ) : null,
                    )}
                  {!readOnly && req?.intent === "forge" && workId !== studioId && (
                    <button
                      onClick={() =>
                        forge(item.deliveries.find((d) => d.kind === "forge")?.text ?? "", req.path)
                      }
                    >
                      {t.toForge}
                    </button>
                  )}
                  {!readOnly && workId !== studioId && (
                    <button onClick={() => goal(item.goal)}>{t.pinGoal}</button>
                  )}
                  <button onClick={() => patch(id, { state: "accepted" })}>
                    <Check size={13} />
                    {t.accept}
                  </button>
                </>
              )}
              {finished && <strong>{t[item.state]}</strong>}
              {req && item.state !== "ready" && !running && !awaitingApproval && (
                <button onClick={() => repeatRequest(req, item.goal)}>{t.reassign}</button>
              )}
            </div>
          )}
        </div>
      </div>

      {folioPlan && !running && (
        <div className="wb-block mx-3 mb-2 text-[12px]" data-folio-proactive-card="">
          <div className="flex items-center justify-between gap-2">
            <strong className="flex items-center gap-1.5">
              <Sparkles size={13} />
              {t.folioPlanTitle}
            </strong>
            <span data-lifecycle-stage={item?.teamState} className="agent-pill">
              {item?.teamState === "created"
                ? zhCN.harness.stages.created
                : zhCN.harness.stages.suggested}{" "}
              · {folioPlan.intentLabel}
            </span>
          </div>
          <p className="mt-1 text-ink-soft">{folioPlan.firstDeliverable}</p>
          {folioPlan.existingStaffSummary.length > 0 && (
            <p className="mt-1 text-ink-soft">
              已有分工：{folioPlan.existingStaffSummary.join(" · ")}
            </p>
          )}
          {folioPlan.missingRoles.length > 0 && (
            <div className="mt-1.5 space-y-1">
              {folioPlan.missingRoles.map((m) => (
                <div key={m.roleKey} className="flex items-center justify-between gap-2">
                  <span>
                    待补岗位：{m.roleName}（建议由 {m.suggestedAssistantName} 担任）
                  </span>
                  <button
                    type="button"
                    onClick={() => patch(id, { selfRoles: [...item!.selfRoles, m.roleKey] })}
                  >
                    {t.folioSelfOwn}
                  </button>
                  <button
                    onClick={() => patch(id, { lockedRoles: [...item!.lockedRoles, m.roleName] })}
                  >
                    {t.lockEmpty}
                  </button>
                </div>
              ))}
            </div>
          )}
          {folioPlan.needsModelNotice && (
            <p className="mt-1 text-ink-soft">{folioPlan.needsModelNotice}</p>
          )}
          <p className="mt-1 text-ink-faint">{folioPlan.nextStepHint}</p>
          <div className="wb-controls mt-2">
            {!folioPlan.requiresWorkBinding && !readOnly && (
              <button
                type="button"
                className="wb-primary"
                disabled={folioBusy}
                onClick={() => void confirmFolioPlan()}
              >
                {t.folioConfirmGoal}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (!folioBusy) patch(id, { teamState: "declined" });
                setFolioNotice(folioPlan.preservedOnReject);
              }}
            >
              {t.folioRejectPlan}
            </button>
          </div>
        </div>
      )}
      </div>

      <HarnessComposer
        key={settingsKey}
        item={item}
        workId={workId}
        files={files}
        area={area}
        readOnly={readOnly}
        text={text}
        write={edit}
        send={send}
        resumeQueue={() => {
          const nextPacket = item?.queue[0];
          if (!nextPacket) return;
          const nextRoute = nextPacket.route ?? model?.route;
          if (!nextRoute) return;
          const nextPerm = stricterPermission(nextPacket.permission ?? permission, permission);
          patch(id, { queuePaused: false });
          void advance(id, files, nextRoute, {
            ...advanceOpts(),
            permission: nextPerm,
            vision: nextPacket.vision ?? model?.advanced.supports_vision ?? false,
            windowTokens: nextPacket.windowTokens ?? model?.advanced.context_window_tokens ?? null,
            reservedOutput: nextPacket.reservedOutput ?? model?.advanced.max_output_tokens ?? null,
            threshold: nextPacket.threshold ?? model?.advanced.auto_compact_threshold ?? null,
            packet: nextPacket,
          });
        }}
        attachments={attachments}
        attach={attach}
        model={model}
        options={options}
        choose={choose}
        settings={modelSettings}
        permission={permission}
        permit={(mode) => {
          if (id) void savePermission(workId, activeArea, id, mode, false);
          else
            useDesk.setState((s) => ({
              composer: { ...s.composer, [workId]: { ...prefs, permission: mode } },
            }));
        }}
        skill={item?.skill ?? skill}
        skills={[
          ...(studio?.skills.filter((s) => s.enabled && s.owner_scope_kind === "studio") ?? []),
          ...(workOverviews[workId]?.skill_bindings.filter(
            (s) => s.enabled && s.trigger_mode === "manual",
          ) ?? []),
        ]}
        pickSkill={(v) => (item ? patch(id, { skill: v }) : setSkill(v))}
        context={
          <ContextWindowPopover
            reservedOutput={model?.advanced.max_output_tokens ?? item?.reservedOutput ?? 4096}
            sources={[
              ...new Set(
                [
                  ...(item?.turns.flatMap((turn) => turn.attachments ?? []) ?? []),
                  ...(item?.sentAttachments ?? []),
                ].map((v) => v.path),
              ),
            ]}
            draftSources={attachments.map((v) => v.path)}
            onRemoveSource={(index) => attach(attachments.filter((_, i) => i !== index))}
            activePath={req?.path ?? path}
            model={model?.route.model ?? ""}
            breakdown={computeContextBreakdown({
              model: model?.route.model ?? "",
              messages: [...recap, { role: "user", content: text, attachments }],
              contextWindowTokens: model?.advanced.context_window_tokens,
              autoCompactThreshold: model?.advanced.auto_compact_threshold,
              telemetry,
              streaming: item?.stream,
              toolSchemaBytes: item?.toolSchemaBytes ?? 0,
              systemPromptChars:
                (item?.lastAssembly?.estimatedInputTokens ?? 0) * 3 ||
                (item?.material?.text.length ?? 0),
            })}
            telemetry={telemetry}
            compactionCount={item?.compactionCount ?? 0}
            compacting={compacting}
            canCompact={Boolean(item && item.turns.length > 0 && !running && !awaitingApproval)}
            disabled={false}
            onCompact={() => void compact()}
          />
        }
      />
    </section>
  );
}
export { HarnessChatView as Conversation };

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Expand,
  FileText,
  MessagesSquare,
  Plus,
  ShieldCheck,
  Sparkles,
  Square,
  Users,
  Wrench,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentProposeChange,
  agentDiscardChange,
  getAgentSettings,
  type AgentSettingsStatus,
  type AgentChange,
} from "../../ipc/client";
import type { AgentPermission } from "../agent/harness";
import { readPermission, savePermission, useAgentPermissions } from "../agent/permissions";
import { MessageMarkdown } from "../agent/message-markdown";
import { ContextWindowPopover } from "../agent/context-window-popover";
import { computeContextBreakdown, emptyTelemetry } from "../agent/context";
import { agentSettingsChanged } from "../agent/store";
import { pick, directRequest, repeatRequest } from "./desk-actions";
import { buildParticipantOptions } from "./interaction-state";
import {
  advance,
  compactDeskTicket,
  confirmDeskChange,
  decideToolApproval,
  discardDeskChange,
  halt,
  studioId,
  useDesk,
  type Ticket,
} from "./desk-run";
import { buildFolioProactivePlan } from "./folio-protocol";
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
  expand: () => void;
  area: (path: string) => WorkspaceArea;
  apply: (area: WorkspaceArea, p: AgentChange) => Promise<void>;
  goal: (text: string) => void;
  forge: (title: string, path: string | null) => void;
};

function Candidate({
  item,
  area,
  apply,
}: {
  item: Ticket;
  area: WorkspaceArea;
  apply: Props["apply"];
}) {
  const [proposal, set] = useState<AgentChange | null>(null);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const { req, material } = item;
  const last = item.output.at(-1)?.text;
  const pending = useRef<AgentChange | null>(null);
  useEffect(
    () => () => {
      if (pending.current) void agentDiscardChange(pending.current.id).catch(() => {});
    },
    [],
  );
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  if (item.applied) return <small>{t.applied}</small>;
  if (!material?.hash && (req.intent === "rewrite" || req.intent === "continue") && req.path)
    return <small>{t.pendingChanges}</small>;
  if (
    !last ||
    !material?.hash ||
    !material.text ||
    !req.path ||
    !(req.intent === "rewrite" || req.intent === "continue") ||
    !(req.materialScope === "selection" || req.materialScope === "file")
  )
    return null;
  async function change(action: "preview" | "apply" | "discard") {
    wait(true);
    fail("");
    try {
      if (action === "preview" && req.path && material?.hash && last) {
        const p = await agentProposeChange(req.workId, area, {
          kind: "patch",
          path: req.path,
          base_hash: material.hash,
          edits: [
            {
              old_text: material.text,
              new_text: req.intent === "rewrite" ? last : material.text + "\n\n" + last,
            },
          ],
        });
        if (!alive.current) {
          await agentDiscardChange(p.id);
          return;
        }
        pending.current = p;
        set(p);
      } else if (proposal) {
        if (action === "apply") {
          await apply(area, proposal);
          useDesk.getState().patch(req.id, { applied: true, state: "accepted" });
        } else await agentDiscardChange(proposal.id);
        pending.current = null;
        set(null);
      }
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="wb-candidate">
      {proposal ? (
        <>
          <pre>{proposal.diff ?? proposal.after}</pre>
          <button disabled={busy} onClick={() => void change("discard")}>
            {t.discard}
          </button>
          <button className="wb-primary" disabled={busy} onClick={() => void change("apply")}>
            {t.apply}
          </button>
        </>
      ) : (
        <button disabled={busy} onClick={() => void change("preview")}>
          {t.preview}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function Conversation({
  workId,
  title,
  files,
  path,
  editor,
  readOnly,
  modelSettings,
  expand,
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
  const [choice, choose] = useState("");
  const [compacting, setCompacting] = useState(false);
  const [compactNotice, setCompactNotice] = useState("");
  const [authorKeeps, setAuthorKeeps] = useState<string[]>([]);
  const [dismissedFolioPrompt, setDismissedFolioPrompt] = useState("");
  const [folioBusy, setFolioBusy] = useState(false);
  const [folioNotice, setFolioNotice] = useState("");
  const draft = useDesk((s) => s.drafts[workId] ?? "");
  function write(text: string) {
    useDesk.setState((s) => ({ drafts: { ...s.drafts, [workId]: text } }));
  }
  const [skill, setSkill] = useState("");
  const [file, attach] = useState("");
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
  const chiefs = members.filter((o) => o.kind === "assistant" && o.name === "Folio");
  const def = chiefs.length === 1 ? chiefs[0] : undefined;
  const options = providers.flatMap(({ settings, endpoint, has_key, key_required }) =>
    [...new Set([settings.model, ...settings.extra_models])].filter(Boolean).map((model) => ({
      label: settings.name + " · " + model,
      key: JSON.stringify([settings.id, model]),
      preferred: settings.preferred,
      ready: has_key || !key_required,
      route: { provider_id: settings.id, model, endpoint, effort: "default" as const },
    })),
  );
  const model =
    options.find((o) => o.key === choice) ??
    options.find((o) => o.ready && o.preferred) ??
    options.find((o) => o.ready);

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
    return readPermission(workId, activeArea, id || undefined);
  }, [permEntries, workId, activeArea, id]);

  const talkingToFolio =
    !req ||
    req.participants.some(
      (p) => p.name === "Folio" || p.roleName?.includes("主编") || p.subtitle.includes("主编"),
    );

  const modelReady = Boolean(model?.ready);

  // 4C：当作者向主编提出整书创作目标时，先呈现可确认的分工与首份交付建议卡（纯建议态，未获宿主回执前不显示已创建）
  const folioPlan = useMemo(() => {
    if (!talkingToFolio || !text.trim() || text.trim() === dismissedFolioPrompt) return null;
    const plan = buildFolioProactivePlan({
      prompt: text,
      workId: workId === studioId ? null : workId,
      studio,
      overview: workOverviews[workId],
      allowAutoStaffing: fillPolicy === "auto",
      authorKeepsRoles: authorKeeps,
      hasConfiguredModel: modelReady,
    });
    return plan.intent === "deliver_book" ? plan : null;
  }, [
    talkingToFolio,
    text,
    dismissedFolioPrompt,
    workId,
    studio,
    workOverviews,
    fillPolicy,
    authorKeeps,
    modelReady,
  ]);

  function invite(initialId?: string) {
    if (req && !initialId) {
      repeatRequest(req, item?.draft || item?.goal || "");
      return;
    }
    pick(workId, editor ? "editor-file" : "agent", initialId, text, file || undefined, skill);
  }

  function advanceOpts() {
    return {
      readOnly,
      permission,
      areaForPath: area,
      applyChange: apply,
    };
  }

  function send() {
    if (
      !running &&
      !awaitingApproval &&
      !finished &&
      !waiting &&
      !retry &&
      !readOnly &&
      workId !== studioId &&
      /^\/goal(?:\s|$)/.test(text)
    ) {
      goal(text.slice(5).trim());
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
    if (running || awaitingApproval || finished || (!text.trim() && !retry)) return;
    let target = id;
    if (!item && def) {
      const r = directRequest(workId, def, text);
      if (file) {
        r.path = file;
        r.materialScope = "file";
      }
      if (editor) r.source = "editor-file";
      open(r);
      if (skill) patch(r.id, { skill });
      setSkill("");
      target = r.id;
      write("");
      attach("");
    }
    void advance(target, files, model?.route, advanceOpts());
  }

  async function confirmFolioPlan() {
    if (!folioPlan || folioBusy || workId === studioId || readOnly) return;
    setFolioBusy(true);
    setFolioNotice("");
    try {
      const createdStepAssignments: Record<string, { roleId: string; assignmentId: string }> = {};
      for (const missing of folioPlan.missingRoles) {
        let currentStudio = useHarnessStore.getState().studio;
        let ast = currentStudio?.assistants.find(
          (a) => a.display_name === missing.suggestedAssistantName && a.status === "active",
        );
        if (!ast) {
          await addAssistant(missing.suggestedAssistantName, missing.suggestedAssistantInstructions);
          currentStudio = useHarnessStore.getState().studio;
          ast = currentStudio?.assistants.find(
            (a) => a.display_name === missing.suggestedAssistantName && a.status === "active",
          );
        }
        if (ast) {
          const receipt = await staffRoleIdempotent(
            workId,
            missing.needId,
            missing.roleName,
            "standard",
            missing.responsibilities,
            missing.deliverableSpec,
            ast.id,
            missing.slotKey,
          );
          if (receipt) {
            createdStepAssignments[missing.roleKey] = {
              roleId: receipt.roleId,
              assignmentId: receipt.assignmentId,
            };
          }
        }
      }

      const freshOverview = useHarnessStore.getState().workOverviews[workId];
      const steps = folioPlan.suggestedSteps.map((s) => {
        const direct = createdStepAssignments[s.roleKey];
        const fallbackRole =
          s.roleKey === "chief"
            ? freshOverview?.roles.find((r) => r.kind === "editor_in_chief")
            : freshOverview?.roles.find((r) =>
                s.roleKey === "architect" ? r.name.includes("架构") : r.name.includes("主笔"),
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

      await createRun(workId, text.trim(), steps);
      setDismissedFolioPrompt(text.trim());
      setFolioNotice(zhCN.harness.staffing.filledNotice);
      goal(text.trim());
    } finally {
      setFolioBusy(false);
    }
  }

  const recap =
    item?.turns.flatMap((turn) => [
      { role: "user" as const, content: turn.goal },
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
  const card = (by: string, content: string) => (
    <article>
      <header>
        <b>{by}</b>
        <button
          type="button"
          title={t.copy}
          onClick={() => void navigator.clipboard.writeText(content)}
        >
          <Copy size={14} />
        </button>
      </header>
      <MessageMarkdown content={content} />
    </article>
  );

  const baseTelemetry = emptyTelemetry();
  const telemetry = item?.usage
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
    <section id="writing-assistant" className="wb-conversation" data-compact={editor}>
      <header className="wb-heading">
        <button className="wb-recipients" onClick={() => invite()} title={t.bind}>
          <Users size={16} />
          <strong>{names}</strong>
          <ChevronDown size={13} />
        </button>
        <small>{title}</small>
        {editor && (
          <button title={t.view} onClick={expand}>
            <Expand size={15} />
          </button>
        )}
        <button
          title={t.new}
          onClick={() => {
            select(workId, "");
            write("");
            attach("");
          }}
        >
          <Plus size={17} />
        </button>
      </header>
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

          {folioNotice && <p role="status">{folioNotice}</p>}
          {compactNotice && <p role="status">{compactNotice}</p>}

          {pairs.map((turn, i) => (
            <div key={i} className="wb-turn">
              <div className="wb-user">{turn.goal}</div>
              {turn.replies.map((r, j) => (
                <div key={j}>{card(r.by, r.text)}</div>
              ))}
            </div>
          ))}

          {item && item.toolTrace.length > 0 && (
            <details
              className="wb-block"
              open={expandTraceByDefault}
              data-desk-tool-trace=""
            >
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

          {awaitingApproval && item?.pendingApproval && (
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
              <div className="wb-controls">
                <button
                  type="button"
                  className="wb-primary"
                  onClick={() =>
                    void decideToolApproval(id, true, files, model?.route, advanceOpts())
                  }
                >
                  {t.approveTool}
                </button>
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
              {item.pendingChanges.map((entry) => (
                <div key={entry.change.id} className="wb-candidate">
                  <div className="flex items-center justify-between gap-2">
                    <strong>
                      {t.pendingChangesTitle} · {entry.change.path}
                    </strong>
                    <small>{entry.status}</small>
                  </div>
                  {entry.change.diff && <pre>{entry.change.diff}</pre>}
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
                        onClick={() => void confirmDeskChange(id, entry.change.id, apply)}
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
            <div role="status">
              {item.reasoning && (
                <details className="wb-block" open>
                  <summary>{t.reasoningTitle}</summary>
                  <pre className="whitespace-pre-wrap text-[11.5px] text-ink-soft">
                    {item.reasoning}
                  </pre>
                </details>
              )}
              {card(item.steps[item.output.length]?.person.name ?? names, item.stream || t.working)}
            </div>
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
                  {t.waiting} · {t[item.steps[item.output.length]!.phase]}
                </strong>
              )}
              {item.state === "done" && (
                <>
                  {!readOnly && req?.path && (
                    <Candidate
                      key={id + item.turns.length}
                      item={item}
                      area={area(req.path)}
                      apply={apply}
                    />
                  )}
                  {!readOnly && req?.intent === "forge" && workId !== studioId && (
                    <button onClick={() => forge(item.output.at(-1)?.text ?? "", req.path)}>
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
            <span data-lifecycle-stage="suggested" className="agent-pill">
              {zhCN.harness.stages.suggested} · {folioPlan.intentLabel}
            </span>
          </div>
          <p className="mt-1 text-ink-soft">{folioPlan.firstDeliverable}</p>
          {folioPlan.existingStaffSummary.length > 0 && (
            <p className="mt-1 text-ink-soft">已有分工：{folioPlan.existingStaffSummary.join(" · ")}</p>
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
                    onClick={() =>
                      setAuthorKeeps((prev) =>
                        prev.includes(m.roleKey)
                          ? prev.filter((k) => k !== m.roleKey)
                          : [...prev, m.roleKey],
                      )
                    }
                  >
                    {authorKeeps.includes(m.roleKey) ? t.folioUseAssistant : t.folioSelfOwn}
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
                setDismissedFolioPrompt(text.trim());
                setFolioNotice(folioPlan.preservedOnReject);
              }}
            >
              {t.folioRejectPlan}
            </button>
          </div>
        </div>
      )}

      <form
        className="studio-composer wb-composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="composer-card">
          <div className="wb-tags">
            <button type="button" onClick={() => invite()}>
              {req ? t.modes[req.collaboration] : t.find}
            </button>
            {workId !== studioId && (
              <select
                aria-label={t.permissionLabel}
                value={permission}
                disabled={running}
                onChange={(e) => {
                  const next = e.target.value as AgentPermission;
                  void savePermission(workId, activeArea, id || undefined, next, true);
                }}
              >
                <option value="strict">{t.permissionStrict}</option>
                <option value="auto">{t.permissionAuto}</option>
                <option value="full">{t.permissionFull}</option>
              </select>
            )}
            {req ? (
              <small title={req.path ?? ""}>
                {t.scope[req.materialScope]}{" "}
                {req.materialScope !== "none" && req.path?.split("/").at(-1)}
              </small>
            ) : (
              !!files.length && (
                <label>
                  <FileText size={13} />
                  <select
                    value={file}
                    aria-label={t.chooseFile}
                    onChange={(e) => attach(e.target.value)}
                  >
                    <option value="">{t.chooseFile}</option>
                    {files.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </label>
              )
            )}
            {!!studio?.skills.some((s) => s.enabled && s.owner_scope_kind === "studio") && (
              <select
                aria-label={t.skill}
                value={item?.skill ?? skill}
                disabled={running || awaitingApproval || retry || waiting || finished}
                onChange={(e) =>
                  item ? patch(id, { skill: e.target.value }) : setSkill(e.target.value)
                }
              >
                <option value="">{t.skill}</option>
                {studio.skills
                  .filter((s) => s.enabled && s.owner_scope_kind === "studio")
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            )}
          </div>
          <textarea
            rows={editor ? 3 : 2}
            value={text}
            readOnly={running || awaitingApproval || retry || finished}
            placeholder={
              waiting
                ? t.authorInput
                : awaitingApproval
                  ? t.approval
                  : item?.state === "done"
                    ? t.reply
                    : finished
                      ? t[item.state]
                      : retry
                        ? t[item.state]
                        : t.draft
            }
            onChange={(e) =>
              item
                ? patch(id, waiting ? { authorDraft: e.target.value } : { draft: e.target.value })
                : write(e.target.value)
            }
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="wb-tools">
            {needsModel && options.length > 0 ? (
              <select
                aria-label={t.model}
                disabled={running}
                value={model?.key ?? ""}
                onChange={(e) => choose(e.target.value)}
              >
                {options.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : needsModel ? (
              <button type="button" onClick={modelSettings}>
                {t.chooseModel}
              </button>
            ) : (
              <span>{t.me}</span>
            )}
            {item?.usage && (
              <small title={`${item.usage.inputTokens} / ${item.usage.outputTokens}`}>
                {item.usage.real ? t.realUsage : t.estimatedUsage}
              </small>
            )}
            <ContextWindowPopover
              activePath={req?.path ?? path}
              model={model?.route.model ?? ""}
              breakdown={computeContextBreakdown({
                model: model?.route.model ?? "",
                messages: recap,
                streaming: item?.stream,
                toolSchemaBytes: (item?.lastAssembly?.exposedTools.length ?? 0) * 320,
                systemPromptChars:
                  (item?.lastAssembly?.estimatedInputTokens ?? 0) * 3 ||
                  (item?.material?.text.length ?? 0),
              })}
              telemetry={telemetry}
              compactionCount={item?.compactionCount ?? 0}
              compacting={compacting}
              canCompact={Boolean(item && item.turns.length > 0 && !running)}
              disabled={false}
              onCompact={() => {
                if (!item || compacting) return;
                setCompacting(true);
                void compactDeskTicket(id, true)
                  .then(() => setCompactNotice(t.compactDone))
                  .finally(() => setCompacting(false));
              }}
            />
            {running ? (
              <button
                key="stop"
                type="button"
                className="wb-send"
                aria-label={t.stop}
                onClick={() => halt(id, "cancelled")}
              >
                <Square size={13} />
              </button>
            ) : (
              <button
                key="send"
                className="wb-send"
                disabled={finished || awaitingApproval || (!retry && !text.trim() && !config)}
                title={config ? t.chooseModel : t.auth}
                aria-label={t.go}
              >
                {retry ? (
                  item?.state === "paused" ? (
                    t.resume
                  ) : (
                    t.retry
                  )
                ) : waiting ? (
                  t.deliver
                ) : (
                  <ArrowUp size={17} />
                )}
              </button>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}

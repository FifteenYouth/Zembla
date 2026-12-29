import { useEffect, useState } from "react";
import { ArrowUp, Check, Plus, Search, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { FloatingCard } from "./FloatingCard";
import { useHarnessStore } from "./store";
import {
  assistantPickerEvent,
  buildParticipantOptions,
  useInteractionStore,
  type AssistantPickerContext,
  type CollaborationMode,
  type InteractionRequest,
  type MaterialScope,
} from "./interaction-state";
import type { getEditorContextSnapshot } from "../editor/store";

const t = zhCN.desk;

type DirectRefDetail = {
  area?: WorkspaceArea;
  snapshot?: ReturnType<typeof getEditorContextSnapshot>;
  path?: string;
};

type Props = {
  workId: string;
  files: string[];
  onConfirm: (r: InteractionRequest) => void;
  onDirectReference?: (detail: DirectRefDetail) => void;
};

export function AssistantPickerSheet({ workId, files, onConfirm, onDirectReference }: Props) {
  const context = useInteractionStore((s) => s.pickerContext);
  useEffect(() => {
    function open(event: Event) {
      const detail = (event as CustomEvent<DirectRefDetail>).detail ?? {};
      if (onDirectReference) {
        onDirectReference(detail);
        return;
      }
      useInteractionStore.getState().openAssistantPicker({
        workId,
        path: detail.snapshot?.active_path ?? detail.path ?? null,
        selectionText: detail.snapshot?.selection_text ?? null,
        selectionStartLine: detail.snapshot?.selection_start_line ?? null,
        selectionEndLine: detail.snapshot?.selection_end_line ?? null,
      });
    }
    window.addEventListener(assistantPickerEvent, open);
    return () => {
      window.removeEventListener(assistantPickerEvent, open);
      useInteractionStore.getState().resetPicker();
    };
  }, [workId, onDirectReference]);
  return context?.workId === workId ? (
    <Picker files={files} context={context} onConfirm={onConfirm} />
  ) : null;
}

function Picker({
  context,
  onConfirm,
}: {
  files: string[];
  context: AssistantPickerContext;
  onConfirm: Props["onConfirm"];
}) {
  const { studio, workOverviews } = useHarnessStore();
  const {
    selectedParticipantIds: ids,
    temporaryParticipants,
    toggleParticipant,
    collaboration,
    setCollaboration,
    addTemporaryParticipant,
    closeOverlay,
  } = useInteractionStore();
  const [query, search] = useState("");
  const [name, setName] = useState("");
  const [leader, setLeader] = useState(context.leadId ?? "");
  const options = buildParticipantOptions(
    studio,
    workOverviews[context.workId],
    context.workId,
    temporaryParticipants,
  );
  const visible = options.filter((o) =>
    (o.name + o.subtitle).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const people = ids.flatMap((id) => options.filter((o) => o.id === id));
  const multi = people.length > 1;
  const mode = multi ? collaboration : "single";
  const needsLead = mode === "synthesis" || mode === "lead_support";
  const lead = people.find((o) => o.id === leader) ?? people[0];
  const modes = (Object.keys(t.modes) as CollaborationMode[]).filter(
    (m) => m !== "single" && (m !== "author_led" || people.some((o) => o.kind === "author")),
  );
  const valid = people.length > 0 && people.length === ids.length && (!multi || modes.includes(mode));

  function start() {
    if (!valid) return;
    const scope: MaterialScope =
      context.initialScope ?? (context.selectionText ? "selection" : context.path ? "file" : "none");
    const req: InteractionRequest = {
      workId: context.workId,
      id: crypto.randomUUID(),
      source: context.source ?? (context.selectionText ? "editor-selection" : "editor-file"),
      path: scope === "file" || scope === "selection" ? context.path : null,
      selectionText: scope === "selection" ? context.selectionText : null,
      selectionStartLine: scope === "selection" ? context.selectionStartLine : null,
      selectionEndLine: scope === "selection" ? context.selectionEndLine : null,
      materialScope: scope,
      participantIds: [...ids],
      participants: people,
      intent: "question",
      collaboration: mode,
      ...(needsLead && lead ? { leadId: lead.id } : {}),
      instruction: context.instruction ?? "",
      skillId: context.skillId ?? "",
      status: "confirmed",
      createdAt: new Date().toISOString(),
    };
    closeOverlay();
    onConfirm(req);
  }

  return (
    <FloatingCard
      title={t.find}
      subtitle={context.path ?? t.first}
      ariaLabel={t.find}
      testId="collaboration-float-card"
      width="min(380px, calc(100vw - 32px))"
      height="min(460px, calc(100vh - 80px))"
      zIndex={46}
      resettable
      className="interaction-sheet wb-collab-float"
      bodyClassName="wb-collab-body"
      onClose={closeOverlay}
    >
      <div className="wb-picker-single">
        <label className="interaction-search">
          <Search size={14} />
          <input
            autoFocus
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder={t.search}
          />
        </label>
        <div className="wb-picker-list">
          {visible.map((o) => (
            <button
              key={o.id}
              type="button"
              className={"interaction-person " + (ids.includes(o.id) ? "is-selected" : "")}
              aria-pressed={ids.includes(o.id)}
              onClick={() => toggleParticipant(o.id)}
            >
              <span className="interaction-avatar">{o.name[0]}</span>
              <span className="min-w-0 flex-1 text-left">
                <strong>{o.name}</strong>
                <small>{o.subtitle}</small>
              </span>
              {ids.includes(o.id) && <Check size={14} />}
            </button>
          ))}
          {ids
            .filter((id) => !options.some((o) => o.id === id))
            .map((id) => (
              <button key={id} type="button" onClick={() => toggleParticipant(id)}>
                {t.missing}
                <X size={13} />
              </button>
            ))}
          {!visible.length && <p className="interaction-empty">{t.empty}</p>}
        </div>
        <form
          className="interaction-temporary"
          onSubmit={(e) => {
            e.preventDefault();
            if (addTemporaryParticipant(name)) {
              setName("");
              search("");
            }
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.name} />
          <button type="submit" aria-label={t.add} disabled={!name.trim()}>
            <Plus size={14} />
          </button>
        </form>
        {multi && (
          <div className="wb-picker-multi">
            <div className="interaction-chip-grid">
              {modes.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setCollaboration(m)}
                  className={mode === m ? "is-active" : ""}
                >
                  {t.modes[m]}
                </button>
              ))}
            </div>
            {needsLead && (
              <select
                aria-label={mode === "synthesis" ? t.final : t.lead}
                value={lead?.id}
                onChange={(e) => setLeader(e.target.value)}
              >
                {people.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} · {o.subtitle}
                  </option>
                ))}
              </select>
            )}
            <div className="wb-picker-order">
              {people.map((o, i) => (
                <div className="wb-order" key={o.id}>
                  <span>
                    {i + 1} · {o.name}
                  </span>
                  {i > 0 && (
                    <button
                      type="button"
                      title={t.up}
                      aria-label={t.up}
                      onClick={() => {
                        const order = [...ids];
                        order.splice(i, 1);
                        order.splice(i - 1, 0, o.id);
                        useInteractionStore.setState({ selectedParticipantIds: order });
                      }}
                    >
                      <ArrowUp size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <footer className="interaction-sheet-foot wb-picker-foot">
        <span>
          {people.length ? people.length + " " + t.participants : t.pick}
        </span>
        <div>
          <button type="button" className="agent-btn" onClick={closeOverlay}>
            {t.cancel}
          </button>
          <button type="button" className="agent-btn-primary" disabled={!valid} onClick={start}>
            {t.next}
          </button>
        </div>
      </footer>
    </FloatingCard>
  );
}

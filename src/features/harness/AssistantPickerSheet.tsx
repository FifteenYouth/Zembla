import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, Plus, Search, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { useHarnessStore } from "./store";
import {
  assistantPickerEvent,
  buildParticipantOptions,
  useInteractionStore,
  type AssistantPickerContext,
  type CollaborationMode,
  type InteractionRequest,
  type MaterialScope,
  type WorkIntent,
} from "./interaction-state";
import type { getEditorContextSnapshot } from "../editor/store";

const t = zhCN.desk;

type Props = { workId: string; files: string[]; onConfirm: (r: InteractionRequest) => void };

export function AssistantPickerSheet({ workId, files, onConfirm }: Props) {
  const context = useInteractionStore((s) => s.pickerContext);
  useEffect(() => {
    function open(event: Event) {
      const { snapshot, path } = (
        event as CustomEvent<{
          snapshot?: ReturnType<typeof getEditorContextSnapshot>;
          path?: string;
        }>
      ).detail;
      useInteractionStore.getState().openAssistantPicker({
        workId,
        path: snapshot?.active_path ?? path ?? null,
        selectionText: snapshot?.selection_text ?? null,
        selectionStartLine: snapshot?.selection_start_line ?? null,
        selectionEndLine: snapshot?.selection_end_line ?? null,
      });
    }
    window.addEventListener(assistantPickerEvent, open);
    return () => {
      window.removeEventListener(assistantPickerEvent, open);
      useInteractionStore.getState().resetPicker();
    };
  }, [workId]);
  return context?.workId === workId ? (
    <Picker files={files} context={context} onConfirm={onConfirm} />
  ) : null;
}

function Picker({
  context,
  files,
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
    intent,
    setIntent,
    closeOverlay,
  } = useInteractionStore();
  const [query, search] = useState("");
  const [name, setName] = useState("");
  const [leader, setLeader] = useState(context.leadId ?? "");
  const [instruction, describe] = useState(context.instruction ?? "");
  const [file, setFile] = useState(context.path ?? files[0] ?? "");
  const [scope, setScope] = useState<MaterialScope>(
    context.initialScope ?? (context.selectionText ? "selection" : context.path ? "file" : "none"),
  );
  const [skill, setSkill] = useState(context.skillId ?? "");
  const skills = studio?.skills.filter((s) => s.enabled && s.owner_scope_kind === "studio") ?? [];
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);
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
  const valid =
    (scope !== "file" || files.includes(file)) &&
    people.length > 0 &&
    people.length === ids.length &&
    (!multi || modes.includes(mode));
  function start() {
    if (!valid) return;
    const req: InteractionRequest = {
      workId: context.workId,
      id: crypto.randomUUID(),
      source: context.source ?? (context.selectionText ? "editor-selection" : "editor-file"),
      path: scope === "file" ? file : scope === "selection" ? context.path : null,
      selectionText: scope === "selection" ? context.selectionText : null,
      selectionStartLine: scope === "selection" ? context.selectionStartLine : null,
      selectionEndLine: scope === "selection" ? context.selectionEndLine : null,
      materialScope: scope,
      participantIds: [...ids],
      participants: people,
      intent,
      collaboration: mode,
      ...(needsLead && lead ? { leadId: lead.id } : {}),
      instruction: instruction.trim(),
      skillId: skill,
      status: "confirmed",
      createdAt: new Date().toISOString(),
    };
    closeOverlay();
    onConfirm(req);
  }
  return (
    <dialog
      ref={dialog}
      className="interaction-sheet"
      aria-label={t.find}
      onCancel={closeOverlay}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && e.target instanceof HTMLDialogElement) {
          const r = e.target.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            closeOverlay();
        }
      }}
    >
      <header className="interaction-sheet-head">
        <div>
          <h2>{t.find}</h2>
          <p>{context.path ?? t.first}</p>
        </div>
        <button aria-label={t.close} onClick={closeOverlay}>
          <X size={16} />
        </button>
      </header>
      <div className="interaction-picker-body">
        <div className="interaction-picker-list">
          <label className="interaction-search">
            <Search size={15} />
            <input
              autoFocus
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder={t.search}
            />
          </label>
          {visible.map((o) => (
            <button
              key={o.id}
              className={"interaction-person " + (ids.includes(o.id) ? "is-selected" : "")}
              aria-pressed={ids.includes(o.id)}
              onClick={() => toggleParticipant(o.id)}
            >
              <span className="interaction-avatar">{o.name[0]}</span>
              <span className="min-w-0 flex-1 text-left">
                <strong>{o.name}</strong>
                <small>{o.subtitle}</small>
              </span>
              {ids.includes(o.id) && <Check size={15} />}
            </button>
          ))}
          {ids
            .filter((id) => !options.some((o) => o.id === id))
            .map((id) => (
              <button key={id} onClick={() => toggleParticipant(id)}>
                {t.missing}
                <X size={13} />
              </button>
            ))}
          {!visible.length && <p>{t.empty}</p>}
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
            <button aria-label={t.add} disabled={!name.trim()}>
              <Plus size={15} />
            </button>
          </form>
        </div>
        <aside className="interaction-picker-options">
          <div className="interaction-section-label">{t.action}</div>
          <div className="interaction-chip-grid">
            {(Object.keys(t.intents) as WorkIntent[]).map((k) => (
              <button
                key={k}
                className={intent === k ? "is-active" : ""}
                onClick={() => setIntent(k)}
              >
                {t.intents[k]}
              </button>
            ))}
          </div>
          <div className="interaction-section-label mt-4">{t.material}</div>
          <div className="interaction-chip-grid">
            {(Object.keys(t.scope) as MaterialScope[])
              .filter(
                (s) =>
                  s === "none" ||
                  (s === "file" && files.length > 0) ||
                  (s === "selection" && context.selectionText) ||
                  (s === "work" && workOverviews[context.workId]),
              )
              .map((s) => (
                <button
                  key={s}
                  className={scope === s ? "is-active" : ""}
                  onClick={() => setScope(s)}
                >
                  {t.scope[s]}
                </button>
              ))}
          </div>
          {scope === "file" && (
            <select
              aria-label={t.chooseFile}
              value={file}
              onChange={(e) => setFile(e.target.value)}
            >
              {files.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          )}
          {scope === "selection" && (
            <blockquote className="wb-selection">{context.selectionText}</blockquote>
          )}
          {multi && (
            <>
              <div className="interaction-section-label mt-4">{t.method}</div>
              <div className="interaction-chip-grid">
                {modes.map((m) => (
                  <button
                    key={m}
                    onClick={() => setCollaboration(m)}
                    className={mode === m ? "is-active" : ""}
                  >
                    {t.modes[m]}
                  </button>
                ))}
              </div>
              <p>{valid ? t.visibility[mode] : t.issue}</p>
              {needsLead && (
                <label>
                  {mode === "synthesis" ? t.final : t.lead}
                  <select value={lead?.id} onChange={(e) => setLeader(e.target.value)}>
                    {people.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} · {o.subtitle}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {people.map((o, i) => (
                <div className="wb-order" key={o.id}>
                  {i + 1} · {o.name}{" "}
                  {i > 0 && (
                    <button
                      title={t.up}
                      onClick={() => {
                        const order = [...ids];
                        order.splice(i, 1);
                        order.splice(i - 1, 0, o.id);
                        useInteractionStore.setState({ selectedParticipantIds: order });
                      }}
                    >
                      <ArrowUp size={13} />
                    </button>
                  )}
                </div>
              ))}
            </>
          )}
          {skills.length > 0 && (
            <select aria-label={t.skill} value={skill} onChange={(e) => setSkill(e.target.value)}>
              <option value="">{t.skill}</option>
              {skills.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          <textarea
            rows={3}
            value={instruction}
            placeholder={t.instruction}
            onChange={(e) => describe(e.target.value)}
          />
        </aside>
      </div>
      <footer className="interaction-sheet-foot">
        <span>
          {people.length ? people.length + " " + t.participants + " · " + t.modes[mode] : t.pick}
        </span>
        <div>
          <button className="agent-btn" onClick={closeOverlay}>
            {t.cancel}
          </button>
          <button className="agent-btn-primary" disabled={!valid} onClick={start}>
            {t.next}
          </button>
        </div>
      </footer>
    </dialog>
  );
}

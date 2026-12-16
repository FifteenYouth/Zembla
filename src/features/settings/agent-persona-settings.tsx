import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentMemoryMode, AgentProfileTarget } from "../../ipc/client";
import { actionClass } from "./settings-controls";
import {
  AGENT_IDS,
  useAgentProfiles,
  useEffectiveAgentNames,
} from "./store";

const t = zhCN.settings;
const MEMORY_MODES: readonly AgentMemoryMode[] = ["passive", "proactive", "free"];

function normalizeDraft(value: string): string {
  return value.replace(/\r\n/g, "\n").trim();
}

export function AgentPersonaSettings() {
  const {
    memoryMode,
    userProfile,
    souls,
    saving,
    error,
    setMemoryMode,
    saveProfile,
  } = useAgentProfiles();
  const effectiveNames = useEffectiveAgentNames();

  const [selectedTarget, setSelectedTarget] = useState<AgentProfileTarget>("user");
  const [editedDraft, setEditedDraft] = useState<{
    target: AgentProfileTarget;
    value: string;
  } | null>(null);
  const [notice, setNotice] = useState("");

  const savedValue =
    selectedTarget === "user" ? userProfile : souls[selectedTarget];
  const draft =
    editedDraft && editedDraft.target === selectedTarget
      ? editedDraft.value
      : savedValue;
  const dirty = normalizeDraft(draft) !== normalizeDraft(savedValue);

  function selectTarget(target: AgentProfileTarget) {
    setSelectedTarget(target);
    setEditedDraft(null);
    setNotice("");
  }

  async function onChooseMemoryMode(mode: AgentMemoryMode) {
    if (saving || mode === memoryMode) return;
    setNotice("");
    const ok = await setMemoryMode(mode);
    if (ok) {
      setNotice(t.agentMemoryModeSaved);
    }
  }

  async function onSave() {
    if (saving || !dirty) return;
    setNotice("");
    const ok = await saveProfile(selectedTarget, draft);
    if (ok) {
      setEditedDraft(null);
      setNotice(t.agentPersonaSaved);
    }
  }

  const targetDesc =
    selectedTarget === "user"
      ? t.agentPersonaUserDesc
      : t.agentPersonaSoulDesc(
          effectiveNames[selectedTarget],
          t.agentNamesRoles[selectedTarget].space,
        );

  const placeholder =
    selectedTarget === "user"
      ? t.agentPersonaUserPlaceholder
      : t.agentPersonaSoulPlaceholder(effectiveNames[selectedTarget]);

  return (
    <div
      data-unsaved={dirty ? "true" : undefined}
      data-settings-busy={saving ? "true" : undefined}
      className="flex min-h-0 flex-1 flex-col gap-3.5"
    >
      <p className="shrink-0 text-[12px] leading-5 text-ink-soft">
        {t.agentPersonaScopeHint}
      </p>

      <div className="shrink-0 space-y-2 rounded-lg border border-line bg-panel/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-medium text-ink">
            {t.agentMemoryModeTitle}
          </span>
        </div>
        <div
          role="group"
          aria-label={t.agentMemoryModeTitle}
          className="grid gap-2 sm:grid-cols-3"
        >
          {MEMORY_MODES.map((mode) => {
            const meta = t.agentMemoryModes[mode];
            const active = memoryMode === mode;
            return (
              <button
                key={mode}
                type="button"
                disabled={saving}
                aria-label={meta.label}
                aria-pressed={active}
                onClick={() => void onChooseMemoryMode(mode)}
                className={`rounded-md border px-2.5 py-2 text-left transition-colors disabled:opacity-60 ${
                  active
                    ? "border-accent bg-accent-soft/75 text-ink"
                    : "border-line bg-bg text-ink-soft hover:bg-bg-muted/70 hover:text-ink"
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className={`text-[12.5px] font-semibold ${active ? "text-accent" : "text-ink"}`}>
                    {meta.label}
                  </span>
                  <span className="rounded-sm bg-bg/80 px-1.5 py-0.5 text-[10.5px] text-ink-soft">
                    {meta.badge}
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-4 text-ink-soft">
                  {meta.desc}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5">
        <div
          role="group"
          aria-label={t.agentPersonaTargetLabel}
          className="flex shrink-0 flex-wrap gap-1.5"
        >
          <button
            type="button"
            aria-pressed={selectedTarget === "user"}
            onClick={() => selectTarget("user")}
            className={`inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-[12px] transition-colors ${
              selectedTarget === "user"
                ? "border-accent bg-accent-soft font-medium text-accent"
                : "border-line bg-bg text-ink-soft hover:text-ink"
            }`}
          >
            {userProfile.trim().length > 0 && (
              <span aria-hidden="true" className="size-1.5 rounded-full bg-ok" />
            )}
            <span>{t.agentPersonaUserTab}</span>
          </button>

          {AGENT_IDS.map((id) => {
            const active = selectedTarget === id;
            const hasContent = souls[id].trim().length > 0;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => selectTarget(id)}
                className={`inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-[12px] transition-colors ${
                  active
                    ? "border-accent bg-accent-soft font-medium text-accent"
                    : "border-line bg-bg text-ink-soft hover:text-ink"
                }`}
              >
                {hasContent && (
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-ok" />
                )}
                <span>{effectiveNames[id]}</span>
              </button>
            );
          })}
        </div>

        <p className="shrink-0 text-[12px] leading-5 text-ink-soft">{targetDesc}</p>

        <textarea
          aria-label={t.agentPersonaEditorLabel}
          value={draft}
          placeholder={placeholder}
          disabled={saving}
          onChange={(event) => {
            setEditedDraft({
              target: selectedTarget,
              value: event.currentTarget.value,
            });
            setNotice("");
          }}
          className="min-h-0 w-full flex-1 resize-none rounded-md border border-line bg-bg px-3 py-2.5 font-mono text-[12.5px] leading-6 text-ink outline-none focus:border-accent"
        />
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line pt-3">
        <span
          role="status"
          className={`text-xs ${error ? "text-danger" : dirty ? "text-accent" : "text-ink-soft"}`}
        >
          {error || (dirty ? t.agentPersonaUnsaved : notice)}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving || !draft.trim()}
            onClick={() => {
              setEditedDraft({ target: selectedTarget, value: "" });
              setNotice("");
            }}
            className={actionClass}
          >
            <RotateCcw size={13} aria-hidden="true" />
            {t.agentPersonaClear}
          </button>
          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => void onSave()}
            className="inline-flex h-8 items-center rounded-sm bg-accent px-3.5 text-[12.5px] font-medium text-white hover:opacity-90 disabled:opacity-45"
          >
            {t.agentPersonaSave}
          </button>
        </div>
      </div>
    </div>
  );
}

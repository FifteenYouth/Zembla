import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentNames } from "../../ipc/client";
import { actionClass } from "./settings-controls";
import {
  AGENT_IDS,
  DEFAULT_AGENT_NAMES,
  emptyAgentNames,
  useAgentNames,
  usePreferences,
  type AgentId,
} from "./store";

const t = zhCN.settings;

type Scope = "global" | "work";
type DraftMap = Record<AgentId, string>;

function toDraft(names: AgentNames): DraftMap {
  return {
    preference: names.preference ?? "",
    manuscript: names.manuscript ?? "",
    outline: names.outline ?? "",
    entry: names.entry ?? "",
    board: names.board ?? "",
    guide: names.guide ?? "",
  };
}

function toPayload(draft: DraftMap): AgentNames {
  const clean = (value: string) => {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  };
  return {
    preference: clean(draft.preference),
    manuscript: clean(draft.manuscript),
    outline: clean(draft.outline),
    entry: clean(draft.entry),
    board: clean(draft.board),
    guide: clean(draft.guide),
  };
}

function isSameNames(a: AgentNames, b: AgentNames): boolean {
  return AGENT_IDS.every((id) => (a[id]?.trim() || null) === (b[id]?.trim() || null));
}

export function AgentNamesSettings() {
  const work = usePreferences((s) => s.work);
  const { globalNames, workNames, saving, error, saveGlobal, saveWork } = useAgentNames();
  const canEditWork = Boolean(work && !work.read_only);
  const currentWorkId = work?.id ?? null;
  const [scope, setScope] = useState<Scope>("global");
  const [editedDraft, setEditedDraft] = useState<{
    scope: Scope;
    workId: string | null;
    values: DraftMap;
  } | null>(null);
  const [notice, setNotice] = useState("");

  const activeScope: Scope = scope === "work" && canEditWork ? "work" : "global";
  const savedSource = activeScope === "work" ? workNames : globalNames;
  const draft =
    editedDraft &&
    editedDraft.scope === activeScope &&
    editedDraft.workId === currentWorkId
      ? editedDraft.values
      : toDraft(savedSource);
  const payload = toPayload(draft);
  const dirty = !isSameNames(payload, savedSource);
  const hasOverrides = AGENT_IDS.some((id) => Boolean(payload[id]));

  function switchScope(nextScope: Scope) {
    if (nextScope === "work" && !canEditWork) return;
    setScope(nextScope);
    setEditedDraft(null);
    setNotice("");
  }

  function updateDraftField(id: AgentId, value: string) {
    setEditedDraft({
      scope: activeScope,
      workId: currentWorkId,
      values: { ...draft, [id]: value },
    });
    setNotice("");
  }

  async function onSave() {
    if (saving) return;
    setNotice("");
    if (activeScope === "work" && work) {
      const ok = await saveWork(work.id, payload);
      if (ok) {
        setEditedDraft(null);
        setNotice(t.agentNamesSavedWork);
      }
      return;
    }
    const ok = await saveGlobal(payload);
    if (ok) {
      setEditedDraft(null);
      setNotice(t.agentNamesSavedGlobal);
    }
  }

  function onResetAll() {
    setEditedDraft({
      scope: activeScope,
      workId: currentWorkId,
      values: toDraft(emptyAgentNames),
    });
    setNotice("");
  }

  const scopeHint =
    activeScope === "work" && work
      ? t.agentNamesScopeWorkHint(work.title)
      : !work
        ? t.agentNamesNoWorkHint
        : work.read_only
          ? t.agentNamesReadOnlyHint
          : t.agentNamesScopeGlobalHint;

  return (
    <div
      data-unsaved={dirty ? "true" : undefined}
      data-settings-busy={saving ? "true" : undefined}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="mb-4 shrink-0 rounded-lg border border-line bg-panel/60 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-ink">{t.agentNamesScopeLabel}</span>
          <div
            role="group"
            aria-label={t.agentNamesScopeLabel}
            className="inline-grid grid-cols-2 rounded-sm border border-line bg-bg p-0.5"
          >
            <button
              type="button"
              aria-pressed={activeScope === "global"}
              onClick={() => switchScope("global")}
              className={`rounded-sm px-3 py-1 text-[12px] transition-colors ${
                activeScope === "global"
                  ? "bg-accent-soft font-medium text-accent"
                  : "text-ink-soft hover:text-ink"
              }`}
            >
              {t.agentNamesScopeGlobal}
            </button>
            <button
              type="button"
              disabled={!canEditWork}
              aria-pressed={activeScope === "work"}
              onClick={() => switchScope("work")}
              className={`rounded-sm px-3 py-1 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                activeScope === "work"
                  ? "bg-accent-soft font-medium text-accent"
                  : "text-ink-soft hover:text-ink"
              }`}
            >
              {work ? t.agentNamesScopeWorkWithTitle(work.title) : t.agentNamesScopeWork}
            </button>
          </div>
        </div>
        <p className="mt-2 text-[12px] leading-5 text-ink-soft">{scopeHint}</p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-2">
        {AGENT_IDS.map((id) => {
          const role = t.agentNamesRoles[id];
          const globalValue = globalNames[id]?.trim() || DEFAULT_AGENT_NAMES[id];
          const placeholder =
            activeScope === "work"
              ? t.agentNamesInheritPlaceholder(globalValue)
              : t.agentNamesDefaultPlaceholder(DEFAULT_AGENT_NAMES[id]);
          const value = draft[id];

          return (
            <div
              key={id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line/70 py-3 last:border-0"
            >
              <div className="min-w-44 flex-1">
                <div className="flex items-center gap-2">
                  <span className="rounded-sm bg-bg-subtle px-1.5 py-0.5 font-serif text-[11.5px] font-semibold text-ink">
                    {role.space}
                  </span>
                  <span className="text-[12.5px] text-ink-soft">{role.duty}</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  maxLength={32}
                  aria-label={`${role.space} ${t.agentNamesHeading}`}
                  value={value}
                  placeholder={placeholder}
                  onChange={(event) => {
                    updateDraftField(id, event.currentTarget.value);
                  }}
                  className="h-8 w-44 rounded-sm border border-line bg-bg px-2.5 text-[13px] text-ink outline-none focus:border-accent"
                />
                <button
                  type="button"
                  disabled={!value}
                  onClick={() => {
                    updateDraftField(id, "");
                  }}
                  className={`${actionClass} h-8 px-2.5 text-[12px] disabled:opacity-35`}
                >
                  {t.agentNamesClearOne}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-2 flex shrink-0 items-center justify-between gap-3 border-t border-line pt-3">
        <span
          role="status"
          className={`text-xs ${error ? "text-danger" : dirty ? "text-accent" : "text-ink-soft"}`}
        >
          {error || (dirty ? t.agentNamesUnsaved : notice)}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving || !hasOverrides}
            onClick={onResetAll}
            className={actionClass}
          >
            <RotateCcw size={13} />
            {activeScope === "work" ? t.agentNamesResetWork : t.agentNamesResetGlobal}
          </button>
          <button
            type="button"
            disabled={saving || !dirty}
            onClick={() => void onSave()}
            className="inline-flex h-8 items-center rounded-sm bg-accent px-3.5 text-[12.5px] font-medium text-white hover:opacity-90 disabled:opacity-45"
          >
            {t.agentNamesSave}
          </button>
        </div>
      </div>
    </div>
  );
}

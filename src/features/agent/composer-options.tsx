import { Check, ChevronDown, Feather, Layers3 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentEffort } from "../../ipc/client";
import type { selectableEfforts } from "./reasoning-effort";

type ExplicitEffort = (typeof selectableEfforts)[number];

const t = zhCN.agent;
const trigger =
  "inline-flex h-8 min-w-0 items-center gap-1 rounded-md px-1.5 text-[12px] text-ink-soft hover:bg-bg-muted hover:text-ink aria-expanded:bg-accent-soft aria-expanded:text-accent disabled:opacity-50";
const popup =
  "absolute bottom-full inset-x-0 z-10 mb-1.5 rounded-[8px] border border-line bg-bg shadow-pop";

export interface ComposerModelGroup {
  id: string;
  name: string;
  models: string[];
}

export function ComposerOptions({
  providerId,
  model,
  effort,
  effortChoices,
  profileName,
  profileNote,
  editableEfforts,
  hasEffortOverride,
  onEffortOverride,
  groups,
  providerLocked = false,
  disabled,
  onModel,
  onEffort,
}: {
  providerId: string;
  model: string;
  effort: AgentEffort;
  effortChoices: readonly AgentEffort[];
  profileName: string;
  profileNote: string | undefined;
  editableEfforts: readonly ExplicitEffort[];
  hasEffortOverride: boolean;
  onEffortOverride: (levels: readonly ExplicitEffort[] | null) => void;
  groups: ComposerModelGroup[];
  providerLocked?: boolean;
  disabled: boolean;
  onModel: (providerId: string, model: string) => void;
  onEffort: (effort: AgentEffort) => void;
}) {
  const [panel, setPanel] = useState<"model" | "effort" | null>(null);
  const [preview, setPreviewEffort] = useState(effort);
  const [overrides, setOverrides] = useState<ExplicitEffort[]>([]);
  const [saveFailed, setSaveFailed] = useState(false);
  const previewEffort = effortChoices.includes(preview) ? preview : effort;
  const controls = useRef<HTMLDivElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const effortButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const providerName = groups.find((group) => group.id === providerId)?.name;
  const effortStep = effortChoices.indexOf(previewEffort);

  useEffect(() => {
    if (!panel) return;
    function closeOutside(event: Event) {
      const target = event.target;
      if (target instanceof Node && !controls.current?.contains(target)) setPanel(null);
    }
    // A scrollbar, a group heading, or empty space can blur an option without
    // moving focus to any other control. That is not an outside interaction.
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [panel]);

  function close() {
    (panel === "model" ? modelButton : effortButton).current?.focus();
    setPanel(null);
  }

  return (
    <div
      ref={controls}
      className="flex min-w-0 flex-1 items-center gap-1"
      onKeyDown={(event) => {
        if (event.key === "Escape" && panel) {
          event.preventDefault();
          close();
        }
      }}
    >
      <button
        ref={modelButton}
        type="button"
        className={`${trigger} max-w-full`}
        aria-label={t.chooseModel}
        title={providerName ? `${providerName} · ${model}` : model}
        aria-expanded={panel === "model"}
        aria-controls={panel === "model" ? `${id}-models` : undefined}
        disabled={disabled || !groups.length}
        onClick={() => setPanel(panel === "model" ? null : "model")}
      >
        <Layers3
          size={14}
          strokeWidth={1.6}
          className="hidden shrink-0 @min-[300px]/composer:block"
          aria-hidden="true"
        />
        <span className="truncate font-medium">{model || t.chooseModel}</span>
        <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
      </button>
      <button
        ref={effortButton}
        type="button"
        aria-label={t.effort}
        title={`${t.effort} · ${t.efforts[effort]}`}
        aria-expanded={panel === "effort"}
        aria-controls={panel === "effort" ? `${id}-effort` : undefined}
        className={`${trigger} shrink-0`}
        disabled={disabled || !model}
        onClick={() => {
          setPreviewEffort(effort);
          setOverrides(editableEfforts.filter((level) => effortChoices.includes(level)));
          setSaveFailed(false);
          setPanel(panel === "effort" ? null : "effort");
        }}
      >
        <Feather size={15} strokeWidth={1.6} aria-hidden="true" />
        <span className="hidden @min-[330px]/composer:inline">{t.efforts[effort]}</span>
      </button>

      {panel === "model" && (
        <div
          id={`${id}-models`}
          role="group"
          aria-label={t.chooseModel}
          aria-describedby={providerLocked ? `${id}-provider-lock` : undefined}
          tabIndex={0}
          className={`${popup} right-auto max-h-[min(35vh,228px)] w-60 max-w-full touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain px-2 py-1.5 [scrollbar-gutter:stable]`}
        >
          {providerLocked && <p id={`${id}-provider-lock`} className="border-b border-line px-2 py-1 text-[11px] text-ink-soft">
            {t.sessionProviderLocked}
          </p>}
          {groups.map((group) => (
            <div key={group.id} role="group" aria-label={group.name} className="py-0.5">
              <p
                title={group.name}
                className="sticky top-0 z-10 flex items-center gap-2 bg-bg px-2 py-1 font-serif text-[13px] font-semibold text-ink-soft"
              >
                <span
                  className="size-1.5 shrink-0 rotate-45 border border-accent"
                  aria-hidden="true"
                />
                <span className="max-w-[85%] truncate">{group.name}</span>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
              </p>
              {group.models.map((name) => {
                const active = group.id === providerId && model === name;
                return (
                  <button
                    type="button"
                    key={name}
                    autoFocus={active}
                    aria-pressed={active}
                    title={name}
                    disabled={disabled}
                    onClick={() => {
                      onModel(group.id, name);
                      close();
                    }}
                    className="flex min-h-7 w-full scroll-mt-8 items-center justify-between gap-2 rounded-sm py-1 pr-2 pl-[22px] text-left text-[12px] text-ink hover:bg-bg-muted aria-pressed:bg-accent-soft aria-pressed:text-accent"
                  >
                    <span className="truncate">{name}</span>
                    {active && <Check size={14} className="shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {panel === "effort" && (
        <div
          id={`${id}-effort`}
          role="group"
          aria-label={t.effort}
          className={`${popup} max-h-[50vh] overflow-y-auto px-3.5 pt-3.5 pb-3`}
        >
          <label
            htmlFor={effortChoices.length > 1 ? `${id}-slider` : undefined}
            className="flex items-center gap-2"
          >
            <Feather size={16} strokeWidth={1.5} className="text-accent" aria-hidden="true" />
            <span className="font-serif text-[15px] font-semibold tracking-wider">
              {t.effortTitle}
            </span>
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
            <span className="font-mark text-[12px] italic text-ink-soft">{t.effortLabel}</span>
          </label>
          <p className="mt-2 text-[12px] text-ink-soft">
            {profileName} · {t.effortProviderPreset}
          </p>
          {profileNote && <p className="mt-1 text-[12px] text-ink-soft">{profileNote}</p>}
          <div className="mt-2 mb-3">
            {effortChoices.length > 1 && (
              <input
                autoFocus
                type="range"
                id={`${id}-slider`}
                min={0}
                max={effortChoices.length - 1}
                step={1}
                value={effortStep}
                aria-label={t.effort}
                aria-valuetext={`${t.efforts[previewEffort]} · ${t.effortNames[previewEffort]}`}
                aria-describedby={`${id}-hint`}
                disabled={disabled}
                onChange={(event) => {
                  const level = effortChoices[event.currentTarget.valueAsNumber];
                  if (level) setPreviewEffort(level);
                }}
                className="mb-2 w-full accent-accent"
              />
            )}
            <div className="grid grid-cols-3 gap-1 sm:grid-cols-4">
              {effortChoices.map((level) => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={previewEffort === level}
                  aria-label={`${t.effortNames[level]} · ${t.efforts[level]}`}
                  title={level}
                  disabled={disabled}
                  onClick={() => setPreviewEffort(level)}
                  className="flex flex-col items-center rounded border border-line px-1 py-1 text-ink-soft hover:text-accent aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent"
                >
                  <span className="font-serif text-[14px]">{t.efforts[level]}</span>
                  <span className="text-[10px]">{level}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-line pt-2.5">
            <p id={`${id}-hint`} className="font-serif text-[13px] leading-5 text-ink-soft">
              {t.effortHints[previewEffort]}
            </p>
            <button
              type="button"
              disabled={disabled}
              className="h-7 shrink-0 rounded-sm bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90"
              onClick={() => {
                onEffort(previewEffort);
                close();
              }}
            >
              {t.effortApply}
            </button>
          </div>
          {editableEfforts.length > 0 && (
            <details className="mt-3 border-t border-line pt-2">
              <summary className="cursor-pointer text-[12px] font-medium">
                {t.effortCustomize}
              </summary>
              <p className="my-2 text-[12px] text-ink-soft">{t.effortCustomHint}</p>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {editableEfforts.map((level) => (
                  <label key={level} className="flex items-center gap-1 text-[12px]">
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={overrides.includes(level)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setOverrides((values) =>
                          checked ? [...values, level] : values.filter((v) => v !== level),
                        );
                      }}
                    />
                    {level}
                  </label>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={disabled}
                  className="text-[12px] text-accent"
                  onClick={() => {
                    try {
                      onEffortOverride(overrides);
                      // A removed level must not reappear when reopening the conversation.
                      if (effort !== "default" && !overrides.includes(effort)) onEffort("default");
                      close();
                    } catch {
                      setSaveFailed(true);
                    }
                  }}
                >
                  {t.effortCustomSave}
                </button>
                {hasEffortOverride && (
                  <button
                    type="button"
                    disabled={disabled}
                    className="text-[12px] text-accent"
                    onClick={() => {
                      try {
                        onEffortOverride(null);
                        onEffort("default");
                        close();
                      } catch {
                        setSaveFailed(true);
                      }
                    }}
                  >
                    {t.effortRestore}
                  </button>
                )}
              </div>
              {saveFailed && (
                <p role="alert" className="mt-1 text-[12px]">
                  {t.effortCustomFailed}
                </p>
              )}
            </details>
          )}
        </div>
      )}
    </div>
  );
}

import { Check, ChevronDown, Feather, Layers3 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentEffort } from "../../ipc/client";

const t = zhCN.agent;
const trigger =
  "inline-flex min-w-0 items-center gap-1 text-[11.5px] text-ink-soft hover:text-ink aria-expanded:bg-accent-soft aria-expanded:text-accent disabled:opacity-50";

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
  groups,
  showProviderHint = false,
  disabled,
  onModel,
  onEffort,
}: {
  providerId: string;
  model: string;
  effort: AgentEffort;
  effortChoices: readonly AgentEffort[];
  groups: ComposerModelGroup[];
  showProviderHint?: boolean;
  disabled: boolean;
  onModel: (providerId: string, model: string) => void;
  onEffort: (effort: AgentEffort) => void;
}) {
  const [panel, setPanel] = useState<"model" | "effort" | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const effortButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const providerName = groups.find((group) => group.id === providerId)?.name;
  const hasEffortChoices = effortChoices.length > 1;

  useEffect(() => {
    if (!panel) return;
    function closeOutside(event: Event) {
      const target = event.target;
      if (target instanceof Node && !controls.current?.contains(target)) setPanel(null);
    }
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
          size={13}
          strokeWidth={1.65}
          className="hidden shrink-0 @min-[300px]/composer:block"
          aria-hidden="true"
        />
        <span className="truncate font-medium">{model || t.chooseModel}</span>
        <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
      </button>

      {hasEffortChoices && (
        <div className="composer-effort-wrap relative flex shrink-0 items-center">
          <button
            ref={effortButton}
            type="button"
            aria-label={t.effort}
            title={`${t.effortTitle} · ${t.efforts[effort]}`}
            aria-expanded={panel === "effort"}
            aria-controls={panel === "effort" ? `${id}-effort` : undefined}
            className={`${trigger} shrink-0`}
            disabled={disabled || !model}
            onClick={() => setPanel(panel === "effort" ? null : "effort")}
          >
            <Feather size={13} strokeWidth={1.65} aria-hidden="true" />
            <span className="hidden @min-[330px]/composer:inline">{t.efforts[effort]}</span>
            <ChevronDown size={11} className="shrink-0" aria-hidden="true" />
          </button>

          {panel === "effort" && (
            <div
              id={`${id}-effort`}
              role="group"
              aria-label={t.effort}
              className="agent-popover left-0 max-h-[40vh] w-44 overflow-y-auto p-1.5"
            >
              <p className="agent-popover-group-title">{t.effortTitle}</p>
              <div className="space-y-0.5">
                {effortChoices.map((level) => {
                  const active = level === effort;
                  return (
                    <button
                      key={level}
                      type="button"
                      autoFocus={active}
                      aria-pressed={active}
                      disabled={disabled}
                      onClick={() => {
                        onEffort(level);
                        close();
                      }}
                      className="agent-popover-option"
                    >
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span>{t.efforts[level]}</span>
                        <span className="font-mono text-[10.5px] opacity-60">{level}</span>
                      </span>
                      {active && <Check size={14} className="shrink-0" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {panel === "model" && (
        <div
          id={`${id}-models`}
          role="group"
          aria-label={t.chooseModel}
          aria-describedby={showProviderHint ? `${id}-provider-hint` : undefined}
          tabIndex={0}
          className="agent-popover left-0 max-h-[min(38vh,260px)] w-64 max-w-full touch-pan-y overflow-x-hidden overflow-y-auto p-1.5 [scrollbar-gutter:stable]"
        >
          {showProviderHint && (
            <p
              id={`${id}-provider-hint`}
              className="mb-1 border-b border-line px-2.5 py-1.5 text-[11px] leading-4 text-ink-soft"
            >
              {t.sessionProviderHint}
            </p>
          )}
          {groups.map((group) => (
            <div key={group.id} role="group" aria-label={group.name} className="py-0.5">
              <p title={group.name} className="agent-popover-group-title truncate">
                {group.name}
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
                    className="agent-popover-option scroll-mt-8"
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
    </div>
  );
}

import { Check, ChevronDown, Layers3, SlidersHorizontal } from "lucide-react";
import { useId, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { agentEfforts, type AgentEffort } from "../../ipc/client";

const t = zhCN.agent;
const trigger =
  "inline-flex h-8 min-w-0 items-center gap-1.5 rounded-sm px-2 text-[12px] text-ink-soft hover:bg-bg-muted hover:text-ink aria-expanded:bg-accent-soft aria-expanded:text-accent disabled:opacity-50";
const popup =
  "absolute bottom-full left-0 z-10 mb-3 w-full max-w-80 rounded-[8px] border border-line bg-bg shadow-pop";

export interface ComposerModelGroup {
  id: string;
  name: string;
  models: string[];
}

export function ComposerOptions({
  providerId,
  model,
  effort,
  groups,
  disabled,
  onModel,
  onEffort,
}: {
  providerId: string;
  model: string;
  effort: AgentEffort;
  groups: ComposerModelGroup[];
  disabled: boolean;
  onModel: (providerId: string, model: string) => void;
  onEffort: (effort: AgentEffort) => void;
}) {
  const [panel, setPanel] = useState<"model" | "effort" | null>(null);
  const [previewEffort, setPreviewEffort] = useState(effort);
  const modelButton = useRef<HTMLButtonElement>(null);
  const effortButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const providerName = groups.find((group) => group.id === providerId)?.name;
  const effortStep = agentEfforts.indexOf(previewEffort);
  const effortProgress = (effortStep / (agentEfforts.length - 1)) * 100;

  function close() {
    (panel === "model" ? modelButton : effortButton).current?.focus();
    setPanel(null);
  }

  return (
    <div
      className="relative flex min-w-0 flex-1 items-center gap-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPanel(null);
      }}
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
        aria-controls={`${id}-models`}
        disabled={disabled || !groups.length}
        onClick={() => setPanel(panel === "model" ? null : "model")}
      >
        <Layers3 size={14} strokeWidth={1.6} className="shrink-0" aria-hidden="true" />
        <span className="truncate font-medium">{model || t.chooseModel}</span>
        <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
      </button>
      <button
        ref={effortButton}
        type="button"
        aria-label={t.effort}
        title={t.effort}
        aria-expanded={panel === "effort"}
        aria-controls={`${id}-effort`}
        className={`${trigger} shrink-0`}
        disabled={disabled || !model}
        onClick={() => {
          setPreviewEffort(effort);
          setPanel(panel === "effort" ? null : "effort");
        }}
      >
        <SlidersHorizontal size={13} strokeWidth={1.6} aria-hidden="true" />
        <span>{t.efforts[effort]}</span>
      </button>

      {panel === "model" && (
        <div
          id={`${id}-models`}
          role="group"
          aria-label={t.chooseModel}
          className={`${popup} max-h-72 overflow-auto p-1.5`}
        >
          {groups.map((group) => (
            <div key={group.id} className="space-y-0.5 py-1">
              <p className="px-2 py-1 text-[11px] font-semibold text-ink-soft">{group.name}</p>
              {group.models.map((name) => {
                const active = group.id === providerId && model === name;
                return (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={active}
                    title={name}
                    disabled={disabled}
                    onClick={() => {
                      onModel(group.id, name);
                      close();
                    }}
                    className="flex min-h-8 w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-[12px] text-ink hover:bg-bg-muted aria-pressed:bg-accent-soft aria-pressed:text-accent"
                  >
                    <span className="min-w-0 wrap-anywhere">{name}</span>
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
          className={`${popup} space-y-2 p-3`}
        >
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`${id}-slider`} className="text-[12px] font-medium">
              {t.effort}
            </label>
            <output
              htmlFor={`${id}-slider`}
              className="rounded-sm bg-accent-soft px-2 py-0.5 text-[12px] text-accent"
            >
              {t.efforts[previewEffort]}
            </output>
          </div>
          <input
            type="range"
            id={`${id}-slider`}
            min={0}
            max={agentEfforts.length - 1}
            step={1}
            value={effortStep}
            aria-valuetext={t.efforts[previewEffort]}
            onChange={(event) => {
              const level = agentEfforts[event.currentTarget.valueAsNumber];
              if (level) setPreviewEffort(level);
            }}
            style={{
              backgroundImage: `linear-gradient(to right, var(--color-accent) ${effortProgress}%, var(--color-bg-muted) ${effortProgress}%)`,
            }}
            className="block h-6 w-full cursor-pointer appearance-none rounded-full bg-transparent bg-size-[100%_6px] bg-center bg-no-repeat [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-accent [&::-webkit-slider-thumb]:bg-bg"
          />
          <div className="flex justify-between gap-1 text-[11px] text-ink-soft" aria-hidden="true">
            {agentEfforts.map((level) => (
              <span key={level}>{t.efforts[level]}</span>
            ))}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={disabled}
              className="h-7 rounded-sm bg-accent-soft px-2.5 text-[12px] font-medium text-accent hover:bg-bg-muted"
              onClick={() => {
                onEffort(previewEffort);
                close();
              }}
            >
              {t.effortApply}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

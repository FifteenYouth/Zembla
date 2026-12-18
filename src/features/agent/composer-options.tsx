import { Check, ChevronDown, Feather, Layers3 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { agentEfforts, type AgentEffort } from "../../ipc/client";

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
  groups,
  providerLocked = false,
  disabled,
  onModel,
  onEffort,
}: {
  providerId: string;
  model: string;
  effort: AgentEffort;
  groups: ComposerModelGroup[];
  providerLocked?: boolean;
  disabled: boolean;
  onModel: (providerId: string, model: string) => void;
  onEffort: (effort: AgentEffort) => void;
}) {
  const [panel, setPanel] = useState<"model" | "effort" | null>(null);
  const [previewEffort, setPreviewEffort] = useState(effort);
  const controls = useRef<HTMLDivElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const effortButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const providerName = groups.find((group) => group.id === providerId)?.name;
  const effortStep = agentEfforts.indexOf(previewEffort);
  const effortProgress = (effortStep / (agentEfforts.length - 1)) * 100;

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
          <label htmlFor={`${id}-slider`} className="flex items-center gap-2">
            <Feather size={16} strokeWidth={1.5} className="text-accent" aria-hidden="true" />
            <span className="font-serif text-[15px] font-semibold tracking-wider">
              {t.effortTitle}
            </span>
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
            <span className="font-mark text-[12px] italic text-ink-soft">{t.effortLabel}</span>
          </label>
          <div className="relative mt-2 mb-3">
            <input
              autoFocus
              type="range"
              id={`${id}-slider`}
              min={0}
              max={agentEfforts.length - 1}
              step={1}
              value={effortStep}
              aria-label={t.effort}
              aria-valuetext={`${t.efforts[previewEffort]} · ${t.effortNames[previewEffort]}`}
              aria-describedby={`${id}-hint`}
              disabled={disabled}
              onChange={(event) => {
                const level = agentEfforts[event.currentTarget.valueAsNumber];
                if (level) setPreviewEffort(level);
              }}
              className="peer absolute inset-x-[calc(10%-8px)] top-0 z-10 m-0 h-8 w-[calc(80%+16px)] cursor-pointer appearance-none opacity-0 [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-[10%] top-4 h-px bg-ink-faint/50"
            >
              <div className="h-px bg-accent" style={{ width: `${effortProgress}%` }} />
            </div>
            <div className="grid grid-cols-5 rounded-sm peer-focus-visible:outline-1 peer-focus-visible:outline-accent/60">
              {agentEfforts.map((level, index) => (
                <button
                  key={level}
                  type="button"
                  tabIndex={-1}
                  aria-pressed={previewEffort === level}
                  aria-label={`${t.effortNames[level]} · ${t.efforts[level]}`}
                  disabled={disabled}
                  onClick={() => setPreviewEffort(level)}
                  className="group flex flex-col items-center text-ink-soft hover:text-accent aria-pressed:text-accent"
                >
                  <span aria-hidden="true" className="relative grid h-8 place-items-center">
                    <span
                      className={`grid size-2 rotate-45 place-items-center border bg-bg ${index <= effortStep ? "border-accent" : "border-ink-faint"} group-aria-pressed:size-3 group-aria-pressed:bg-accent group-aria-pressed:ring-2 group-aria-pressed:ring-bg`}
                    >
                      {previewEffort === level && <span className="size-1 bg-bg" />}
                    </span>
                  </span>
                  <span className="font-serif text-[15px] leading-5 tracking-wider group-aria-pressed:font-semibold">
                    {t.effortNames[level]}
                  </span>
                  <span className="mt-0.5 text-[11px]">{t.efforts[level]}</span>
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
        </div>
      )}
    </div>
  );
}

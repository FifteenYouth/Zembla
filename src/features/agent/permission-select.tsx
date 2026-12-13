import { Check, ChevronDown, ShieldCheck } from "lucide-react";
import { useId, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentPermission } from "./harness";

const t = zhCN.agent;

export function PermissionSelect({
  value,
  disabled,
  onSelect,
}: {
  value: AgentPermission;
  disabled: boolean;
  onSelect: (value: AgentPermission) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const options: AgentPermission[] = ["strict", "auto", "full"];

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div
      className="flex shrink-0 items-center"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={`${t.permissions} · ${t.permissionOptions[value].label}`}
        title={t.permissionOptions[value].detail}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex min-h-8 min-w-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-semibold transition-colors hover:bg-bg-muted disabled:opacity-55 ${value === "full" ? "bg-danger/5 text-danger" : value === "auto" ? "text-accent" : "text-ink-soft"}`}
      >
        <ShieldCheck size={15} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{t.permissionOptions[value].label}</span>
        <ChevronDown size={12} className="shrink-0" aria-hidden="true" />
      </button>
      {open && !disabled && (
        <div
          id={id}
          role="group"
          aria-label={t.permissions}
          className="absolute bottom-full right-0 z-20 mb-1.5 max-h-[50vh] w-72 max-w-full overflow-y-auto rounded-lg border border-line bg-bg p-1.5 shadow-pop"
        >
          <p className="px-2.5 py-1.5 text-[11px] font-semibold text-ink-soft">{t.permissions}</p>
          {options.map((option) => (
            <button
              key={option}
              type="button"
              autoFocus={option === value}
              aria-pressed={option === value}
              aria-label={t.permissionOptions[option].label}
              onClick={() => {
                onSelect(option);
                close();
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-bg-muted aria-pressed:bg-accent-soft"
            >
              <span className="min-w-0 flex-1">
                <span
                  className={`block text-[13px] font-semibold ${option === "full" ? "text-danger" : "text-ink"}`}
                >
                  {t.permissionOptions[option].label}
                </span>
                <span className="mt-0.5 block text-[12px] leading-5 text-ink-soft">
                  {t.permissionOptions[option].detail}
                </span>
              </span>
              {option === value && (
                <Check size={15} className="shrink-0 text-accent" aria-hidden="true" />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

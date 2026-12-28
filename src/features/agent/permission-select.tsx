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
        className={`inline-flex min-w-0 items-center gap-1 text-[11.5px] font-medium transition-colors disabled:opacity-55 ${
          value === "full"
            ? "text-danger"
            : value === "auto"
              ? "text-accent"
              : "text-ink-soft hover:text-ink"
        }`}
      >
        <ShieldCheck size={13} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{t.permissionOptions[value].label}</span>
        <ChevronDown size={11} className="shrink-0" aria-hidden="true" />
      </button>
      {open && !disabled && (
        <div
          id={id}
          role="group"
          aria-label={t.permissions}
          className="agent-popover right-0 max-h-[50vh] w-72 max-w-full overflow-y-auto p-1.5"
        >
          <p className="agent-popover-group-title">{t.permissions}</p>
          <div className="space-y-0.5">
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
                className="agent-popover-option items-start py-2"
              >
                <span className="min-w-0 flex-1">
                  <span
                    className={`block text-[12.5px] font-medium ${
                      option === "full" ? "text-danger" : "text-ink"
                    }`}
                  >
                    {t.permissionOptions[option].label}
                  </span>
                  <span className="mt-0.5 block text-[11.5px] leading-4.5 font-normal text-ink-soft">
                    {t.permissionOptions[option].detail}
                  </span>
                </span>
                {option === value && (
                  <Check size={14} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

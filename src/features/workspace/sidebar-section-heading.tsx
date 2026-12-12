import type { KeyboardEventHandler, ReactNode, Ref } from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";

export function SidebarSectionHeading({
  label, Icon, expanded, controls, onToggle, actions, buttonRef, onKeyDown,
}: {
  label: string;
  Icon: LucideIcon;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
  actions?: ReactNode;
  buttonRef?: Ref<HTMLButtonElement>;
  onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
}) {
  return (
    <div className="relative">
      <h2>
        <button ref={buttonRef} type="button" aria-expanded={expanded} aria-controls={controls}
          onClick={onToggle} onKeyDown={onKeyDown}
          className="flex h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-semibold text-ink hover:bg-row-hover">
          <Icon size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-accent" />
          <span className="flex-1">{label}</span>
          <ChevronRight size={15} strokeWidth={1.5} aria-hidden="true"
            className={`shrink-0 text-ink-soft transition-transform motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`} />
        </button>
      </h2>
      {actions && <div className="absolute inset-y-0 right-9 flex items-center gap-0.5">{actions}</div>}
    </div>
  );
}

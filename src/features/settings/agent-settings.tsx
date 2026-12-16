import { zhCN } from "../../i18n/zh-CN";
import { AgentNamesSettings } from "./agent-names-settings";
import { AgentPersonaSettings } from "./agent-persona-settings";
import type { AgentSettingsSubtab } from "./settings-controls";

const t = zhCN.settings;

export function AgentSettings({
  subtab,
  onSubtabChange,
}: {
  subtab: AgentSettingsSubtab;
  onSubtabChange: (next: AgentSettingsSubtab) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-3.5 shrink-0">
        <div
          role="group"
          aria-label={t.agentSectionHeading}
          className="inline-grid grid-cols-2 rounded-sm border border-line bg-bg p-0.5"
        >
          <button
            type="button"
            aria-pressed={subtab === "persona"}
            onClick={() => onSubtabChange("persona")}
            className={`rounded-sm px-3 py-1 text-[12px] transition-colors ${
              subtab === "persona"
                ? "bg-accent-soft font-medium text-accent"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            {t.agentSubtabs.persona}
          </button>
          <button
            type="button"
            aria-pressed={subtab === "names"}
            onClick={() => onSubtabChange("names")}
            className={`rounded-sm px-3 py-1 text-[12px] transition-colors ${
              subtab === "names"
                ? "bg-accent-soft font-medium text-accent"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            {t.agentSubtabs.names}
          </button>
        </div>
      </div>

      {subtab === "persona" ? <AgentPersonaSettings /> : <AgentNamesSettings />}
    </div>
  );
}

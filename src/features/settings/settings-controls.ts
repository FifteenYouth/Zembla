export const actionClass =
  "inline-flex items-center justify-center gap-1.5 rounded-md border border-line bg-bg px-3 py-2 text-xs hover:bg-bg-muted disabled:opacity-50";
export const openSettingsDialogEvent = "zembla-open-settings";
export type AgentSettingsSubtab = "persona" | "names";
export type OpenSettingsDialogDetail = {
  section?: "general" | "editor" | "protection" | "model" | "agents" | "web_search" | "privacy" | "palette";
  subtab?: AgentSettingsSubtab;
};

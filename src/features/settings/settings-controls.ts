export const actionClass =
  "inline-flex items-center justify-center gap-1.5 rounded-md border border-line bg-bg px-3 py-2 text-xs hover:bg-bg-muted disabled:opacity-50";
export const openSettingsDialogEvent = "zembla-open-settings";
export type AgentSettingsSubtab = "persona" | "names";
export type SettingsSectionId =
  | "general"
  | "palette"
  | "editor"
  | "protection"
  | "chief"
  | "workflow"
  | "memory"
  | "skills"
  | "forge"
  | "model"
  | "web_search"
  | "privacy"
  | "updates"
  | "assistant_lib"
  | "role_templates"
  | "agents";

export type SettingsScope = "studio" | "book";

export type SettingsBookTarget = {
  workId: string;
  title: string;
};

export type OpenSettingsDialogDetail = {
  section?: SettingsSectionId;
  subtab?: AgentSettingsSubtab;
  scope?: SettingsScope;
  bookTarget?: SettingsBookTarget;
  focusFieldId?: string;
};

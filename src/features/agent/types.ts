import type { ToolName } from "./tools/registry";

export type { ChatMessage } from "./attachments";
export type { ToolName };

export type AgentPermission = "strict" | "auto" | "full";

export type AgentPlanStep = {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped";
};

export type AgentPlan = {
  title?: string | undefined;
  steps: AgentPlanStep[];
};

export type NavigateResult = {
  opened: boolean;
  area?: string | undefined;
  error?: string | undefined;
};

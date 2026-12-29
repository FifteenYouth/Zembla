import { zhCN } from "../../i18n/zh-CN";
import { create } from "zustand";
import type { HarnessStudioOverview, HarnessWorkOverview } from "../../ipc/client";
import type { IsolationPolicy } from "../agent/runtime/contracts";

export const assistantPickerEvent = "zembla-open-assistant-picker";

export type WorkbenchMode = "editor" | "agent";
export type OverlayState =
  "none" | "assistant-picker" | "command-palette" | "approval" | "question" | "sheet";
export type ParticipantKind = "assistant" | "assignment" | "temporary" | "author";
export type CollaborationMode =
  | "single"
  | "discussion"
  | "independent_review"
  | "relay"
  | "synthesis"
  | "lead_support"
  | "author_led";
export type WorkIntent =
  "question" | "review" | "rewrite" | "continue" | "research" | "forge" | "plan";
export type InteractionSource = "editor-selection" | "editor-file" | "forge" | "agent";
export type InteractionRequestStatus =
  "draft" | "confirmed" | "started" | "completed" | "cancelled";
export type MaterialScope = "selection" | "file" | "work" | "none";

export interface EditorFocus {
  workId: string;
  path: string | null;
  selectionText?: string | null;
  selectionStartLine?: number | null;
  selectionEndLine?: number | null;
}

export interface AgentFocus {
  workId: string | null;
  participantIds: string[];
  requestId?: string;
  runId?: string;
}

export interface InteractionRequest {
  id: string;
  workId: string;
  source: InteractionSource;
  path: string | null;
  selectionText: string | null;
  selectionStartLine: number | null;
  selectionEndLine: number | null;
  materialScope: MaterialScope;
  participantIds: string[];
  participants: ParticipantOption[];
  intent: WorkIntent;
  collaboration: CollaborationMode;
  leadId?: string;
  instruction?: string;
  skillId?: string;
  isolation?: Partial<IsolationPolicy>;
  goalId?: string;
  status: InteractionRequestStatus;
  createdAt: string;
}

export interface ParticipantOption {
  id: string;
  kind: ParticipantKind;
  name: string;
  subtitle: string;
  roleName?: string;
  roleId?: string;
  assistantId?: string;
  assignmentId?: string;
  temporary?: boolean;
}

export interface AssistantPickerContext {
  workId: string;
  path: string | null;
  selectionText: string | null;
  selectionStartLine: number | null;
  selectionEndLine: number | null;
  source?: InteractionSource;
  initialId?: string;
  initialScope?: MaterialScope;
  leadId?: string;
  instruction?: string;
  skillId?: string;
}

interface InteractionState {
  mode: WorkbenchMode;
  editorFocus: EditorFocus | null;
  agentFocus: AgentFocus;
  activeRequest: InteractionRequest | null;
  overlay: OverlayState;
  pickerContext: AssistantPickerContext | null;
  selectedParticipantIds: string[];
  collaboration: CollaborationMode;
  intent: WorkIntent;
  temporaryParticipants: ParticipantOption[];
  setMode: (mode: WorkbenchMode) => void;
  setEditorFocus: (focus: EditorFocus | null) => void;
  setAgentFocus: (focus: Partial<AgentFocus>) => void;
  setActiveRequest: (request: InteractionRequest | null) => void;
  openAssistantPicker: (context: AssistantPickerContext) => void;
  closeOverlay: () => void;
  toggleParticipant: (id: string) => void;
  setCollaboration: (mode: CollaborationMode) => void;
  setIntent: (intent: WorkIntent) => void;
  addTemporaryParticipant: (name: string) => string | null;
  resetPicker: () => void;
}

export const useInteractionStore = create<InteractionState>((set) => ({
  mode: "editor",
  editorFocus: null,
  agentFocus: { workId: null, participantIds: [] },
  activeRequest: null,
  overlay: "none",
  pickerContext: null,
  selectedParticipantIds: [],
  collaboration: "single",
  intent: "question",
  temporaryParticipants: [],
  setMode: (mode) => set({ mode }),
  setEditorFocus: (editorFocus) => set({ editorFocus }),
  setAgentFocus: (focus) =>
    set((state) => ({
      agentFocus: {
        ...(focus.workId !== undefined && focus.workId !== state.agentFocus.workId
          ? { workId: null, participantIds: [] }
          : state.agentFocus),
        ...focus,
      },
    })),
  setActiveRequest: (activeRequest) => set({ activeRequest }),
  openAssistantPicker: (pickerContext) =>
    set({
      overlay: "assistant-picker",
      pickerContext,
      temporaryParticipants: [],
      selectedParticipantIds: pickerContext.initialId ? [pickerContext.initialId] : [],
      collaboration: "single",
      intent:
        pickerContext.source === "forge" ? "forge" : pickerContext.path ? "review" : "question",
    }),
  closeOverlay: () =>
    set({
      overlay: "none",
      pickerContext: null,
      selectedParticipantIds: [],
      collaboration: "single",
      intent: "question",
      temporaryParticipants: [],
    }),
  toggleParticipant: (id) =>
    set((state) => {
      const selected = state.selectedParticipantIds.includes(id)
        ? state.selectedParticipantIds.filter((item) => item !== id)
        : [...state.selectedParticipantIds, id];
      return {
        selectedParticipantIds: selected,
        collaboration:
          selected.length < 2
            ? "single"
            : state.collaboration === "single"
              ? "independent_review"
              : state.collaboration,
      };
    }),
  setCollaboration: (collaboration) =>
    set((state) =>
      state.selectedParticipantIds.length < 2
        ? { collaboration: "single" }
        : collaboration === "single"
          ? state
          : { collaboration },
    ),
  setIntent: (intent) => set({ intent }),
  addTemporaryParticipant: (name) => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const id = `temporary:${crypto.randomUUID()}`;
    set((state) => ({
      collaboration:
        state.selectedParticipantIds.length && state.collaboration === "single"
          ? "independent_review"
          : state.collaboration,
      temporaryParticipants: [
        ...state.temporaryParticipants,
        { id, kind: "temporary", name: trimmed, subtitle: zhCN.desk.temp, temporary: true },
      ],
      selectedParticipantIds: [...state.selectedParticipantIds, id],
    }));
    return id;
  },
  resetPicker: () =>
    set({
      overlay: "none",
      pickerContext: null,
      selectedParticipantIds: [],
      collaboration: "single",
      intent: "question",
      temporaryParticipants: [],
    }),
}));

export function buildParticipantOptions(
  studio: HarnessStudioOverview | null,
  overview: HarnessWorkOverview | undefined,
  workId: string,
  temporaryParticipants: ParticipantOption[] = [],
): ParticipantOption[] {
  const assistants = studio?.assistants.filter((a) => a.status === "active") ?? [];
  const assignments =
    overview?.work_id === workId ? overview.assignments.filter((a) => a.status === "active") : [];
  const roles = overview?.roles.filter((r) => r.status === "active") ?? [];
  const options: ParticipantOption[] = [];
  const assignedAssistantIds = new Set<string>();

  for (const assignment of assignments) {
    const assistant = assistants.find((item) => item.id === assignment.assistant_id);
    const role = roles.find((item) => item.id === assignment.work_role_id);
    if (!assistant || !role) continue;
    assignedAssistantIds.add(assistant.id);
    options.push({
      id: `assignment:${assignment.id}`,
      kind: "assignment",
      name: assignment.display_alias || assistant.display_name,
      subtitle:
        assignment.slot_key === "main" ? role.name : `${role.name} · ${assignment.slot_key}`,
      roleName: role.name,
      roleId: role.id,
      assistantId: assistant.id,
      assignmentId: assignment.id,
    });
  }

  for (const assistant of assistants) {
    options.push({
      id: `assistant:${assistant.id}`,
      kind: "assistant",
      name: assistant.display_name,
      subtitle: assignedAssistantIds.has(assistant.id)
        ? zhCN.desk.personal
        : zhCN.desk.studioMember,
      assistantId: assistant.id,
    });
  }

  options.push({
    id: `author:${workId}`,
    kind: "author",
    name: zhCN.desk.me,
    subtitle: zhCN.desk.myStep,
  });
  return [...options, ...temporaryParticipants];
}

export function collaborationLabel(mode: CollaborationMode): string {
  return zhCN.desk.modes[mode];
}

export function intentLabel(intent: WorkIntent): string {
  return zhCN.desk.intents[intent];
}

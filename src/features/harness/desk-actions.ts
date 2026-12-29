import { getEditorContextSnapshot } from "../editor/store";
import {
  useInteractionStore,
  type ParticipantOption,
  type InteractionRequest,
} from "./interaction-state";
export function pick(
  workId: string,
  source: "agent" | "forge" | "editor-file",
  initialId?: string,
  instruction?: string,
  file?: string,
  skillId?: string,
) {
  const snapshot = getEditorContextSnapshot();
  const editor = source === "editor-file" && !file;
  useInteractionStore.getState().openAssistantPicker({
    workId,
    path: file ?? (editor ? snapshot.active_path : null),
    selectionText: editor ? snapshot.selection_text : null,
    selectionStartLine: editor ? snapshot.selection_start_line : null,
    selectionEndLine: editor ? snapshot.selection_end_line : null,
    source: editor && snapshot.selection_text ? "editor-selection" : source,
    ...(initialId ? { initialId } : {}),
    ...(skillId ? { skillId } : {}),
    ...(instruction ? { instruction } : {}),
  });
}
export function directRequest(workId: string, p: ParticipantOption, text = ""): InteractionRequest {
  return {
    id: crypto.randomUUID(),
    source: "agent",
    path: null,
    selectionText: null,
    selectionStartLine: null,
    selectionEndLine: null,
    workId,
    participants: [p],
    participantIds: [p.id],
    intent: "question",
    collaboration: "single",
    materialScope: "none",
    instruction: text,
    status: "confirmed",
    createdAt: new Date().toISOString(),
  };
}

/** 按原分工新开委托。重新校验任职，无权继承旧回复、材料快照或授权。 */
export function repeatRequest(req: InteractionRequest, instruction: string) {
  const store = useInteractionStore.getState();
  const context = {
    workId: req.workId,
    source: req.source,
    path: req.path,
    selectionText: req.selectionText,
    selectionStartLine: req.selectionStartLine,
    selectionEndLine: req.selectionEndLine,
    instruction,
    initialScope: req.materialScope,
    skillId: req.skillId ?? "",
    ...(req.leadId ? { leadId: req.leadId } : {}),
  };
  store.openAssistantPicker(context);
  useInteractionStore.setState({
    selectedParticipantIds: req.participantIds,
    temporaryParticipants: req.participants.filter((p) => p.kind === "temporary"),
    intent: req.intent,
    collaboration: req.collaboration,
  });
}

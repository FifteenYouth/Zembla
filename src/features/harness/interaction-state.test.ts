import { beforeEach, describe, expect, it } from "vitest";
import {
  buildParticipantOptions,
  collaborationLabel,
  intentLabel,
  useInteractionStore,
} from "./interaction-state";

const studio = {
  studio_id: "studio-1",
  studio_name: "编辑室",
  assistants: [
    {
      id: "ast-1",
      display_name: "晴",
      persona_doc_path: "PERSONA.md",
      personal_instructions: "",
      status: "active",
    },
    {
      id: "ast-2",
      display_name: "澪",
      persona_doc_path: "PERSONA.md",
      personal_instructions: "",
      status: "active",
    },
  ],
  works: [],
  skills: [],
  memories: [],
};
const overview = {
  work_id: "work-1",
  roles: [
    {
      id: "role-1",
      parent_work_role_id: null,
      name: "主笔",
      kind: "standard",
      responsibilities: "写正文",
      custom_prompt: "",
      deliverable_spec: "候选稿",
      status: "active",
    },
  ],
  assignments: [
    {
      id: "seat-1",
      work_role_id: "role-1",
      assistant_id: "ast-1",
      slot_key: "main",
      display_alias: null,
      status: "active",
    },
  ],
  runs: [],
  skill_bindings: [],
  memories: [],
  forge_plugins: [],
  forge_record_count: 0,
  forge_event_count: 0,
};

describe("interaction state", () => {
  beforeEach(() => {
    useInteractionStore.getState().resetPicker();
    useInteractionStore.setState({
      temporaryParticipants: [],
      agentFocus: { workId: null, participantIds: [] },
      editorFocus: null,
      activeRequest: null,
    });
  });

  it("builds assignment, unassigned assistant and author options without forcing Folio", () => {
    const options = buildParticipantOptions(studio, overview, "work-1");
    expect(options.map((item) => item.name)).toEqual(["晴", "晴", "澪", "作者本人"]);
    expect(options[0]?.kind).toBe("assignment");
    expect(options[1]?.kind).toBe("assistant");
    expect(options[1]?.id).toBe("assistant:ast-1");
    expect(options[3]?.kind).toBe("author");
  });

  it("allows multi-participant collaboration and temporary agents", () => {
    const store = useInteractionStore.getState();
    store.openAssistantPicker({
      workId: "work-1",
      path: "正文/第一章.md",
      selectionText: "一段",
      selectionStartLine: 1,
      selectionEndLine: 1,
    });
    store.toggleParticipant("assignment:seat-1");
    store.toggleParticipant("assistant:ast-2");
    expect(useInteractionStore.getState().selectedParticipantIds).toEqual([
      "assignment:seat-1",
      "assistant:ast-2",
    ]);
    expect(useInteractionStore.getState().collaboration).toBe("independent_review");
    const id = store.addTemporaryParticipant("临时盲读者");
    expect(id).toMatch(/^temporary:/);
    expect(useInteractionStore.getState().selectedParticipantIds).toContain(id);
  });

  it("keeps editor and agent focus independent", () => {
    const store = useInteractionStore.getState();
    store.setEditorFocus({ workId: "work-1", path: "正文/第一章.md" });
    store.setAgentFocus({ workId: "work-2", participantIds: ["assistant:ast-2"] });
    expect(useInteractionStore.getState().editorFocus?.workId).toBe("work-1");
    expect(useInteractionStore.getState().agentFocus.workId).toBe("work-2");
  });

  it("keeps a confirmed interaction request separate from a runtime run id", () => {
    const request = {
      id: "interaction:req-1",
      workId: "work-1",
      source: "editor-file" as const,
      path: "正文/第一章.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
      materialScope: "file" as const,
      participantIds: ["assignment:seat-1"],
      participants: [],
      intent: "review" as const,
      collaboration: "single" as const,
      status: "confirmed" as const,
      createdAt: new Date().toISOString(),
    };
    useInteractionStore.getState().setActiveRequest(request);
    useInteractionStore.getState().setAgentFocus({
      workId: "work-1",
      participantIds: request.participantIds,
      requestId: request.id,
    });
    expect(useInteractionStore.getState().activeRequest?.id).toBe("interaction:req-1");
    expect(useInteractionStore.getState().agentFocus.requestId).toBe("interaction:req-1");
    expect(useInteractionStore.getState().agentFocus.runId).toBeUndefined();
  });

  it("labels the interaction vocabulary", () => {
    expect(collaborationLabel("relay")).toBe("接力处理");
    expect(intentLabel("review")).toBe("审读");
  });

  it("clears temporary participants after picker reset", () => {
    const store = useInteractionStore.getState();
    store.openAssistantPicker({
      workId: "work-1",
      path: "正文/第一章.md",
      selectionText: null,
      selectionStartLine: null,
      selectionEndLine: null,
    });
    store.addTemporaryParticipant("临时审读者");
    expect(useInteractionStore.getState().temporaryParticipants).toHaveLength(1);
    store.resetPicker();
    expect(useInteractionStore.getState().temporaryParticipants).toHaveLength(0);
  });
});

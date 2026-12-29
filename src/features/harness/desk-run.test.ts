import { beforeEach, describe, it, expect, vi } from "vitest";
import { agentComplete } from "../../ipc/client";
import { directRequest } from "./desk-actions";
import { advance, halt, stepsFor, useDesk, type Route } from "./desk-run";
import { restoreTicket, serializeTicket } from "./desk-history";
import {
  buildParticipantOptions,
  type ParticipantOption,
  type CollaborationMode,
} from "./interaction-state";
import { useHarnessStore } from "./store";
vi.mock("../../ipc/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  agentComplete: vi.fn(),
}));

const route: Route = { endpoint: "https://example.invalid", model: "example", effort: "default" };
const studio = {
  studio_id: "studio",
  studio_name: "工作室",
  works: [],
  skills: [],
  memories: [],
  assistants: [
    {
      id: "a",
      display_name: "雨",
      persona_doc_path: "",
      personal_instructions: "不要混用视角",
      status: "active",
    },
  ],
};
const book = {
  work_id: "book",
  roles: [
    {
      id: "r",
      parent_work_role_id: null,
      name: "责编",
      kind: "standard",
      responsibilities: "检查叙述时间",
      custom_prompt: "关注文风",
      deliverable_spec: "批注",
      status: "active",
    },
  ],
  assignments: [
    {
      id: "b",
      work_role_id: "r",
      assistant_id: "a",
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
const people = buildParticipantOptions(studio, book, "book");
const seat = people[0]!,
  author = people[2]!;
const temp = (name: string): ParticipantOption => ({
  kind: "temporary",
  id: "temporary:" + name,
  name,
  subtitle: "试读",
});
function make(collaboration: CollaborationMode, participants: ParticipantOption[]) {
  const req = {
    ...directRequest("book", participants[0]!, "找出矛盾"),
    participants,
    participantIds: participants.map((p) => p.id),
    collaboration,
  };
  useDesk.getState().open(req);
  return req.id;
}
const ticket = (id: string) => useDesk.getState().tickets[id]!;
const reply = (content: string) => JSON.stringify({ role: "assistant", content });
const model = vi.mocked(agentComplete);
beforeEach(() => {
  model.mockReset();
  useHarnessStore.setState({ studio, workOverviews: { book } });
  useDesk.setState({ tickets: {}, drafts: {}, current: {} });
});
describe("写作协作", () => {
  it("分头交稿后只有汇总者能看到双方意见，按任职装配", async () => {
    const id = make("synthesis", [seat, temp("甲"), temp("乙")]);
    model
      .mockResolvedValueOnce(reply("甲的秘密"))
      .mockResolvedValueOnce(reply("乙的秘密"))
      .mockResolvedValueOnce(reply("综合意见"));
    await advance(id, [], route);
    expect(ticket(id).state).toBe("done");
    const prompts = model.mock.calls.map((call) => call[0]);
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).not.toContain("甲的秘密");
    expect(prompts[0]).not.toContain("不要混用视角");
    for (const token of ["甲的秘密", "乙的秘密", "不要混用视角", "检查叙述时间"])
      expect(prompts[2]).toContain(token);
  });
  it("亲自交稿时等待作者且无需模型", async () => {
    const id = make("single", [author]);
    await advance(id, []);
    expect(ticket(id).state).toBe("waiting");
    useDesk.getState().patch(id, { authorDraft: "我来写" });
    await advance(id, []);
    expect(model).not.toHaveBeenCalled();
    expect(ticket(id).turns[0]?.replies[0]?.text).toBe("我来写");
  });
  it("取消后迟到的回复不会提交，中断恢复不自动发送或带入旧端点", async () => {
    let finish: (s: string) => void = () => {};
    const id = make("single", [seat]);
    model.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = advance(id, [], route);
    await vi.waitFor(() => expect(model).toHaveBeenCalledOnce());
    const payload = serializeTicket(ticket(id));
    halt(id, "cancelled");
    finish(reply("不应展示"));
    await pending;
    expect(ticket(id).state).toBe("cancelled");
    expect(ticket(id).output).toHaveLength(0);
    expect(payload).not.toContain(route.endpoint);
    expect(restoreTicket("book", payload).state).toBe("paused");
    expect(() => restoreTicket("other", payload)).toThrow();
    expect(model).toHaveBeenCalledOnce();
  });
  it("接力只传上一稿，作者主持逐步放行", async () => {
    const id = make("relay", [seat, author, temp("甲")]);
    expect(stepsFor(ticket(id).req).map((b) => b.reads)).toEqual([[], [0], [1]]);
    const led = make("author_led", [seat, temp("乙"), author]);
    model.mockResolvedValue(reply("建议"));
    await advance(led, [], route);
    expect(ticket(led).state).toBe("paused");
    await advance(led, [], route);
    expect(ticket(led).state).toBe("waiting");
  });
  it("任职已撤销时阻止重试，不能退回个人身份发送", async () => {
    const id = make("single", [seat]);
    useHarnessStore.setState({ workOverviews: {} });
    await advance(id, [], route);
    expect(ticket(id).state).toBe("failed");
    expect(model).not.toHaveBeenCalled();
  });
});

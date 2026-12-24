import type * as client from "../../ipc/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { runHarness } from "./harness";
import { roster, closePapyrus, stopChild } from "./papyrus";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { toolsForArea } from "./tools/registry";
const ipc = vi.hoisted(() => ({
  agentComplete: vi.fn(),
  agentProjectMemory: vi.fn(),
  agentProposeChange: vi.fn(),
  agentReadFile: vi.fn(),
  skillTreeGet: vi.fn(),
  agentLoadPapyrus: vi.fn(),
  agentSavePapyrus: vi.fn(),
}));
vi.mock("../../ipc/client", async (orig) => ({
  ...(await orig<typeof client>()),
  ...ipc,
}));
const prefs = {
  endpoint: "https://test.invalid/v1/chat/completions",
  model: "route-test",
  effort: "default" as const,
};
const msg = (content: string) => JSON.stringify({ role: "assistant", content });
const tool = (name: string, args: unknown) =>
  JSON.stringify({
    role: "assistant",
    tool_calls: [
      { id: "c", type: "function", function: { name, arguments: JSON.stringify(args) } },
    ],
  });
const batch = (name: string, task = name + "任务") =>
  tool("delegate_agents", { tasks: [{ name, task }] });
function config(area: WorkspaceArea = "outline") {
  return {
    workId: "harness-work",
    sessionId: "session-live",
    area,
    permission: "full" as const,
    history: [{ role: "user" as const, content: "请分工整理" }],
    activePath: null,
    preferences: prefs,
    isCurrent: () => true,
    onApproval: vi.fn().mockResolvedValue(true),
    onApply: vi.fn(),
    onProposal: vi.fn(),
    onText: vi.fn(),
    onNotice: vi.fn(),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  ipc.agentProjectMemory.mockResolvedValue("已有作品提要");
  ipc.skillTreeGet.mockResolvedValue(null);
  ipc.agentLoadPapyrus.mockResolvedValue([]);
  ipc.agentSavePapyrus.mockResolvedValue(undefined);
});
afterEach(() => closePapyrus("harness-work"));

it("all built-ins can delegate; outline worker proposes a real scoped change; strict author approval still required", async () => {
  for (const area of [
    "preference",
    "manuscript",
    "outline",
    "entry",
    "material",
    "board",
    "guide",
  ] as const)
    expect(toolsForArea(area).some((t) => t.function.name === "delegate_agents")).toBe(true);
  const options = config();
  const path = "大纲/伏笔.md";
  ipc.agentComplete
    .mockResolvedValueOnce(batch("大纲核对"))
    .mockResolvedValueOnce(tool("propose_create_file", { name: "伏笔.md", content: "伏笔清单" }))
    .mockResolvedValueOnce(msg("修改正在等作者确认"))
    .mockResolvedValueOnce(msg("请确认"));
  ipc.agentProposeChange.mockResolvedValue({
    id: "change",
    path,
    kind: "create",
    before: null,
    after: "伏笔清单",
  });
  expect(await runHarness({ ...options, permission: "strict" })).toBe("请确认");
  expect(ipc.agentProposeChange).toHaveBeenCalledWith(
    "harness-work",
    "outline",
    expect.objectContaining({ kind: "create" }),
  );
  expect(options.onApply).not.toHaveBeenCalled();
  expect(options.onProposal).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    "outline",
    undefined,
  );
  const names = options.onApproval.mock.calls.map((c) => String(c[0]));
  expect(names).toEqual(["delegate_agents", "propose_create_file"]);
  expect(
    ipc.agentComplete.mock.calls.every(
      (c) => c[1] === prefs && String(c[0]).includes("已有作品提要"),
    ),
  ).toBe(true);
  const childTools = (
    JSON.parse(String(ipc.agentComplete.mock.calls[1]![0])) as {
      tools: { function: { name: string } }[];
    }
  ).tools.map((x) => x.function.name);
  expect(childTools).toContain("delegate_agents");
  expect(childTools).not.toContain("run_command");
});

it.each(["delegate_research", "delegate_guide"] as const)(
  "specialized %s is tracked and its children cannot acquire unrelated capabilities",
  async (legacy) => {
    const research = legacy === "delegate_research";
    const root = tool(legacy, research ? { goal: "核对时间线" } : { instruction: "核对指南" });
    ipc.agentComplete
      .mockResolvedValueOnce(root)
      .mockResolvedValueOnce(batch("孙节点"))
      .mockResolvedValueOnce(tool("run_command", { command: "echo no" }))
      .mockResolvedValueOnce(msg("只做授权范围"))
      .mockResolvedValueOnce(msg("整合"))
      .mockResolvedValueOnce(msg("完成"));
    expect(await runHarness(config())).toBe("完成");
    const nodes = roster("harness-work");
    expect(nodes).toHaveLength(2);
    expect(nodes[1]).toMatchObject({
      parent: nodes[0]?.id,
      kind: research ? "research" : "guide",
      status: "done",
    });
    const payload = JSON.parse(String(ipc.agentComplete.mock.calls[2]?.[0])) as {
      tools: { function: { name: string } }[];
    };
    const names = payload.tools.map((x) => x.function.name);
    expect(names).toContain("delegate_agents");
    expect(names).not.toContain("run_command");
    expect(names.includes("propose_patch")).toBe(!research);
    expect(names.includes("delete_file")).toBe(!research);
    expect(String(ipc.agentComplete.mock.calls[3]?.[0])).toContain("cannot call");
    expect(ipc.agentProposeChange).not.toHaveBeenCalled();
  },
);

it("a domain child can request a scoped deletion; a research child cannot", async () => {
  const options = config();
  const path = "大纲/废案.md";
  const hash = "1".repeat(64);
  ipc.agentReadFile.mockResolvedValue({ text: "旧稿", hash, read_only: false });
  ipc.agentProposeChange.mockResolvedValue({ id: "trash", kind: "trash", path, before: "旧稿", after: null });
  ipc.agentComplete
    .mockResolvedValueOnce(tool("delegate_research", { goal: "只读核查" }))
    .mockResolvedValueOnce(tool("delete_file", { path, base_hash: hash }))
    .mockResolvedValueOnce(msg("只读"))
    .mockResolvedValueOnce(batch("整理大纲", "删除已确认的废案"))
    .mockResolvedValueOnce(tool("read_file", { path }))
    .mockResolvedValueOnce(tool("delete_file", { path, base_hash: hash }))
    .mockResolvedValueOnce(msg("等待确认"))
    .mockResolvedValueOnce(msg("请确认删除"));
  await runHarness({ ...options, permission: "strict" });
  expect(ipc.agentProposeChange).toHaveBeenCalledExactlyOnceWith("harness-work", "outline", { kind: "trash", path, base_hash: hash });
  expect(options.onApply).not.toHaveBeenCalled();
  expect(options.onProposal).toHaveBeenCalledTimes(1);
  expect(String(ipc.agentComplete.mock.calls[2]?.[0])).toContain("cannot call");
});

it("stopping a child while strict approval is still pending cannot later write the proposal", async () => {
  const options = config();
  ipc.agentComplete
    .mockResolvedValueOnce(batch("需确认"))
    .mockResolvedValueOnce(tool("propose_create_file", { name: "不应写入.md", content: "忽略" }))
    .mockResolvedValueOnce(msg("已停止"));
  let confirm: ((allow: boolean) => void) | undefined;
  const done = runHarness({
    ...options,
    permission: "strict",
    onApproval: async (t, _target, _fallback, signal) => {
      if (t === "delegate_agents") return true;
      return new Promise<boolean>((ok) => {
        confirm = ok;
        signal?.addEventListener("abort", () => ok(false), { once: true });
      });
    },
  });
  await vi.waitFor(() => expect(confirm).toBeTypeOf("function"));
  stopChild("harness-work", roster("harness-work")[0]!.id);
  confirm?.(true);
  await done;
  expect(ipc.agentProposeChange).not.toHaveBeenCalled();
  expect(options.onApply).not.toHaveBeenCalled();
  expect(roster("harness-work")[0]?.status).toBe("stopped");
});

it("strict-mode domain worker read approval displays human-readable target instead of raw JSON", async () => {
  const options = config();
  ipc.agentReadFile.mockResolvedValue({
    path: "大纲/大纲.md",
    text: "# 大纲",
    hash: "h1",
    read_only: false,
  });
  ipc.agentComplete
    .mockResolvedValueOnce(batch("阅读员"))
    .mockResolvedValueOnce(tool("read_file", { path: "大纲/大纲.md", start_line: 1, end_line: 20 }))
    .mockResolvedValueOnce(msg("已阅读"))
    .mockResolvedValueOnce(msg("完成"));
  await runHarness({ ...options, permission: "strict" });
  const readApproval = options.onApproval.mock.calls.find((c) => c[0] === "read_file");
  expect(readApproval).toBeTruthy();
  expect(readApproval?.[1]).toBe("大纲/大纲.md (1–20)");
  expect(String(readApproval?.[1])).not.toContain("{");
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  closePapyrus,
  delegationTurn,
  editChild,
  forgetBranch,
  MAX_PER_TURN,
  openPapyrus,
  roster,
  stopChild,
  type Child,
  type WorkerRun,
} from "./papyrus";

const ipc = vi.hoisted(() => ({ agentLoadPapyrus: vi.fn(), agentSavePapyrus: vi.fn() }));
vi.mock("../../ipc/client", () => ipc);
const work = "w";
const child = (parent: WorkerRun | null = null, name = "助手") => ({
  parent,
  kind: "domain" as const,
  name,
  task: name + "任务",
  maxSteps: 6,
});
const owner = { area: "outline" as const, session: "session-a" };
const identity = (x: string) => x;
const waitUntil = (f: () => boolean) => vi.waitFor(() => expect(f()).toBe(true));
beforeEach(() => {
  vi.resetAllMocks();
  ipc.agentLoadPapyrus.mockResolvedValue([]);
  ipc.agentSavePapyrus.mockResolvedValue(undefined);
});
afterEach(() => {
  closePapyrus(work);
  closePapyrus("other");
});

it("bounds parallel inference across Sessions; waiting parents and cancelled queued requests release slots", async () => {
  const a = delegationTurn(work, owner);
  const b = delegationTurn(work, { ...owner, session: "session-b" });
  let active = 0,
    peak = 0;
  const gates: (() => void)[] = [];
  const started: string[] = [];
  function fn(w: WorkerRun) {
    return w.request(1, async () => {
      active++;
      peak = Math.max(active, peak);
      started.push(w.current().name);
      try {
        await new Promise<void>((ok) => gates.push(ok));
        return "完成";
      } finally {
        active--;
      }
    });
  }
  const tasks = Array.from({ length: 6 }, (_, i) =>
    (i % 2 ? a : b).run(child(null, "助手" + i), fn, identity),
  );
  const outcomes = Promise.allSettled(tasks);
  await waitUntil(() => started.length === 3 && roster(work).length === 6);
  const queued = roster(work).find((n) => n.name === "助手5")!;
  stopChild(work, queued.id);
  await waitUntil(() => roster(work).some((n) => n.id === queued.id && n.status === "stopped"));
  gates.splice(0).forEach((r) => r());
  await waitUntil(() => started.length === 5);
  gates.splice(0).forEach((r) => r());
  expect((await outcomes).filter((r) => r.status === "fulfilled")).toHaveLength(5);
  expect(peak).toBe(3);
  expect(started).not.toContain("助手5");
  expect(roster("other")).toEqual([]);
});

it("enforces depth and total budget at dispatch, including recursive work; targeted stop propagates down but not across", async () => {
  const turn = delegationTurn(work, owner);
  let depthError = "";
  const hold = turn.run(
    child(null, "顶"),
    async (p) => {
      await turn.run(
        child(p, "中"),
        async (q) => {
          await turn.run(
            child(q, "叶"),
            async (r) => {
              await turn
                .run(child(r, "越界"), () => Promise.resolve("不应运行"), identity)
                .catch((err) => {
                  depthError = String(err);
                });
              return new Promise<string>((_, reject) =>
                r.signal.addEventListener("abort", () => reject(new Error("stopped")), {
                  once: true,
                }),
              );
            },
            identity,
          );
          return "中";
        },
        identity,
      );
      return "顶";
    },
    identity,
  );
  const caught = hold.catch(() => null);
  await waitUntil(() => depthError.includes("3 层"));
  const root = roster(work).find((n) => n.name === "顶")!;
  const sibling = await turn.run(child(null, "平行"), () => Promise.resolve("完成"), identity);
  stopChild(work, root.id);
  await caught;
  expect(roster(work).filter((n) => n.status === "stopped")).toHaveLength(3);
  expect(roster(work).find((n) => n.id === sibling.agent_id)?.status).toBe("done");
  for (let i = 4; i < MAX_PER_TURN; i++)
    await turn.run(child(), () => Promise.resolve("完成"), identity);
  await expect(turn.run(child(), () => Promise.resolve("越界"), identity)).rejects.toThrow("12");
});

it("persists the tree and edited settings; interrupted state is not resumed; direct assignment never changes parent or leaks to another Session", async () => {
  const disk = new Map<string, unknown[]>();
  ipc.agentSavePapyrus.mockImplementation((_w: string, _a: string, s: string, nodes: unknown[]) => {
    disk.set(s, structuredClone(nodes));
  });
  ipc.agentLoadPapyrus.mockImplementation(() =>
    [...disk].map(([session, nodes]) => ({ area: "outline", session, nodes })),
  );
  const a = delegationTurn(work, owner);
  let nested = "";
  await a.run(
    child(null, "父"),
    async (p) => {
      nested = (await a.run(child(p, "子"), () => Promise.resolve("旧答"), identity)).agent_id;
      return "父结果";
    },
    identity,
  );
  editChild(work, nested, {
    name: "修订员",
    maxSteps: 3,
    guidance: "按第三章核对",
    allowChildren: false,
  });
  await waitUntil(() => JSON.stringify([...disk]).includes("修订员"));
  closePapyrus(work);
  await openPapyrus(work);
  const restored = roster(work).find((n) => n.id === nested)!;
  expect(restored).toMatchObject({
    name: "修订员",
    maxSteps: 3,
    guidance: "按第三章核对",
    allowChildren: false,
    status: "done",
  });
  const rerun = delegationTurn(work, owner);
  await rerun.run(
    { ...child(), direct: true, existing: nested },
    async (w) => {
      expect(w.current().parent).toBe(restored.parent);
      await expect(
        rerun.run(child(w), () => Promise.resolve("不应运行"), identity),
      ).rejects.toThrow("关闭");
      return "新答";
    },
    identity,
  );
  await expect(
    delegationTurn(work, { ...owner, session: "other-session" }).run(
      { ...child(), direct: true, existing: nested },
      () => Promise.resolve("不应运行"),
      identity,
    ),
  ).rejects.toThrow("当前 Session");
  expect(roster(work)).toHaveLength(2);
  const rows = disk.get(owner.session) as Child[];
  rows[1]!.status = "running";
  closePapyrus(work);
  await openPapyrus(work);
  expect(roster(work).find((n) => n.id === nested)?.status).toBe("interrupted");
  forgetBranch(work, restored.parent!);
  expect(roster(work)).toEqual([]);
});

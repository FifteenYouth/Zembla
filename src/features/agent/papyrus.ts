// Papyrus is a roster of real delegated runs, not another chat transcript.
import { create } from "zustand";
import { z } from "zod";
import { agentLoadPapyrus, agentSavePapyrus } from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

const tp = zhCN.agent.papyrus;

export const MAX_DEPTH = 3;
export const MAX_PER_TURN = 12;
export const MAX_PER_SESSION = 64;
const MAX_CONCURRENT = 3;
export const kindSchema = z.enum(["domain", "research", "guide"]);
export type ChildKind = z.infer<typeof kindSchema>;
const nodeSchema = z.object({
  id: z.string().uuid(),
  parent: z.string().uuid().nullable(),
  kind: kindSchema,
  name: z.string().min(1).max(60),
  task: z.string().min(1).max(1200),
  guidance: z.string().max(1200),
  allowChildren: z.boolean(),
  maxSteps: z.number().int().min(1).max(10),
  step: z.number().int().min(0).max(10),
  status: z.enum(["queued", "running", "done", "limit", "failed", "stopped", "interrupted"]),
  result: z.string().max(1200),
});
export type Child = z.infer<typeof nodeSchema> & { area: WorkspaceArea; session: string };
type Owner = Pick<Child, "area" | "session">;
type Project = { nodes: Child[]; ready: boolean; error: string };
const empty: Project = { nodes: [], ready: false, error: "" };
const store = create<{ projects: Record<string, Project> }>(() => ({ projects: {} }));
const project = (work: string) => store.getState().projects[work] ?? empty;
export const usePapyrus = (work: string) => store((s) => s.projects[work] ?? empty);
export const roster = (work: string) => project(work).nodes;
const inflight = new Map<string, Promise<void>>();
const generation = new Map<string, number>();
const controllers = new Map<string, { work: string; stop: AbortController }>();
const writes = new Map<string, Promise<unknown>>();
const unsaved = new Map<string, { work: string; owner: Owner; error: string }>();
function storageError(work: string) {
  return [...unsaved.values()].find((row) => row.work === work)?.error ?? "";
}
const errorText = (err: unknown) =>
  typeof err === "object" && err !== null && "message" in err ? String(err.message) : String(err);

function update(work: string, patch: Partial<Project>) {
  store.setState((s) => ({ projects: { ...s.projects, [work]: { ...project(work), ...patch } } }));
}
export async function openPapyrus(work: string) {
  if (project(work).ready) return;
  const pending = inflight.get(work);
  if (pending) return pending;
  const epoch = generation.get(work);
  const task = (async () => {
    try {
      const rows = await agentLoadPapyrus(work);
      if (generation.get(work) !== epoch) return;
      const nodes = rows.flatMap(({ area, session, nodes }) =>
        z
          .array(nodeSchema)
          .max(MAX_PER_SESSION)
          .parse(nodes)
          .map((n): Child => ({
            ...n,
            area: area === "material" ? "entry" : area,
            session,
            status: n.status === "queued" || n.status === "running" ? "interrupted" : n.status,
          })),
      );
      // A locally imported/hand-edited project must not be able to redirect a node
      // into a different Session or make the tree cyclic.
      const byId = new Map(nodes.map((n) => [n.id, n]));
      if (byId.size !== nodes.length) throw new Error(tp.errDuplicateId);
      for (const n of nodes) {
        let depth = 1,
          parent = n.parent;
        while (parent) {
          const p = byId.get(parent);
          if (!p || p.area !== n.area || p.session !== n.session || ++depth > MAX_DEPTH)
            throw new Error(tp.errInvalidTree);
          parent = p.parent;
        }
      }
      update(work, { nodes, ready: true, error: "" });
    } catch (err) {
      if (generation.get(work) === epoch) update(work, { error: errorText(err) });
    }
  })();
  inflight.set(work, task);
  try {
    await task;
  } finally {
    if (inflight.get(work) === task) inflight.delete(work);
  }
}
function persist(work: string, owner: Owner) {
  if (!owner.session || !project(work).ready) return;
  const key = JSON.stringify([work, owner.session]);
  const epoch = generation.get(work);
  // Snapshot before closing/switching a work; never copy another Session's tree.
  const nodes = roster(work)
    .filter((n) => n.session === owner.session)
    .map((n) => nodeSchema.parse(n));
  const prev = writes.get(key) ?? Promise.resolve();
  const save = prev
    .catch(() => {})
    .then(() =>
      generation.get(work) === epoch
        ? agentSavePapyrus(work, owner.area, owner.session, nodes)
        : undefined,
    );
  writes.set(key, save);
  return save
    .then(
      () => {
        if (generation.get(work) === epoch && writes.get(key) === save) {
          unsaved.delete(key);
          update(work, { error: storageError(work) });
        }
      },
      (err: unknown) => {
        if (generation.get(work) === epoch && writes.get(key) === save) {
          unsaved.set(key, { work, owner, error: tp.errSavePrefix(errorText(err)) });
          update(work, { error: storageError(work) });
        }
      },
    )
    .finally(() => {
      if (writes.get(key) === save) writes.delete(key);
    });
}
export function retryPapyrus(work: string) {
  if (!project(work).ready) return openPapyrus(work);
  for (const row of unsaved.values()) if (row.work === work) void persist(work, row.owner);
}
export function closePapyrus(work: string) {
  generation.set(work, (generation.get(work) ?? 0) + 1);
  for (const c of controllers.values()) if (c.work === work) c.stop.abort();
  inflight.delete(work);
  pools.delete(work);
  for (const [key, row] of unsaved) if (row.work === work) unsaved.delete(key);
  if (usePapyrusView.getState().work === work)
    usePapyrusView.setState({ work: "", open: false, selected: null });
  if (usePapyrusHandoff.getState().target?.work === work)
    usePapyrusHandoff.setState({ target: null });
  store.setState((s) => {
    const projects = { ...s.projects };
    delete projects[work];
    return { projects };
  });
}
export function removePapyrusSession(work: string, session: string) {
  unsaved.delete(JSON.stringify([work, session]));
  for (const node of roster(work)) if (node.session === session) stopChild(work, node.id);
  update(work, { nodes: roster(work).filter((n) => n.session !== session) });
}
export const busyChild = (node: Child) => node.status === "queued" || node.status === "running";
export function editChild(
  work: string,
  id: string,
  patch: Partial<Pick<Child, "name" | "guidance" | "allowChildren" | "maxSteps">>,
) {
  const old = roster(work).find((n) => n.id === id);
  if (!old) return;
  if (!nodeSchema.safeParse({ ...old, ...patch }).success) return;
  void change(work, id, patch, true);
}
function change(work: string, id: string, patch: Partial<Child>, save = false) {
  const old = roster(work).find((n) => n.id === id);
  if (!old) return;
  update(work, { nodes: roster(work).map((n) => (n === old ? { ...old, ...patch } : n)) });
  if (save) return persist(work, old);
}
export function stopChild(work: string, id: string) {
  const ref = controllers.get(id);
  if (ref?.work === work) ref.stop.abort();
}
export function forgetBranch(work: string, id: string) {
  const nodes = roster(work),
    root = nodes.find((n) => n.id === id);
  if (!root) return;
  const ids = new Set([id]);
  for (let i = 0; i < MAX_DEPTH; i++)
    for (const n of nodes) if (n.parent && ids.has(n.parent)) ids.add(n.id);
  if (nodes.some((n) => ids.has(n.id) && busyChild(n))) return;
  update(work, { nodes: nodes.filter((n) => !ids.has(n.id)) });
  void persist(work, root);
}

// Waiting parents do NOT hold a slot. Only an actual model request occupies one.
class ModelPool {
  active = 0;
  waiters: (() => void)[] = [];
  async use<T>(signal: AbortSignal, fn: () => Promise<T>) {
    signal.throwIfAborted();
    if (this.active >= MAX_CONCURRENT)
      await new Promise<void>((ok, reject) => {
        const enter = () => {
          signal.removeEventListener("abort", abort);
          this.active++;
          ok();
        };
        const abort = () => {
          this.waiters = this.waiters.filter((w) => w !== enter);
          reject(new DOMException(tp.errAborted, "AbortError"));
        };
        this.waiters.push(enter);
        signal.addEventListener("abort", abort, { once: true });
      });
    else this.active++;
    try {
      signal.throwIfAborted();
      return await fn();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }
}
const pools = new Map<string, ModelPool>();
export interface WorkerRun {
  previous?: { task: string; result: string } | undefined;
  current(): Child;
  canDelegate(): boolean;
  signal: AbortSignal;
  request(step: number, fn: () => Promise<string>): Promise<string>;
}
function preview(text: string) {
  return text.length > 1200 ? text.slice(0, 1199) + "…" : text;
}
export function delegationTurn(
  work: string,
  owner: Owner,
  parentSignal?: () => AbortSignal | undefined,
) {
  if (owner.area === "material") owner = { ...owner, area: "entry" };
  let count = 0;
  const pool = pools.get(work) ?? new ModelPool();
  pools.set(work, pool);
  const epoch = generation.get(work);
  const lookup = (id: string) =>
    roster(work).find((n) => n.id === id && n.session === owner.session && n.area === owner.area);
  return {
    async run<T>(
      {
        parent,
        kind,
        name,
        task,
        maxSteps,
        existing,
        direct,
      }: {
        parent: WorkerRun | null;
        kind: ChildKind;
        name: string;
        task: string;
        maxSteps: number;
        existing?: string | undefined;
        direct?: boolean | undefined;
      },
      fn: (run: WorkerRun) => Promise<T>,
      summarize: (value: T) => string,
      limited?: (value: T) => boolean,
    ): Promise<{ agent_id: string; value: T }> {
      if (owner.session) {
        await openPapyrus(work);
        if (!project(work).ready)
          throw new Error(tp.errLoadBeforeRun);
      }
      const upstream = parent?.signal ?? parentSignal?.();
      upstream?.throwIfAborted();
      if (generation.get(work) !== epoch) throw new Error(tp.errWorkClosed);
      const reused = existing ? lookup(existing) : undefined;
      const parentNode =
        parent?.current() ?? (direct && reused?.parent ? lookup(reused.parent) : undefined);
      if (!direct && parentNode && !parentNode.allowChildren)
        throw new Error(tp.errChildrenDisabled);
      if (
        existing &&
        (!reused ||
          reused.kind !== kind ||
          reused.parent !== (parentNode?.id ?? null) ||
          busyChild(reused))
      ) {
        throw new Error(tp.errReuseMismatch);
      }
      let depth = 1;
      for (let p = parentNode; p; p = p.parent ? lookup(p.parent) : undefined) {
        if (++depth > MAX_DEPTH) throw new Error(tp.errDepthLimit);
      }
      if (count >= MAX_PER_TURN) throw new Error(tp.errTurnLimit);
      if (
        !reused &&
        roster(work).filter((n) => n.session === owner.session).length >= MAX_PER_SESSION
      ) {
        throw new Error(tp.errSessionLimit);
      }
      count++;
      const id = reused?.id ?? crypto.randomUUID();
      const stop = new AbortController();
      const signal = upstream ? AbortSignal.any([upstream, stop.signal]) : stop.signal;
      const node: Child = {
        ...owner,
        id,
        parent: parentNode?.id ?? null,
        kind,
        name: reused?.name ?? name,
        task,
        guidance: reused?.guidance ?? "",
        allowChildren: reused?.allowChildren ?? true,
        maxSteps: reused?.maxSteps ?? maxSteps,
        step: 0,
        status: "queued",
        result: "",
      };
      controllers.set(id, { work, stop });
      update(work, {
        nodes: reused ? roster(work).map((n) => (n.id === id ? node : n)) : [...roster(work), node],
      });
      await persist(work, node);
      const current = () => lookup(id) ?? node;
      const setNode = (patch: Partial<Child>, save = false) => {
        if (generation.get(work) === epoch && controllers.get(id)?.stop === stop)
          return change(work, id, patch, save);
      };
      const run: WorkerRun = {
        signal,
        current,
        canDelegate: () =>
          !signal.aborted && current().allowChildren && depth < MAX_DEPTH && count < MAX_PER_TURN,
        previous: reused ? { task: reused.task, result: reused.result } : undefined,
        request: (step, fn) =>
          pool.use(signal, async () => {
            await setNode({ status: "running", step });
            return await fn();
          }),
      };
      try {
        const value = await fn(run);
        signal.throwIfAborted();
        await setNode(
          { status: limited?.(value) ? "limit" : "done", result: preview(summarize(value)) },
          true,
        );
        return { agent_id: id, value };
      } catch (err) {
        await setNode(
          {
            status: signal.aborted ? "stopped" : "failed",
            result: signal.aborted ? "" : String(err).slice(0, 1200),
          },
          true,
        );
        throw err;
      } finally {
        if (controllers.get(id)?.stop === stop) controllers.delete(id);
      }
    },
  };
}

export const usePapyrusHandoff = create<{
  target: { work: string; area: WorkspaceArea; session: string; id: string } | null;
}>(() => ({ target: null }));
export function handoffPapyrus(work: string, node: Child) {
  usePapyrusHandoff.setState({
    target: { work, area: node.area, session: node.session, id: node.id },
  });
}

export const usePapyrusView = create<{ work: string; open: boolean; selected: string | null }>(
  () => ({ work: "", open: false, selected: null }),
);

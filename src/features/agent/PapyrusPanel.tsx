import type { Ticket } from "../harness/desk-run";
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, GitFork, Square } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { useEffectiveAgentNames } from "../settings/store";
import type { AgentId } from "../settings/store";
import {
  busyChild,
  editChild,
  forgetBranch,
  openPapyrus,
  retryPapyrus,
  stopChild,
  usePapyrus,
  type Child,
} from "./papyrus";

const tp = zhCN.agent.papyrus;

type Access = {
  readOnly: boolean;
  openOwner?: ((node: Child) => void) | undefined;
  assign?: ((node: Child, task: string) => void) | undefined;
  activeSession?: string | undefined;
  canAssign?: boolean | undefined;
};

function ChildSettings({ work, node, access }: { work: string; node: Child; access: Access }) {
  const [name, setName] = useState(node.name);
  const [guidance, setGuidance] = useState(node.guidance);
  const [steps, setSteps] = useState(node.maxSteps);
  const [delegate, setDelegate] = useState(node.allowChildren);
  const [next, setNext] = useState("");
  const [confirmForget, setConfirmForget] = useState(false);
  const [saved, setSaved] = useState(false);
  const editing = !access.readOnly;
  return (
    <div className="agent-drawer-card my-1.5 space-y-2.5 text-[12px]">
      <p className="text-[11.5px] text-ink-faint">
        {tp.metaLine(tp.kind[node.kind], node.step, node.maxSteps, node.session.slice(-8))}
      </p>
      <p className="whitespace-pre-wrap wrap-anywhere text-ink">
        <span className="text-ink-soft">{tp.taskPrefix}</span>
        {node.task}
      </p>
      {node.result && (
        <p className="max-h-32 overflow-auto border-l-[1.5px] border-line pl-2.5 whitespace-pre-wrap wrap-anywhere text-ink-soft">
          {node.result}
        </p>
      )}
      <fieldset disabled={!editing} className="space-y-2">
        <label className="block text-[11.5px] text-ink-soft">
          {tp.nameLabel}
          <input
            className="agent-field mt-1"
            maxLength={60}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label className="block text-[11.5px] text-ink-soft">
          {tp.guidanceLabel}
          <textarea
            className="agent-field mt-1"
            rows={2}
            maxLength={1200}
            value={guidance}
            placeholder={tp.guidancePlaceholder}
            onChange={(e) => {
              setGuidance(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <div className="flex flex-wrap items-center gap-3 text-[12px]">
          <label className="inline-flex items-center gap-1.5 text-ink-soft">
            {tp.maxStepsLabel}
            <select
              value={steps}
              className="agent-field w-auto py-1"
              onChange={(e) => {
                setSteps(Number(e.target.value));
                setSaved(false);
              }}
            >
              {Array.from({ length: 10 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
          <label className="inline-flex items-center gap-1.5 text-ink-soft">
            <input
              type="checkbox"
              checked={delegate}
              onChange={(e) => {
                setDelegate(e.target.checked);
                setSaved(false);
              }}
            />
            {tp.allowChildrenLabel}
          </label>
        </div>
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={!name.trim()}
            className="agent-btn agent-btn-sm"
            onClick={() => {
              editChild(work, node.id, {
                name: name.trim(),
                guidance: guidance.trim(),
                maxSteps: steps,
                allowChildren: delegate,
              });
              setSaved(true);
            }}
          >
            {tp.applySettings}
          </button>
          {saved && (
            <span role="status" className="text-[11.5px] text-ok">
              {tp.appliedStatus}
            </span>
          )}
        </div>
      </fieldset>
      {busyChild(node) ? (
        <button
          type="button"
          disabled={!editing}
          className="agent-btn-danger agent-btn-sm"
          onClick={() => stopChild(work, node.id)}
        >
          <Square size={10} fill="currentColor" aria-hidden="true" />
          {tp.stopBranch}
        </button>
      ) : (
        <div className="space-y-2 border-t border-line pt-2.5">
          {access.activeSession === node.session && access.assign ? (
            <>
              <label className="block text-[11.5px] text-ink-soft">
                {tp.newTaskLabel}
                <textarea
                  className="agent-field mt-1"
                  rows={2}
                  maxLength={1200}
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="agent-btn-primary agent-btn-sm"
                disabled={!editing || !access.canAssign || !next.trim()}
                onClick={() => {
                  access.assign?.(node, next.trim());
                  setNext("");
                }}
              >
                {tp.sendToAgent}
              </button>
              {!access.canAssign && (
                <p className="text-[11.5px] text-ink-faint">{tp.cannotAssignHint}</p>
              )}
            </>
          ) : (
            access.openOwner && (
              <button
                type="button"
                className="agent-btn agent-btn-sm"
                onClick={() => access.openOwner?.(node)}
              >
                {tp.openOwnerSession}
              </button>
            )
          )}
          {confirmForget ? (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-soft">
              <span>{tp.confirmForgetHint}</span>
              <button
                className="agent-btn-danger agent-btn-sm"
                type="button"
                onClick={() => forgetBranch(work, node.id)}
              >
                {tp.confirmForget}
              </button>
              <button
                className="agent-btn agent-btn-sm"
                type="button"
                onClick={() => setConfirmForget(false)}
              >
                {tp.cancel}
              </button>
            </div>
          ) : (
            <button
              className="agent-btn-ghost agent-btn-sm text-danger"
              type="button"
              disabled={!editing}
              onClick={() => setConfirmForget(true)}
            >
              {tp.removeBranch}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function ChildBranches({
  work,
  nodes,
  parent = null,
  access,
  openId,
  select,
  depth = 0,
}: {
  work: string;
  nodes: Child[];
  parent?: string | null;
  access: Access;
  openId: string | null;
  select: (id: string | null) => void;
  depth?: number;
}) {
  if (depth >= 3) return null;
  const children = nodes.filter((n) => n.parent === parent);
  if (!children.length) return null;
  return (
    <ul className="ml-2 space-y-1 border-l border-line pl-2.5" aria-label={tp.listLabel}>
      {children.map((n) => (
        <li key={n.id} data-agent-id={n.id} data-parent-id={n.parent ?? ""}>
          <button
            type="button"
            className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] text-ink transition-colors hover:bg-row-hover"
            aria-label={tp.nodeLabel(n.name)}
            aria-expanded={openId === n.id}
            onClick={() => select(openId === n.id ? null : n.id)}
          >
            {openId === n.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className="min-w-0 flex-1 wrap-anywhere font-medium">{n.name}</span>
            <span className={`agent-pill ${busyChild(n) ? "agent-pill-accent" : ""}`}>
              {tp.status[n.status]}
            </span>
          </button>
          {openId === n.id && <ChildSettings key={n.id} node={n} work={work} access={access} />}
          <ChildBranches
            work={work}
            nodes={nodes}
            parent={n.id}
            access={access}
            openId={openId}
            select={select}
            depth={depth + 1}
          />
        </li>
      ))}
    </ul>
  );
}

export function PapyrusPanel({
  work,
  selected,
  select,
  ...access
}: { work: string; selected: string | null; select: (id: string | null) => void } & Access) {
  const { nodes, error, ready } = usePapyrus(work);
  const names = useEffectiveAgentNames();
  useEffect(() => {
    void openPapyrus(work);
  }, [work]);
  return (
    <section aria-label={tp.regionLabel} className="agent-drawer">
      <div className="agent-drawer-inner">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            <GitFork size={14} className="text-accent" aria-hidden="true" />
            {tp.title}
          </h3>
          {ready && (
            <span className="text-[11.5px] text-ink-soft">
              {tp.summaryCount(nodes.length, nodes.filter(busyChild).length)}
            </span>
          )}
        </div>
        {!ready && !error && <p className="text-[12px] text-ink-faint">{tp.loading}</p>}
        {error && (
          <div role="alert" className="agent-alert flex items-center justify-between gap-2">
            <span>{error}</span>
            <button
              type="button"
              className="agent-btn agent-btn-sm"
              onClick={() => void retryPapyrus(work)}
            >
              {tp.retry}
            </button>
          </div>
        )}
        {ready && !nodes.length && <p className="text-[12px] text-ink-soft">{tp.empty}</p>}
        {(Object.keys(names) as AgentId[]).map((area) => {
          const own = nodes.filter(
            (n) => n.area === area || (area === "entry" && n.area === "material"),
          );
          return own.length ? (
            <div key={area} className="space-y-1">
              <p className="text-[11.5px] font-medium text-ink-faint">{names[area]}</p>
              <ChildBranches
                work={work}
                nodes={own}
                access={access}
                openId={selected}
                select={select}
              />
            </div>
          ) : null;
        })}
      </div>
    </section>
  );
}

// 新对话的子任务由 Harness 持久化，旧会话仍走原有 Papyrus 存储。
export function HarnessBranches({
  owner,
  branches,
  open,
  stop,
  edit,
  dispatch,
}: {
  owner: string;
  branches: Ticket[];
  open: (id: string) => void;
  stop: (id: string) => void;
  edit: (id: string, patch: Partial<Ticket>) => void;
  dispatch: (id: string, task: string) => void;
}) {
  const t = zhCN.desk;
  const rows = branches.filter((j) => j.parentId === owner && j.visibility === "normal");
  if (!rows.length) return null;
  return (
    <div className="wb-block">
      {rows.map((j) => {
        const id = j.req.id,
          active = j.state === "busy" || j.state === "approval";
        return (
          <details key={id}>
            <summary>
              <GitFork size={13} />
              {j.req.participants[0]?.name} · {t[j.state]}
            </summary>
            <p>{j.goal}</p>
            {j.output.map((v, i) => (
              <p key={i}>{v.text}</p>
            ))}
            <div className="wb-controls">
              <button onClick={() => open(id)}>{t.view}</button>
              <select
                aria-label={t.childLimit}
                value={j.childLimit}
                onChange={(e) => edit(id, { childLimit: Number(e.target.value) })}
              >
                {Array.from({ length: 10 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
              {active && <button onClick={() => stop(id)}>{t.stop}</button>}
              <button
                disabled={j.state === "cancelled"}
                onClick={() => {
                  const task = window.prompt(t.childExtra)?.trim();
                  if (task) dispatch(id, task);
                }}
              >
                {active ? t.childExtra : t.retryChild}
              </button>
              {!active &&
                j.state === "done" &&
                !j.pendingChanges.some((c) => c.status === "pending") && (
                  <button onClick={() => edit(id, { visibility: "removed" })}>{t.remove}</button>
                )}
            </div>
            <HarnessBranches
              owner={id}
              branches={branches.filter((v) => v.req.id !== id)}
              open={open}
              stop={stop}
              edit={edit}
              dispatch={dispatch}
            />
          </details>
        );
      })}
    </div>
  );
}

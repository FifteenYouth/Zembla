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
const button =
  "rounded border border-line px-2 py-1 text-[12px] text-ink hover:bg-row-hover disabled:opacity-45";
const field = "mt-1 w-full rounded border border-line bg-bg p-1.5 text-[12px] text-ink";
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
    <div className="my-1 space-y-2 rounded border border-line bg-bg p-2 text-[12px]">
      <p className="text-ink-soft">
        {tp.metaLine(tp.kind[node.kind], node.step, node.maxSteps, node.session.slice(-8))}
      </p>
      <p className="whitespace-pre-wrap wrap-anywhere">
        <span className="text-ink-soft">{tp.taskPrefix}</span>
        {node.task}
      </p>
      {node.result && (
        <p className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere border-l-2 border-line pl-2">
          {node.result}
        </p>
      )}
      <fieldset disabled={!editing} className="space-y-2">
        <label className="block">
          {tp.nameLabel}
          <input
            className={field}
            maxLength={60}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label className="block">
          {tp.guidanceLabel}
          <textarea
            className={field}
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
        <div className="flex flex-wrap items-center gap-3">
          <label>
            {tp.maxStepsLabel}{" "}
            <select
              value={steps}
              className="rounded border border-line bg-bg"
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
          <label>
            <input
              type="checkbox"
              checked={delegate}
              onChange={(e) => {
                setDelegate(e.target.checked);
                setSaved(false);
              }}
            />{" "}
            {tp.allowChildrenLabel}
          </label>
        </div>
        <button
          type="button"
          disabled={!name.trim()}
          className={button}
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
        </button>{" "}
        {saved && (
          <span role="status" className="text-ink-soft">
            {tp.appliedStatus}
          </span>
        )}
      </fieldset>
      {busyChild(node) ? (
        <button
          type="button"
          disabled={!editing}
          className={button}
          onClick={() => stopChild(work, node.id)}
        >
          <Square size={11} className="mr-1 inline" />
          {tp.stopBranch}
        </button>
      ) : (
        <div className="space-y-2">
          {access.activeSession === node.session && access.assign ? (
            <>
              <label className="block">
                {tp.newTaskLabel}
                <textarea
                  className={field}
                  rows={2}
                  maxLength={1200}
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                />
              </label>
              <button
                type="button"
                className={button}
                disabled={!editing || !access.canAssign || !next.trim()}
                onClick={() => {
                  access.assign?.(node, next.trim());
                  setNext("");
                }}
              >
                {tp.sendToAgent}
              </button>
              {!access.canAssign && <p className="text-ink-faint">{tp.cannotAssignHint}</p>}
            </>
          ) : (
            access.openOwner && (
              <button type="button" className={button} onClick={() => access.openOwner?.(node)}>
                {tp.openOwnerSession}
              </button>
            )
          )}
          {confirmForget ? (
            <div>
              {tp.confirmForgetHint}{" "}
              <button className={button} type="button" onClick={() => forgetBranch(work, node.id)}>
                {tp.confirmForget}
              </button>{" "}
              <button className={button} type="button" onClick={() => setConfirmForget(false)}>
                {tp.cancel}
              </button>
            </div>
          ) : (
            <button
              className={button}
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
    <ul className="ml-2 space-y-0.5 border-l border-line pl-2" aria-label={tp.listLabel}>
      {children.map((n) => (
        <li key={n.id} data-agent-id={n.id} data-parent-id={n.parent ?? ""}>
          <button
            type="button"
            className="flex w-full items-start gap-1 rounded px-1 py-1.5 text-left text-[12px] hover:bg-row-hover"
            aria-label={tp.nodeLabel(n.name)}
            aria-expanded={openId === n.id}
            onClick={() => select(openId === n.id ? null : n.id)}
          >
            {openId === n.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className="min-w-0 flex-1 wrap-anywhere">{n.name}</span>
            <span className={busyChild(n) ? "shrink-0 text-accent" : "shrink-0 text-ink-faint"}>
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
    <section
      aria-label={tp.regionLabel}
      className="max-h-[48vh] shrink-0 space-y-2 overflow-y-auto border-b border-line bg-panel/40 p-3"
    >
      <h3 className="flex items-center gap-1 text-[13px] font-semibold">
        <GitFork size={14} /> {tp.title}
      </h3>
      {ready && (
        <p className="text-[12px] text-ink-soft">
          {tp.summaryCount(nodes.length, nodes.filter(busyChild).length)}
        </p>
      )}
      {!ready && !error && <p>{tp.loading}</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" className={button} onClick={() => void retryPapyrus(work)}>
            {tp.retry}
          </button>
        </p>
      )}
      {ready && !nodes.length && <p className="text-[12px] text-ink-soft">{tp.empty}</p>}
      {(Object.keys(names) as AgentId[]).map((area) => {
        const own = nodes.filter(
          (n) => n.area === area || (area === "entry" && n.area === "material"),
        );
        return own.length ? (
          <div key={area}>
            <p className="font-medium text-[12px]">{names[area]}</p>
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
    </section>
  );
}

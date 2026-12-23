import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, GitFork, Square } from "lucide-react";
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

const stateLabel = {
  queued: "排队",
  running: "运行中",
  done: "已完成",
  limit: "已达步数上限",
  failed: "失败",
  stopped: "已停止",
  interrupted: "上次中断",
} as const;
const kindLabel = { domain: "领域协作", research: "只读调研", guide: "指南协作" } as const;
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
        {kindLabel[node.kind]} · 第 {node.step}/{node.maxSteps} 步 · Session{" "}
        {node.session.slice(-8)}
      </p>
      <p className="whitespace-pre-wrap wrap-anywhere">
        <span className="text-ink-soft">任务：</span>
        {node.task}
      </p>
      {node.result && (
        <p className="max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere border-l-2 border-line pl-2">
          {node.result}
        </p>
      )}
      <fieldset disabled={!editing} className="space-y-2">
        <label className="block">
          子 Agent 名称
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
          补充要求
          <textarea
            className={field}
            rows={2}
            maxLength={1200}
            value={guidance}
            placeholder="供这个 Agent 下一次推理使用"
            onChange={(e) => {
              setGuidance(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <label>
            推理步数{" "}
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
            允许继续委派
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
          应用设置
        </button>{" "}
        {saved && (
          <span role="status" className="text-ink-soft">
            已应用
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
          停止此分支
        </button>
      ) : (
        <div className="space-y-2">
          {access.activeSession === node.session && access.assign ? (
            <>
              <label className="block">
                给它新任务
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
                发送给这个 Agent
              </button>
              {!access.canAssign && (
                <p className="text-ink-faint">所属会话空闲、可发送且没有未发草稿时可继续委派。</p>
              )}
            </>
          ) : (
            access.openOwner && (
              <button type="button" className={button} onClick={() => access.openOwner?.(node)}>
                打开所属会话继续委派
              </button>
            )
          )}
          {confirmForget ? (
            <div>
              移除此分支的记录，不影响作品文件。{" "}
              <button className={button} type="button" onClick={() => forgetBranch(work, node.id)}>
                确认移除
              </button>{" "}
              <button className={button} type="button" onClick={() => setConfirmForget(false)}>
                取消
              </button>
            </div>
          ) : (
            <button
              className={button}
              type="button"
              disabled={!editing}
              onClick={() => setConfirmForget(true)}
            >
              移除已结束分支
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
    <ul className="ml-2 space-y-0.5 border-l border-line pl-2" aria-label="委派的子 Agent">
      {children.map((n) => (
        <li key={n.id} data-agent-id={n.id} data-parent-id={n.parent ?? ""}>
          <button
            type="button"
            className="flex w-full items-start gap-1 rounded px-1 py-1.5 text-left text-[12px] hover:bg-row-hover"
            aria-label={`设置子 Agent：${n.name}`}
            aria-expanded={openId === n.id}
            onClick={() => select(openId === n.id ? null : n.id)}
          >
            {openId === n.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span className="min-w-0 flex-1 wrap-anywhere">{n.name}</span>
            <span className={busyChild(n) ? "shrink-0 text-accent" : "shrink-0 text-ink-faint"}>
              {stateLabel[n.status]}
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
      aria-label="Papyrus 子 Agent"
      className="max-h-[48vh] shrink-0 space-y-2 overflow-y-auto border-b border-line bg-panel/40 p-3"
    >
      <h3 className="flex items-center gap-1 text-[13px] font-semibold">
        <GitFork size={14} /> Papyrus · 子 Agent
      </h3>
      {ready && (
        <p className="text-[12px] text-ink-soft">
          本作品 {nodes.length} 个子 Agent，其中 {nodes.filter(busyChild).length} 个运行或排队中。
        </p>
      )}
      {!ready && !error && <p>正在读取…</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" className={button} onClick={() => void retryPapyrus(work)}>
            重试
          </button>
        </p>
      )}
      {ready && !nodes.length && (
        <p className="text-[12px] text-ink-soft">
          还没有委派。可以在对话中说：“请让两个子 Agent 分别梳理人物弧和伏笔。”
        </p>
      )}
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

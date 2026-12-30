import { GitFork } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { Ticket } from "../harness/desk-run";

// 新对话的子任务由 Harness 持久化；旧版 Papyrus 数据仅通过后端只读迁移链路保留。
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

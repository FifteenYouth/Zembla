import type { DeskToolReceipt } from "./desk-tools";
import { useState } from "react";
import {
  Archive,
  Check,
  Circle,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { toolArgs } from "../agent/tools/registry";
import { useDesk } from "./desk-run";

const t = zhCN.desk;

export function Question({ args, answer }: { args: string; answer: (s: string) => void }) {
  const [picked, set] = useState<string[]>([]);
  const [custom, write] = useState("");
  let raw: unknown;
  try {
    raw = JSON.parse(args);
  } catch {
    return <p role="alert">{t.issue}</p>;
  }
  const valid = toolArgs.ask_user.safeParse(raw);
  if (!valid.success) return <p role="alert">{t.issue}</p>;
  const q = valid.data;
  const value = [...picked, custom.trim()].filter(Boolean).join("、");
  return (
    <fieldset className="wb-question-card">
      <legend>{q.question}</legend>
      {q.options?.length ? (
        <div className="wb-question-options">
          {q.options.map((o) => {
            const checked = picked.includes(o.label);
            return (
              <label key={o.label} className={checked ? "is-checked" : ""}>
                <input
                  type={q.multi_select ? "checkbox" : "radio"}
                  checked={checked}
                  onChange={(e) =>
                    set(
                      e.target.checked
                        ? q.multi_select
                          ? [...picked, o.label]
                          : [o.label]
                        : picked.filter((p) => p !== o.label),
                    )
                  }
                />
                <span>
                  <strong>{o.label}</strong>
                  {o.description && <small>{o.description}</small>}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
      {(q.allow_custom !== false || !q.options) && (
        <input
          className="wb-question-input"
          value={custom}
          placeholder={t.replyQuestion}
          onChange={(e) => write(e.target.value)}
        />
      )}
      <div className="wb-controls">
        <button type="button" className="wb-primary" disabled={!value} onClick={() => answer(value)}>
          {t.replyQuestion}
        </button>
        <button type="button" onClick={() => answer("")}>
          {t.skip}
        </button>
      </div>
    </fieldset>
  );
}

export function History({ workId, close }: { workId: string; close: () => void }) {
  const { tickets, patch, select, current } = useDesk();
  const [query, filter] = useState("");
  const [limit, more] = useState(20);
  const rows = Object.values(tickets)
    .filter(
      (j) =>
        j.req.workId === workId &&
        [
          j.title,
          j.goal,
          j.draft,
          j.req.path,
          ...j.req.participants.map((p) => p.name),
          ...j.turns
            .concat(j.archivedTurns)
            .flatMap((v) => [v.goal, ...v.replies.map((r) => r.text)]),
        ]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort(
      (x, y) =>
        Number(y.pinned) - Number(x.pinned) || y.req.createdAt.localeCompare(x.req.createdAt),
    );
  return (
    <div className="hc-menu hc-history wb-history-card" role="dialog" aria-label={t.threadHistory}>
      <div className="wb-history-head">
        <strong>{t.threadHistory}</strong>
        <button type="button" className="wb-icon-btn" aria-label={t.cancel} onClick={close}>
          <X size={14} />
        </button>
      </div>
      <label className="wb-history-search">
        <Search size={13} />
        <input
          placeholder={t.searchTickets}
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
      </label>
      <div className="wb-history-list">
        {rows.slice(0, limit).map((j) => {
          const id = j.req.id;
          const title = j.title || j.goal || j.draft || t.intents[j.req.intent];
          const locked =
            ["busy", "approval", "waiting"].includes(j.state) ||
            j.pendingChanges.some((v) => v.status === "pending" || v.status === "reconciling");
          return (
            <div key={id} className="wb-history-row" data-current={current[workId] === id}>
              <button
                type="button"
                className="wb-history-title"
                disabled={j.visibility === "removed"}
                onClick={() => {
                  select(workId, id);
                  close();
                }}
              >
                {j.pinned && <Pin size={11} className="wb-pin-mark" aria-hidden="true" />}
                <span>{title.slice(0, 70)}</span>
              </button>
              <div className="wb-history-actions">
                {j.visibility === "removed" ? (
                  <small>{t.deleted}</small>
                ) : (
                  <>
                    <button
                      type="button"
                      className="wb-icon-btn"
                      title={j.pinned ? t.unpin : t.pin}
                      aria-label={j.pinned ? t.unpin : t.pin}
                      onClick={() => patch(id, { pinned: !j.pinned })}
                    >
                      {j.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                    </button>
                    <button
                      type="button"
                      className="wb-icon-btn"
                      title={t.rename}
                      aria-label={t.rename}
                      onClick={() => {
                        const name = window.prompt(t.rename, title)?.trim();
                        if (name) patch(id, { title: name });
                      }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="wb-icon-btn"
                      title={t.deleteThread}
                      aria-label={t.deleteThread}
                      disabled={locked || !!j.runId}
                      onClick={() => {
                        if (window.confirm(t.confirmDelete)) {
                          patch(id, { visibility: "removed" });
                          if (current[workId] === id) select(workId, "");
                        }
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="wb-icon-btn"
                  title={j.visibility === "normal" ? t.archive : t.restore}
                  aria-label={j.visibility === "normal" ? t.archive : t.restore}
                  disabled={locked}
                  onClick={() =>
                    patch(id, { visibility: j.visibility === "normal" ? "archived" : "normal" })
                  }
                >
                  {j.visibility === "normal" ? <Archive size={13} /> : <RotateCcw size={13} />}
                </button>
              </div>
            </div>
          );
        })}
        {rows.length === 0 && <p className="wb-history-empty">{t.noHistory}</p>}
      </div>
      {rows.length > limit && (
        <button type="button" className="wb-history-more" onClick={() => more(limit + 20)}>
          {t.moreHistory}
        </button>
      )}
    </div>
  );
}

export function Plan({ trace }: { trace: DeskToolReceipt[] }) {
  const raw = trace.findLast((r) => r.toolName === "update_plan" && r.ok)?.outputSummary;
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const plan = toolArgs.update_plan.safeParse(data);
  if (!plan.success) return null;
  const doneCount = plan.data.steps.filter((s) => s.status === "done").length;
  const total = plan.data.steps.length;
  return (
    <section className="wb-block wb-plan-card">
      <div className="wb-plan-head">
        <strong>{plan.data.title ?? zhCN.agent.planTitle}</strong>
        <small>
          {doneCount}/{total}
        </small>
      </div>
      <div className="wb-plan-bar" aria-hidden="true">
        <i style={{ width: total > 0 ? `${Math.round((doneCount / total) * 100)}%` : "0%" }} />
      </div>
      <ol className="wb-plan-steps">
        {plan.data.steps.map((step, i) => (
          <li key={i} className={`is-${step.status}`}>
            {step.status === "done" ? (
              <Check size={12} />
            ) : step.status === "in_progress" ? (
              <Loader2 size={12} className="wb-spin" />
            ) : (
              <Circle size={10} />
            )}
            <span>{step.title}</span>
            <small>{zhCN.agent.planStatus[step.status]}</small>
          </li>
        ))}
      </ol>
    </section>
  );
}

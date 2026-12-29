/**
 * 主编对话顶部的轻量化协作条（交互逻辑源自 `studio-experience-lab.html`）：
 * 1. 当本书尚未补齐「架构师 / 主笔」等基本岗位且偏好允许提示时，提供克制的一键补位或调整分工入口；
 * 2. 当存在进行中的可恢复 `WorkflowRun` 时，收成一行紧凑进度条（不打断作者阅读与对话），展开才看步骤与操作；
 * 3. 当存在阻塞待答 `OpenQuestion` 时，直接在对话现场就地作答，提交即持久化到 `project.db`。
 */

import { useState } from "react";
import { ChevronDown, ChevronRight, Sparkles, Users } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  mapStatusToAuthorStage,
  resolveEffectiveHarnessPref,
  useHarnessStore,
} from "./store";

const th = zhCN.harness;

export function FolioWorkflowStrip({
  workId,
  readOnly,
  onOpenRoleWorkbench,
}: {
  workId: string;
  readOnly: boolean;
  onOpenRoleWorkbench?: (() => void) | undefined;
}) {
  const overview = useHarnessStore((s) => s.workOverviews[workId]);
  const studioPrefs = useHarnessStore((s) => s.studioPrefs);
  const bookPrefs = useHarnessStore((s) => s.bookPrefsByWork[workId]);
  const loading = useHarnessStore((s) => s.loading);
  const bootstrapBasicRoles = useHarnessStore((s) => s.bootstrapBasicRoles);
  const controlRun = useHarnessStore((s) => s.controlRun);
  const answerQuestion = useHarnessStore((s) => s.answerQuestion);

  const [dismissedGap, setDismissedGap] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [justFilled, setJustFilled] = useState(false);

  const roles = overview?.roles ?? [];
  const assignments = overview?.assignments ?? [];
  const runs = overview?.runs ?? [];

  const hasArchitect = roles.some(
    (r) =>
      r.name.includes("架构") &&
      assignments.some((a) => a.work_role_id === r.id && a.status === "active"),
  );
  const hasWriter = roles.some(
    (r) =>
      r.name.includes("主笔") &&
      assignments.some((a) => a.work_role_id === r.id && a.status === "active"),
  );
  const missingLabels = [
    ...(!hasArchitect ? ["架构师"] : []),
    ...(!hasWriter ? ["主笔"] : []),
  ];

  const fillPolicy = resolveEffectiveHarnessPref("fillVacancies", studioPrefs, bookPrefs).value;
  const activeRuns = runs.filter((r) => r.status !== "cancelled" && r.status !== "completed");
  const openQuestions = activeRuns.flatMap((r) =>
    r.open_questions.filter((q) => q.status === "open").map((q) => ({ run: r, q })),
  );

  const showGapCard =
    !readOnly &&
    !dismissedGap &&
    missingLabels.length > 0 &&
    fillPolicy !== "existing_only" &&
    overview !== undefined;

  if (!showGapCard && !justFilled && activeRuns.length === 0 && openQuestions.length === 0) {
    return null;
  }

  return (
    <div className="mb-3 space-y-2" data-folio-workflow-strip="">
      {justFilled && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-[10px] border border-ok/30 bg-surface px-3 py-2 text-[12px] text-ink"
        >
          <span>{th.staffing.filledNotice}</span>
          {onOpenRoleWorkbench && (
            <button
              type="button"
              onClick={onOpenRoleWorkbench}
              className="agent-btn agent-btn-sm"
            >
              {th.staffing.openRolesBtn}
            </button>
          )}
        </div>
      )}

      {showGapCard && (
        <div className="rounded-[12px] border border-line bg-surface p-3 text-[12.5px] shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <strong className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
              <Sparkles size={13} className="text-accent" />
              {th.staffing.gapHeading}
            </strong>
            <button
              type="button"
              onClick={() => setDismissedGap(true)}
              className="text-[11px] text-ink-faint hover:text-ink"
            >
              {th.staffing.dismissBtn}
            </button>
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">
            {th.staffing.gapDesc(missingLabels.join("、"))}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                void bootstrapBasicRoles(workId).then(() => {
                  setJustFilled(true);
                  setDismissedGap(true);
                })
              }
              className="agent-btn-primary agent-btn-sm"
            >
              {missingLabels.length === 1
                ? th.staffing.fillSingleBtn(missingLabels[0] ?? "")
                : th.staffing.fillNowBtn}
            </button>
            {onOpenRoleWorkbench && (
              <button
                type="button"
                onClick={onOpenRoleWorkbench}
                className="agent-btn agent-btn-sm"
              >
                <Users size={12} />
                {th.staffing.openRolesBtn}
              </button>
            )}
          </div>
        </div>
      )}

      {activeRuns.map((run) => {
        const stage = mapStatusToAuthorStage(run.status);
        const expanded = expandedRunId === run.id;
        return (
          <div
            key={run.id}
            className="rounded-[10px] border border-line bg-panel/70 px-3 py-2 text-[12px]"
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setExpandedRunId(expanded ? null : run.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-ink"
              >
                {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span className="truncate">{run.goal_text}</span>
              </button>
              <span data-lifecycle-stage={stage} className="agent-pill agent-pill-accent shrink-0">
                {th.stages[stage]}
              </span>
            </div>
            {expanded && (
              <div className="mt-2 space-y-2 border-t border-line/70 pt-2">
                {run.steps.length > 0 && (
                  <ul className="space-y-1 text-[11.5px] text-ink-soft">
                    {run.steps.map((step) => {
                      const st = mapStatusToAuthorStage(step.status);
                      return (
                        <li key={step.id} className="flex items-center justify-between gap-2">
                          <span className="truncate">{step.title}</span>
                          <span data-lifecycle-stage={st} className="text-ink-faint">
                            {th.stages[st]}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {run.status === "running" && (
                    <button
                      type="button"
                      className="agent-btn agent-btn-sm"
                      onClick={() => void controlRun(workId, run.id, "pause")}
                    >
                      {th.runActions.pause}
                    </button>
                  )}
                  {(run.status === "paused" ||
                    run.status === "needs_reconcile" ||
                    run.status === "planned") && (
                    <button
                      type="button"
                      className="agent-btn agent-btn-sm"
                      onClick={() => void controlRun(workId, run.id, "resume")}
                    >
                      {th.runActions.resume}
                    </button>
                  )}
                  <button
                    type="button"
                    className="agent-btn-ghost agent-btn-sm"
                    onClick={() => void controlRun(workId, run.id, "cancel")}
                  >
                    {th.runActions.cancel}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {openQuestions.map(({ run, q }) => (
        <div
          key={q.id}
          className="rounded-[11px] border border-accent/30 bg-accent-soft/60 p-3 text-[12.5px]"
        >
          <div className="text-[11px] text-accent">
            {th.inspector.openQuestions} · {run.goal_text}
          </div>
          <p className="mt-1 font-medium text-ink">{q.prompt}</p>
          {q.options.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {q.options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className="agent-btn agent-btn-sm"
                  onClick={() => void answerQuestion(workId, q.id, opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}
          <div className="mt-2 flex gap-1.5">
            <input
              type="text"
              value={answers[q.id] ?? ""}
              onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
              placeholder={th.runActions.answerPlaceholder}
              className="min-w-0 flex-1 rounded-[7px] border border-line bg-surface px-2.5 py-1 text-[12px] text-ink"
            />
            <button
              type="button"
              className="agent-btn-primary agent-btn-sm"
              onClick={() => {
                const text = (answers[q.id] ?? "").trim();
                if (!text) return;
                void answerQuestion(workId, q.id, text);
              }}
            >
              {th.runActions.submitAnswer}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

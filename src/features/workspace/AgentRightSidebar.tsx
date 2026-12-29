import { useEffect, useState } from "react";
import {
  AtSign,
  Copy,
  FileText,
  Files,
  GitFork,
  Layers,
  ListChecks,
  Search,
  Users,
  Workflow,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { openPapyrus, usePapyrus, type Child } from "../agent/papyrus";
import { mapStatusToAuthorStage, useHarnessStore } from "../harness/store";
import { FileAreaContextMenu } from "./file-area-context-menu";
import { entryName } from "./file-tree-paths";

const t = zhCN.studio;
const tc = t.contextMenu;
const tr = t.agentRight;
const th = zhCN.harness;

type InspectorTab = "task" | "materials" | "sources";

export function AgentRightSidebar({
  workId,
  files,
  paths,
  review,
  activePath,
  readOnly = false,
  open,
  onReferenceFile,
  onChild,
  onOpenRoleWorkbench,
}: {
  workId: string;
  files: string[];
  paths: string[];
  review: () => void;
  activePath: string | null;
  readOnly?: boolean;
  open: (path: string) => void;
  onReferenceFile?: (path: string) => void;
  onChild: (node: Child) => void;
  onOpenRoleWorkbench?: () => void;
}) {
  const [tab, setTab] = useState<InspectorTab>("task");
  const [query, setQuery] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement; path: string }>();
  const { nodes, error } = usePapyrus(workId);
  const studio = useHarnessStore((s) => s.studio);
  const workOverview = useHarnessStore((s) => s.workOverviews[workId]);
  const provenance = useHarnessStore((s) => s.activePathProvenance);
  const lastAssembly = useHarnessStore((s) => s.lastAssembly);
  const controlRun = useHarnessStore((s) => s.controlRun);
  const answerQuestion = useHarnessStore((s) => s.answerQuestion);
  const forgetStudioMemory = useHarnessStore((s) => s.forgetStudioMemory);
  const runs = workOverview?.runs ?? [];
  const roles = workOverview?.roles ?? [];
  const assignments = workOverview?.assignments ?? [];
  const assistants = studio?.assistants ?? [];
  const activeMemories = (studio?.memories ?? []).filter((m) => m.status === "active");

  useEffect(() => {
    void openPapyrus(workId);
  }, [workId]);

  const filtered = files.filter((path) => path.toLowerCase().includes(query.trim().toLowerCase()));

  function file(path: string) {
    return (
      <button
        type="button"
        key={path}
        title={path}
        onClick={() => open(path)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY, trigger: e.currentTarget, path });
        }}
      >
        <FileText />
        <span>{entryName(path)}</span>
      </button>
    );
  }

  return (
    <>
      <aside className="agent-inspector studio-list" data-agent-inspector="">
        <div
          role="tablist"
          aria-label={th.inspector.workflowSection}
          className="mb-3 grid grid-cols-3 rounded-[9px] border border-line bg-bg/60 p-0.5 text-[11.5px]"
        >
          {(
            [
              ["task", th.inspector.tabTask],
              ["materials", th.inspector.tabMaterials],
              ["sources", th.inspector.tabSources],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`justify-center rounded-[7px] py-1 text-[11.5px] font-medium transition-colors ${
                tab === id
                  ? "bg-surface text-ink shadow-xs"
                  : "text-ink-soft hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "task" && (
          <>
            <details open data-harness-workflow-inspector="">
              <summary>
                <Workflow />
                {th.inspector.workflowSection}
                <small>{runs.length}</small>
              </summary>
              {runs.length > 0 ? (
                <div className="space-y-2 px-0.5 pb-1">
                  {runs.map((run) => {
                    const runStage = mapStatusToAuthorStage(run.status);
                    return (
                      <div
                        key={run.id}
                        className="rounded-[10px] border border-line bg-surface p-2.5 text-[12px]"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-medium text-ink">{run.goal_text}</span>
                          <span
                            data-lifecycle-stage={runStage}
                            className="agent-pill shrink-0"
                          >
                            {th.stages[runStage]}
                          </span>
                        </div>
                        {run.steps.length > 0 && (
                          <ul className="mt-1.5 space-y-1 text-[11px] text-ink-soft">
                            {run.steps.map((step) => {
                              const stepStage = mapStatusToAuthorStage(step.status);
                              return (
                                <li
                                  key={step.id}
                                  className="flex items-center justify-between gap-1.5"
                                >
                                  <span className="truncate">{step.title}</span>
                                  <span data-lifecycle-stage={stepStage} className="text-ink-faint">
                                    {th.stages[stepStage]}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {run.open_questions
                          .filter((q) => q.status === "open")
                          .map((q) => (
                            <div
                              key={q.id}
                              className="mt-2 rounded-[8px] border border-accent/25 bg-accent-soft/60 p-2 text-[11.5px]"
                            >
                              <p className="p-0 font-medium text-ink">{q.prompt}</p>
                              {q.options.length > 0 && (
                                <div className="mt-1.5 flex flex-wrap gap-1">
                                  {q.options.map((opt) => (
                                    <button
                                      key={opt}
                                      type="button"
                                      className="agent-btn agent-btn-sm w-auto"
                                      onClick={() => void answerQuestion(workId, q.id, opt)}
                                    >
                                      {opt}
                                    </button>
                                  ))}
                                </div>
                              )}
                              <div className="mt-1.5 flex gap-1">
                                <input
                                  type="text"
                                  value={answers[q.id] ?? ""}
                                  onChange={(e) =>
                                    setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                                  }
                                  placeholder={th.runActions.answerPlaceholder}
                                  className="min-w-0 flex-1 rounded-[6px] border border-line bg-surface px-2 py-1 text-[11px] text-ink"
                                />
                                <button
                                  type="button"
                                  className="agent-btn-primary agent-btn-sm w-auto"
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
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {run.status === "running" && (
                            <button
                              type="button"
                              className="agent-btn agent-btn-sm w-auto"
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
                              className="agent-btn agent-btn-sm w-auto"
                              onClick={() => void controlRun(workId, run.id, "resume")}
                            >
                              {th.runActions.resume}
                            </button>
                          )}
                          {run.status !== "completed" && run.status !== "cancelled" && (
                            <button
                              type="button"
                              className="agent-btn-ghost agent-btn-sm w-auto"
                              onClick={() => void controlRun(workId, run.id, "cancel")}
                            >
                              {th.runActions.cancel}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p>{th.noWorkRuns}</p>
              )}
            </details>

            <details open>
              <summary>
                <Users />
                {th.inspector.activeRolesSection}
                <small>{roles.length}</small>
              </summary>
              {roles.length > 0 ? (
                <div className="space-y-1 px-1 pb-1">
                  {roles.map((r) => {
                    const seat = assignments.find((a) => a.work_role_id === r.id);
                    const ast = seat
                      ? assistants.find((a) => a.id === seat.assistant_id)
                      : undefined;
                    return (
                      <div
                        key={r.id}
                        className="flex items-center justify-between rounded-[7px] bg-surface px-2.5 py-1.5 text-[11.5px]"
                      >
                        <span className="truncate font-medium text-ink">{r.name}</span>
                        <span className="truncate text-ink-faint">
                          {seat?.display_alias || ast?.display_name || "空缺"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p>{th.staffing.commissionHint}</p>
              )}
              {onOpenRoleWorkbench && (
                <button
                  type="button"
                  onClick={onOpenRoleWorkbench}
                  className="mt-1 text-accent"
                >
                  <Users size={13} />
                  <span>{th.runActions.adjustRoles}</span>
                </button>
              )}
            </details>

            <details open={!!paths.length}>
              <summary>
                <ListChecks />
                {tr.review}
                <small>{paths.length}</small>
              </summary>
              {paths.length ? (
                paths.map((path) => (
                  <button
                    type="button"
                    key={path}
                    title={path}
                    onClick={review}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setMenu({ x: e.clientX, y: e.clientY, trigger: e.currentTarget, path });
                    }}
                  >
                    <FileText />
                    <span>{entryName(path)}</span>
                  </button>
                ))
              ) : (
                <p>{tr.noActiveDoc}</p>
              )}
            </details>

            <details open={!!nodes.length}>
              <summary>
                <GitFork />
                {tr.subagentsSection}
                <small>{nodes.length}</small>
              </summary>
              {error ? (
                <p role="alert">{error}</p>
              ) : nodes.length ? (
                nodes.map((node) => (
                  <button type="button" key={node.id} onClick={() => onChild(node)}>
                    <span>{node.name}</span>
                    <small>{node.step}/{node.maxSteps}</small>
                  </button>
                ))
              ) : (
                <p>{tr.noMatch}</p>
              )}
            </details>
          </>
        )}

        {tab === "materials" && (
          <>
            <details open>
              <summary>
                <Layers />
                {th.inspector.assemblySection}
              </summary>
              {lastAssembly && lastAssembly.workId === workId ? (
                <div className="space-y-2 rounded-[10px] border border-line bg-surface p-2.5 text-[11.5px]">
                  <div className="flex items-center justify-between">
                    <strong className="text-ink">
                      {lastAssembly.assistantName} · {lastAssembly.roleName}
                    </strong>
                    <span className="font-mono text-[10px] text-ink-faint">
                      {lastAssembly.protocolRevision}
                    </span>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-ok">
                      {th.inspector.visibleMaterials}
                    </div>
                    <ul className="mt-0.5 space-y-0.5 text-ink-soft">
                      {lastAssembly.visibleMaterials.map((item) => (
                        <li key={item}>· {item}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-ink-faint">
                      {th.inspector.excludedMaterials}
                    </div>
                    <ul className="mt-0.5 space-y-0.5 text-ink-faint">
                      {lastAssembly.excludedMaterials.map((item) => (
                        <li key={item}>· {item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <p>{th.inspector.assemblyEmpty}</p>
              )}
            </details>

            <details open>
              <summary>
                <FileText />
                {th.inspector.activeMemoriesSection}
                <small>{activeMemories.length}</small>
              </summary>
              {activeMemories.length > 0 ? (
                <div className="space-y-1.5 px-0.5">
                  {activeMemories.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-[9px] border border-line bg-surface p-2 text-[11.5px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono text-[10.5px] text-ink-faint">{m.topic}</span>
                        <button
                          type="button"
                          className="w-auto px-1.5 py-0.5 text-[10.5px] text-danger"
                          onClick={() => void forgetStudioMemory(m.id)}
                        >
                          {th.assets.forgetMemory}
                        </button>
                      </div>
                      <p className="mt-0.5 p-0 text-ink">{m.statement}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <p>{th.settingsRedesign.memoryPrefs.studioMemoriesEmpty}</p>
              )}
            </details>
          </>
        )}

        {tab === "sources" && (
          <>
            <details open>
              <summary>
                <Layers />
                {th.inspector.materialsSection}
                <small>{provenance.length}</small>
              </summary>
              {provenance.length ? (
                <div className="space-y-1 px-0.5 pb-1">
                  {provenance.map((p) => (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => open(p.source_path)}
                      className="w-full rounded-[8px] border border-line bg-surface p-2 text-left text-[11.5px]"
                    >
                      <div className="flex w-full items-center justify-between gap-1">
                        <span className="truncate font-medium text-ink">
                          {entryName(p.source_path)}
                        </span>
                        {p.stale && (
                          <span className="agent-pill agent-pill-accent shrink-0">
                            {th.inspector.staleBadge}
                          </span>
                        )}
                      </div>
                      <span className="mt-0.5 block truncate text-[11px] text-ink-soft">
                        {p.excerpt_text}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p>{th.inspector.noProvenance}</p>
              )}
            </details>
          </>
        )}

        <label className="mt-2">
          <Search />
          <input
            placeholder={tr.searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <details open>
          <summary>
            <Files />
            {tr.filesSection}
            <small>{filtered.length}</small>
          </summary>
          {activePath && !query.trim() && file(activePath)}
          {filtered
            .filter((p) => p !== activePath || query.trim())
            .slice(0, 60)
            .map(file)}
          {!filtered.length && <p>{tr.noMatch}</p>}
        </details>
      </aside>
      {menu && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={tc.resourceMenu}
          onClose={() => setMenu(undefined)}
          actions={[
            {
              label: tc.openFile,
              Icon: FileText,
              run: () => open(menu.path),
            },
            ...(onReferenceFile && !readOnly
              ? [
                  {
                    label: tc.referenceInAgent,
                    Icon: AtSign,
                    run: () => onReferenceFile(menu.path),
                  },
                ]
              : []),
            {
              label: tc.copyPath,
              Icon: Copy,
              run: () => {
                void navigator.clipboard?.writeText(menu.path).catch(() => {});
              },
            },
          ]}
        />
      )}
    </>
  );
}

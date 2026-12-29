import { useState } from "react";
import {
  BookOpen,
  ChevronDown,
  ClipboardCheck,
  Workflow,
  Layers,
  Library,
  MessageCircle,
  NotebookText,
  Orbit,
  Search,
  SlidersHorizontal,
  Users,
  Waypoints,
  Wrench,
} from "lucide-react";
import type { RecentWorkInfo, WorkInfo } from "../../ipc/bindings";
import { zhCN } from "../../i18n/zh-CN";
import { type AgentTargetWork, type AgentStageView, useHarnessStore } from "./store";
import { buildParticipantOptions } from "./interaction-state";
import { directRequest } from "./desk-actions";
import { studioId, useDesk } from "./desk-run";

const t = zhCN.desk;
const icons = {
  chat: MessageCircle,
  tasks: Workflow,
  roles: Waypoints,
  team: Users,
  skills: Library,
  memory: NotebookText,
  forge: Layers,
  records: ClipboardCheck,
  tools: Wrench,
};
const groups: [string, AgentStageView[]][] = [
  [t.work, ["chat", "tasks"]],
  [t.staff, ["team"]],
  [t.methods, ["skills", "forge", "memory"]],
  [t.history, ["records"]],
];

export function AgentStudioSidebar({
  editorWork,
  recentWorks = [],
  onOpenBookPreferences,
  onSwitchEditorWork,
}: {
  editorWork: WorkInfo | null;
  recentWorks?: RecentWorkInfo[];
  onOpenBookPreferences: (target: AgentTargetWork) => void;
  onSwitchEditorWork: (path: string) => void;
}) {
  const {
    studio,
    workOverviews,
    agentTargetWork: target,
    selectAgentTargetWork: choose,
    agentStageView: view,
    setAgentStageView: go,
  } = useHarnessStore();
  const { open, select } = useDesk();
  const [query, search] = useState("");
  const works = new Map<string, AgentTargetWork>();
  for (const w of recentWorks) works.set(w.id, { workId: w.id, title: w.title, path: w.path });
  for (const w of studio?.works ?? [])
    works.set(w.work_id, { workId: w.work_id, title: w.title, path: w.path });
  if (editorWork)
    works.set(editorWork.id, {
      workId: editorWork.id,
      title: editorWork.title,
      path: editorWork.path,
    });
  const id = target?.workId ?? editorWork?.id ?? studioId;
  const remote = target !== null && id !== editorWork?.id;
  function talk(name: string) {
    const matching = buildParticipantOptions(studio, workOverviews[id], id).filter(
      (o) => o.kind === "assistant" && o.name === name,
    );
    if (matching.length === 1 && matching[0]) {
      open(directRequest(id, matching[0]));
      go("chat");
    } else {
      go("team");
    }
  }
  function page(k: AgentStageView) {
    const Icon = icons[k];
    return (
      <button
        key={k}
        disabled={remote && ["tools", "chat", "forge"].includes(k)}
        title={remote && ["tools", "chat", "forge"].includes(k) ? t.other : undefined}
        aria-current={view === k ? "page" : undefined}
        onClick={() => go(k)}
      >
        <Icon size={16} />
        <span>
          {k === "roles"
            ? zhCN.harness.roleWorkbenchBtn +
              (target && target.workId !== editorWork?.id ? " · " + editorWork?.title : "")
            : t.pages[k]}
        </span>
      </button>
    );
  }
  return (
    <aside className="wb-nav">
      <details className="wb-worklist" data-harness-works-list="">
        <summary>
          <BookOpen size={16} />
          <strong>{target?.title ?? editorWork?.title ?? t.noWork}</strong>
          <ChevronDown size={14} />
        </summary>
        <label>
          <Search size={14} />
          <input
            placeholder={t.workSearch}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {Array.from(works.values())
          .filter((w) => (w.title + w.path).toLowerCase().includes(query.trim().toLowerCase()))
          .map((w) => (
            <details key={w.workId} data-work-group={w.workId} open={id === w.workId}>
              <summary>
                <button
                  title={w.path}
                  aria-pressed={w.workId === id}
                  onClick={(e) => {
                    e.preventDefault();
                    choose(w);
                    e.currentTarget.closest(".wb-worklist")?.removeAttribute("open");
                    select(w.workId, useDesk.getState().current[w.workId] ?? "");
                    go(w.workId === editorWork?.id ? "chat" : "tasks");
                  }}
                >
                  {w.title}
                </button>
                {editorWork?.id === w.workId && (
                  <button
                    aria-label={zhCN.harness.openBookPrefsTitle(w.title)}
                    onClick={() => onOpenBookPreferences(w)}
                  >
                    <SlidersHorizontal size={14} />
                  </button>
                )}
              </summary>
              {editorWork?.id !== w.workId && (
                <button onClick={() => onSwitchEditorWork(w.path)}>{t.openBook}</button>
              )}
            </details>
          ))}
      </details>
      {groups.map(([heading, items]) => (
        <section key={heading}>
          <h4>{heading}</h4>
          {items.filter((k) => k !== "tools" || editorWork).map(page)}
          {heading === t.staff && (
            <div data-harness-studio-nav="">
              {editorWork && page("roles")}
              <button
                disabled={remote}
                title={remote ? t.other : undefined}
                onClick={() => talk("Folio")}
              >
                <Orbit size={16} />
                <span>{zhCN.harness.folioLabel}</span>
              </button>
              <button
                disabled={remote}
                title={remote ? t.other : undefined}
                onClick={() => talk("Atlas")}
              >
                <Wrench size={16} />
                <span>{zhCN.harness.atlasLabel}</span>
              </button>
            </div>
          )}
        </section>
      ))}
      {editorWork && (
        <button
          className="wb-book-settings"
          onClick={() =>
            onOpenBookPreferences({
              workId: editorWork.id,
              title: editorWork.title,
              path: editorWork.path,
            })
          }
        >
          <SlidersHorizontal size={15} />
          {zhCN.harness.openBookPrefsTitle(editorWork.title)}
        </button>
      )}
    </aside>
  );
}

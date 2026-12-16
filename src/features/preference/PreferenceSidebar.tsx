import { BookMarked, BookOpen, Bot, ChevronRight, GitBranch } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { SkillNode } from "../../ipc/client";
import { useEffectiveAgentNames } from "../settings/store";
import { BranchIcon } from "../skills/BranchIcon";
import { GUIDE_COLLECTION_VIEW_ID, useSkillTreeStore } from "../skills/store";

const tp = zhCN.workPreference;
const ts = zhCN.skills;

function countChildSkills(children: readonly SkillNode[]): { total: number; enabled: number } {
  let total = 0;
  let enabled = 0;
  for (const child of children) {
    total += 1;
    if (child.enabled) enabled += 1;
    const sub = countChildSkills(child.children);
    total += sub.total;
    enabled += sub.enabled;
  }
  return { total, enabled };
}

function ChildBranchPreview({
  node,
  onJumpToSkill,
}: {
  node: SkillNode;
  onJumpToSkill: (skillId: string) => void;
}) {
  return (
    <li className="pl-3">
      <button
        type="button"
        aria-label={node.name}
        onClick={() => onJumpToSkill(node.id)}
        className="flex w-full items-center justify-between gap-1.5 rounded-sm px-2 py-1 text-left text-[11.5px] text-ink-soft hover:bg-row-hover/70 hover:text-ink"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full ${node.enabled ? "bg-ok" : "bg-ink-faint/50"}`}
          />
          <span className="truncate">{node.name}</span>
        </span>
        {node.command && (
          <span className="shrink-0 font-mono text-[10.5px] text-ink-faint">/{node.command}</span>
        )}
      </button>
      {node.children.length > 0 && (
        <ul className="ml-2 border-l border-line/70">
          {node.children.map((child) => (
            <ChildBranchPreview key={child.id} node={child} onJumpToSkill={onJumpToSkill} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function PreferenceSidebar({
  onJumpToSkill,
}: {
  onJumpToSkill: (skillId: string) => void;
}) {
  const tree = useSkillTreeStore((s) => s.tree);
  const loading = useSkillTreeStore((s) => s.loading);
  const agentNames = useEffectiveAgentNames();

  return (
    <div className="space-y-4">
      <div>
        <div className="mb-1.5 px-2 text-[11px] font-semibold tracking-wider text-ink-faint uppercase">
          {tp.eyebrow}
        </div>
        <div className="flex items-center gap-2 rounded-sm bg-row-active px-2.5 py-2 text-[13px] font-medium text-ink">
          <BookOpen size={14} strokeWidth={1.6} className="shrink-0 text-accent" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{tp.rootNavLabel}</span>
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex items-center gap-1.5 px-2 text-[11px] font-semibold tracking-wider text-ink-faint uppercase">
          <GitBranch size={12} strokeWidth={1.6} aria-hidden="true" />
          <span>{tp.treeOverviewTitle}</span>
        </div>
        <div className="mb-2 rounded-md border border-line bg-bg/70 p-2.5">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
            <Bot size={13} strokeWidth={1.6} className="shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate">{tp.coordinatorTitle(agentNames.preference)}</span>
          </div>
          <p className="mt-1 text-[11px] leading-4 text-ink-soft">{tp.coordinatorMeta}</p>
        </div>

        {loading && !tree ? (
          <p className="px-2 py-1 text-[12px] text-ink-faint">{ts.loading}</p>
        ) : tree ? (
          <>
          <ul className="space-y-1.5 border-l border-line pl-2">
            {tree.root.children.map((branch) => {
              const counts = countChildSkills(branch.children);
              const branchKey = branch.branch ?? "manuscript";
              const meta = ts.branches[branchKey];
              const agentLabel = agentNames[branchKey];
              return (
                <li key={branch.id} className="rounded-sm bg-bg/45 pb-1">
                  <button
                    type="button"
                    aria-label={meta.title}
                    onClick={() => onJumpToSkill(branch.id)}
                    className="group flex w-full items-center justify-between gap-1.5 rounded-sm px-2 py-1.5 text-left hover:bg-row-hover/70"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                        <span className="text-ink-soft">
                          <BranchIcon branch={branchKey} />
                        </span>
                        <span className="truncate font-[family-name:var(--font-serif)] font-semibold">
                          {meta.title}
                        </span>
                      </span>
                      <span className="mt-0.5 block pl-5 text-[11px] text-ink-soft">
                        {agentLabel} · {tp.domainSummary(counts.enabled, counts.total)}
                      </span>
                    </span>
                    <ChevronRight
                      size={13}
                      className="shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                      aria-hidden="true"
                    />
                  </button>
                  {branch.children.length > 0 && (
                    <ul className="mt-0.5 space-y-0.5 pr-1">
                      {branch.children.map((child) => (
                        <ChildBranchPreview
                          key={child.id}
                          node={child}
                          onJumpToSkill={onJumpToSkill}
                        />
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            onClick={() => onJumpToSkill(GUIDE_COLLECTION_VIEW_ID)}
            className="mt-2 flex w-full items-start gap-2 rounded-md border border-dashed border-line bg-bg/55 p-2 text-left transition-colors hover:border-accent/45 hover:bg-row-hover/60"
          >
            <BookMarked
              size={13}
              strokeWidth={1.6}
              className="mt-0.5 shrink-0 text-accent"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium text-ink">
                {agentNames.guide}
              </span>
              <span className="mt-0.5 block text-[10.5px] leading-4 text-ink-soft">
                {tp.guideSubagentMeta}
              </span>
            </span>
          </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

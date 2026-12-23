import { useState, useEffect } from "react";
import { busyChild, openPapyrus, usePapyrus, type Child } from "../agent/papyrus";
import { ChildBranches } from "../agent/PapyrusPanel";
import { Bot, Boxes, ChevronRight, Feather, GitBranch, Library, ListTree } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { useEffectiveAgentNames } from "../settings/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

const t = zhCN.workPreference;
const roles = zhCN.settings.agentNamesRoles;
const team = [
  ["manuscript", Feather],
  ["outline", ListTree],
  ["entry", Library],
  ["board", GitBranch],
  ["guide", Boxes],
] as const;

export function PreferenceSidebar({ workId, readOnly, onOpenAgent }: { workId:string; readOnly:boolean; onOpenAgent: (area: WorkspaceArea, node?:Child) => void }) {
  const {nodes, error, ready} = usePapyrus(workId);
  const [selected,setSelected] = useState<string|null>(null);
  useEffect(() => { void openPapyrus(workId); },[workId]);
  const branch = (area: WorkspaceArea) => <ChildBranches work={workId}
    nodes={nodes.filter((n)=>n.area===area || (area==="entry" && n.area==="material"))}
    access={{readOnly,openOwner:(node)=>onOpenAgent(node.area,node)}} openId={selected} select={setSelected}/>;

  const names = useEffectiveAgentNames();
  return (
    <nav aria-label={t.agentTree}>
      <h2 className="mb-2 px-2 text-[11px] font-semibold tracking-wider text-ink-faint">
        {t.agentTree}
      </h2>
      <p className="mb-2 px-2 text-[12px] text-ink-soft" aria-label="Agent 数量">
        {ready ? `共 ${6+nodes.length} 个 Agent · 6 个固定角色 · ${nodes.length} 个已委派 · ${nodes.filter(busyChild).length} 个子任务运行或排队` : "6 个固定角色 · 委派数待加载"}
      </p>
      {error && <p role="alert" className="px-2 text-[12px] text-danger">{error}</p>}
      <button
        type="button"
        onClick={() => onOpenAgent("preference")}
        className="w-full rounded-md border border-line bg-bg/65 px-2.5 py-2 text-left hover:border-accent/50 hover:bg-row-hover"
      >
        <span className="flex items-center gap-2 text-[14px] font-semibold text-ink">
          <Bot size={16} aria-hidden="true" className="shrink-0 text-accent" />
          <span className="truncate">{t.coordinatorTitle(names.preference)}</span>
        </span>
        <span className="mt-1 block text-[12px] leading-5 text-ink-soft">{t.agentDuties.preference}</span>
      </button>
      {branch("preference")}
      <ul className="ml-4 border-l border-line pt-1">
        {team.map(([area, Icon]) => (
          <li key={area} className="relative pl-3 before:absolute before:top-5 before:left-0 before:w-3 before:border-t before:border-line">
            <button
              type="button"
              onClick={() => onOpenAgent(area)}
              className="group w-full rounded-md px-2 py-2 text-left hover:bg-row-hover"
            >
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <Icon size={14} className="shrink-0 text-accent" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{names[area]}</span>
                <span className="text-[11px] font-normal text-ink-soft">{roles[area].space}</span>
                <ChevronRight size={12} className="text-ink-faint group-hover:text-accent" aria-hidden="true" />
              </span>
              <span className="mt-0.5 block pl-5 text-[12px] leading-5 text-ink-soft">
                {t.agentDuties[area]}
              </span>
            </button>
            {branch(area)}
          </li>
        ))}
      </ul>
    </nav>
  );
}

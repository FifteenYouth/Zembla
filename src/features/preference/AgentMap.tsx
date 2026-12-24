import { useEffect } from "react";
import { GitFork } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { busyChild, openPapyrus, usePapyrus, type Child } from "../agent/papyrus";
import { useEffectiveAgentNames, type AgentId } from "../settings/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

const domains = ["manuscript", "outline", "entry", "board", "guide"] as const;
const tm = zhCN.workPreference.agentMap;
const tp = zhCN.agent.papyrus;

function RoutedChildren({
  nodes,
  open,
  parent = null,
  depth = 0,
}: {
  nodes: Child[];
  open: (n: Child) => void;
  parent?: string | null;
  depth?: number;
}) {
  const children = nodes.filter((n) => n.parent === parent);
  if (!children.length || depth >= 3) return null;
  return (
    <ul className="ml-2 border-l border-line pl-2">
      {children.map((n) => (
        <li key={n.id} data-node={n.id}>
          <button
            type="button"
            onClick={() => open(n)}
            className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-xs hover:bg-row-hover"
            aria-label={tp.openNodeLabel(n.name)}
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${busyChild(n) ? "bg-accent" : "bg-ink-faint/60"}`}
            />
            <span className="min-w-0 wrap-anywhere">{n.name}</span>
          </button>
          <RoutedChildren nodes={nodes} open={open} parent={n.id} depth={depth + 1} />
        </li>
      ))}
    </ul>
  );
}
export function AgentMap({
  workId,
  open,
}: {
  workId: string;
  open: (area: WorkspaceArea, node?: Child) => void;
}) {
  const { nodes, ready, error } = usePapyrus(workId);
  const names = useEffectiveAgentNames();
  useEffect(() => {
    void openPapyrus(workId);
  }, [workId]);
  function card(area: AgentId) {
    const children = nodes.filter(
      (n) => n.area === area || (area === "entry" && n.area === "material"),
    );
    return (
      <div className="min-w-0 rounded-md border border-line bg-bg p-2.5">
        <button
          type="button"
          onClick={() => open(area)}
          className="block rounded text-left text-[13px] font-semibold hover:text-accent"
        >
          {names[area]} <span className="font-normal text-ink-soft">{tm.titles[area]}</span>
        </button>
        <RoutedChildren nodes={children} open={(n) => open(n.area, n)} />
      </div>
    );
  }
  return (
    <section
      aria-label={tm.regionLabel}
      className="mx-auto mb-6 max-w-[74ch] rounded-lg border border-line bg-panel/50 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-[15px] font-semibold">
          <GitFork size={15} />
          {tm.title}
        </h2>
        <span className="text-xs text-ink-soft">{ready ? tm.summary(nodes.length) : tm.pending}</span>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      )}
      <p className="my-2 text-xs text-ink-soft">{tm.hint}</p>
      <div className="max-h-[42vh] overflow-auto">
        <div className="max-w-sm">{card("preference")}</div>
        <div className="ml-4 border-l border-line pt-2 pl-3">
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {domains.map((area) => (
              <li key={area}>{card(area)}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

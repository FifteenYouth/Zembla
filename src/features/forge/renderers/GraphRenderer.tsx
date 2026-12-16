import { ArrowUpRight, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { zhCN } from "../../../i18n/zh-CN";
import { forgeGraphDataSchema, type ForgeGraphNode } from "../protocol";
import type { ForgeRendererProps } from "./registry";

const tr = zhCN.forge.renderers;
const tw = zhCN.forge.workspace;

export function GraphRenderer({
  detail,
  parsedData,
  onNavigate,
  onInspectSource,
  onAskAtlas,
}: ForgeRendererProps) {
  const parsed = useMemo(() => forgeGraphDataSchema.safeParse(parsedData), [parsedData]);
  const [groupFilter, setGroupFilter] = useState<string>("");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (!parsed.success) {
    return (
      <div className="rounded-md border border-danger/30 bg-danger/5 p-4 text-[13px] text-ink">
        <p className="font-medium text-danger">{tw.parseErrorTitle}</p>
        <p className="mt-1 text-ink-soft">{tw.parseErrorHint}</p>
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={onInspectSource}
            className="rounded border border-line bg-bg px-2.5 py-1 text-[12px] hover:bg-bg-subtle"
          >
            {tw.modes.data}
          </button>
          <button
            type="button"
            onClick={() =>
              onAskAtlas(tw.askAdjustPrompt(detail.summary.title, detail.summary.manifest_path))
            }
            className="rounded border border-line bg-bg px-2.5 py-1 text-[12px] hover:bg-bg-subtle"
          >
            {tw.askAdjust}
          </button>
        </div>
      </div>
    );
  }

  const { nodes, edges } = parsed.data;
  if (nodes.length === 0) {
    return <p className="text-[13px] text-ink-soft">{tr.noData}</p>;
  }

  const groups = Array.from(
    new Set(nodes.map((n) => n.group.trim()).filter((g) => g.length > 0)),
  );

  const q = query.trim().toLowerCase();
  const visibleNodes = nodes.filter((node) => {
    if (groupFilter && node.group.trim() !== groupFilter) return false;
    if (!q) return true;
    return (
      node.label.toLowerCase().includes(q) ||
      node.group.toLowerCase().includes(q) ||
      node.note.toLowerCase().includes(q)
    );
  });

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const nodeMap = new Map<string, ForgeGraphNode>(nodes.map((n) => [n.id, n]));

  // 按环形确定性布局，无需外部图库即可清晰呈现关系网络
  const width = 680;
  const height = 360;
  const cx = width / 2;
  const cy = height / 2;
  const rx = visibleNodes.length > 1 ? 230 : 0;
  const ry = visibleNodes.length > 1 ? 120 : 0;
  const positions = new Map<string, { x: number; y: number }>();
  visibleNodes.forEach((node, idx) => {
    const angle = (Math.PI * 2 * idx) / Math.max(visibleNodes.length, 1) - Math.PI / 2;
    positions.set(node.id, {
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry,
    });
  });

  const visibleEdges = edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));
  const activeNode =
    (selectedId ? nodeMap.get(selectedId) : undefined) ?? visibleNodes[0] ?? null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setGroupFilter("")}
            className={`rounded-full px-2.5 py-0.5 text-[12px] ${
              groupFilter === ""
                ? "bg-accent text-bg"
                : "border border-line bg-bg-subtle text-ink-soft hover:text-ink"
            }`}
          >
            {tr.allGroups}
          </button>
          {groups.map((group) => (
            <button
              key={group}
              type="button"
              onClick={() => setGroupFilter(group)}
              className={`rounded-full px-2.5 py-0.5 text-[12px] ${
                groupFilter === group
                  ? "bg-accent text-bg"
                  : "border border-line bg-bg-subtle text-ink-soft hover:text-ink"
              }`}
            >
              {group}
            </button>
          ))}
        </div>
        <div className="relative min-w-[200px]">
          <Search
            size={13}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-faint"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr.filterPlaceholder}
            className="w-full rounded-sm border border-line bg-bg-subtle py-1 pr-2.5 pl-7 text-[12px] text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
          />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(240px,1fr)]">
        <div className="overflow-hidden rounded-md border border-line bg-bg-subtle/60 p-2">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-[320px] w-full select-none"
            role="img"
            aria-label={detail.summary.title}
          >
            <defs>
              <marker
                id="forge-arrow"
                viewBox="0 0 10 10"
                refX="18"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--color-ink-faint)" />
              </marker>
            </defs>

            {visibleEdges.map((edge, idx) => {
              const p1 = positions.get(edge.from);
              const p2 = positions.get(edge.to);
              if (!p1 || !p2) return null;
              const mx = (p1.x + p2.x) / 2;
              const my = (p1.y + p2.y) / 2;
              return (
                <g key={`${edge.from}-${edge.to}-${idx}`}>
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="var(--color-line)"
                    strokeWidth={1.6}
                    markerEnd="url(#forge-arrow)"
                  />
                  {edge.label && (
                    <text
                      x={mx}
                      y={my - 5}
                      textAnchor="middle"
                      fontSize="11"
                      fill="var(--color-ink-soft)"
                    >
                      {edge.label}
                    </text>
                  )}
                </g>
              );
            })}

            {visibleNodes.map((node) => {
              const pos = positions.get(node.id);
              if (!pos) return null;
              const isSelected = activeNode?.id === node.id;
              return (
                <g
                  key={node.id}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  onClick={() => setSelectedId(node.id)}
                  className="cursor-pointer"
                >
                  <rect
                    x={-68}
                    y={-22}
                    width={136}
                    height={44}
                    rx={8}
                    fill={isSelected ? "var(--color-accent-soft)" : "var(--color-bg)"}
                    stroke={isSelected ? "var(--color-accent)" : "var(--color-line)"}
                    strokeWidth={isSelected ? 1.8 : 1.2}
                  />
                  <text
                    x={0}
                    y={node.group ? -2 : 4}
                    textAnchor="middle"
                    fontSize="12.5"
                    fontWeight="600"
                    fill="var(--color-ink)"
                  >
                    {node.label.slice(0, 12)}
                  </text>
                  {node.group && (
                    <text
                      x={0}
                      y={14}
                      textAnchor="middle"
                      fontSize="10.5"
                      fill="var(--color-ink-faint)"
                    >
                      {node.group.slice(0, 14)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="flex flex-col gap-3 rounded-md border border-line bg-bg-subtle/40 p-3.5 text-[13px]">
          {activeNode ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-semibold text-ink">{activeNode.label}</h3>
                  {activeNode.group && (
                    <span className="mt-1 inline-block rounded bg-bg-muted px-1.5 py-0.5 text-[11px] text-ink-soft">
                      {activeNode.group}
                    </span>
                  )}
                </div>
                {activeNode.ref && (
                  <button
                    type="button"
                    onClick={() => onNavigate(activeNode.ref ?? "")}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-line bg-bg px-2 py-1 text-[12px] text-accent hover:bg-accent-soft"
                  >
                    <span>{tw.openRef}</span>
                    <ArrowUpRight size={13} />
                  </button>
                )}
              </div>
              {activeNode.note && (
                <p className="leading-relaxed text-ink-soft">{activeNode.note}</p>
              )}
              <div className="border-t border-line pt-2.5">
                <p className="mb-1.5 text-[11px] font-medium text-ink-faint">{tr.edgesTitle}</p>
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12px]">
                  {visibleEdges
                    .filter((e) => e.from === activeNode.id || e.to === activeNode.id)
                    .map((edge, idx) => {
                      const peerId = edge.from === activeNode.id ? edge.to : edge.from;
                      const peer = nodeMap.get(peerId);
                      const dir = edge.from === activeNode.id ? "→" : "←";
                      return (
                        <li key={`${edge.from}-${edge.to}-${idx}`} className="text-ink-soft">
                          <span className="mr-1 text-ink-faint">{dir}</span>
                          <button
                            type="button"
                            onClick={() => setSelectedId(peerId)}
                            className="font-medium text-ink hover:text-accent hover:underline"
                          >
                            {peer?.label ?? peerId}
                          </button>
                          {edge.label && <span className="ml-1.5 text-ink-faint">({edge.label})</span>}
                        </li>
                      );
                    })}
                </ul>
              </div>
            </>
          ) : (
            <p className="text-ink-soft">{tr.selectNodeHint}</p>
          )}
        </div>
      </div>
    </div>
  );
}

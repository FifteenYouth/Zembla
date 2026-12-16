import { ArrowUpRight, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { zhCN } from "../../../i18n/zh-CN";
import { forgeMatrixDataSchema } from "../protocol";
import type { ForgeRendererProps } from "./registry";

const tr = zhCN.forge.renderers;
const tw = zhCN.forge.workspace;

export function MatrixRenderer({
  detail,
  parsedData,
  onNavigate,
  onInspectSource,
  onAskAtlas,
}: ForgeRendererProps) {
  const parsed = useMemo(() => forgeMatrixDataSchema.safeParse(parsedData), [parsedData]);
  const [query, setQuery] = useState("");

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

  const { columns, rows } = parsed.data;
  if (rows.length === 0) {
    return <p className="text-[13px] text-ink-soft">{tr.noData}</p>;
  }

  const effectiveCols =
    columns.length > 0
      ? columns
      : Array.from(
          new Set(rows.flatMap((row) => Object.keys(row.cells))),
        ).map((key) => ({ key, label: key }));

  const q = query.trim().toLowerCase();
  const visibleRows = rows.filter((row) => {
    if (!q) return true;
    if (row.label.toLowerCase().includes(q) || row.group.toLowerCase().includes(q)) {
      return true;
    }
    return Object.values(row.cells).some((cell) => String(cell ?? "").toLowerCase().includes(q));
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-ink-soft">{tr.rowsCount(visibleRows.length)}</span>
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

      <div className="overflow-x-auto rounded-md border border-line">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead className="bg-bg-subtle text-ink-soft">
            <tr>
              <th className="border-b border-line px-3 py-2 font-medium">{tr.columnsTitle}</th>
              {effectiveCols.map((col) => (
                <th key={col.key} className="border-b border-line px-3 py-2 font-medium">
                  {col.label}
                </th>
              ))}
              <th className="border-b border-line px-3 py-2 text-right font-medium">
                {tw.navigableRefs}
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <tr key={row.id} className="border-b border-line/70 last:border-b-0 hover:bg-row-hover/50">
                <td className="px-3 py-2 font-medium text-ink">
                  <div>{row.label}</div>
                  {row.group && <div className="text-[11px] text-ink-faint">{row.group}</div>}
                </td>
                {effectiveCols.map((col) => {
                  const val = row.cells[col.key];
                  return (
                    <td key={col.key} className="px-3 py-2 text-ink-soft">
                      {val === null || val === undefined ? "—" : String(val)}
                    </td>
                  );
                })}
                <td className="px-3 py-2 text-right">
                  {row.ref ? (
                    <button
                      type="button"
                      onClick={() => onNavigate(row.ref ?? "")}
                      className="inline-flex items-center gap-1 rounded border border-line bg-bg px-2 py-0.5 text-[11.5px] text-accent hover:bg-accent-soft"
                    >
                      <span>{tw.openRef}</span>
                      <ArrowUpRight size={12} />
                    </button>
                  ) : (
                    <span className="text-ink-faint">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

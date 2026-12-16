import { ArrowUpRight, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { zhCN } from "../../../i18n/zh-CN";
import { forgeTimelineDataSchema } from "../protocol";
import type { ForgeRendererProps } from "./registry";

const tr = zhCN.forge.renderers;
const tw = zhCN.forge.workspace;

export function TimelineRenderer({
  detail,
  parsedData,
  onNavigate,
  onInspectSource,
  onAskAtlas,
}: ForgeRendererProps) {
  const parsed = useMemo(() => forgeTimelineDataSchema.safeParse(parsedData), [parsedData]);
  const [laneFilter, setLaneFilter] = useState("");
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

  const { lanes, events } = parsed.data;
  if (events.length === 0) {
    return <p className="text-[13px] text-ink-soft">{tr.noData}</p>;
  }

  const derivedLanes =
    lanes.length > 0
      ? lanes
      : Array.from(
          new Set(events.map((e) => e.lane.trim()).filter((l) => l.length > 0)),
        ).map((id) => ({ id, label: id }));

  const q = query.trim().toLowerCase();
  const visibleEvents = events.filter((event) => {
    if (laneFilter && event.lane.trim() !== laneFilter) return false;
    if (!q) return true;
    return (
      event.title.toLowerCase().includes(q) ||
      event.detail.toLowerCase().includes(q) ||
      event.time.toLowerCase().includes(q) ||
      event.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLaneFilter("")}
            className={`rounded-full px-2.5 py-0.5 text-[12px] ${
              laneFilter === ""
                ? "bg-accent text-bg"
                : "border border-line bg-bg-subtle text-ink-soft hover:text-ink"
            }`}
          >
            {tr.allGroups}
          </button>
          {derivedLanes.map((lane) => (
            <button
              key={lane.id}
              type="button"
              onClick={() => setLaneFilter(lane.id)}
              className={`rounded-full px-2.5 py-0.5 text-[12px] ${
                laneFilter === lane.id
                  ? "bg-accent text-bg"
                  : "border border-line bg-bg-subtle text-ink-soft hover:text-ink"
              }`}
            >
              {lane.label}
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

      <ol className="relative m-0 flex list-none flex-col gap-3 border-l-2 border-line pl-5">
        {visibleEvents.map((event) => (
          <li
            key={event.id}
            className="relative rounded-md border border-line bg-bg-subtle/40 px-4 py-3"
          >
            <span
              aria-hidden="true"
              className="absolute top-4 -left-[27px] h-2.5 w-2.5 rounded-full border-2 border-accent bg-bg"
            />
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-soft">
                  {event.time && <span className="font-medium text-accent">{event.time}</span>}
                  {event.lane && (
                    <span className="rounded bg-bg-muted px-1.5 py-0.5 text-ink-soft">
                      {event.lane}
                    </span>
                  )}
                  {event.status && (
                    <span className="rounded border border-line px-1.5 py-0.5 text-ink-faint">
                      {event.status}
                    </span>
                  )}
                </div>
                <h3 className="mt-1 text-[14px] font-semibold text-ink">{event.title}</h3>
              </div>

              {event.ref && (
                <button
                  type="button"
                  onClick={() => onNavigate(event.ref ?? "")}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-line bg-bg px-2 py-1 text-[12px] text-accent hover:bg-accent-soft"
                >
                  <span>{tw.openRef}</span>
                  <ArrowUpRight size={13} />
                </button>
              )}
            </div>

            {event.detail && (
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">{event.detail}</p>
            )}

            {event.tags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {event.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full bg-bg-muted px-2 py-0.5 text-[11px] text-ink-soft"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

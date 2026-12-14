import { CheckCircle2, ChevronDown, ChevronRight, MessageSquareText, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentListAnnotations,
  agentResolveAnnotation,
  type AgentAnnotation,
} from "../../ipc/client";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

const ta = zhCN.editor.annotations;
export const annotationsChangedEvent = "zembla-annotations-changed";

export function AnnotationsPanel({
  workId,
  area,
  activePath,
  readOnly,
  onJumpToLine,
}: {
  workId: string;
  area: WorkspaceArea;
  activePath: string;
  readOnly: boolean;
  onJumpToLine: (line: number) => void;
}) {
  const [items, setItems] = useState<AgentAnnotation[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const list = await agentListAnnotations(workId, area, activePath, true, 100);
        if (!cancelled) {
          setItems(list);
          setError("");
        }
      } catch {
        if (!cancelled) {
          setItems([]);
        }
      }
    }
    void refresh();
    const handleRefresh = () => {
      void refresh();
    };
    window.addEventListener(annotationsChangedEvent, handleRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener(annotationsChangedEvent, handleRefresh);
    };
  }, [workId, area, activePath]);

  if (items.length === 0) {
    return null;
  }

  const openCount = items.filter((item) => !item.resolved).length;
  const badgeText =
    openCount > 0 ? ta.openCount(openCount) : ta.allResolved(items.length);

  async function toggleResolved(item: AgentAnnotation) {
    if (readOnly || busyId) return;
    setBusyId(item.id);
    setError("");
    try {
      const updated = await agentResolveAnnotation(workId, area, item.id, !item.resolved);
      setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
    } catch (err) {
      setError(err instanceof Error ? err.message : ta.updateFailed);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      aria-label={ta.heading}
      data-testid="editor-annotations-panel"
      className="shrink-0 border-b border-line bg-panel/45 px-6 py-1.5 text-[12px]"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 font-medium text-ink hover:text-accent"
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <MessageSquareText size={13} className="text-accent" />
          <span>{ta.heading}</span>
          <span
            className={`rounded-sm px-1.5 py-0.5 text-[11px] ${
              openCount > 0 ? "bg-accent-soft text-accent" : "bg-bg-muted text-ink-soft"
            }`}
          >
            {badgeText}
          </span>
        </button>
      </div>

      {expanded && (
        <div className="mt-2 max-h-48 space-y-2 overflow-y-auto pb-1">
          {error && <p className="text-[11.5px] text-danger">{error}</p>}
          {items.map((item) => (
            <div
              key={item.id}
              className={`rounded-sm border border-line/80 bg-bg px-2.5 py-2 ${
                item.resolved ? "opacity-65" : ""
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="rounded-sm bg-bg-subtle px-1.5 py-0.5 text-[10.5px] text-ink-soft">
                    {item.author === "user" ? ta.authorUser : ta.authorAgent}
                  </span>
                  {item.line > 0 && (
                    <button
                      type="button"
                      onClick={() => onJumpToLine(item.line)}
                      className="rounded-sm bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent hover:opacity-85"
                    >
                      {ta.jumpLine(item.line)}
                    </button>
                  )}
                  <span className="truncate text-[11px] text-ink-faint">“{item.context}”</span>
                </div>

                <button
                  type="button"
                  disabled={readOnly || busyId === item.id}
                  onClick={() => void toggleResolved(item)}
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm border border-line px-2 text-[11px] text-ink-soft hover:bg-bg-muted hover:text-ink disabled:opacity-50"
                >
                  {item.resolved ? <RotateCcw size={11} /> : <CheckCircle2 size={11} />}
                  <span>{item.resolved ? ta.reopen : ta.resolve}</span>
                </button>
              </div>
              <p
                className={`mt-1.5 text-[12px] leading-relaxed text-ink ${
                  item.resolved ? "line-through" : ""
                }`}
              >
                {item.body}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

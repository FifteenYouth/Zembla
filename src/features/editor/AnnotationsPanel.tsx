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
      className="shrink-0 border-b border-line bg-panel/50 px-6 py-1.5 text-[12px]"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 font-medium text-ink transition-colors hover:text-accent"
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <MessageSquareText size={13} className="text-accent" />
          <span>{ta.heading}</span>
          <span className={`agent-pill ${openCount > 0 ? "agent-pill-accent" : ""}`}>
            {badgeText}
          </span>
        </button>
      </div>

      {expanded && (
        <div className="mt-2 max-h-48 space-y-2 overflow-y-auto pb-1">
          {error && <p className="agent-alert">{error}</p>}
          {items.map((item) => (
            <div
              key={item.id}
              className={`agent-drawer-card ${item.resolved ? "opacity-65" : ""}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="agent-pill">
                    {item.author === "user" ? ta.authorUser : ta.authorAgent}
                  </span>
                  {item.line > 0 && (
                    <button
                      type="button"
                      onClick={() => onJumpToLine(item.line)}
                      className="agent-pill agent-pill-accent hover:opacity-85"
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
                  className="agent-btn agent-btn-sm"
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

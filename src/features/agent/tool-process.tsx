import {
  AlertCircle,
  BookMarked,
  BookmarkCheck,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  Compass,
  Copy,
  FilePenLine,
  FilePlus,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Globe,
  HelpCircle,
  History,
  ListChecks,
  LoaderCircle,
  MessageSquarePlus,
  Navigation,
  Search,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentMessage, AgentShellEvent, AgentToolEvent } from "../../ipc/client";
import { useAgentName } from "../settings/store";
import type { ToolName } from "./harness";
import { MessageMarkdown } from "./message-markdown";
import type { ReferenceView } from "./work-reference";

const t = zhCN.agent;
const rangeSuffix = /^(.*?)( \(\d+–(?:\d+|…)\))$/u;

type SummaryBucket =
  | "read"
  | "browse"
  | "search"
  | "command"
  | "write"
  | "snapshot"
  | "annotation"
  | "web"
  | "research"
  | "guide"
  | "memory"
  | "decision"
  | "other";

function toolVerb(tool: string, guideName?: string): string {
  if (tool === "delegate_guide" && guideName) {
    return t.delegateGuideVerb(guideName);
  }
  return (
    (t.toolVerbs as Record<string, string>)[tool] ??
    (t.tools as Record<string, string>)[tool] ??
    tool
  );
}

function toolBucket(tool: string): SummaryBucket {
  switch (tool) {
    case "read_file":
    case "read_guide":
    case "get_editor_context":
    case "extract_material":
      return "read";
    case "list_files":
    case "list_directory":
    case "get_work_overview":
    case "list_guides":
    case "list_materials":
      return "browse";
    case "search_text":
    case "search_entries":
    case "find_backlinks":
    case "check_links":
    case "count_words":
      return "search";
    case "run_command":
      return "command";
    case "propose_edit":
    case "propose_patch":
    case "propose_frontmatter_edit":
    case "propose_create_file":
    case "propose_rename_or_move":
    case "propose_create_directory":
    case "delete_file":
    case "propose_trash_file":
    case "propose_restore_snapshot":
      return "write";
    case "list_snapshots":
    case "read_snapshot":
    case "diff_snapshots":
    case "create_work_checkpoint":
      return "snapshot";
    case "list_annotations":
    case "add_annotation":
    case "resolve_annotation":
      return "annotation";
    case "web_search":
    case "web_fetch":
      return "web";
    case "delegate_agents":
    case "delegate_research":
      return "research";
    case "delegate_guide":
      return "guide";
    case "propose_work_decision":
      return "decision";
    case "record_project_passage":
    case "update_agent_memory":
      return "memory";
    default:
      return "other";
  }
}

function summarizeToolActivity(
  entries: AgentMessage[],
  activeTool: ToolName | null,
  guideName: string,
): string {
  const counts = new Map<SummaryBucket, number>();
  for (const entry of entries) {
    if (!entry.tool_event) continue;
    const bucket = toolBucket(entry.tool_event.tool);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [bucket, count] of counts) {
    if (bucket === "guide") {
      parts.push(t.toolSummary.guide(count, guideName));
    } else {
      parts.push(t.toolSummary[bucket](count));
    }
  }
  const doneSummary = parts.join("，");
  if (activeTool) {
    const running = t.toolSummary.runningPrefix(toolVerb(activeTool, guideName));
    return doneSummary ? `${doneSummary} · ${running}` : running;
  }
  return doneSummary || t.toolActivity;
}

function ToolIcon({ tool, className }: { tool: string; className: string }) {
  const props = { size: 13, strokeWidth: 1.65, className: `shrink-0 ${className}`, "aria-hidden": true as const };
  switch (tool) {
    case "read_file":
    case "read_guide":
    case "get_editor_context":
    case "extract_material":
      return <FileText {...props} />;
    case "list_files":
    case "list_directory":
    case "get_work_overview":
    case "list_guides":
    case "list_materials":
      return <FolderOpen {...props} />;
    case "search_text":
    case "search_entries":
    case "find_backlinks":
    case "check_links":
    case "count_words":
      return <Search {...props} />;
    case "run_command":
      return <Terminal {...props} />;
    case "propose_edit":
    case "propose_patch":
    case "propose_frontmatter_edit":
      return <FilePenLine {...props} />;
    case "propose_create_file":
      return <FilePlus {...props} />;
    case "propose_create_directory":
      return <FolderPlus {...props} />;
    case "propose_rename_or_move":
      return <FolderInput {...props} />;
    case "delete_file":
    case "propose_trash_file":
      return <Trash2 {...props} />;
    case "list_snapshots":
    case "read_snapshot":
    case "diff_snapshots":
    case "propose_restore_snapshot":
      return <History {...props} />;
    case "create_work_checkpoint":
      return <BookmarkCheck {...props} />;
    case "list_annotations":
    case "add_annotation":
      return <MessageSquarePlus {...props} />;
    case "resolve_annotation":
      return <CheckCircle2 {...props} />;
    case "web_search":
    case "web_fetch":
      return <Globe {...props} />;
    case "delegate_agents":
    case "delegate_research":
      return <Compass {...props} />;
    case "delegate_guide":
      return <BookMarked {...props} />;
    case "propose_work_decision":
      return <BookmarkCheck {...props} />;
    case "record_project_passage":
    case "update_agent_memory":
      return <Brain {...props} />;
    case "navigate_to":
      return <Navigation {...props} />;
    case "update_plan":
      return <ListChecks {...props} />;
    case "ask_user":
      return <HelpCircle {...props} />;
    default:
      return <FileText {...props} />;
  }
}

export function ThinkingBlock({
  content,
  streaming = false,
  defaultOpen = false,
  references,
}: {
  content: string;
  streaming?: boolean;
  defaultOpen?: boolean;
  references: ReferenceView;
}) {
  return (
    <details open={streaming || defaultOpen} className="group/think">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 py-0.5 text-[12px] font-medium text-ink-soft transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
        {streaming ? (
          <LoaderCircle
            size={13}
            className="shrink-0 text-accent motion-safe:animate-spin"
            aria-hidden="true"
          />
        ) : (
          <ChevronDown
            size={13}
            className="shrink-0 text-ink-faint transition-transform group-open/think:rotate-180"
            aria-hidden="true"
          />
        )}
        <span>{streaming ? t.thinkingActive : t.thinking}</span>
      </summary>
      <div className="mt-1.5 ml-[6px] border-l border-line/80 pl-3 text-[12.5px] leading-[1.6] text-ink-soft">
        <MessageMarkdown content={content} references={references} />
      </div>
    </details>
  );
}

function ToolTarget({
  target,
  references,
}: {
  target: string;
  references: ReferenceView;
}) {
  const match = rangeSuffix.exec(target);
  const candidate = match?.[1] ?? target;
  const suffix = match?.[2] ?? "";
  const resolved = references.lookup(candidate);
  if (resolved?.openable) {
    return (
      <span className="inline-flex min-w-0 flex-wrap items-baseline gap-1">
        <button
          type="button"
          title={resolved.path}
          onClick={() => void references.onOpen(resolved.path)}
          className="cursor-pointer font-mono text-[12px] wrap-anywhere text-ink underline decoration-ink-faint/65 decoration-dashed underline-offset-[3px] transition-colors hover:text-accent hover:decoration-accent"
        >
          {candidate}
        </button>
        {suffix && <span className="font-mono text-[11px] text-ink-faint">{suffix}</span>}
      </span>
    );
  }
  const inferred = references.lookup(candidate, true);
  return (
    <span
      className={`font-mono text-[12px] wrap-anywhere ${
        inferred
          ? "text-ink underline decoration-ink-faint/45 decoration-dashed underline-offset-[3px]"
          : "text-ink"
      }`}
    >
      {target}
    </span>
  );
}

function ShellCommandCard({
  shell,
  isError,
  summary,
  defaultOpen = true,
}: {
  shell: AgentShellEvent;
  isError: boolean;
  summary: string | null | undefined;
  defaultOpen?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const hasOutput = Boolean(shell.stdout || shell.stderr);
  const statusLabel = summary ?? (isError ? t.shellFailed : t.shellSuccess);
  const commandHeadline = shell.command.split(/\r?\n/u)[0] ?? shell.command;

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(shell.command);
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板权限不可用时静默跳过。
    }
  }

  return (
    <details open={defaultOpen || isError} className="group/shell">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 py-0.5 text-[12.5px] text-ink-soft transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronDown
          size={13}
          className="shrink-0 text-ink-faint transition-transform group-open/shell:rotate-180"
          aria-hidden="true"
        />
        <Terminal
          size={13}
          strokeWidth={1.65}
          className={`shrink-0 ${isError ? "text-danger" : "text-ink-faint"}`}
          aria-hidden="true"
        />
        <span className={`shrink-0 font-medium ${isError ? "text-danger" : "text-ink-soft"}`}>
          {t.toolVerbs.run_command}
        </span>
        <span className="shrink-0 text-ink-faint" aria-hidden="true">
          ·
        </span>
        <span
          className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink"
          title={shell.command}
        >
          {commandHeadline}
        </span>
        <span
          className={`shrink-0 rounded-sm border px-1.5 py-0.25 font-mono text-[10.5px] font-medium group-open/shell:hidden ${
            isError
              ? "border-danger/35 bg-danger/10 text-danger"
              : "border-line bg-bg-subtle text-ink-soft"
          }`}
        >
          {shell.label}
        </span>
      </summary>
      <div
        className={`mt-1.5 overflow-hidden rounded-lg border ${
          isError ? "border-danger/55 bg-danger/5" : "border-line bg-bg-subtle/45"
        }`}
      >
        <div
          className={`flex items-center gap-2 px-3 py-1.5 text-[11.5px] ${
            hasOutput ? (isError ? "border-b border-danger/25" : "border-b border-line/80") : ""
          }`}
        >
          <span
            className={`size-2 shrink-0 rounded-full ${isError ? "bg-danger" : "bg-ok"}`}
            aria-hidden="true"
          />
          <span className="shrink-0 rounded-sm bg-bg-muted px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-ink">
            {shell.label}
          </span>
          {shell.cwd && shell.cwd !== "." && (
            <span
              className="max-w-[30%] shrink-0 truncate font-mono text-[11px] text-ink-soft"
              title={shell.cwd}
            >
              {shell.cwd}
            </span>
          )}
          <code
            className="min-w-0 flex-1 font-mono text-[12px] break-words whitespace-pre-wrap text-ink"
          >
            {shell.command}
          </code>
          <span
            className={`shrink-0 rounded-sm px-1.5 py-0.5 text-[10.5px] font-medium ${
              isError ? "bg-danger/15 text-danger" : "text-ink-faint"
            }`}
          >
            {statusLabel}
          </span>
          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label={copied ? t.copiedCommand : t.copyCommand}
            title={copied ? t.copiedCommand : t.copyCommand}
            className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] text-ink-soft transition-colors hover:bg-bg-muted hover:text-ink"
          >
            {copied ? (
              <Check size={11} className="text-ok" aria-hidden="true" />
            ) : (
              <Copy size={11} aria-hidden="true" />
            )}
            <span>{copied ? t.copiedCommand : t.copyCommand}</span>
          </button>
        </div>
        {hasOutput && (
          <div
            className={`max-h-44 overflow-auto px-3 py-2 font-mono text-[11.5px] leading-5 ${
              isError ? "bg-danger/5" : "bg-bg/75"
            }`}
          >
            {shell.stdout && (
              <pre className="break-words whitespace-pre-wrap text-ink">{shell.stdout}</pre>
            )}
            {shell.stderr && (
              <pre
                className={`break-words whitespace-pre-wrap text-danger ${
                  shell.stdout ? "mt-1.5 border-t border-danger/20 pt-1.5" : ""
                }`}
              >
                {shell.stderr}
              </pre>
            )}
            {shell.truncated && (
              <p className="mt-1 text-[10.5px] text-ink-faint">{t.shellTruncated}</p>
            )}
          </div>
        )}
      </div>
    </details>
  );
}

function ToolEventRow({
  event,
  references,
  guideName,
}: {
  event: AgentToolEvent;
  references: ReferenceView;
  guideName: string;
}) {
  if (event.shell) {
    return (
      <ShellCommandCard
        shell={event.shell}
        isError={event.status === "error"}
        summary={event.summary}
      />
    );
  }
  const verb = toolVerb(event.tool, guideName);
  const isError = event.status === "error";
  if (isError) {
    return (
      <div className="rounded-md border border-danger/50 bg-danger/5 px-2.5 py-2 text-danger">
        <div className="flex items-start gap-1.5 text-[12px] font-medium">
          <AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 wrap-anywhere">
            {verb}
            {event.target ? ` · ${event.target}` : ""}
          </span>
          <span className="shrink-0 rounded-sm bg-danger/15 px-1.5 py-0.5 text-[10px]">
            {t.toolErrorBadge}
          </span>
        </div>
        {event.summary && (
          <p className="mt-1 pl-[19px] text-[11.5px] wrap-anywhere text-danger/90">
            {event.summary}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 py-0.5 text-[12.5px] text-ink-soft">
      <ToolIcon tool={event.tool} className="text-ink-faint" />
      {event.tool === "delegate_research" && (
        <span className="rounded-sm bg-accent-soft px-1.5 py-0.25 text-[10.5px] font-medium text-accent">
          {t.subagentBadge}
        </span>
      )}
      {event.tool === "delegate_guide" && (
        <span className="rounded-sm bg-accent-soft px-1.5 py-0.25 text-[10.5px] font-medium text-accent">
          {guideName}
        </span>
      )}
      <span className="font-medium text-ink-soft">{verb}</span>
      {event.target && (
        <>
          <span className="text-ink-faint" aria-hidden="true">
            ·
          </span>
          <ToolTarget target={event.target} references={references} />
        </>
      )}
      {event.summary && <span className="text-[11px] text-ink-faint">· {event.summary}</span>}
    </div>
  );
}

export function ToolActivity({
  entries,
  activeTool,
  activeToolTarget,
  expanded,
  references,
}: {
  entries: AgentMessage[];
  activeTool: ToolName | null;
  activeToolTarget: string | null;
  expanded: boolean;
  references: ReferenceView;
}) {
  const guideName = useAgentName("guide");
  const headline = summarizeToolActivity(entries, activeTool, guideName);
  const failedCount = entries.filter((entry) => entry.tool_event?.status === "error").length;
  return (
    <details open={expanded || failedCount > 0} className="group/activity">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 py-0.5 text-[12.5px] font-medium text-ink-soft transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
        {activeTool ? (
          <LoaderCircle
            size={13}
            className="shrink-0 text-accent motion-safe:animate-spin"
            aria-hidden="true"
          />
        ) : (
          <ChevronDown
            size={13}
            className="shrink-0 text-ink-faint transition-transform group-open/activity:rotate-180"
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 flex-1 truncate">{headline}</span>
        {failedCount > 0 && (
          <span className="shrink-0 rounded-sm bg-danger/10 px-1.5 py-0.5 text-[10.5px] font-medium text-danger">
            {t.toolActivityFailedCount(failedCount)}
          </span>
        )}
      </summary>
      <ol className="mt-1.5 ml-[6px] space-y-1.5 border-l border-line/85 pl-3.5 text-[12.5px] leading-5">
        {entries.map((entry, index) => (
          <li key={index} className="wrap-anywhere">
            {entry.tool_event ? (
              <ToolEventRow event={entry.tool_event} references={references} guideName={guideName} />
            ) : (
              <MessageMarkdown content={entry.content} references={references} />
            )}
          </li>
        ))}
        {activeTool && (
          <li role="status" className="flex items-center gap-1.5 py-0.5 font-medium text-accent">
            <LoaderCircle
              size={13}
              className="shrink-0 motion-safe:animate-spin"
              aria-hidden="true"
            />
            <ToolIcon tool={activeTool} className="text-accent" />
            <span className="min-w-0 wrap-anywhere">
              {toolVerb(activeTool, guideName)}
              {activeToolTarget ? ` · ${activeToolTarget}` : ""} · {t.toolRunning}
            </span>
          </li>
        )}
      </ol>
    </details>
  );
}

export function StepNote({
  content,
  references,
}: {
  content: string;
  references: ReferenceView;
}) {
  const isSystemStatus =
    content === t.stopped ||
    content === t.discarded ||
    content.includes(t.denied) ||
    Object.values(t.applied).some((label) => content.includes(label));
  if (isSystemStatus) {
    return (
      <p className="ml-[6px] border-l border-line/80 pl-3 text-[12px] leading-5 wrap-anywhere text-ink-soft">
        {content}
      </p>
    );
  }
  return (
    <div className="px-1 text-[13.5px] leading-6 text-ink">
      <MessageMarkdown content={content} references={references} />
    </div>
  );
}

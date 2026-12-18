import { ChevronRight, Ellipsis, MessageSquare, Pin, Plus } from "lucide-react";
import { useId, useState } from "react";
import { useStore } from "zustand";
import type { AgentSessionManagement } from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentConversation, createAgentWorkspace } from "./store";

const t = zhCN.agent;
const button = "inline-flex min-h-8 shrink-0 items-center justify-center gap-1 rounded-sm border border-line px-2 text-[12px] hover:bg-bg-muted disabled:opacity-50";
const time = new Intl.DateTimeFormat("zh-CN", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
});

function labelFor(state: ReturnType<AgentConversation["store"]["getState"]>) {
  return state.summary?.title ?? (state.pendingTitle || state.draft.trim().slice(0, 60) || state.attachments[0]?.name || t.untitled);
}

type Directory = ReturnType<ReturnType<typeof createAgentWorkspace>["area"]>;

export function SessionHistory({ directory, readOnly, onRead, onStart }: {
  directory: Directory;
  readOnly: boolean;
  onRead: (conversation: AgentConversation) => void;
  onStart: () => void;
}) {
  const { history, initialized, error, manage, refresh } = useStore(directory);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const items = history
    .map((conversation) => ({ conversation, state: conversation.store.getState() }))
    .filter(({ state }) => Boolean(state.summary?.archived) === archived &&
      labelFor(state).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => Number(Boolean(b.state.summary?.pinned)) - Number(Boolean(a.state.summary?.pinned)));

  return (
    <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <h3 className="text-[12px] font-semibold text-ink-soft">{t.history}</h3>
        <button type="button" disabled={readOnly} className={`${button} bg-accent-soft text-accent`} onClick={onStart}>
          <Plus size={15} aria-hidden="true" />{t.fresh}
        </button>
      </div>
      <div className="space-y-2 px-1 pb-2">
        <div className="flex gap-1" role="group" aria-label={t.history}>
          {([false, true] as const).map((view) => (
            <button key={String(view)} type="button" className={`${button} aria-pressed:bg-accent-soft aria-pressed:text-accent`}
              aria-pressed={archived === view} onClick={() => { setArchived(view); setExpanded(null); }}>
              {view ? t.archivedSessions : t.currentSessions}
            </button>
          ))}
        </div>
        <input type="search" className="w-full rounded border border-line bg-bg px-2 py-1.5 text-[13px]"
          aria-label={t.searchSessions} placeholder={t.searchSessions} value={query}
          onChange={(event) => { setQuery(event.currentTarget.value); setExpanded(null); }} />
      </div>
      {!initialized && !error && <p role="status" className="px-1 text-[12px] text-ink-soft">{t.historyLoading}</p>}
      {initialized && !items.length && (
        <p className="mt-4 border-t border-line px-2 py-5 text-center text-[12px] text-ink-soft">
          {query.trim() ? t.noMatchingSessions : archived ? t.noArchivedSessions : t.historyEmpty}
        </p>
      )}
      {error && (
        <div className="mb-2 space-y-1 px-1">
          <p role="alert" className="text-[12px] text-danger">{error}</p>
          {!initialized && <button type="button" className={button} onClick={() => void refresh()}>{t.retryHistory}</button>}
        </div>
      )}
      <ul className="divide-y divide-line">
        {items.map(({ conversation }) => (
          <SessionRow key={conversation.key} conversation={conversation}
            expanded={expanded === conversation.key} readOnly={readOnly}
            onToggle={() => setExpanded(expanded === conversation.key ? null : conversation.key)}
            onSelect={() => onRead(conversation)}
            onManage={async (action) => {
              if (await manage(conversation, action)) {
                setExpanded((key) => key === conversation.key ? null : key);
              }
            }} />
        ))}
      </ul>
    </div>
  );
}

function SessionRow({ conversation, expanded, readOnly, onToggle, onSelect, onManage }: {
  conversation: AgentConversation;
  expanded: boolean;
  readOnly: boolean;
  onToggle: () => void;
  onSelect: () => void;
  onManage: (action: AgentSessionManagement) => Promise<void>;
}) {
  const state = useStore(conversation.store);
  const { summary, managing } = state;
  const label = labelFor(state);
  const waiting = state.approvalRequest || state.userQuestion || (!state.running && state.proposals.length);
  const status = waiting ? t.sessionWaiting : state.running ? t.sessionRunning : null;
  const locked = state.busy || state.loadingOlder || state.importingAttachments || state.proposals.length > 0;
  const updatedAt = summary?.updated_at;
  const date = updatedAt ? new Date(updatedAt) : null;
  const id = useId();
  return (
    <li>
      <div className="flex items-center gap-1">
        <button type="button" disabled={managing} onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-2.5 text-left text-ink hover:bg-bg-subtle focus-visible:bg-bg-subtle">
          {summary?.pinned ? <Pin size={15} className="shrink-0 text-accent" aria-hidden="true" />
            : <MessageSquare size={15} className="shrink-0 text-ink-soft" aria-hidden="true" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium" title={label}>{label}</span>
            {date && <time dateTime={updatedAt} className="mt-0.5 block text-[11px] text-ink-soft">
              {Number.isNaN(date.getTime()) ? updatedAt : time.format(date)}
            </time>}
          </span>
          {status && <span className="shrink-0 text-[11px] text-accent">{status}</span>}
          <ChevronRight size={14} className="shrink-0 text-ink-soft" aria-hidden="true" />
        </button>
        {!readOnly && (
          <button type="button" className={button} aria-label={t.manageSession(label)}
            title={t.manageSession(label)} aria-expanded={expanded}
            aria-controls={expanded ? id : undefined} onClick={onToggle}>
            <Ellipsis size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && !readOnly && (
        <SessionActions id={id} label={label} locked={locked} managing={managing}
          summary={summary} onManage={onManage} />
      )}
    </li>
  );
}

function SessionActions({ id, label, summary, locked, managing, onManage }: {
  id: string;
  label: string;
  summary: ReturnType<AgentConversation["store"]["getState"]>["summary"];
  locked: boolean;
  managing: boolean;
  onManage: (action: AgentSessionManagement) => Promise<void>;
}) {
  const [mode, setMode] = useState<"rename" | "delete" | null>(null);
  const [name, setName] = useState(label);
  return (
    <div id={id} className="mb-2 space-y-2 rounded border border-line bg-bg-subtle p-2" aria-busy={managing}>
      {locked && !managing && <p className="text-[12px] text-ink-soft">{t.manageSessionLocked}</p>}
      {!mode && <div className="flex flex-wrap gap-1">
        {summary && <>
          <button type="button" disabled={locked} className={button}
            onClick={() => { setName(label); setMode("rename"); }}>{t.renameSession}</button>
          <button type="button" disabled={locked} className={button}
            onClick={() => void onManage({ action: "pin", pinned: !summary.pinned })}>
            {summary.pinned ? t.unpinSession : t.pinSession}
          </button>
          <button type="button" disabled={locked} className={button}
            onClick={() => void onManage({ action: "archive", archived: !summary.archived })}>
            {summary.archived ? t.restoreSession : t.archiveSession}
          </button>
        </>}
        <button type="button" disabled={locked} className={`${button} text-danger`}
          onClick={() => setMode("delete")}>{t.deleteSession}</button>
      </div>}
      {mode === "rename" && <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        if (!locked && name.trim()) void onManage({ action: "rename", title: name.trim() });
      }}>
        <label className="block text-[12px]" htmlFor={`${id}-name`}>{t.sessionName}</label>
        <input autoFocus id={`${id}-name`} maxLength={80} value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          className="w-full rounded border border-line bg-bg px-2 py-1 text-[13px]" />
        <div className="flex gap-1">
          <button type="submit" disabled={locked || !name.trim()} className={button}>{t.saveSessionName}</button>
          <button type="button" disabled={managing} className={button} onClick={() => setMode(null)}>{t.cancelSessionAction}</button>
        </div>
      </form>}
      {mode === "delete" && (
        <div className="space-y-2">
          <p className="text-[13px] font-medium">{t.deleteSessionTitle}</p>
          <p className="text-[12px] text-ink-soft">{summary ? t.deleteSessionInfo : t.deleteDraftInfo}</p>
          <div className="flex gap-1">
            <button autoFocus type="button" disabled={managing} className={button} onClick={() => setMode(null)}>{t.cancelSessionAction}</button>
            <button type="button" disabled={locked} className={`${button} text-danger`}
              onClick={() => void onManage({ action: "delete" })}>{t.confirmDeleteSession}</button>
          </div>
        </div>
      )}
    </div>
  );
}

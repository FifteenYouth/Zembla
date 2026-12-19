import { Archive, ArchiveRestore, ArrowLeft, ChevronRight, Ellipsis, MessageSquare, Pencil, Pin, PinOff, Plus, Search, Trash2 } from "lucide-react";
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
  const archivedCount = history.filter((item) => item.store.getState().summary?.archived).length;
  function switchFolder() {
    setQuery("");
    setExpanded(null);
    setArchived(!archived);
  }
  const items = history
    .map((conversation) => ({ conversation, state: conversation.store.getState() }))
    .filter(({ state }) => Boolean(state.summary?.archived) === archived &&
      labelFor(state).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => Number(Boolean(b.state.summary?.pinned)) - Number(Boolean(a.state.summary?.pinned)));

  return (
    <div className="min-h-0 flex-1 overflow-auto px-3 py-3" onKeyDown={(event) => { if (event.key === "Escape") setExpanded(null); }}>
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <h3 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
          {archived && <button type="button" className="rounded-md p-1.5 hover:bg-bg-muted" aria-label={t.currentSessions}
            title={t.allSessions} onClick={switchFolder}><ArrowLeft size={16} /></button>}
          {archived ? t.archivedSessions : t.allSessions}
        </h3>
        <button type="button" disabled={readOnly} className={`${button} bg-accent-soft text-accent`} onClick={onStart}>
          <Plus size={15} aria-hidden="true" />{t.fresh}
        </button>
      </div>
      <div className="space-y-2 px-1 pb-2">
        <label className="flex h-9 items-center gap-2 rounded-lg border border-line bg-bg px-3 text-ink-soft focus-within:border-accent">
          <Search size={15} aria-hidden="true" />
          <input type="search" className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none"
            aria-label={t.searchSessions} placeholder={t.searchSessions} value={query}
            onChange={(event) => { setQuery(event.currentTarget.value); setExpanded(null); }} />
        </label>
        {!archived && (
          <button type="button" aria-label={t.archivedSessions} onClick={switchFolder}
            className="flex h-10 w-full items-center gap-2.5 rounded-lg bg-bg-muted/60 px-3 text-[13px] font-medium text-ink-soft hover:bg-bg-muted hover:text-ink">
            <Archive size={16} /><span className="flex-1 text-left">{t.archivedSessions}</span>
            <span className="text-[12px] tabular-nums">{archivedCount}</span><ChevronRight size={14} />
          </button>
        )}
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
      <ul className="space-y-1">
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
  const locked = state.busy || state.queue.length > 0 || state.loadingOlder || state.importingAttachments || state.proposals.length > 0;
  const updatedAt = summary?.updated_at;
  const date = updatedAt ? new Date(updatedAt) : null;
  const id = useId();
  return (
    <li className="group/session rounded-lg hover:bg-bg-subtle focus-within:bg-bg-subtle">
      <div className="flex items-center gap-1 pr-1">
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

        </button>
        {!readOnly && summary && !expanded && !locked && (
          <button type="button" title={summary.archived ? t.restoreSession : t.archiveSession}
            aria-label={t.archiveAction(label, !!summary.archived)}
            className="grid size-8 place-items-center rounded-md text-ink-soft opacity-60 hover:bg-bg-muted hover:text-accent group-hover/session:opacity-100 focus:opacity-100"
            onClick={() => void onManage({ action: "archive", archived: !summary.archived })}>
            {summary.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
          </button>
        )}
        {!readOnly && (
          <button type="button" className="grid size-8 place-items-center rounded-md text-ink-soft hover:bg-bg-muted aria-expanded:bg-accent-soft aria-expanded:text-accent" aria-label={t.manageSession(label)}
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
  const action = "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-[13px] hover:bg-bg-muted disabled:opacity-50";
  return (
    <div id={id} className="mb-2 ml-auto max-w-[21rem] space-y-2 rounded-lg border border-line bg-bg p-1.5 shadow-pop" aria-busy={managing}>
      {locked && !managing && <p className="text-[12px] text-ink-soft">{t.manageSessionLocked}</p>}
      {!mode && <div className="grid grid-cols-2 gap-1">
        {summary && <>
          <button type="button" disabled={locked} className={action}
            onClick={() => { setName(label); setMode("rename"); }}><Pencil size={14} />{t.renameSession}</button>
          <button type="button" disabled={locked} className={action}
            onClick={() => void onManage({ action: "pin", pinned: !summary.pinned })}>
            {summary.pinned ? <PinOff size={14} /> : <Pin size={14} />}{summary.pinned ? t.unpinSession : t.pinSession}
          </button>
          <button type="button" disabled={locked} className={action}
            onClick={() => void onManage({ action: "archive", archived: !summary.archived })}>
            {summary.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}{summary.archived ? t.restoreSession : t.archiveSession}
          </button>
        </>}
        <button type="button" disabled={locked} className={`${action} text-danger hover:bg-danger/10`}
          onClick={() => setMode("delete")}><Trash2 size={14} />{t.deleteSession}</button>
      </div>}
      {mode === "rename" && <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        if (!locked && name.trim()) void onManage({ action: "rename", title: name.trim() });
      }}>
        <label className="block text-[12px]" htmlFor={`${id}-name`}>{t.sessionName}</label>
        <input autoFocus id={`${id}-name`} maxLength={80} value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          className="w-full rounded border border-line bg-bg px-2 py-1 text-[13px]" />
        <div className="flex justify-end gap-2">
          <button type="submit" disabled={locked || !name.trim()} className={button}>{t.saveSessionName}</button>
          <button type="button" disabled={managing} className={button} onClick={() => setMode(null)}>{t.cancelSessionAction}</button>
        </div>
      </form>}
      {mode === "delete" && (
        <div role="alertdialog" aria-label={t.deleteSessionTitle} className="space-y-2 p-2">
          <p className="flex items-center gap-2 text-[13px] font-semibold text-danger"><Trash2 size={15} />{t.deleteSessionTitle}</p>
          <p className="truncate text-[13px] font-medium">{label}</p>
          <p className="text-[12px] text-ink-soft">{summary ? t.deleteSessionInfo : t.deleteDraftInfo}</p>
          <div className="flex justify-end gap-2">
            <button autoFocus type="button" disabled={managing} className={button} onClick={() => setMode(null)}>{t.cancelSessionAction}</button>
            <button type="button" disabled={locked} className={`${button} border-danger bg-danger text-white hover:bg-danger/90`}
              onClick={() => void onManage({ action: "delete" })}>{t.confirmDeleteSession}</button>
          </div>
        </div>
      )}
    </div>
  );
}

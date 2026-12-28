import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ChevronRight,
  Ellipsis,
  FolderOpen,
  LoaderCircle,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  SquarePen,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import type { AgentSessionManagement } from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import { FileAreaContextMenu, type MenuAction } from "../workspace/file-area-context-menu";
import type { AgentConversation, createAgentWorkspace } from "./store";

const t = zhCN.agent;
const tc = zhCN.studio.contextMenu;
const time = new Intl.DateTimeFormat("zh-CN", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function labelFor(state: ReturnType<AgentConversation["store"]["getState"]>) {
  return (
    state.summary?.title ??
    (state.pendingTitle ||
      state.draft.trim().slice(0, 60) ||
      state.attachments[0]?.name ||
      t.untitled)
  );
}

function isConversationLocked(state: ReturnType<AgentConversation["store"]["getState"]>) {
  return (
    state.busy ||
    state.queue.length > 0 ||
    state.loadingOlder ||
    state.importingAttachments ||
    state.proposals.length > 0
  );
}

type Directory = ReturnType<ReturnType<typeof createAgentWorkspace>["area"]>;
type SessionMenuState = {
  x: number;
  y: number;
  trigger: HTMLElement;
  conversation: AgentConversation;
};
type SessionDialogState = {
  kind: "rename" | "delete";
  conversation: AgentConversation;
};

function SessionManageDialog({
  dialog,
  onClose,
  onManage,
}: {
  dialog: SessionDialogState;
  onClose: () => void;
  onManage: (
    conversation: AgentConversation,
    action: AgentSessionManagement,
  ) => Promise<boolean>;
}) {
  const state = useStore(dialog.conversation.store);
  const label = labelFor(state);
  const locked = isConversationLocked(state);
  const [name, setName] = useState(label);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    if (dialog.kind === "rename") {
      el.querySelector("input")?.select();
    }
  }, [dialog]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="studio-dialog"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!state.managing) onClose();
      }}
    >
      {dialog.kind === "rename" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (locked || state.managing || !name.trim()) return;
            void onManage(dialog.conversation, { action: "rename", title: name.trim() }).then(
              (ok) => {
                if (ok) onClose();
              },
            );
          }}
        >
          <div className="studio-dialog-head">
            <div className="studio-dialog-icon">
              <Pencil size={16} aria-hidden="true" />
            </div>
            <h3 id={titleId}>{t.renameSession}</h3>
          </div>
          <label className="mt-3 block text-[12px] text-ink-soft" htmlFor={`${titleId}-input`}>
            {t.sessionName}
          </label>
          <input
            id={`${titleId}-input`}
            maxLength={80}
            value={name}
            disabled={locked || state.managing}
            onChange={(event) => setName(event.currentTarget.value)}
            className="studio-dialog-input"
          />
          {locked && !state.managing && (
            <p className="mt-2 text-[12px] text-ink-soft">{t.manageSessionLocked}</p>
          )}
          <div className="studio-dialog-actions">
            <button
              type="button"
              disabled={state.managing}
              className="agent-btn"
              onClick={onClose}
            >
              {t.cancelSessionAction}
            </button>
            <button
              type="submit"
              disabled={locked || state.managing || !name.trim()}
              className="agent-btn-primary"
            >
              {t.saveSessionName}
            </button>
          </div>
        </form>
      ) : (
        <div>
          <div className="studio-dialog-head">
            <div className="studio-dialog-icon studio-dialog-icon-danger">
              <Trash2 size={16} aria-hidden="true" />
            </div>
            <h3 id={titleId}>{t.deleteSessionTitle}</h3>
          </div>
          <p className="studio-dialog-desc">
            {state.summary ? t.deleteSessionInfo : t.deleteDraftInfo}
          </p>
          <div className="studio-dialog-box font-medium wrap-anywhere">{label}</div>
          {locked && !state.managing && (
            <p className="mt-2 text-[12px] text-ink-soft">{t.manageSessionLocked}</p>
          )}
          <div className="studio-dialog-actions">
            <button
              type="button"
              autoFocus
              disabled={state.managing}
              className="agent-btn"
              onClick={onClose}
            >
              {t.cancelSessionAction}
            </button>
            <button
              type="button"
              disabled={locked || state.managing}
              className="agent-btn-danger"
              onClick={() => {
                void onManage(dialog.conversation, { action: "delete" }).then((ok) => {
                  if (ok) onClose();
                });
              }}
            >
              {t.confirmDeleteSession}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

function buildSessionMenuActions({
  conversation,
  readOnly,
  onRead,
  onManage,
  onOpenDialog,
}: {
  conversation: AgentConversation;
  readOnly: boolean;
  onRead: (item: AgentConversation) => void;
  onManage: (
    conversation: AgentConversation,
    action: AgentSessionManagement,
  ) => Promise<boolean>;
  onOpenDialog: (dialog: SessionDialogState) => void;
}): MenuAction[] {
  const state = conversation.store.getState();
  const locked = isConversationLocked(state) || state.managing;
  const summary = state.summary;
  const actions: MenuAction[] = [
    {
      label: tc.openSession,
      Icon: MessageSquare,
      disabled: state.managing,
      run: () => onRead(conversation),
    },
  ];
  if (!readOnly) {
    if (summary) {
      actions.push(
        {
          label: t.renameSession,
          Icon: Pencil,
          divider: true,
          disabled: locked,
          run: () => onOpenDialog({ kind: "rename", conversation }),
        },
        {
          label: summary.pinned ? t.unpinSession : t.pinSession,
          Icon: summary.pinned ? PinOff : Pin,
          disabled: locked,
          run: () => void onManage(conversation, { action: "pin", pinned: !summary.pinned }),
        },
        {
          label: summary.archived ? t.restoreSession : t.archiveSession,
          Icon: summary.archived ? ArchiveRestore : Archive,
          disabled: locked,
          run: () =>
            void onManage(conversation, { action: "archive", archived: !summary.archived }),
        },
      );
    }
    actions.push({
      label: t.deleteSession,
      Icon: Trash2,
      destructive: true,
      disabled: locked,
      run: () => onOpenDialog({ kind: "delete", conversation }),
    });
  }
  return actions;
}

function SessionLink({
  item,
  current,
  onRead,
  onContextMenu,
}: {
  item: AgentConversation;
  current: boolean;
  onRead: (conversation: AgentConversation) => void;
  onContextMenu: (event: React.MouseEvent<HTMLButtonElement>, item: AgentConversation) => void;
}) {
  const state = useStore(item.store);
  if (!current && state.summary?.archived) return null;
  const waiting =
    state.approvalRequest || state.userQuestion || (!state.running && state.proposals.length > 0);
  const stamp = state.summary?.updated_at;
  const date = stamp ? new Date(stamp) : null;
  const label = labelFor(state);
  return (
    <button
      type="button"
      aria-current={current}
      title={label}
      onClick={() => onRead(item)}
      onContextMenu={(event) => onContextMenu(event, item)}
    >
      {state.summary?.pinned && <Pin size={12} />}
      <span>{label}</span>
      {waiting ? (
        <small className="session-waiting">{t.sessionWaiting}</small>
      ) : state.busy ? (
        <LoaderCircle size={12} aria-label={t.sessionRunning} className="animate-spin" />
      ) : (
        date &&
        Number.isFinite(date.getTime()) && (
          <time dateTime={stamp} title={time.format(date)}>
            {date.getMonth() + 1}/{date.getDate()}
          </time>
        )
      )}
    </button>
  );
}

export function SessionNavigator({
  directory,
  readOnly,
  workTitle,
  historyOpen,
  onRead,
  onPanelChange,
}: {
  directory: Directory;
  readOnly: boolean;
  workTitle: string;
  historyOpen: boolean;
  onRead: (item: AgentConversation) => void;
  onPanelChange: (panel: "chat" | "history") => void;
}) {
  const { active, history, start, manage } = useStore(directory);
  const [menu, setMenu] = useState<SessionMenuState>();
  const [dialog, setDialog] = useState<SessionDialogState | null>(null);
  const others = history.filter(
    (item) => item !== active && !item.store.getState().summary?.archived,
  );
  return (
    <>
      <div className="session-actions">
        <button
          type="button"
          disabled={readOnly}
          onClick={() => {
            start();
            onPanelChange("chat");
          }}
        >
          <SquarePen />
          {t.fresh}
          <kbd>Ctrl+N</kbd>
        </button>
        <button type="button" onClick={() => onPanelChange(historyOpen ? "chat" : "history")}>
          <MessagesSquare />
          {historyOpen ? t.backToChat : t.allSessions}
        </button>
      </div>
      <header>{zhCN.studio.sessions}</header>
      <div className="session-book">
        <FolderOpen />
        <span>{workTitle}</span>
      </div>
      <div className="recent-sessions">
        {[active, ...others.slice(0, 29)].map((item) => (
          <SessionLink
            key={item.key}
            item={item}
            current={item === active}
            onRead={onRead}
            onContextMenu={(event, target) => {
              event.preventDefault();
              event.stopPropagation();
              setMenu({
                x: event.clientX,
                y: event.clientY,
                trigger: event.currentTarget,
                conversation: target,
              });
            }}
          />
        ))}
      </div>
      {menu && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={tc.sessionMenu}
          onClose={() => setMenu(undefined)}
          actions={buildSessionMenuActions({
            conversation: menu.conversation,
            readOnly,
            onRead,
            onManage: manage,
            onOpenDialog: setDialog,
          })}
        />
      )}
      {dialog && (
        <SessionManageDialog
          dialog={dialog}
          onClose={() => setDialog(null)}
          onManage={manage}
        />
      )}
    </>
  );
}

export function SessionHistory({
  directory,
  readOnly,
  onRead,
  onStart,
}: {
  directory: Directory;
  readOnly: boolean;
  onRead: (conversation: AgentConversation) => void;
  onStart: () => void;
}) {
  const { history, initialized, error, manage, refresh } = useStore(directory);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const [menu, setMenu] = useState<SessionMenuState>();
  const [dialog, setDialog] = useState<SessionDialogState | null>(null);
  const archivedCount = history.filter((item) => item.store.getState().summary?.archived).length;
  function switchFolder() {
    setQuery("");
    setExpanded(null);
    setArchived(!archived);
  }
  const items = history
    .map((conversation) => ({ conversation, state: conversation.store.getState() }))
    .filter(
      ({ state }) =>
        Boolean(state.summary?.archived) === archived &&
        labelFor(state).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    )
    .sort(
      (a, b) => Number(Boolean(b.state.summary?.pinned)) - Number(Boolean(a.state.summary?.pinned)),
    );

  return (
    <div
      className="session-library"
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded !== null) {
          event.preventDefault();
          setExpanded(null);
        }
      }}
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <h3 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
          {archived && (
            <button
              type="button"
              className="agent-btn-ghost agent-btn-sm"
              aria-label={t.currentSessions}
              title={t.allSessions}
              onClick={switchFolder}
            >
              <ArrowLeft size={15} />
            </button>
          )}
          {archived ? t.archivedSessions : t.allSessions}
        </h3>
        <button
          type="button"
          disabled={readOnly}
          className="agent-btn-primary agent-btn-sm"
          onClick={onStart}
        >
          <Plus size={14} aria-hidden="true" />
          {t.fresh}
        </button>
      </div>
      <div className="space-y-2 px-1 pb-2">
        <label className="flex h-9 items-center gap-2 rounded-full bg-bg px-3 text-ink-soft focus-within:ring-2 focus-within:ring-accent/25">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none"
            aria-label={t.searchSessions}
            placeholder={t.searchSessions}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setExpanded(null);
            }}
          />
        </label>
        {!archived && (
          <button
            type="button"
            aria-label={t.archivedSessions}
            onClick={switchFolder}
            className="flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-[12.5px] font-medium text-ink-soft transition-colors hover:bg-row-hover hover:text-ink"
          >
            <Archive size={15} />
            <span className="flex-1 text-left">{t.archivedSessions}</span>
            <span className="text-[12px] tabular-nums">{archivedCount}</span>
            <ChevronRight size={14} />
          </button>
        )}
      </div>
      {!initialized && !error && (
        <p role="status" className="px-1 text-[12px] text-ink-soft">
          {t.historyLoading}
        </p>
      )}
      {initialized && !items.length && (
        <p className="mt-4 border-t border-line px-2 py-6 text-center text-[12px] text-ink-faint">
          {query.trim() ? t.noMatchingSessions : archived ? t.noArchivedSessions : t.historyEmpty}
        </p>
      )}
      {error && (
        <div className="agent-alert mb-2 flex items-center justify-between gap-2">
          <p role="alert">{error}</p>
          {!initialized && (
            <button type="button" className="agent-btn agent-btn-sm" onClick={() => void refresh()}>
              {t.retryHistory}
            </button>
          )}
        </div>
      )}
      <ul>
        {items.map(({ conversation }) => (
          <SessionRow
            key={conversation.key}
            conversation={conversation}
            expanded={expanded === conversation.key}
            readOnly={readOnly}
            onToggle={() => setExpanded(expanded === conversation.key ? null : conversation.key)}
            onSelect={() => onRead(conversation)}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setMenu({
                x: event.clientX,
                y: event.clientY,
                trigger: event.currentTarget,
                conversation,
              });
            }}
            onManage={async (action) => {
              if (await manage(conversation, action)) {
                setExpanded((key) => (key === conversation.key ? null : key));
              }
            }}
          />
        ))}
      </ul>
      {menu && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={tc.sessionMenu}
          onClose={() => setMenu(undefined)}
          actions={buildSessionMenuActions({
            conversation: menu.conversation,
            readOnly,
            onRead,
            onManage: manage,
            onOpenDialog: setDialog,
          })}
        />
      )}
      {dialog && (
        <SessionManageDialog
          dialog={dialog}
          onClose={() => setDialog(null)}
          onManage={manage}
        />
      )}
    </div>
  );
}

function SessionRow({
  conversation,
  expanded,
  readOnly,
  onToggle,
  onSelect,
  onContextMenu,
  onManage,
}: {
  conversation: AgentConversation;
  expanded: boolean;
  readOnly: boolean;
  onToggle: () => void;
  onSelect: () => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  onManage: (action: AgentSessionManagement) => Promise<void>;
}) {
  const state = useStore(conversation.store);
  const { summary, managing } = state;
  const label = labelFor(state);
  const waiting =
    state.approvalRequest || state.userQuestion || (!state.running && state.proposals.length);
  const status = waiting ? t.sessionWaiting : state.running ? t.sessionRunning : null;
  const locked = isConversationLocked(state);
  const updatedAt = summary?.updated_at;
  const date = updatedAt ? new Date(updatedAt) : null;
  const id = useId();
  return (
    <li className="group/session transition-colors" onContextMenu={onContextMenu}>
      <div className="flex items-center gap-1 pr-1">
        <button
          type="button"
          disabled={managing}
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 text-left text-ink transition-colors hover:bg-row-hover focus-visible:bg-row-hover"
        >
          {summary?.pinned ? (
            <Pin size={14} className="shrink-0 text-accent" aria-hidden="true" />
          ) : (
            <MessageSquare size={14} className="shrink-0 text-ink-faint" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12.5px] font-medium" title={label}>
              {label}
            </span>
            {date && (
              <time dateTime={updatedAt} className="mt-0.5 block text-[11px] text-ink-faint">
                {Number.isNaN(date.getTime()) ? updatedAt : time.format(date)}
              </time>
            )}
          </span>
          {status && <span className="agent-pill agent-pill-accent">{status}</span>}
        </button>
        {!readOnly && summary && !expanded && !locked && (
          <button
            type="button"
            title={summary.archived ? t.restoreSession : t.archiveSession}
            aria-label={t.archiveAction(label, !!summary.archived)}
            className="grid size-7 place-items-center rounded-md text-ink-soft opacity-60 transition-colors hover:bg-row-hover hover:text-accent group-hover/session:opacity-100 focus:opacity-100"
            onClick={() => void onManage({ action: "archive", archived: !summary.archived })}
          >
            {summary.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
          </button>
        )}
        {!readOnly && (
          <button
            type="button"
            className="grid size-7 place-items-center rounded-md text-ink-soft transition-colors hover:bg-row-hover aria-expanded:bg-accent-soft aria-expanded:text-accent"
            aria-label={t.manageSession(label)}
            title={t.manageSession(label)}
            aria-expanded={expanded}
            aria-controls={expanded ? id : undefined}
            onClick={onToggle}
          >
            <Ellipsis size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && !readOnly && (
        <SessionActions
          id={id}
          label={label}
          locked={locked}
          managing={managing}
          summary={summary}
          onManage={onManage}
        />
      )}
    </li>
  );
}

function SessionActions({
  id,
  label,
  summary,
  locked,
  managing,
  onManage,
}: {
  id: string;
  label: string;
  summary: ReturnType<AgentConversation["store"]["getState"]>["summary"];
  locked: boolean;
  managing: boolean;
  onManage: (action: AgentSessionManagement) => Promise<void>;
}) {
  const [mode, setMode] = useState<"rename" | "delete" | null>(null);
  const [name, setName] = useState(label);
  const action =
    "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-row-hover disabled:opacity-45";
  return (
    <div
      id={id}
      className="studio-popover mb-2 ml-auto max-w-[20rem] space-y-2 p-1.5"
      aria-busy={managing}
    >
      {locked && !managing && (
        <p className="px-2 py-1 text-[11.5px] text-ink-soft">{t.manageSessionLocked}</p>
      )}
      {!mode && (
        <div className="grid grid-cols-2 gap-1">
          {summary && (
            <>
              <button
                type="button"
                disabled={locked}
                className={action}
                onClick={() => {
                  setName(label);
                  setMode("rename");
                }}
              >
                <Pencil size={13} />
                {t.renameSession}
              </button>
              <button
                type="button"
                disabled={locked}
                className={action}
                onClick={() => void onManage({ action: "pin", pinned: !summary.pinned })}
              >
                {summary.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                {summary.pinned ? t.unpinSession : t.pinSession}
              </button>
              <button
                type="button"
                disabled={locked}
                className={action}
                onClick={() => void onManage({ action: "archive", archived: !summary.archived })}
              >
                {summary.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                {summary.archived ? t.restoreSession : t.archiveSession}
              </button>
            </>
          )}
          <button
            type="button"
            disabled={locked}
            className={`${action} text-danger hover:bg-danger/10`}
            onClick={() => setMode("delete")}
          >
            <Trash2 size={13} />
            {t.deleteSession}
          </button>
        </div>
      )}
      {mode === "rename" && (
        <form
          className="space-y-2 p-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!locked && name.trim()) void onManage({ action: "rename", title: name.trim() });
          }}
        >
          <label className="block text-[11.5px] text-ink-soft" htmlFor={`${id}-name`}>
            {t.sessionName}
          </label>
          <input
            autoFocus
            id={`${id}-name`}
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            className="agent-field"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={managing}
              className="agent-btn agent-btn-sm"
              onClick={() => setMode(null)}
            >
              {t.cancelSessionAction}
            </button>
            <button
              type="submit"
              disabled={locked || !name.trim()}
              className="agent-btn-primary agent-btn-sm"
            >
              {t.saveSessionName}
            </button>
          </div>
        </form>
      )}
      {mode === "delete" && (
        <div role="alertdialog" aria-label={t.deleteSessionTitle} className="space-y-2 p-2">
          <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-danger">
            <Trash2 size={14} />
            {t.deleteSessionTitle}
          </p>
          <p className="truncate text-[12.5px] font-medium">{label}</p>
          <p className="text-[11.5px] text-ink-soft">
            {summary ? t.deleteSessionInfo : t.deleteDraftInfo}
          </p>
          <div className="flex justify-end gap-2">
            <button
              autoFocus
              type="button"
              disabled={managing}
              className="agent-btn agent-btn-sm"
              onClick={() => setMode(null)}
            >
              {t.cancelSessionAction}
            </button>
            <button
              type="button"
              disabled={locked}
              className="agent-btn-danger agent-btn-sm"
              onClick={() => void onManage({ action: "delete" })}
            >
              {t.confirmDeleteSession}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FileText,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  Plus,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { zhCN } from "../../i18n/zh-CN";
import {
  getAgentSettings,
  type AgentApproval,
  type AgentChange,
  type AgentEffort,
  type AgentMessage,
  type AgentSettingsStatus,
  type WorkFolder,
} from "../../ipc/client";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { ComposerOptions } from "./composer-options";
import type { AgentPermission, ToolName } from "./harness";
import { MessageMarkdown } from "./message-markdown";
import { PermissionSelect } from "./permission-select";
import { agentSettingsChanged, createAgentStore, providerModels } from "./store";
import { indexWorkReferences, type ReferenceView } from "./work-reference";

const t = zhCN.agent;
const button =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-line px-2.5 text-[12px] hover:bg-bg-muted disabled:opacity-50";
const iconButton =
  "grid size-8 shrink-0 place-items-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink";
const historyTime = new Intl.DateTimeFormat("zh-CN", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
type Panel = "history" | "chat";

export function AgentSidebar({
  workId,
  area,
  folders,
  onOpenReference,
  panel,
  activePath,
  readOnly,
  onPanelChange,
  onApply,
  onClose,
}: {
  workId: string;
  area: WorkspaceArea;
  folders: WorkFolder[] | null;
  onOpenReference: (path: string) => Promise<void>;
  panel: Panel | "closed";
  activePath: string | null;
  readOnly: boolean;
  onPanelChange: (panel: Panel) => void;
  onApply: (proposal: AgentChange, approval: AgentApproval) => Promise<void>;
  onClose: () => void;
}) {
  const title = t.titles[area];
  const [store] = useState(() => createAgentStore(workId, area));
  const {
    session,
    sessions,
    proposals,
    progress,
    streaming,
    activeTool,
    reviewing,
    approvalRequest,
    initialized,
    busy,
    error,
  } = useStore(store);
  const lookup = useMemo(
    () => indexWorkReferences(panel === "chat" ? folders : null, area),
    [folders, area, panel],
  );
  const references = { lookup, onOpen: onOpenReference };
  const [providers, setProviders] = useState<AgentSettingsStatus[]>([]);
  const [configError, setConfigError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [modelChoice, setModelChoice] = useState<{ providerId: string; model: string }>();
  const [effortChoice, setEffortChoice] = useState<AgentEffort>("default");
  const [permission, setPermission] = useState<AgentPermission>("strict");
  const closeButton = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);
  const sessionId = session?.summary.id ?? "";
  const proposal = proposals[sessionId];
  const fallback = approvalRequest?.fallback;
  const change = fallback?.change;
  const message = drafts[sessionId] ?? "";
  const preferences = session?.preferences;
  const messages = [...(session?.messages ?? []), ...progress];
  const visible = panel !== "closed";

  useEffect(() => store.getState().reset, [store]);
  useEffect(() => {
    // 有待审批的命令时，会话列表处于忙碌状态，重新打开侧栏应直接回到审批卡片。
    if (approvalRequest && panel === "history") onPanelChange("chat");
  }, [approvalRequest, panel, onPanelChange]);
  useEffect(() => {
    if (!visible) return;
    void store.getState().initialize();
    let request = 0;
    function refresh() {
      const current = ++request;
      void getAgentSettings().then(
        (settings) => {
          if (current !== request) return;
          setProviders(settings);
          setConfigError("");
        },
        (err: unknown) => {
          if (current !== request) return;
          setProviders([]);
          setConfigError(err instanceof Error ? err.message : t.setup);
        },
      );
    }
    refresh();
    window.addEventListener(agentSettingsChanged, refresh);
    return () => {
      request++;
      window.removeEventListener(agentSettingsChanged, refresh);
    };
  }, [store, visible]);

  useEffect(() => {
    followOutput.current = true;
  }, [sessionId, panel]);
  useEffect(() => {
    if (panel === "history" || (panel === "chat" && readOnly)) closeButton.current?.focus();
    else if (panel === "chat") composer.current?.focus();
  }, [panel, readOnly]);
  useEffect(() => {
    const area = output.current;
    if (area && (approvalRequest || followOutput.current)) area.scrollTop = area.scrollHeight;
  }, [
    session?.messages,
    progress,
    streaming,
    activeTool,
    approvalRequest,
    proposal,
    busy,
    error,
    panel,
  ]);

  const selected = preferences
    ? providers.find(
        (profile) =>
          profile.settings.id === (preferences.provider_id ?? "legacy") &&
          profile.endpoint === preferences.endpoint,
      )
    : (providers.find((profile) => profile.settings.id === modelChoice?.providerId) ??
      providers.find((profile) => profile.has_key || !profile.key_required) ??
      providers[0]);
  const providerId = selected?.settings.id ?? "";
  const endpoint = selected?.endpoint ?? "";
  const ready = !!selected && (selected.has_key || !selected.key_required);
  const model =
    preferences?.model ??
    ((modelChoice?.providerId === providerId && modelChoice.model) ||
      selected?.settings.model ||
      "");
  const effort = preferences?.effort ?? effortChoice;
  const choices = (preferences ? (selected ? [selected] : []) : providers).map(({ settings }) => ({
    id: settings.id,
    name: settings.name,
    models: [
      ...new Set([
        settings.model,
        ...providerModels[settings.provider],
        ...settings.extra_models,
        ...(settings.id === providerId && model ? [model] : []),
      ]),
    ],
  }));
  const sendEnabled =
    initialized && ready && !readOnly && !busy && !proposal && !!model && !!message.trim();

  async function readSession(id: string) {
    setPermission("strict");
    await store.getState().select(id);
    if (store.getState().session?.summary.id === id) onPanelChange("chat");
  }

  return (
    <aside
      id="writing-assistant"
      aria-label={title}
      hidden={!visible}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        if (event.target instanceof Element && event.target.closest("dialog")) return;
        event.preventDefault();
        onClose();
      }}
      className={`min-h-0 w-[clamp(300px,31vw,420px)] shrink-0 flex-col border-l border-line bg-bg text-ink ${visible ? "flex" : "hidden"}`}
    >
      <header className="flex min-h-11 shrink-0 items-center gap-1 border-b border-line bg-panel/60 px-3">
        {panel === "chat" && (
          <button
            type="button"
            aria-label={t.backToHistory}
            title={t.backToHistory}
            className={iconButton}
            disabled={Boolean(approvalRequest)}
            onClick={() => onPanelChange("history")}
          >
            <ArrowLeft size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
        <h2
          className="min-w-0 flex-1 truncate pl-1 font-serif text-[16px] font-semibold"
          title={panel === "chat" ? (session?.summary.title ?? t.fresh) : title}
        >
          {panel === "chat" ? (session?.summary.title ?? t.fresh) : title}
        </h2>
        <button
          ref={closeButton}
          type="button"
          aria-label={t.close(title)}
          title={t.close(title)}
          className={iconButton}
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </header>

      {panel === "history" && (
        <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <h3 className="text-[12px] font-semibold text-ink-soft">{t.history}</h3>
            <button
              type="button"
              disabled={busy || readOnly}
              className={`${button} border-transparent bg-accent-soft text-accent`}
              onClick={() => {
                setPermission("strict");
                store.getState().start();
                onPanelChange("chat");
              }}
            >
              <Plus size={15} strokeWidth={1.7} aria-hidden="true" />
              {t.fresh}
            </button>
          </div>
          {!initialized && !error && (
            <p role="status" className="px-1 text-[12px] text-ink-soft">
              {t.historyLoading}
            </p>
          )}
          {initialized && !sessions.length && (
            <p className="mt-6 border-t border-line px-2 py-6 text-center text-[12px] text-ink-soft">
              {t.historyEmpty}
            </p>
          )}
          <ul className="divide-y divide-line">
            {sessions.map(({ id, title, updated_at }) => {
              const date = new Date(updated_at);
              return (
                <li key={id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void readSession(id)}
                    className="flex w-full items-center gap-2.5 rounded-sm px-2 py-2.5 text-left text-ink hover:bg-bg-subtle focus-visible:bg-bg-subtle disabled:opacity-60"
                  >
                    <MessageSquare
                      size={15}
                      strokeWidth={1.5}
                      className="shrink-0 text-ink-soft"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-[13px] font-medium"
                        title={title ?? t.untitled}
                      >
                        {title ?? t.untitled}
                      </span>
                      <time
                        dateTime={updated_at}
                        className="mt-0.5 block text-[11px] text-ink-soft"
                      >
                        {Number.isNaN(date.getTime()) ? updated_at : historyTime.format(date)}
                      </time>
                    </span>
                    <ChevronRight
                      size={14}
                      strokeWidth={1.5}
                      className="shrink-0 text-ink-soft"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
          {error && (
            <p role="alert" className="mt-2 text-[12px] text-danger">
              {error}
            </p>
          )}
          {!initialized && error && (
            <button
              type="button"
              className={`${button} mt-2`}
              onClick={() => void store.getState().initialize()}
            >
              {t.retryHistory}
            </button>
          )}
        </div>
      )}

      {panel === "chat" && (
        <>
          <div
            ref={output}
            onScroll={(event) => {
              const area = event.currentTarget;
              followOutput.current = area.scrollHeight - area.clientHeight - area.scrollTop < 48;
            }}
            className="selectable min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-5"
          >
            <div role="log" aria-label={t.output} aria-busy={busy} className="space-y-5">
              {!messages.length && !busy && (
                <div className="px-1 py-6">
                  <p className="mb-2 flex items-center gap-2 text-[12px] font-semibold text-accent">
                    <MessageSquare size={15} strokeWidth={1.5} aria-hidden="true" />
                    {title}
                  </p>
                  <p className="font-serif text-[21px] leading-snug">{t.noMessages}</p>
                  {ready && !readOnly && !message && (
                    <button
                      type="button"
                      onClick={() => {
                        setDrafts((previous) => ({ ...previous, [sessionId]: t.prompts[area] }));
                        composer.current?.focus();
                      }}
                      className="mt-4 w-full rounded-lg border border-line bg-bg-subtle px-3 py-2.5 text-left text-[13px] leading-5 text-ink-soft hover:border-accent/50 hover:text-accent"
                    >
                      {t.prompts[area]}
                    </button>
                  )}
                  <p className="mt-4 text-[12px] leading-5 text-ink-soft">
                    {area === "manuscript" ? t.manuscriptDataScope : t.dataScope}
                  </p>
                </div>
              )}
              <Messages
                entries={messages}
                assistantTitle={title}
                activeTool={reviewing ? null : activeTool}
                busy={busy}
                references={references}
              />
              {streaming && (
                <Message
                  entry={{ role: "assistant", content: streaming }}
                  assistantTitle={title}
                  references={references}
                />
              )}
            </div>
            {approvalRequest && (
              <section
                aria-label={t.pendingApproval}
                aria-live="polite"
                className="rounded-lg border border-line bg-bg-subtle p-3"
              >
                <h3 className="flex items-center gap-2 text-[13px] font-semibold">
                  <ShieldCheck size={15} className="text-accent" aria-hidden="true" />
                  {change ? t.proposal[change.kind] : t.tools[approvalRequest.tool]}
                  {fallback && (
                    <span className="ml-auto shrink-0 text-[11px] text-accent">
                      {t.reviewNeeded}
                    </span>
                  )}
                </h3>
                <p className="mt-2 rounded-sm bg-bg px-2 py-1.5 font-mono text-[12px] wrap-anywhere">
                  {approvalRequest.target}
                </p>
                {fallback && (
                  <p className="mt-2 border-l-2 border-accent/60 pl-2 text-[13px] leading-5 wrap-anywhere">
                    {fallback.reason}
                  </p>
                )}
                {change && (
                  <div className="mt-3 space-y-2">
                    <ChangePreview proposal={change} />
                  </div>
                )}
                <p className="mt-2 text-[12px] leading-5 text-ink-soft">
                  {approvalRequest.tool === "list_files" ||
                  approvalRequest.tool === "list_directory"
                    ? t.reviewList
                    : approvalRequest.tool === "read_file"
                      ? t.reviewRead
                      : approvalRequest.tool === "search_text"
                        ? t.reviewSearch
                        : approvalRequest.tool === "get_editor_context"
                          ? t.reviewEditor
                          : approvalRequest.tool === "run_command"
                            ? t.reviewShell
                            : change?.kind === "trash"
                              ? t.trashDescription
                              : change
                                ? t.reviewWrite
                                : t.reviewChange}
                </p>
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    className={button}
                    onClick={() => approvalRequest.decide(false)}
                  >
                    {t.deny}
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`h-8 rounded-sm px-3 text-[12px] text-white hover:opacity-90 disabled:opacity-50 ${change?.kind === "trash" ? "bg-danger" : "bg-accent"}`}
                    onClick={() => approvalRequest.decide(true)}
                  >
                    {change?.kind === "trash"
                      ? t.confirmTrash
                      : change?.kind === "create"
                        ? t.confirmCreate
                        : change
                          ? t.apply
                          : t.allowOnce}
                  </button>
                </div>
              </section>
            )}
            {proposal && (
              <Proposal
                key={proposal.id}
                proposal={proposal}
                disabled={busy}
                readOnly={readOnly}
                onDecide={(approval) =>
                  void store
                    .getState()
                    .decide(approval ? (proposal) => onApply(proposal, approval) : undefined)
                }
              />
            )}
            {busy && !approvalRequest && !streaming && (!activeTool || reviewing) && (
              <p role="status" className="flex items-center gap-2 text-[12px] text-ink-soft">
                <LoaderCircle
                  size={14}
                  className="text-accent motion-safe:animate-spin"
                  aria-hidden="true"
                />{" "}
                {reviewing && activeTool ? `${t.reviewing} · ${t.tools[activeTool]}` : t.working}
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="rounded-sm bg-danger/5 px-3 py-2 text-[12px] wrap-anywhere text-danger"
              >
                {error}
              </p>
            )}
          </div>

          <form
            className="shrink-0 space-y-2 border-t border-line bg-bg-subtle/55 px-3 pt-3 pb-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!sendEnabled) return;
              followOutput.current = true;
              void store
                .getState()
                .send(
                  message,
                  activePath,
                  { provider_id: providerId, endpoint, model, effort },
                  permission,
                  onApply,
                )
                .then((messageSaved) => {
                  if (messageSaved) return;
                  const current = store.getState();
                  // 会话创建或追加失败时保留原输入，不覆盖用户已经开始写的下一条。
                  const id = current.session?.summary.id ?? sessionId;
                  setDrafts((previous) =>
                    previous[id] ? previous : { ...previous, [id]: message },
                  );
                })
                .finally(() => {
                  setPermission("strict");
                });
              setDrafts((previous) => ({ ...previous, [sessionId]: "" }));
            }}
          >
            {(readOnly || !ready) && (
              <p className="selectable max-h-20 overflow-y-auto px-1 text-[12px] wrap-anywhere text-ink-soft">
                {readOnly
                  ? t.readOnlyHistory
                  : preferences && !selected
                    ? t.endpointChanged
                    : configError || (providers.length ? t.setup : t.noModels)}
              </p>
            )}
            {proposal && (
              <p role="status" className="px-1 text-[12px] text-accent">
                {t.pendingHint}
              </p>
            )}
            <div className="rounded-lg border border-line bg-bg transition-colors focus-within:border-accent/70 focus-within:ring-2 focus-within:ring-accent/10">
              <textarea
                ref={composer}
                aria-label={t.input}
                aria-keyshortcuts="Control+Enter"
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat)
                    return;
                  if (event.key === "Enter" && event.ctrlKey && sendEnabled) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={t.inputPlaceholder}
                value={message}
                maxLength={16000}
                rows={2}
                disabled={readOnly}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setDrafts((previous) => ({ ...previous, [sessionId]: value }));
                }}
                title={area === "manuscript" ? t.manuscriptDataScope : t.dataScope}
                className="block min-h-18 max-h-[min(26vh,176px)] w-full resize-none [field-sizing:content] bg-transparent px-3.5 pt-3 pb-2 text-[14px] leading-6 text-ink outline-none placeholder:text-ink-soft"
              />
              <div className="@container/composer relative flex items-center justify-between gap-1 px-2 pb-2">
                <ComposerOptions
                  groups={choices}
                  providerId={providerId}
                  model={model}
                  effort={effort}
                  disabled={busy || readOnly}
                  onModel={(id, name) => {
                    if (session) void store.getState().options(name, effort);
                    else setModelChoice({ providerId: id, model: name });
                  }}
                  onEffort={(value) => {
                    if (session) void store.getState().options(model, value);
                    else setEffortChoice(value);
                  }}
                />
                <PermissionSelect
                  value={permission}
                  disabled={busy || readOnly || Boolean(proposal)}
                  onSelect={setPermission}
                />
                {busy && !approvalRequest ? (
                  <button
                    type="button"
                    aria-label={t.stop}
                    title={t.stop}
                    onClick={() => store.getState().stop()}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-danger text-white transition-colors hover:opacity-90"
                  >
                    <Square size={13} fill="currentColor" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    aria-label={t.send}
                    title={t.sendShortcut}
                    disabled={!sendEnabled}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-colors hover:opacity-90 disabled:bg-bg-muted disabled:text-ink-soft"
                  >
                    <ArrowUp size={17} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
            {activePath && (
              <span
                title={activePath}
                className="flex min-w-0 flex-1 items-center justify-end gap-1.5 pr-1 text-[12px] text-ink-soft"
              >
                <FileText size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{activePath.split("/").at(-1)}</span>
              </span>
            )}
          </form>
        </>
      )}
    </aside>
  );
}

function Messages({
  entries,
  assistantTitle,
  activeTool,
  busy,
  references,
}: {
  entries: AgentMessage[];
  assistantTitle: string;
  activeTool: ToolName | null;
  busy: boolean;
  references: ReferenceView;
}) {
  const groups: { index: number; entries: AgentMessage[] }[] = [];
  let lastQuestion = -1;
  for (const [index, entry] of entries.entries()) {
    if (entry.role === "user") lastQuestion = index;
    const previous = groups.at(-1);
    if (entry.role === "notice" && previous?.entries[0]?.role === "notice") {
      previous.entries.push(entry);
    } else {
      groups.push({ index, entries: [entry] });
    }
  }
  const lastGroup = groups.at(-1);
  const activeInLastGroup = lastGroup?.entries[0]?.role === "notice";

  return (
    <>
      {groups.map((group) => {
        const entry = group.entries[0];
        if (!entry) return null;
        if (entry.role !== "notice")
          return (
            <Message
              key={group.index}
              entry={entry}
              assistantTitle={assistantTitle}
              references={references}
            />
          );
        return (
          <ToolActivity
            key={group.index}
            entries={group.entries}
            activeTool={group === lastGroup ? activeTool : null}
            references={references}
            expanded={group === lastGroup || (busy && group.index > lastQuestion)}
          />
        );
      })}
      {activeTool && !activeInLastGroup && (
        <ToolActivity entries={[]} activeTool={activeTool} expanded references={references} />
      )}
    </>
  );
}

function ToolActivity({
  entries,
  activeTool,
  expanded,
  references,
}: {
  entries: AgentMessage[];
  activeTool: ToolName | null;
  expanded: boolean;
  references: ReferenceView;
}) {
  return (
    <details
      open={expanded}
      className="group rounded-lg border border-line bg-bg-subtle/45 text-ink-soft"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2.5 text-[12px] font-semibold text-ink hover:bg-bg-muted [&::-webkit-details-marker]:hidden">
        <ListChecks size={15} className="text-accent" aria-hidden="true" />
        {t.toolActivity}
        <span className="ml-auto flex items-center gap-2 font-normal text-ink-soft">
          {activeTool ? t.toolRunning : t.toolActivityCount(entries.length)}
          <ChevronDown
            size={13}
            className="transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </span>
      </summary>
      <ol className="mx-3 mb-3 ml-[19px] space-y-2 border-l border-line pl-3 text-[12px] leading-5">
        {entries.map(({ content }, index) => (
          <li key={index} className="wrap-anywhere">
            <MessageMarkdown content={content} references={references} />
          </li>
        ))}
        {activeTool && (
          <li role="status" className="flex items-center gap-1.5 font-medium text-accent">
            <LoaderCircle
              size={13}
              className="shrink-0 motion-safe:animate-spin"
              aria-hidden="true"
            />
            {t.tools[activeTool]} · {t.toolRunning}
          </li>
        )}
      </ol>
    </details>
  );
}

function Message({
  entry,
  assistantTitle,
  references,
}: {
  entry: AgentMessage;
  assistantTitle: string;
  references: ReferenceView;
}) {
  return (
    <article
      className={
        entry.role === "user"
          ? "ml-auto w-fit max-w-[94%] rounded-lg rounded-br-sm bg-accent-soft px-3.5 py-2.5"
          : "px-1"
      }
    >
      <h3
        className={
          entry.role === "user" ? "sr-only" : "mb-1.5 text-[12px] font-semibold text-accent"
        }
      >
        {entry.role === "user" ? t.user : assistantTitle}
      </h3>
      <div className="text-[14px] leading-6">
        {entry.role === "user" ? (
          <p className="wrap-anywhere whitespace-pre-wrap">{entry.content}</p>
        ) : (
          <MessageMarkdown content={entry.content} references={references} />
        )}
      </div>
    </article>
  );
}

function ChangePreview({
  proposal,
}: {
  proposal: Pick<AgentChange, "kind" | "before" | "after" | "diff">;
}) {
  if (proposal.diff) {
    return (
      <div className="min-w-0">
        <p className="mb-1 text-[11px] text-ink-soft">{t.diff}</p>
        <pre
          tabIndex={0}
          aria-label={t.diff}
          className="max-h-48 overflow-auto rounded-sm border border-line bg-bg p-2 font-mono text-[12px] break-words whitespace-pre-wrap"
        >
          {proposal.diff}
        </pre>
      </div>
    );
  }
  return (
    <>
      {[
        { label: t.before, text: proposal.before },
        { label: proposal.kind === "create" ? t.creationContent : t.after, text: proposal.after },
      ].map(
        ({ label, text }) =>
          text !== null && (
            <div key={label} className="min-w-0">
              <p className="mb-1 text-[11px] text-ink-soft">{label}</p>
              <pre
                tabIndex={0}
                aria-label={label}
                className="max-h-36 overflow-auto rounded-sm border border-line bg-bg p-2 text-[12px] break-words whitespace-pre-wrap"
              >
                {text || t.emptyDocument}
              </pre>
            </div>
          ),
      )}
    </>
  );
}

function Proposal({
  proposal,
  disabled,
  readOnly,
  onDecide,
}: {
  proposal: AgentChange;
  disabled: boolean;
  readOnly: boolean;
  onDecide: (approval?: AgentApproval) => void;
}) {
  const title = t.proposal[proposal.kind];
  const titleId = useId();
  const trashDialog = useRef<HTMLDialogElement>(null);
  const isTrash = proposal.kind === "trash";
  return (
    <section
      aria-label={title}
      className="space-y-3 rounded-lg border border-line bg-bg-subtle/60 px-3.5 py-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-serif text-[16px] font-semibold">{title}</h3>
          <p className="mt-1 text-[12px] wrap-anywhere text-ink-soft">{proposal.path}</p>
        </div>
        <span className="shrink-0 rounded-full bg-accent-soft px-2 py-1 text-[11px] font-semibold text-accent">
          {t.pendingApproval}
        </span>
      </div>
      <ChangePreview proposal={proposal} />
      <div className="flex justify-end gap-2">
        <button type="button" disabled={disabled} onClick={() => onDecide()} className={button}>
          {t.discard}
        </button>
        {isTrash ? (
          <button
            type="button"
            disabled={disabled || readOnly}
            onClick={() => trashDialog.current?.showModal()}
            className={button}
          >
            {t.reviewTrash}
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled || readOnly}
            onClick={() => onDecide({ kind: "write" })}
            className="h-8 rounded-sm bg-accent px-2.5 text-[12px] text-white hover:opacity-90 disabled:opacity-50"
          >
            {proposal.kind === "create" ? t.confirmCreate : t.apply}
          </button>
        )}
      </div>
      {isTrash && (
        <dialog
          ref={trashDialog}
          aria-labelledby={titleId}
          className="m-auto w-[calc(100%_-_3rem)] max-w-[460px] rounded-[10px] border border-line bg-bg p-6 text-ink shadow-pop backdrop:bg-ink/35"
        >
          <h4 id={titleId} className="text-[15px] font-semibold">
            {t.confirmTrash}
          </h4>
          <p className="mt-2 text-[12px] text-ink-soft">{t.trashDescription}</p>
          <p className="mt-2 rounded-sm bg-bg-subtle px-3 py-2 text-[12px] break-all">
            {proposal.path}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => trashDialog.current?.close()} className={button}>
              {t.cancelTrash}
            </button>
            <button
              type="button"
              disabled={disabled || readOnly}
              onClick={() => {
                trashDialog.current?.close();
                onDecide({ kind: "trash", confirmed_path: proposal.path });
              }}
              className="h-8 rounded-sm bg-danger px-3 text-[12px] text-white enabled:hover:opacity-90 disabled:opacity-50"
            >
              {t.confirmTrash}
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}

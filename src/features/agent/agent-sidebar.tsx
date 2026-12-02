import { ArrowLeft, ChevronRight, MessageSquare, Plus, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { zhCN } from "../../i18n/zh-CN";
import {
  getAgentSettings,
  type AgentEdit,
  type AgentEffort,
  type AgentMessage,
  type AgentSettingsStatus,
} from "../../ipc/client";
import { ComposerOptions } from "./composer-options";
import { agentSettingsChanged, createAgentStore, providerModels } from "./store";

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
  panel,
  activePath,
  readOnly,
  onPanelChange,
  onApply,
  onClose,
}: {
  workId: string;
  panel: Panel | "closed";
  activePath: string | null;
  readOnly: boolean;
  onPanelChange: (panel: Panel) => void;
  onApply: (proposal: AgentEdit) => Promise<void>;
  onClose: () => void;
}) {
  const [store] = useState(() => createAgentStore(workId));
  const { session, sessions, proposals, progress, streaming, initialized, busy, error } =
    useStore(store);
  const [providers, setProviders] = useState<AgentSettingsStatus[]>([]);
  const [configError, setConfigError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [modelChoice, setModelChoice] = useState<{ providerId: string; model: string }>();
  const [effortChoice, setEffortChoice] = useState<AgentEffort>("default");
  const output = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);
  const sessionId = session?.summary.id ?? "";
  const proposal = proposals[sessionId];
  const message = drafts[sessionId] ?? "";
  const preferences = session?.preferences;
  const messages = [...(session?.messages ?? []), ...progress];
  const visible = panel !== "closed";

  useEffect(() => store.getState().reset, [store]);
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
    const area = output.current;
    if (area && followOutput.current) area.scrollTop = area.scrollHeight;
  }, [session?.messages, progress, streaming, proposal, busy, error, panel]);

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
    await store.getState().select(id);
    if (store.getState().session?.summary.id === id) onPanelChange("chat");
  }

  return (
    <aside
      id="writing-assistant"
      aria-label={t.title}
      hidden={!visible}
      onKeyDown={(event) => event.stopPropagation()}
      className={`min-h-0 w-[clamp(300px,31vw,420px)] shrink-0 flex-col border-l border-line bg-bg text-ink ${visible ? "flex" : "hidden"}`}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2.5">
        {panel === "chat" && (
          <button
            type="button"
            aria-label={t.backToHistory}
            title={t.backToHistory}
            className={iconButton}
            onClick={() => onPanelChange("history")}
          >
            <ArrowLeft size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
        <h2
          className="min-w-0 flex-1 truncate text-[13px] font-semibold"
          title={panel === "chat" ? (session?.summary.title ?? t.fresh) : t.title}
        >
          {panel === "chat" ? (session?.summary.title ?? t.fresh) : t.title}
        </h2>
        <button type="button" aria-label={t.close} className={iconButton} onClick={onClose}>
          <X size={16} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </header>

      {panel === "history" && (
        <div className="min-h-0 flex-1 overflow-auto px-3 py-3">
          <div className="mb-3 flex items-center justify-between gap-2 px-1">
            <h3 className="font-serif text-[15px] font-semibold">{t.history}</h3>
            <button
              type="button"
              disabled={busy || readOnly}
              className={`${button} border-transparent bg-accent-soft text-accent`}
              onClick={() => {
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
            <p className="rounded-[8px] bg-bg-subtle px-3 py-4 text-[12px] text-ink-soft">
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
            className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
          >
            <div role="log" aria-label={t.output} className="space-y-3">
              {!messages.length && !busy && (
                <p className="px-2 py-3 text-[12px] text-ink-soft">{t.noMessages}</p>
              )}
              {messages.map((entry, index) => (
                <Message key={index} entry={entry} />
              ))}
              {streaming && <Message entry={{ role: "assistant", content: streaming }} />}
            </div>
            {proposal && (
              <Proposal
                proposal={proposal}
                disabled={busy}
                readOnly={readOnly}
                onDecide={(apply) => void store.getState().decide(apply ? onApply : undefined)}
              />
            )}
            {busy && !streaming && (
              <p role="status" className="text-[12px] text-ink-soft">
                {t.working}
              </p>
            )}
            {error && (
              <p role="alert" className="text-[12px] text-danger">
                {error}
              </p>
            )}
          </div>

          <form
            className="shrink-0 space-y-2 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!sendEnabled) return;
              followOutput.current = true;
              void store
                .getState()
                .send(message, activePath, { provider_id: providerId, endpoint, model, effort });
              setDrafts((previous) => ({ ...previous, [sessionId]: "" }));
            }}
          >
            {(readOnly || !ready) && (
              <p className="px-1 text-[11px] text-ink-soft">
                {readOnly
                  ? t.readOnlyHistory
                  : preferences && !selected
                    ? t.endpointChanged
                    : configError || (providers.length ? t.setup : t.noModels)}
              </p>
            )}
            <div className="rounded-[8px] border border-line bg-bg-subtle/70 focus-within:border-accent/50">
              <textarea
                aria-label={t.input}
                placeholder={t.input}
                value={message}
                maxLength={16000}
                rows={3}
                disabled={readOnly}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setDrafts((previous) => ({ ...previous, [sessionId]: value }));
                }}
                title={t.dataScope}
                className="block max-h-40 w-full resize-y bg-transparent px-3 py-2.5 text-[13px] text-ink outline-none"
              />
              <div className="flex items-center justify-between gap-1.5 px-2 pb-2">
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
                <button
                  type="submit"
                  aria-label={t.send}
                  title={t.send}
                  disabled={!sendEnabled}
                  className="grid size-8 shrink-0 place-items-center rounded-sm bg-accent text-white hover:opacity-90 disabled:opacity-40"
                >
                  <Send size={15} strokeWidth={1.7} aria-hidden="true" />
                </button>
              </div>
            </div>
          </form>
        </>
      )}
    </aside>
  );
}

function Message({ entry }: { entry: AgentMessage }) {
  if (entry.role === "notice")
    return <p className="text-[11px] break-words text-ink-soft">{entry.content}</p>;
  return (
    <article
      className={`rounded-[8px] px-3 py-2 ${entry.role === "user" ? "ml-5 bg-accent-soft" : "bg-bg-subtle"}`}
    >
      <h3 className="mb-1 text-[11px] font-semibold text-ink-soft">
        {entry.role === "user" ? t.user : t.title}
      </h3>
      <p className="text-[13px] break-words whitespace-pre-wrap">{entry.content}</p>
    </article>
  );
}

function Proposal({
  proposal,
  disabled,
  readOnly,
  onDecide,
}: {
  proposal: AgentEdit;
  disabled: boolean;
  readOnly: boolean;
  onDecide: (apply: boolean) => void;
}) {
  return (
    <section aria-label={t.proposal} className="space-y-2 rounded-[8px] border border-line p-3">
      <h3 className="text-[12px] font-semibold break-words">
        {t.proposal} · {proposal.path}
      </h3>
      {[
        { label: t.before, text: proposal.before },
        { label: t.after, text: proposal.after },
      ].map(({ label, text }) => (
        <div key={label} className="min-w-0">
          <p className="mb-1 text-[11px] text-ink-soft">{label}</p>
          <pre
            tabIndex={0}
            aria-label={label}
            className="max-h-44 overflow-auto rounded-sm bg-bg-subtle p-2 text-[12px] break-words whitespace-pre-wrap"
          >
            {text}
          </pre>
        </div>
      ))}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onDecide(false)}
          className={button}
        >
          {t.discard}
        </button>
        <button
          type="button"
          disabled={disabled || readOnly}
          onClick={() => onDecide(true)}
          className="h-7 rounded-sm bg-accent px-2.5 text-[12px] text-white disabled:opacity-50"
        >
          {t.apply}
        </button>
      </div>
    </section>
  );
}

import { ConfirmButton } from "./confirm-button";
import { CheckCircle2, Globe, KeyRound, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentWebSearch,
  clearSearchKey,
  getWebSearchSettings,
  saveWebSearchKey,
  saveWebSearchSettings,
  type AgentWebSearchProvider,
  type AgentWebSearchResult,
  type AgentWebSearchSettings,
  type AgentWebSearchSettingsStatus,
} from "../../ipc/client";

const t = zhCN.settings;
const control =
  "h-9 w-full min-w-0 rounded-sm border border-line bg-panel/50 px-3 text-[13px] text-ink transition-colors hover:border-ink-faint/60 focus:border-accent focus:bg-bg aria-invalid:border-danger disabled:opacity-60";
const label = "grid min-w-0 gap-2 text-[12px] font-medium text-ink-soft";
const button =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-line px-3 text-[12px] hover:bg-bg-muted disabled:opacity-50";
const primary =
  "h-9 rounded-sm bg-accent px-3 text-[12px] text-white enabled:hover:opacity-90 disabled:opacity-50";

const defaultWebSettings: AgentWebSearchSettings = {
  enabled: false,
  provider: "duck_duck_go",
  endpoint: "",
  max_results: 5,
  timeout_seconds: 15,
};

export function WebSearchSettings({ groupId }: { groupId: string }) {
  const [status, setStatus] = useState<AgentWebSearchSettingsStatus | null>(null);
  const [draft, setDraft] = useState<AgentWebSearchSettings>(defaultWebSettings);
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<"save" | "key" | "test" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [testOutput, setTestOutput] = useState<AgentWebSearchResult | null>(null);
  const keyInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void getWebSearchSettings().then(
      (loaded) => {
        if (!active) return;
        setLoading(false);
        setStatus(loaded);
        setDraft(loaded.settings);
      },
      (err: unknown) => {
        if (!active) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : t.webSearchLoadFailed);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  const changed =
    !!status &&
    (draft.enabled !== status.settings.enabled ||
      draft.provider !== status.settings.provider ||
      draft.endpoint.trim() !== status.settings.endpoint ||
      draft.max_results !== status.settings.max_results ||
      draft.timeout_seconds !== status.settings.timeout_seconds);

  const [savedTarget, setSavedTarget] = useState("");
  const target = draft.provider + ":" + draft.endpoint.trim();
  const needsKey = draft.provider !== "duck_duck_go";
  const sameKeyTarget =
    status?.settings.provider === draft.provider &&
    (draft.provider !== "custom" || status.settings.endpoint === draft.endpoint.trim());
  const hasKey = savedTarget === target || (sameKeyTarget && Boolean(status?.has_key));

  async function runAction(
    kind: NonNullable<typeof working>,
    fallback: string,
    fn: () => Promise<void>,
  ) {
    if (working) return;
    setWorking(kind);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setWorking(null);
    }
  }

  function handleSaveKey() {
    const field = keyInput.current;
    if (working || !field || !field.reportValidity()) return;
    const value = field.value;
    field.value = "";
    void runAction("key", t.credentialFailed, async () => {
      await saveWebSearchKey(draft.provider, draft.endpoint.trim(), value);
      setSavedTarget(target);
      const refreshed = await getWebSearchSettings();
      setStatus(refreshed);
      setNotice(t.credentialSaved);
    });
  }

  function handleSaveSettings() {
    void runAction("save", t.webSearchLoadFailed, async () => {
      const saved = await saveWebSearchSettings({
        ...draft,
        endpoint: draft.provider === "custom" ? draft.endpoint.trim() : "",
        max_results: Math.min(10, Math.max(1, draft.max_results)),
        timeout_seconds: Math.min(60, Math.max(5, draft.timeout_seconds)),
      });
      setStatus(saved);
      setDraft(saved.settings);
      setNotice(t.webSearchSaved);
    });
  }

  function handleTestSearch() {
    setTestOutput(null);
    void runAction("test", t.webSearchTestFailed, async () => {
      const res = await agentWebSearch(null, t.webSearchTestQuery, 3);
      setTestOutput(res);
      setNotice(t.webSearchTestOk(res.items.length));
    });
  }

  if (loading) {
    return (
      <p role="status" className="text-ink-soft">
        {t.loading}
      </p>
    );
  }

  if (!status)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-danger">
          {error}
        </p>
        <button
          className={button}
          onClick={() => {
            setLoading(true);
            setError("");
            retry((n) => n + 1);
          }}
        >
          {zhCN.workFolders.retry}
        </button>
      </div>
    );
  return (
    <div
      data-unsaved={changed}
      data-settings-busy={!!working}
      id={`${groupId}-web-search`}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-1 pt-2 pb-4">
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-bg-subtle/60 px-3.5 py-3">
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={!!working}
            onChange={(event) => setDraft({ ...draft, enabled: event.currentTarget.checked })}
            className="mt-1 size-4 accent-accent"
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
              <Globe size={14} className="text-accent" aria-hidden="true" />
              {t.webSearchEnabled}
            </span>
            <span className="mt-1 block text-[12px] leading-5 text-ink-soft">
              {t.webSearchEnabledHint}
            </span>
          </span>
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className={label}>
            {t.webSearchProvider}
            <select
              className={control}
              value={draft.provider}
              disabled={!!working}
              onChange={(event) => {
                if (keyInput.current) keyInput.current.value = "";
                setTestOutput(null);
                setDraft({
                  ...draft,
                  endpoint: "",
                  provider: event.currentTarget.value as AgentWebSearchProvider,
                });
              }}
            >
              {(Object.keys(t.webSearchProviders) as AgentWebSearchProvider[]).map((id) => (
                <option key={id} value={id}>
                  {t.webSearchProviders[id]}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className={label}>
              {t.webSearchMaxResults}
              <input
                type="number"
                min={1}
                max={10}
                disabled={!!working}
                className={control}
                value={draft.max_results}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    max_results: Number(event.currentTarget.value) || 5,
                  })
                }
              />
            </label>
            <label className={label}>
              {t.webSearchTimeout}
              <input
                type="number"
                min={5}
                max={60}
                disabled={!!working}
                className={control}
                value={draft.timeout_seconds}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    timeout_seconds: Number(event.currentTarget.value) || 15,
                  })
                }
              />
            </label>
          </div>
        </div>

        {draft.provider === "custom" && (
          <label className={label}>
            {t.webSearchEndpoint}
            <input
              type="url"
              className={control}
              maxLength={256}
              disabled={!!working}
              value={draft.endpoint}
              placeholder={t.webSearchEndpointPlaceholder}
              onChange={(event) => {
                if (keyInput.current) keyInput.current.value = "";
                setNotice("");
                setTestOutput(null);
                setDraft({ ...draft, endpoint: event.currentTarget.value });
              }}
            />
          </label>
        )}

        <div className="space-y-2.5 border-t border-line pt-4">
          {needsKey ? (
            <>
              <div className="flex flex-wrap items-end gap-2">
                <label className={`${label} flex-1`}>
                  <span className="flex items-center gap-1.5">
                    <KeyRound size={13} aria-hidden="true" />
                    {t.webSearchKeyLabel}
                  </span>
                  <input
                    ref={keyInput}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={1024}
                    required
                    disabled={!!working}
                    className={control}
                    placeholder={hasKey ? t.credentialReplacePlaceholder : t.credentialPlaceholder}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        handleSaveKey();
                      }
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={!!working}
                  onClick={handleSaveKey}
                  className={button}
                >
                  {working === "key" ? t.saving : t.saveKey}
                </button>
                {hasKey && (
                  <ConfirmButton
                    className={button}
                    disabled={!!working}
                    title={t.clearKey}
                    prompt={t.keyConfirm}
                    onConfirm={() => {
                      if (keyInput.current) keyInput.current.value = "";
                      void runAction("key", t.credentialFailed, async () => {
                        await clearSearchKey(draft.provider, draft.endpoint.trim());
                        setSavedTarget("");
                        setStatus(await getWebSearchSettings());
                        setNotice(t.cleared);
                        setTestOutput(null);
                      });
                    }}
                  />
                )}
              </div>
              <p
                aria-label={t.webSearchKeyStatus}
                className="flex items-center gap-1.5 text-[12px] text-ink-soft"
              >
                {hasKey && <CheckCircle2 size={14} className="text-ok" aria-hidden="true" />}
                {hasKey
                  ? t.credentialSet
                  : draft.provider === "custom"
                    ? t.webSearchKeyOptional
                    : t.credentialMissing}
              </p>
            </>
          ) : (
            <p className="text-[12px] text-ink-soft">{t.webSearchKeyNotRequired}</p>
          )}
        </div>

        {testOutput && (
          <div className="space-y-2 rounded-lg border border-line bg-bg-subtle/40 p-3">
            <p className="text-[12px] font-semibold text-ink">
              {t.webSearchTestOk(testOutput.items.length)}
            </p>
            {testOutput.items.length > 0 && (
              <ul className="space-y-1.5 text-[12px]">
                {testOutput.items.map((item) => (
                  <li key={item.url} className="rounded-sm border border-line/70 bg-bg px-2.5 py-2">
                    <p className="font-medium text-ink">{item.title}</p>
                    <p className="truncate font-mono text-[11px] text-accent">{item.url}</p>
                    {item.snippet && (
                      <p className="mt-1 line-clamp-2 text-[11.5px] text-ink-soft">
                        {item.snippet}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="mx-1 shrink-0 space-y-2 border-t border-line pt-4">
        {notice && (
          <p role="status" className="text-[12px] text-ok">
            {notice}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="selectable max-h-16 overflow-auto text-[12px] wrap-anywhere text-danger"
          >
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button
            className={button}
            disabled={!!working}
            onClick={() => {
              if (keyInput.current) keyInput.current.value = "";
              setDraft(defaultWebSettings);
              setTestOutput(null);
              setNotice("");
              setError("");
            }}
          >
            {t.reset}
          </button>
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-soft">
            {changed ? t.unsaved : t.webSearchTestIdle}
          </span>
          <button
            type="button"
            disabled={!!working || changed || (status?.key_required && !status.has_key)}
            onClick={handleTestSearch}
            className={button}
          >
            <Search size={13} aria-hidden="true" />
            {working === "test" ? t.webSearchTesting : t.webSearchTest}
          </button>
          <button
            type="button"
            disabled={!!working || !changed}
            onClick={handleSaveSettings}
            className={primary}
          >
            {working === "save" ? t.saving : t.webSearchSave}
          </button>
        </div>
      </div>
    </div>
  );
}

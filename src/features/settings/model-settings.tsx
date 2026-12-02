import { Download, Plus, Server, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import {
  defaultAgentAdvanced,
  discoverAgentModels,
  getAgentSettings,
  saveAgentKey,
  saveAgentSettings,
  testAgentConnection,
  type AgentSettings,
  type AgentSettingsStatus,
} from "../../ipc/client";
import { agentSettingsChanged, providerModels } from "../agent/store";

const t = zhCN.settings;
const tabs = { provider: t.providerTab, models: t.modelsTab, advanced: t.advancedTab };
const control =
  "h-9 w-full min-w-0 rounded-sm border border-line bg-bg px-2.5 text-[13px] text-ink disabled:opacity-60";
const label = "grid min-w-0 gap-1.5 text-[12px] text-ink-soft";
const button =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-line px-3 text-[12px] hover:bg-bg-muted disabled:opacity-50";
const primary = "h-9 rounded-sm bg-accent px-3 text-[12px] text-white disabled:opacity-50";
type Tab = keyof typeof tabs;
type Advanced = AgentSettings["advanced"];
const advancedValues = (value: Advanced) => ({
  temperature: value.temperature?.toString() ?? "",
  max_output_tokens: value.max_output_tokens?.toString() ?? "",
  timeout_seconds: value.timeout_seconds.toString(),
});

export function ModelSettings({ groupId }: { groupId: string }) {
  const [profiles, setProfiles] = useState<{ id: string; status: AgentSettingsStatus | null }[]>(
    [],
  );
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    void getAgentSettings().then(
      (saved) => {
        if (!current) return;
        setProfiles(saved.map((status) => ({ id: status.settings.id, status })));
        setSelected(saved[0]?.settings.id ?? "");
      },
      (err: unknown) => {
        if (current) setError(err instanceof Error ? err.message : t.loadModelFailed);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  function addProvider() {
    const id = crypto.randomUUID();
    setProfiles((previous) => [...previous, { id, status: null }]);
    setSelected(id);
  }

  return (
    <div className="grid min-w-0 gap-5 sm:grid-cols-[144px_minmax(0,1fr)]">
      <nav aria-label={t.providers} className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <h4 className="text-[12px] font-semibold text-ink-soft">{t.providers}</h4>
          <button
            type="button"
            onClick={addProvider}
            aria-label={t.addProvider}
            title={t.addProvider}
            className="grid size-8 place-items-center rounded-sm border border-line bg-bg text-accent hover:bg-accent-soft"
          >
            <Plus aria-hidden="true" size={16} />
          </button>
        </div>
        <ul className="max-h-72 space-y-1 overflow-auto">
          {profiles.map(({ id, status }) => (
            <li key={id}>
              <button
                type="button"
                aria-current={id === selected ? "page" : undefined}
                aria-controls={`${groupId}-${id}`}
                onClick={() => setSelected(id)}
                title={status?.settings.name ?? t.newProvider}
                className="flex w-full items-center gap-2 rounded-sm px-2.5 py-2 text-left text-[12px] text-ink hover:bg-bg-muted aria-[current=page]:bg-accent-soft aria-[current=page]:font-medium aria-[current=page]:text-accent"
              >
                <Server size={14} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{status?.settings.name ?? t.newProvider}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0">
        {error && (
          <p role="alert" className="text-[12px] text-danger">
            {error}
          </p>
        )}
        {profiles.map(({ id, status }) => (
          <div key={id} id={`${groupId}-${id}`} data-provider-panel hidden={selected !== id}>
            <ProviderSettings
              groupId={`${groupId}-${id}`}
              profileId={id}
              initial={status}
              onSave={(updated) =>
                setProfiles((previous) =>
                  previous.map((profile) =>
                    profile.id === id ? { id, status: updated } : profile,
                  ),
                )
              }
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function ProviderSettings({
  groupId,
  profileId,
  initial,
  onSave,
}: {
  groupId: string;
  profileId: string;
  initial: AgentSettingsStatus | null;
  onSave: (status: AgentSettingsStatus) => void;
}) {
  const [tab, setTab] = useState<Tab>("provider");
  const [status, setStatus] = useState(initial);
  const [draft, setDraft] = useState<Omit<AgentSettings, "advanced">>(
    initial?.settings ?? {
      id: profileId,
      name: "",
      provider: "compatible",
      base_url: "",
      model: "",
      extra_models: [],
    },
  );
  const [advanced, setAdvanced] = useState(() =>
    advancedValues(initial?.settings.advanced ?? defaultAgentAdvanced),
  );
  const [catalog, setCatalog] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [manualModel, setManualModel] = useState("");
  const [credential, setCredential] = useState<{ target: string; hasKey: boolean } | null>(null);
  const [working, setWorking] = useState<"save" | "key" | "discover" | "test" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<{ ok: boolean; text: string } | null>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const endpointInput = useRef<HTMLInputElement>(null);
  const baseUrl = draft.base_url.trim();
  const endpoint =
    draft.provider === "deep_seek"
      ? "https://api.deepseek.com"
      : draft.provider === "open_ai"
        ? "https://api.openai.com/v1"
        : draft.base_url;
  const target = `${draft.provider}:${baseUrl}`;
  const sameEndpoint =
    status?.settings.provider === draft.provider && status.settings.base_url === baseUrl;
  const hasKey = credential?.target === target ? credential.hasKey : sameEndpoint && status.has_key;
  const settings = status?.settings;
  const previousAdvanced = advancedValues(settings?.advanced ?? defaultAgentAdvanced);
  const changed =
    !sameEndpoint ||
    draft.name !== settings?.name ||
    draft.model !== settings?.model ||
    draft.extra_models.join("\n") !== settings?.extra_models.join("\n") ||
    advanced.temperature !== previousAdvanced.temperature ||
    advanced.max_output_tokens !== previousAdvanced.max_output_tokens ||
    advanced.timeout_seconds !== previousAdvanced.timeout_seconds;
  const knownModels = [
    ...new Set(
      [draft.model, ...draft.extra_models, ...providerModels[draft.provider]].filter(Boolean),
    ),
  ];
  const matches = catalog?.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const field = keyInput.current;
    const dialog = field?.closest("dialog");
    function clearField() {
      if (field) field.value = "";
    }
    dialog?.addEventListener("close", clearField);
    return () => {
      clearField();
      dialog?.removeEventListener("close", clearField);
    };
  }, []);

  async function act(
    kind: NonNullable<typeof working>,
    fallback: string,
    task: () => Promise<void>,
  ) {
    if (working) return;
    setWorking(kind);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setWorking(null);
    }
  }

  function changeEndpoint(next: Omit<AgentSettings, "advanced">) {
    if (keyInput.current) keyInput.current.value = "";
    setDraft(next);
    setCatalog(null);
    setQuery("");
    setManualModel("");
    setConnection(null);
    setError("");
    setNotice("");
  }

  function saveKey() {
    const field = keyInput.current;
    if (working || !field || !endpointInput.current?.reportValidity() || !field.reportValidity())
      return;
    const key = field.value;
    field.value = "";
    setConnection(null);
    void act("key", t.credentialFailed, async () => {
      const saved = await saveAgentKey(profileId, draft.provider, baseUrl, key);
      setCredential({ target, hasKey: saved.has_key });
      setStatus((previous) =>
        previous?.endpoint === saved.endpoint ? { ...previous, has_key: saved.has_key } : previous,
      );
      setNotice(t.credentialSaved);
      window.dispatchEvent(new Event(agentSettingsChanged));
    });
  }

  function saveConfiguration() {
    if (!draft.name.trim()) {
      setTab("provider");
      setError(t.providerNameRequired);
      return;
    }
    if (!endpoint.trim()) {
      setTab("provider");
      setError(t.invalidEndpoint);
      return;
    }
    if (!draft.model.trim()) {
      setTab("models");
      setError(t.modelRequired);
      return;
    }
    const options = {
      temperature: advanced.temperature === "" ? null : Number(advanced.temperature),
      max_output_tokens:
        advanced.max_output_tokens === "" ? null : Number(advanced.max_output_tokens),
      timeout_seconds: Number(advanced.timeout_seconds),
    };
    if (
      (options.temperature !== null && !(options.temperature >= 0 && options.temperature <= 2)) ||
      (options.max_output_tokens !== null &&
        (!Number.isInteger(options.max_output_tokens) ||
          options.max_output_tokens < 1 ||
          options.max_output_tokens > 1_000_000)) ||
      !Number.isInteger(options.timeout_seconds) ||
      options.timeout_seconds < 10 ||
      options.timeout_seconds > 600
    ) {
      setTab("advanced");
      setError(t.invalidAdvanced);
      return;
    }
    void act("save", t.loadModelFailed, async () => {
      const loaded = await saveAgentSettings({ ...draft, advanced: options });
      setStatus(loaded);
      setDraft(loaded.settings);
      setAdvanced(advancedValues(loaded.settings.advanced));
      setCredential(null);
      setConnection(null);
      setNotice(t.modelSaved);
      onSave(loaded);
      window.dispatchEvent(new Event(agentSettingsChanged));
    });
  }

  function discover() {
    if (!endpoint.trim()) {
      setTab("provider");
      setError(t.invalidEndpoint);
      return;
    }
    void act("discover", t.discoverFailed, async () => {
      setCatalog(await discoverAgentModels(profileId, draft.provider, baseUrl));
      setQuery("");
    });
  }

  function enableModel(raw: string) {
    const id = raw.trim();
    if (!id || id === draft.model || draft.extra_models.includes(id)) return;
    if (draft.extra_models.length >= 200) {
      setError(t.modelLimit);
      return;
    }
    setDraft({ ...draft, model: draft.model || id, extra_models: [...draft.extra_models, id] });
    setManualModel("");
    setError("");
  }

  function testConnection() {
    if (!status || changed || (status.key_required && !status.has_key)) return;
    setConnection(null);
    void act("test", t.connectionFailed, async () => {
      try {
        const reply = await testAgentConnection(profileId, status.endpoint);
        setConnection({ ok: true, text: `${t.connectionOk}\n${reply}` });
      } catch (err) {
        setConnection({ ok: false, text: err instanceof Error ? err.message : t.connectionFailed });
      }
    });
  }

  return (
    <div className="space-y-5">
      <nav aria-label={t.modelTabs} className="flex flex-wrap gap-1 border-b border-line">
        {(Object.keys(tabs) as Tab[]).map((name) => (
          <button
            type="button"
            key={name}
            aria-controls={`${groupId}-${name}`}
            aria-current={name === tab ? "page" : undefined}
            onClick={() => setTab(name)}
            className="border-b-2 border-transparent px-3 py-2 text-[13px] text-ink-soft hover:text-ink aria-[current=page]:border-accent aria-[current=page]:font-medium aria-[current=page]:text-accent"
          >
            {tabs[name]}
          </button>
        ))}
      </nav>

      <div id={`${groupId}-provider`} hidden={tab !== "provider"} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={label}>
            {t.providerName}
            <input
              className={control}
              value={draft.name}
              disabled={!!working}
              maxLength={64}
              onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
            />
          </label>
          <label className={label}>
            {t.provider}
            <select
              name="provider"
              className={control}
              value={draft.provider}
              disabled={!!working}
              onChange={(event) => {
                const provider = event.currentTarget.value;
                if (provider !== "deep_seek" && provider !== "open_ai" && provider !== "compatible")
                  return;
                changeEndpoint({
                  ...draft,
                  provider,
                  base_url: "",
                  model: provider === "compatible" ? "" : providerModels[provider][0],
                  extra_models: [],
                });
              }}
            >
              <option value="deep_seek">{t.deepSeekProvider}</option>
              <option value="open_ai">{t.openAiProvider}</option>
              <option value="compatible">{t.compatibleProvider}</option>
            </select>
          </label>
        </div>
        <label className={label}>
          {t.endpoint}
          <input
            ref={endpointInput}
            name="endpoint"
            type="url"
            required
            readOnly={draft.provider !== "compatible"}
            disabled={!!working}
            className={control}
            value={endpoint}
            placeholder="https://gateway.example/v1"
            onChange={(event) => changeEndpoint({ ...draft, base_url: event.currentTarget.value })}
          />
        </label>
        <div className="space-y-2 rounded-md border border-line bg-bg-subtle p-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className={`${label} flex-1`}>
              {t.credentialLabel}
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
                    saveKey();
                  }
                }}
              />
            </label>
            <button type="button" disabled={!!working} onClick={saveKey} className={button}>
              {t.saveKey}
            </button>
          </div>
          <p aria-label={t.credentialStatus} className="text-[12px] text-ink-soft">
            {hasKey
              ? `•••••••• · ${t.credentialSet}`
              : sameEndpoint && !status.key_required
                ? t.credentialOptional
                : t.credentialMissing}
          </p>
        </div>
      </div>

      <div id={`${groupId}-models`} hidden={tab !== "models"} className="space-y-4">
        <label className={label}>
          {t.modelName}
          <select
            name="model"
            className={control}
            value={draft.model}
            disabled={!!working || !knownModels.length}
            onChange={(event) => setDraft({ ...draft, model: event.currentTarget.value })}
          >
            {!draft.model && <option value="">—</option>}
            {knownModels.map((id) => (
              <option value={id} key={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className={`${label} flex-1`}>
            {t.manualModel}
            <input
              type="text"
              className={control}
              maxLength={128}
              value={manualModel}
              disabled={!!working}
              onChange={(event) => setManualModel(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  enableModel(manualModel);
                }
              }}
            />
          </label>
          <button
            type="button"
            className={button}
            disabled={!!working || !manualModel.trim()}
            onClick={() => enableModel(manualModel)}
          >
            <Plus aria-hidden="true" size={14} />
            {t.addModel}
          </button>
        </div>
        {draft.extra_models.length > 0 && (
          <div className="space-y-1.5">
            <h4 className="text-[12px] font-medium">{t.enabledModels}</h4>
            <ul className="max-h-32 overflow-auto rounded-sm border border-line bg-bg-subtle">
              {draft.extra_models.map((id) => (
                <li
                  key={id}
                  className="flex items-center justify-between gap-2 border-b border-line px-2.5 py-1 last:border-b-0"
                >
                  <span className="min-w-0 truncate text-[12px]" title={id}>
                    {id}
                  </span>
                  <button
                    type="button"
                    aria-label={`${t.removeModel} ${id}`}
                    disabled={!!working || id === draft.model}
                    className="grid size-7 shrink-0 place-items-center rounded-sm hover:bg-bg-muted disabled:opacity-40"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        extra_models: draft.extra_models.filter((value) => value !== id),
                      })
                    }
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="space-y-2.5 rounded-md border border-line bg-bg-subtle p-3">
          <button type="button" className={button} disabled={!!working} onClick={discover}>
            <Download aria-hidden="true" size={14} />
            {working === "discover" ? t.discovering : t.discoverModels}
          </button>
          {catalog &&
            (catalog.length ? (
              <>
                <input
                  type="search"
                  className={control}
                  value={query}
                  aria-label={t.modelSearch}
                  placeholder={t.modelSearch}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                />
                <ul className="max-h-48 overflow-auto rounded-sm border border-line bg-bg">
                  {matches?.slice(0, 150).map((id) => (
                    <li
                      key={id}
                      className="flex items-center justify-between gap-2 border-b border-line px-2.5 py-1 last:border-b-0"
                    >
                      <span className="min-w-0 truncate text-[12px]" title={id}>
                        {id}
                      </span>
                      <button
                        type="button"
                        className={button}
                        disabled={!!working || knownModels.includes(id)}
                        aria-label={`${t.addModel} ${id}`}
                        onClick={() => enableModel(id)}
                      >
                        {knownModels.includes(id) ? t.modelEnabled : t.addModel}
                      </button>
                    </li>
                  ))}
                  {!matches?.length && (
                    <li className="p-2 text-[12px] text-ink-soft">{t.modelSearchEmpty}</li>
                  )}
                </ul>
                {!!matches && matches.length > 150 && (
                  <p className="text-[12px] text-ink-soft">{t.modelSearchLimit}</p>
                )}
              </>
            ) : (
              <p className="text-[12px] text-ink-soft">{t.noDiscoveredModels}</p>
            ))}
        </div>
      </div>

      <div id={`${groupId}-advanced`} hidden={tab !== "advanced"} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={label}>
            {t.temperature}
            <input
              type="number"
              step="0.1"
              min={0}
              max={2}
              disabled={!!working}
              className={control}
              value={advanced.temperature}
              placeholder={t.useProviderDefault}
              onChange={(event) =>
                setAdvanced({ ...advanced, temperature: event.currentTarget.value })
              }
            />
            <span>{t.temperatureHint}</span>
          </label>
          <label className={label}>
            {t.maxOutputTokens}
            <input
              type="number"
              min={1}
              max={1_000_000}
              disabled={!!working}
              className={control}
              value={advanced.max_output_tokens}
              placeholder={t.useProviderDefault}
              onChange={(event) =>
                setAdvanced({ ...advanced, max_output_tokens: event.currentTarget.value })
              }
            />
          </label>
          <label className={label}>
            {t.timeout}
            <input
              type="number"
              min={10}
              max={600}
              disabled={!!working}
              className={control}
              value={advanced.timeout_seconds}
              onChange={(event) =>
                setAdvanced({ ...advanced, timeout_seconds: event.currentTarget.value })
              }
            />
          </label>
        </div>
        <button
          type="button"
          disabled={!!working}
          className={button}
          onClick={() => setAdvanced(advancedValues(defaultAgentAdvanced))}
        >
          {t.resetAdvanced}
        </button>
      </div>

      <div className="space-y-3 border-t border-line pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!!working || !changed}
            className={primary}
            onClick={saveConfiguration}
          >
            {t.saveModel}
          </button>
          <button
            type="button"
            disabled={!!working || changed || !status || (status.key_required && !status.has_key)}
            className={button}
            onClick={testConnection}
          >
            {t.testConnection}
          </button>
        </div>
        {notice && (
          <p role="status" className="text-[12px] text-ok">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-[12px] text-danger">
            {error}
          </p>
        )}
        <div className="space-y-1.5">
          <h4 className="text-[12px] font-medium text-ink-soft">{t.connectionOutput}</h4>
          <pre
            role="status"
            aria-label={t.connectionOutput}
            className={`min-h-16 max-h-40 overflow-auto rounded-sm border border-line bg-bg-subtle p-3 text-[12px] wrap-break-word whitespace-pre-wrap ${!changed && connection?.ok === false ? "text-danger" : "text-ink-soft"}`}
          >
            {working === "test"
              ? t.connectionBusy
              : (!changed && connection?.text) || t.connectionIdle}
          </pre>
        </div>
      </div>
    </div>
  );
}

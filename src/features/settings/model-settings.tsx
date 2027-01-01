import { ConfirmButton } from "./confirm-button";
import {
  CheckCircle2,
  Download,
  Eye,
  KeyRound,
  Plus,
  RotateCcw,
  Server,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import {
  clearAgentKey,
  defaultAgentAdvanced,
  discoverAgentModels,
  getAgentSettings,
  manageProvider,
  saveAgentKey,
  saveAgentSettings,
  saveEffortOverride,
  testAgentConnection,
  type AgentAdvanced,
  type AgentSettings,
  type AgentSettingsStatus,
  type ModelAdvancedOverride,
  type ProviderAction,
  type VisionMode,
} from "../../ipc/client";
import {
  baseEfforts,
  editableProviderEfforts,
  gatewayEffortProfile,
  inferModelVision,
  reasoningProvider,
  reasoningProviders,
  type selectableEfforts,
} from "../agent/reasoning-effort";
import { agentSettingsChanged, providerModels } from "../agent/settings-events";

type ExplicitEffort = (typeof selectableEfforts)[number];
const EFFORT_LABELS: Record<ExplicitEffort, string> = {
  off: "Off",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
};

const t = zhCN.settings;
const tabs = { provider: t.providerTab, models: t.modelsTab };
const control =
  "h-9 w-full min-w-0 rounded-sm border border-line bg-panel/50 px-3 text-[13px] text-ink transition-colors hover:border-ink-faint/60 focus:border-accent focus:bg-bg aria-invalid:border-danger disabled:opacity-60";
const pane = "min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-1 pt-5 pb-4";
const label = "grid min-w-0 gap-2 text-[12px] font-medium text-ink-soft";
const button =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-line px-3 text-[12px] hover:bg-bg-muted disabled:opacity-50";
const primary =
  "h-9 rounded-sm bg-accent px-3 text-[12px] text-white enabled:hover:opacity-90 disabled:opacity-50";
type Tab = keyof typeof tabs;

type AdvancedDraft = {
  temperature: string;
  max_output_tokens: string;
  timeout_seconds: string;
  context_window_tokens: string;
  auto_compact_threshold: string;
  vision_mode: VisionMode;
};

function advancedValues(value: AgentAdvanced, visionMode: VisionMode = "auto"): AdvancedDraft {
  return {
    temperature: value.temperature?.toString() ?? "",
    max_output_tokens: value.max_output_tokens?.toString() ?? "",
    timeout_seconds: value.timeout_seconds.toString(),
    context_window_tokens: value.context_window_tokens?.toString() ?? "",
    auto_compact_threshold: value.auto_compact_threshold?.toString() ?? "",
    vision_mode: visionMode,
  };
}

function isDefaultOverrideDraft(draft: AdvancedDraft, fallback: AgentAdvanced): boolean {
  const base = advancedValues(fallback, "auto");
  return (
    draft.vision_mode === "auto" &&
    draft.temperature === base.temperature &&
    draft.max_output_tokens === base.max_output_tokens &&
    draft.timeout_seconds === base.timeout_seconds &&
    draft.context_window_tokens === base.context_window_tokens &&
    draft.auto_compact_threshold === base.auto_compact_threshold
  );
}

function overridesToDraftMap(overrides?: ModelAdvancedOverride[]): Record<string, AdvancedDraft> {
  const out: Record<string, AdvancedDraft> = {};
  for (const entry of overrides ?? []) {
    out[entry.model] = advancedValues(
      entry.advanced,
      entry.vision_mode ?? (entry.advanced.supports_vision ? "enabled" : "disabled"),
    );
  }
  return out;
}

function serializeOverrideMap(map: Record<string, AdvancedDraft>): string {
  return JSON.stringify(
    Object.keys(map)
      .sort()
      .map((model) => [model, map[model]]),
  );
}

function parseAdvancedDraft(draft: AdvancedDraft, resolvedVision: boolean): AgentAdvanced | null {
  const contextWindowTokens =
    draft.context_window_tokens === "" ? null : Number(draft.context_window_tokens);
  const autoCompactThreshold =
    draft.auto_compact_threshold === "" ? null : Number(draft.auto_compact_threshold);
  const options: AgentAdvanced = {
    temperature: draft.temperature === "" ? null : Number(draft.temperature),
    max_output_tokens: draft.max_output_tokens === "" ? null : Number(draft.max_output_tokens),
    timeout_seconds: Number(draft.timeout_seconds),
    context_window_tokens: contextWindowTokens,
    auto_compact_threshold: autoCompactThreshold,
    supports_vision: resolvedVision,
  };
  if (
    (options.temperature !== null && !(options.temperature >= 0 && options.temperature <= 2)) ||
    (options.max_output_tokens !== null &&
      (!Number.isInteger(options.max_output_tokens) ||
        options.max_output_tokens < 1 ||
        options.max_output_tokens > 1_000_000)) ||
    !Number.isInteger(options.timeout_seconds) ||
    options.timeout_seconds < 10 ||
    options.timeout_seconds > 600 ||
    (contextWindowTokens !== null &&
      (!Number.isInteger(contextWindowTokens) ||
        contextWindowTokens < 4_096 ||
        contextWindowTokens > 4_000_000)) ||
    (autoCompactThreshold !== null &&
      (!Number.isInteger(autoCompactThreshold) ||
        autoCompactThreshold < 50 ||
        autoCompactThreshold > 95))
  ) {
    return null;
  }
  return options;
}

export function ModelSettings({ groupId }: { groupId: string }) {
  const [profiles, setProfiles] = useState<{ id: string; status: AgentSettingsStatus | null }[]>(
    [],
  );
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    void getAgentSettings().then(
      (saved) => {
        if (!current) return;
        setLoading(false);
        setProfiles(saved.map((status) => ({ id: status.settings.id, status })));
        setSelected(saved[0]?.settings.id ?? "");
      },
      (err: unknown) => {
        if (!current) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : t.loadModelFailed);
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  function addProvider() {
    const id = crypto.randomUUID();
    setProfiles((previous) => [...previous, { id, status: null }]);
    setSelected(id);
  }

  if (loading)
    return (
      <p role="status" className="text-ink-soft">
        {t.loading}
      </p>
    );
  if (!profiles.length) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg border border-line bg-panel/40">
        {error ? (
          <>
            <p role="alert" className="selectable max-h-40 overflow-auto wrap-anywhere text-danger">
              {error}
            </p>
            <button
              type="button"
              className={button}
              onClick={() => {
                setError("");
                setLoading(true);
                setAttempt((value) => value + 1);
              }}
            >
              {zhCN.workFolders.retry}
            </button>
          </>
        ) : (
          <>
            <Server size={28} strokeWidth={1.2} className="text-accent" aria-hidden="true" />
            <h4 className="text-[16px] font-semibold">{t.addProvider}</h4>
            <p className="text-ink-soft">{t.emptyProviders}</p>
            <button
              type="button"
              className={`${primary} inline-flex items-center gap-1.5`}
              onClick={addProvider}
            >
              <Plus size={15} aria-hidden="true" />
              {t.addProvider}
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[166px_minmax(0,1fr)] gap-6">
      <nav
        aria-label={t.providers}
        className="flex min-h-0 flex-col gap-2 rounded-lg border border-line bg-panel/60 p-2"
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <h4 className="pl-1 text-[13px] font-semibold text-ink">{t.providers}</h4>
          <button
            type="button"
            onClick={addProvider}
            aria-label={t.addProvider}
            title={t.addProvider}
            className="grid size-7 place-items-center rounded-sm text-accent hover:bg-accent-soft"
          >
            <Plus aria-hidden="true" size={16} />
          </button>
        </div>
        <ul className="min-h-0 space-y-1 overflow-auto">
          {profiles.map(({ id, status }) => (
            <li key={id}>
              <button
                type="button"
                aria-current={id === selected ? "page" : undefined}
                aria-controls={`${groupId}-${id}`}
                onClick={() => setSelected(id)}
                aria-label={status?.settings.name ?? t.newProvider}
                title={status?.settings.name ?? t.newProvider}
                className="flex w-full items-center gap-2 rounded-md border border-transparent px-2.5 py-3 text-left text-[13px] hover:bg-row-hover aria-[current=page]:border-line aria-[current=page]:bg-bg aria-[current=page]:text-accent aria-[current=page]:shadow-xs"
              >
                <Server size={15} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {status?.settings.name ?? t.newProvider}
                  </span>
                  {status && (
                    <span
                      aria-hidden="true"
                      className="mt-0.5 block truncate text-[11px] text-ink-soft"
                    >
                      {status.settings.disabled
                        ? t.disabled
                        : status.settings.preferred
                          ? t.preferred
                          : status.settings.model}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex min-h-0 min-w-0 flex-col">
        {profiles.map(({ id, status }) => (
          <div
            key={id}
            id={`${groupId}-${id}`}
            className="min-h-0 flex-1"
            data-provider-panel
            hidden={selected !== id}
          >
            <ProviderSettings
              groupId={`${groupId}-${id}`}
              profileId={id}
              initial={status}
              onRemove={() => {
                const rest = profiles.filter((item) => item.id !== id);
                setProfiles(rest);
                setSelected(rest[0]?.id ?? "");
              }}
              onPrefer={() =>
                setProfiles((prev) =>
                  prev.map((item) =>
                    item.status
                      ? {
                          ...item,
                          status: {
                            ...item.status,
                            settings: { ...item.status.settings, preferred: item.id === id },
                          },
                        }
                      : item,
                  ),
                )
              }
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
  onRemove,
  onPrefer,
}: {
  onRemove: () => void;
  onPrefer: () => void;
  groupId: string;
  profileId: string;
  initial: AgentSettingsStatus | null;
  onSave: (status: AgentSettingsStatus) => void;
}) {
  const [tab, setTab] = useState<Tab>("provider");
  const [status, setStatus] = useState(initial);
  const [draft, setDraft] = useState<Omit<AgentSettings, "advanced" | "model_overrides">>(
    initial?.settings ?? {
      id: profileId,
      name: "",
      provider: "compatible",
      base_url: "",
      model: "",
      extra_models: [],
    },
  );
  const [modelDrafts, setModelDrafts] = useState<Record<string, AdvancedDraft>>(() =>
    overridesToDraftMap(initial?.settings.model_overrides),
  );
  const [catalog, setCatalog] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [manualModel, setManualModel] = useState("");
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [savingEffortModel, setSavingEffortModel] = useState<string | null>(null);
  const [effortError, setEffortError] = useState("");
  const [credential, setCredential] = useState<{ target: string; hasKey: boolean } | null>(null);
  const [working, setWorking] = useState<"manage" | "save" | "key" | "discover" | "test" | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<{ ok: boolean; text: string } | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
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
  const fallbackAdvanced = settings?.advanced ?? defaultAgentAdvanced;
  const previousOverrides = overridesToDraftMap(settings?.model_overrides);
  const changed =
    !sameEndpoint ||
    draft.name !== settings?.name ||
    draft.model !== settings?.model ||
    draft.extra_models.join("\n") !== settings?.extra_models.join("\n") ||
    serializeOverrideMap(modelDrafts) !== serializeOverrideMap(previousOverrides);
  const knownModels = [
    ...new Set(
      [draft.model, ...draft.extra_models, ...providerModels[draft.provider]].filter(Boolean),
    ),
  ];
  const footerStatus = changed
    ? t.unsaved
    : status?.key_required && !status.has_key
      ? t.credentialMissing
      : `${t.modelName} · ${draft.model}`;
  const matches = catalog?.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    if (error === t.providerNameRequired) nameInput.current?.focus();
    if (error === t.invalidEndpoint) endpointInput.current?.focus();
  }, [error]);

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

  function changeEndpoint(next: Omit<AgentSettings, "advanced" | "model_overrides">) {
    if (keyInput.current) keyInput.current.value = "";
    setDraft(next);
    setCatalog(null);
    setQuery("");
    setManualModel("");
    setConnection(null);
    setError("");
    setNotice("");
  }

  function updateModelParam(modelId: string, patch: Partial<AdvancedDraft>) {
    setModelDrafts((prev) => {
      const base = prev[modelId] ?? advancedValues(fallbackAdvanced, "auto");
      const nextDraft = { ...base, ...patch };
      if (isDefaultOverrideDraft(nextDraft, fallbackAdvanced)) {
        if (!(modelId in prev)) return prev;
        const next = { ...prev };
        delete next[modelId];
        return next;
      }
      return { ...prev, [modelId]: nextDraft };
    });
    setNotice("");
    setError("");
  }

  function resetModelParam(modelId: string) {
    setModelDrafts((prev) => {
      const next = { ...prev };
      delete next[modelId];
      return next;
    });
    setNotice("");
    setError("");
  }

  function manage(action: ProviderAction) {
    if (!status) return;
    void act("manage", t.failed, async () => {
      await manageProvider(profileId, status.endpoint, action);
      if (action === "remove") {
        onRemove();
      } else {
        const next = {
          ...status,
          settings: {
            ...status.settings,
            disabled: action === "disable",
            preferred: action === "prefer",
          },
        };
        setStatus(next);
        onSave(next);
        if (action === "prefer") onPrefer();
      }
      window.dispatchEvent(new Event(agentSettingsChanged));
    });
  }

  function clearKey() {
    if (keyInput.current) keyInput.current.value = "";
    void act("key", t.credentialFailed, async () => {
      await clearAgentKey(profileId, draft.provider, baseUrl);
      setCredential({ target, hasKey: false });
      if (status && sameEndpoint) {
        const next = { ...status, has_key: false };
        setStatus(next);
        onSave(next);
      }
      setConnection(null);
      setNotice(t.cleared);
      window.dispatchEvent(new Event(agentSettingsChanged));
    });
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
    if (!endpoint.trim() || !endpointInput.current?.validity.valid) {
      setTab("provider");
      setError(t.invalidEndpoint);
      return;
    }
    if (!draft.model.trim()) {
      setTab("models");
      setError(t.modelRequired);
      return;
    }
    const parsedOverrides: ModelAdvancedOverride[] = [];
    for (const [modelId, value] of Object.entries(modelDrafts)) {
      const trimmed = modelId.trim();
      if (!trimmed || !knownModels.includes(trimmed)) continue;
      const resolvedVision =
        value.vision_mode === "auto"
          ? (inferModelVision(trimmed) ?? fallbackAdvanced.supports_vision)
          : value.vision_mode === "enabled";
      const parsed = parseAdvancedDraft(value, resolvedVision);
      if (!parsed) {
        setTab("models");
        setExpandedModel(trimmed);
        setError(t.invalidAdvanced);
        return;
      }
      parsedOverrides.push({ model: trimmed, advanced: parsed, vision_mode: value.vision_mode });
    }
    void act("save", t.loadModelFailed, async () => {
      const loaded = await saveAgentSettings({
        ...draft,
        advanced: fallbackAdvanced,
        model_overrides: parsedOverrides,
      });
      setStatus(loaded);
      setDraft(loaded.settings);
      setModelDrafts(overridesToDraftMap(loaded.settings.model_overrides));
      setCredential(null);
      setConnection(null);
      setNotice(t.modelSaved);
      onSave(loaded);
      window.dispatchEvent(new Event(agentSettingsChanged));
    });
  }

  function discover() {
    if (!endpoint.trim() || !endpointInput.current?.validity.valid) {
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
    setNotice("");
    setDraft({ ...draft, model: draft.model || id, extra_models: [...draft.extra_models, id] });
    setManualModel("");
    setError("");
  }

  function removeModel(id: string) {
    setDraft({
      ...draft,
      extra_models: draft.extra_models.filter((value) => value !== id),
    });
    setModelDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (expandedModel === id) setExpandedModel(null);
  }

  async function updateModelEffort(modelId: string, levels: ExplicitEffort[] | null) {
    if (!status || !sameEndpoint || savingEffortModel) return;
    setSavingEffortModel(modelId);
    setEffortError("");
    try {
      await saveEffortOverride(profileId, status.endpoint, modelId, levels);
      const nextOverrides = [
        ...(status.settings.effort_overrides ?? []).filter(
          (entry) => !(entry.endpoint === status.endpoint && entry.model === modelId),
        ),
        ...(levels !== null ? [{ endpoint: status.endpoint, model: modelId, levels }] : []),
      ];
      const nextStatus: AgentSettingsStatus = {
        ...status,
        settings: { ...status.settings, effort_overrides: nextOverrides },
      };
      setStatus(nextStatus);
      onSave(nextStatus);
      window.dispatchEvent(new Event(agentSettingsChanged));
    } catch {
      setEffortError(t.modelEffortSaveFailed);
    } finally {
      setSavingEffortModel(null);
    }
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
    <div
      data-unsaved={changed}
      data-settings-busy={!!working}
      className="flex h-full min-h-0 flex-col"
      onChange={() => {
        setNotice("");
        setError("");
      }}
    >
      <nav
        aria-label={t.modelTabs}
        className="mx-1 grid shrink-0 grid-cols-2 gap-1 rounded-lg bg-bg-subtle p-1"
      >
        {(Object.keys(tabs) as Tab[]).map((name) => (
          <button
            type="button"
            key={name}
            aria-controls={`${groupId}-${name}`}
            aria-current={name === tab ? "page" : undefined}
            onClick={() => setTab(name)}
            className="rounded-md py-1.5 text-[13px] text-ink-soft hover:text-ink aria-[current=page]:bg-bg aria-[current=page]:font-semibold aria-[current=page]:text-accent aria-[current=page]:shadow-sm"
          >
            {tabs[name]}
          </button>
        ))}
      </nav>

      <div id={`${groupId}-provider`} hidden={tab !== "provider"} className={pane}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <label className={label}>
            {t.providerName}
            <input
              className={control}
              ref={nameInput}
              autoFocus={!initial}
              aria-invalid={error === t.providerNameRequired}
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
        {draft.provider === "compatible" && (
          <label className={label}>
            {t.reasoningProviderPreset}
            <select
              className={control}
              aria-label={t.reasoningProviderPreset}
              value={
                reasoningProviders.find(
                  (vendor) =>
                    vendor.base_url && vendor.id === reasoningProvider("compatible", endpoint)?.id,
                )?.id ?? ""
              }
              disabled={!!working}
              onChange={(event) => {
                const vendor = reasoningProviders.find(
                  (item) => item.id === event.currentTarget.value,
                );
                if (!vendor?.base_url) return;
                changeEndpoint({
                  ...draft,
                  name: draft.name.trim() || vendor.name,
                  base_url: vendor.base_url,
                });
              }}
            >
              <option value="">{t.reasoningProviderManual}</option>
              {reasoningProviders
                .filter((vendor) => vendor.base_url && vendor.id !== "openai" && vendor.id !== "deepseek")
                .map((vendor) => (
                  <option key={vendor.id} value={vendor.id}>
                    {vendor.name}
                  </option>
                ))}
            </select>
            <span>{t.reasoningProviderHint}</span>
          </label>
        )}
        <label className={label}>
          {t.endpoint}
          <input
            ref={endpointInput}
            aria-invalid={error === t.invalidEndpoint}
            name="endpoint"
            type="url"
            required
            readOnly={draft.provider !== "compatible"}
            disabled={!!working}
            className={`${control} read-only:bg-bg-subtle read-only:text-ink-soft`}
            value={endpoint}
            placeholder="https://gateway.example/v1"
            onChange={(event) => changeEndpoint({ ...draft, base_url: event.currentTarget.value })}
          />
        </label>
        <div className="space-y-2.5 border-t border-line pt-4">
          <div className="flex flex-wrap items-end gap-2">
            <label className={`${label} flex-1`}>
              <span className="flex items-center gap-1.5">
                <KeyRound size={13} aria-hidden="true" />
                {t.credentialLabel}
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
                    saveKey();
                  }
                }}
              />
            </label>
            <button type="button" disabled={!!working} onClick={saveKey} className={button}>
              {working === "key" ? t.saving : t.saveKey}
            </button>
            {hasKey && (
              <ConfirmButton
                title={t.clearKey}
                prompt={t.keyConfirm + " " + endpoint}
                disabled={!!working}
                onConfirm={clearKey}
              />
            )}
          </div>
          <p
            aria-label={t.credentialStatus}
            className="flex items-center gap-1.5 text-[12px] text-ink-soft"
          >
            {hasKey && <CheckCircle2 size={14} className="text-ok" aria-hidden="true" />}
            {hasKey
              ? t.credentialSet
              : sameEndpoint && !status.key_required
                ? t.credentialOptional
                : t.credentialMissing}
          </p>
        </div>
        <div className="space-y-2 border-t border-line pt-3">
          {status ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  className={button}
                  type="button"
                  disabled={
                    !!working || changed || status.settings.disabled || initial?.settings.preferred
                  }
                  onClick={() => manage("prefer")}
                >
                  {initial?.settings.preferred ? t.preferred : t.prefer}
                </button>
                <button
                  className={button}
                  type="button"
                  disabled={!!working || changed}
                  onClick={() => manage(status.settings.disabled ? "enable" : "disable")}
                >
                  {status.settings.disabled ? t.enable : t.disable}
                </button>
                <ConfirmButton
                  title={t.removeProvider}
                  className={button + " ml-auto text-danger"}
                  prompt={status.settings.name + " · " + t.removeConfirm}
                  disabled={!!working || changed}
                  onConfirm={() => manage("remove")}
                />
              </div>
              <p className="text-xs leading-5 text-ink-soft">{t.providerHint}</p>
            </>
          ) : (
            <button className={button} type="button" disabled={!!working} onClick={onRemove}>
              {t.cancelProvider}
            </button>
          )}
        </div>
      </div>

      <div id={`${groupId}-models`} hidden={tab !== "models"} className={pane}>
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

        {knownModels.length > 0 && (
          <div className="space-y-1.5">
            <h4 className="text-[12px] font-medium text-ink-soft">{t.enabledModels}</h4>
            {effortError && (
              <p role="alert" className="text-[11.5px] text-danger">
                {effortError}
              </p>
            )}
            <ul className="model-config-list">
              {knownModels.map((id) => {
                const isDefault = id === draft.model;
                const isExtra = draft.extra_models.includes(id);
                const isExpanded = expandedModel === id;
                const directProfile = reasoningProvider(draft.provider, endpoint);
                const effortProfile =
                  directProfile ??
                  (draft.provider === "compatible"
                    ? gatewayEffortProfile(id, draft.name)
                    : undefined);
                const autoLevels = baseEfforts(effortProfile).filter(
                  (level): level is ExplicitEffort => level !== "default",
                );
                const editableLevels = editableProviderEfforts(directProfile);
                const savedOverride =
                  status && sameEndpoint
                    ? status.settings.effort_overrides?.find(
                        (entry) => entry.endpoint === status.endpoint && entry.model === id,
                      )?.levels ?? null
                    : null;
                const activeLevels = savedOverride ?? autoLevels;
                const canEditEffort = Boolean(status && sameEndpoint && !working);
                const isSavingThis = savingEffortModel === id;
                const hasCustomParams = id in modelDrafts;
                const autoVision = inferModelVision(id) ?? fallbackAdvanced.supports_vision;
                const modelAdv = modelDrafts[id] ?? advancedValues(fallbackAdvanced, "auto");
                const visionMode = modelAdv.vision_mode;
                const effectiveVision =
                  visionMode === "auto" ? autoVision : visionMode === "enabled";
                const hasAnyCustomization = hasCustomParams || savedOverride !== null;

                return (
                  <li key={id} className="model-config-item">
                    <div className="model-config-row">
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink"
                        title={id}
                      >
                        {id}
                      </span>
                      {isDefault && <span className="model-badge">{t.modelDefaultBadge}</span>}
                      {effectiveVision && (
                        <span className="model-meta-tag" title={t.supportsVision}>
                          <Eye size={11} aria-hidden="true" />
                          {t.modelVisionBadge}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={`${t.modelOptionsToggle} ${id}`}
                        aria-expanded={isExpanded}
                        title={t.modelOptionsToggle}
                        onClick={() => {
                          setEffortError("");
                          setExpandedModel(isExpanded ? null : id);
                        }}
                        className={`model-effort-trigger ${isExpanded ? "is-open" : ""}`}
                      >
                        <SlidersHorizontal size={12} aria-hidden="true" />
                        <span>
                          {hasAnyCustomization ? t.modelConfigCustomized : t.modelConfigButton}
                        </span>
                      </button>
                      {isExtra && (
                        <button
                          type="button"
                          aria-label={`${t.removeModel} ${id}`}
                          disabled={!!working || isDefault}
                          className="grid size-7 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-row-hover hover:text-ink disabled:opacity-35"
                          onClick={() => removeModel(id)}
                        >
                          <X size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="model-effort-panel">
                        {editableLevels.length > 0 && (
                          <div className="model-sheet-row">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12px] font-medium text-ink">
                                {t.modelEffortHeading}
                                <span className="ml-1.5 text-[11px] font-normal text-ink-faint">
                                  (
                                  {savedOverride !== null
                                    ? t.modelEffortCustomized
                                    : t.modelEffortAuto}
                                  )
                                </span>
                              </span>
                              {savedOverride !== null && (
                                <button
                                  type="button"
                                  disabled={!canEditEffort || isSavingThis}
                                  onClick={() => void updateModelEffort(id, null)}
                                  className="inline-flex items-center gap-1 text-[11.5px] text-ink-soft hover:text-ink disabled:opacity-45"
                                >
                                  <RotateCcw size={11} aria-hidden="true" />
                                  {t.modelEffortReset}
                                </button>
                              )}
                            </div>
                            <div
                              className="model-effort-pills"
                              role="group"
                              aria-label={`${id} ${t.modelEffortHeading}`}
                            >
                              {editableLevels.map((level) => {
                                const active = activeLevels.includes(level);
                                return (
                                  <button
                                    key={level}
                                    type="button"
                                    aria-pressed={active}
                                    disabled={!canEditEffort || isSavingThis}
                                    onClick={() => {
                                      const next = active
                                        ? activeLevels.filter((v) => v !== level)
                                        : editableLevels.filter(
                                            (v) => v === level || activeLevels.includes(v),
                                          );
                                      void updateModelEffort(id, next);
                                    }}
                                    className="model-effort-pill"
                                  >
                                    {EFFORT_LABELS[level]}
                                  </button>
                                );
                              })}
                            </div>
                            <p className="text-[11px] leading-4 text-ink-faint">
                              {canEditEffort ? t.modelEffortHint : t.modelEffortSaveFirst}
                            </p>
                          </div>
                        )}

                        <div className="model-sheet-row model-sheet-switch-row">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2 pr-2">
                              <span className="text-[12px] font-medium text-ink">
                                {t.supportsVision}
                                <span className="ml-1.5 text-[11px] font-normal text-ink-faint">
                                  (
                                  {visionMode === "auto"
                                    ? t.modelEffortAuto
                                    : t.modelEffortCustomized}
                                  )
                                </span>
                              </span>
                              {visionMode !== "auto" && (
                                <button
                                  type="button"
                                  disabled={!!working}
                                  onClick={() => updateModelParam(id, { vision_mode: "auto" })}
                                  className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-ink-soft hover:text-ink disabled:opacity-45"
                                >
                                  <RotateCcw size={11} aria-hidden="true" />
                                  {t.modelEffortReset}
                                </button>
                              )}
                            </div>
                            <span className="mt-0.5 block text-[11px] leading-4 text-ink-faint">
                              {t.supportsVisionHint}
                            </span>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-label={`${id} ${t.supportsVision}`}
                            aria-checked={effectiveVision}
                            disabled={!!working}
                            onClick={() =>
                              updateModelParam(id, {
                                vision_mode: effectiveVision ? "disabled" : "enabled",
                              })
                            }
                          >
                            <span className="block rounded-full transition-transform" />
                          </button>
                        </div>

                        <div className="model-sheet-row model-sheet-grid-2">
                          <label className="model-param-field">
                            <span>{t.contextWindowTokens}</span>
                            <input
                              type="number"
                              min={4096}
                              max={4000000}
                              disabled={!!working}
                              value={modelAdv.context_window_tokens}
                              placeholder={t.useProviderDefault}
                              onChange={(event) =>
                                updateModelParam(id, {
                                  context_window_tokens: event.currentTarget.value,
                                })
                              }
                            />
                          </label>
                          <label className="model-param-field">
                            <span>{t.maxOutputTokens}</span>
                            <input
                              type="number"
                              min={1}
                              max={1_000_000}
                              disabled={!!working}
                              value={modelAdv.max_output_tokens}
                              placeholder={t.useProviderDefault}
                              onChange={(event) =>
                                updateModelParam(id, {
                                  max_output_tokens: event.currentTarget.value,
                                })
                              }
                            />
                          </label>
                        </div>

                        <div className="model-sheet-row model-sheet-grid-3">
                          <label className="model-param-field">
                            <span>{t.autoCompactThreshold}</span>
                            <input
                              type="number"
                              min={50}
                              max={95}
                              disabled={!!working}
                              value={modelAdv.auto_compact_threshold}
                              placeholder="82"
                              onChange={(event) =>
                                updateModelParam(id, {
                                  auto_compact_threshold: event.currentTarget.value,
                                })
                              }
                            />
                          </label>
                          <label className="model-param-field">
                            <span>{t.temperature}</span>
                            <input
                              type="number"
                              step="0.1"
                              min={0}
                              max={2}
                              disabled={!!working}
                              value={modelAdv.temperature}
                              placeholder={t.useProviderDefault}
                              onChange={(event) =>
                                updateModelParam(id, { temperature: event.currentTarget.value })
                              }
                            />
                          </label>
                          <label className="model-param-field">
                            <span>{t.timeout}</span>
                            <input
                              type="number"
                              min={10}
                              max={600}
                              disabled={!!working}
                              value={modelAdv.timeout_seconds}
                              onChange={(event) =>
                                updateModelParam(id, { timeout_seconds: event.currentTarget.value })
                              }
                            />
                          </label>
                        </div>

                        <div className="model-sheet-foot">
                          <span className="text-[11px] text-ink-faint">{t.modelConfigScopeHint}</span>
                          {hasCustomParams && (
                            <button
                              type="button"
                              disabled={!!working}
                              onClick={() => resetModelParam(id)}
                              className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-ink-soft hover:text-ink disabled:opacity-45"
                            >
                              <RotateCcw size={11} aria-hidden="true" />
                              {t.modelConfigReset}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <div className="space-y-2.5 border-t border-line pt-4">
          <button
            type="button"
            className={`${button} w-full bg-bg-subtle`}
            disabled={!!working}
            onClick={discover}
          >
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
        {!changed && (working === "test" || connection) && (
          <pre
            role="status"
            aria-label={t.connectionOutput}
            className={`selectable max-h-24 overflow-auto rounded-sm bg-bg-subtle px-3 py-2 text-[12px] wrap-anywhere whitespace-pre-wrap ${connection?.ok === false ? "text-danger" : "text-ink-soft"}`}
          >
            {working === "test" ? t.connectionBusy : connection?.text}
          </pre>
        )}
        <div className="flex items-center gap-2">
          <span title={footerStatus} className="min-w-0 flex-1 truncate text-[12px] text-ink-soft">
            {footerStatus}
          </span>
          <button
            type="button"
            title={
              changed
                ? t.saveBeforeTest
                : status?.key_required && !status.has_key
                  ? t.keyBeforeTest
                  : t.connectionIdle
            }
            disabled={
              !!working ||
              changed ||
              !status ||
              status.settings.disabled ||
              (status.key_required && !status.has_key)
            }
            className={button}
            onClick={testConnection}
          >
            {working === "test" ? t.testing : t.testConnection}
          </button>
          <button
            type="button"
            disabled={!!working || !changed}
            className={primary}
            onClick={saveConfiguration}
          >
            {working === "save" ? t.saving : t.saveModel}
          </button>
        </div>
      </div>
    </div>
  );
}

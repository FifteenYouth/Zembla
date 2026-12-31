import type { AgentAdvanced, AgentEffort, AgentSettings } from "../../ipc/client";
import catalog from "../../../crates/llm-proxy/reasoning-providers.json";

const fallbackModelAdvanced: AgentAdvanced = {
  temperature: null,
  max_output_tokens: null,
  timeout_seconds: 90,
  context_window_tokens: null,
  auto_compact_threshold: null,
  supports_vision: false,
};

// 网关常给模型名前置供应商，末尾还可能有量化或路由标签。
export function inferModelVision(model: string): boolean | undefined {
  const name = model.trim().toLowerCase().split("/").at(-1)?.split(":")[0] ?? "";
  if (!name) return undefined;
  if (/(?:^|[-_.])(?:audio|transcribe|tts|embedding|embed|rerank)(?:[-_.]|$)/.test(name))
    return false;
  if (
    /^(?:gpt-4o|chatgpt-4o|gpt-4\.[15]|gpt-4-turbo|gpt-5(?:\.\d+)?|o3(?!-mini)|o4-mini)(?:-|$)/.test(
      name,
    )
  )
    return true;
  if (
    /^claude-(?:3(?:[.-]\d+)?-(?:opus|sonnet|haiku)|(?:opus|sonnet|haiku)-[34])(?:[.-]|$)/.test(
      name,
    )
  )
    return true;
  if (/^gemini-(?:1\.5|[23](?:\.\d+)?)-(?:flash|pro)(?:-|$)/.test(name)) return true;
  if (/^qwen3\.5(?:-|$)|^glm-\d+(?:\.\d+)?v(?:-|$)|^kimi-k2\.5(?:-|$)/.test(name)) return true;
  if (/(?:^|[-_.])(?:vision|vl\d*|vlm|llava|pixtral|omni)(?:[-_.]|$)/.test(name)) return true;
  if (/^(?:deepseek-(?:chat|reasoner|flash|r1|v[34])|gpt-3\.5|o[13]-mini)(?:[.-]|$)/.test(name))
    return false;
  return undefined;
}

export function modelDefaults(base: AgentAdvanced, model: string): AgentAdvanced {
  return { ...base, supports_vision: inferModelVision(model) ?? base.supports_vision };
}

export function effectiveModelAdvanced(
  settings: AgentSettings | undefined,
  model: string,
): AgentAdvanced {
  const matched = model
    ? settings?.model_overrides?.find((entry) => entry.model === model)
    : undefined;
  if (!settings) return fallbackModelAdvanced;
  return matched?.advanced ?? modelDefaults(settings.advanced, model);
}

export const selectableEfforts = [
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;
type ExplicitEffort = (typeof selectableEfforts)[number];
type Provider = AgentSettings["provider"];
interface ReasoningProvider {
  id: string;
  name: string;
  hosts: readonly string[];
  suffixes: readonly string[];
  host_prefix?: string;
  base_url: string;
  levels: readonly string[];
  extra: readonly string[];
  doc: string;
  note: string;
}

export const reasoningProviders: readonly ReasoningProvider[] = catalog.providers;

export function reasoningProvider(provider: Provider | undefined, endpoint: string) {
  if (provider === "deep_seek" || provider === "open_ai") {
    const id = provider === "deep_seek" ? "deepseek" : "openai";
    return reasoningProviders.find((item) => item.id === id);
  }
  if (provider !== "compatible") return undefined;
  try {
    const host = new URL(endpoint).hostname.toLowerCase().replace(/\.$/, "");
    return reasoningProviders.find(
      (item) =>
        item.hosts.includes(host) ||
        ((!item.host_prefix || host.startsWith(item.host_prefix)) &&
          item.suffixes.some((suffix) => host.endsWith("." + suffix))),
    );
  } catch {
    return undefined;
  }
}

// A local OpenAI-compatible relay can route each model to a different vendor.
// Use these only to populate the chooser. The relay still owns the wire protocol.
const families: readonly [RegExp, string][] = [
  [/^gemini(?:[-.:]|$)/, "google"],
  [/^(?:gpt(?:[-.]|$)|o[134](?:[-.]|$)|chatgpt-)/, "openai"],
  [/^deepseek(?:[-.]|$)/, "deepseek"],
  [/^grok(?:[-.]|$)/, "xai"],
  [/^qwen(?:[0-9.-]|$)/, "qwen"],
  [/^(?:kimi|moonshot)(?:[-.]|$)/, "kimi"],
  [/^glm(?:[-.]|$)/, "glm"],
  [/^minimax(?:[-.]|$)/, "minimax"],
  [/^(?:mistral|magistral|codestral)(?:[-.]|$)/, "mistral"],
  [/^doubao(?:[-.]|$)/, "ark"],
  [/^step(?:[-.]|$)/, "stepfun"],
];

export function gatewayEffortProfile(model: string, name: string) {
  const segments = model.trim().toLowerCase().split("/");
  const alias = segments.at(-1) ?? "";
  const family = families.find(([pattern]) => pattern.test(alias))?.[1];
  const normalize = (value: string) => value.toLowerCase().replace(/[\s_-]/g, "");
  const labels = [segments.length > 1 ? (segments[0] ?? "") : "", name].map(normalize);
  const google = ["aistudio", "aistudio2api", "googleai", "geminiweb", "gemini"];
  const byName = labels.some((label) => google.includes(label))
    ? "google"
    : reasoningProviders.find(
        (item) => labels.includes(item.id) || labels.includes(normalize(item.name)),
      )?.id;
  const id = family ?? byName;
  return reasoningProviders.find((item) => item.id === id && item.levels.length > 0);
}

export function baseEfforts(profile: ReasoningProvider | undefined): readonly AgentEffort[] {
  return ["default", ...selectableEfforts.filter((level) => profile?.levels.includes(level))];
}

export function editableProviderEfforts(
  profile: ReasoningProvider | undefined,
): readonly ExplicitEffort[] {
  if (!profile) return selectableEfforts;
  return selectableEfforts.filter(
    (level) => profile.levels.includes(level) || profile.extra.includes(level),
  );
}

// Old saves used "max" for OpenAI's xhigh, and DeepSeek treated "medium" as "high".
export function resolveEffort(
  saved: AgentEffort,
  choices: readonly AgentEffort[],
  provider?: Provider,
  nativeEffort = false,
): AgentEffort {
  const effective =
    !nativeEffort && provider === "open_ai" && saved === "max"
      ? "xhigh"
      : !nativeEffort && provider === "deep_seek" && saved === "medium"
        ? "high"
        : saved;
  return choices.includes(effective) ? effective : "default";
}

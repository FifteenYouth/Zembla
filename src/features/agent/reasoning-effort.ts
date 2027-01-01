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

function matchVersion(pattern: RegExp, text: string): [number, number] | null {
  const match = pattern.exec(text);
  if (!match) return null;
  return [Number(match[1]), match[2] ? Number(match[2]) : 0];
}

// 网关常给模型名前置供应商，末尾还可能有量化或路由标签。
// 优先排除非视觉/纯文本模型，再按视觉标记与「家族 + 版本下限」判断，避免每出新代数都要补白名单。
export function inferModelVision(model: string): boolean | undefined {
  const name = model.trim().toLowerCase().split("/").at(-1)?.split(":")[0]?.split("@")[0] ?? "";
  if (!name) return undefined;

  // 1. 明确的纯音频 / 向量 / 审查 / 非对话生成与纯文本模型
  if (
    /(?:^|[-_.])(?:audio|transcribe|tts|whisper|speech|embedding|embed|rerank|moderation)(?:[-_.]|$)/.test(
      name,
    )
  )
    return false;
  if (/^(?:dall-e|imagen|veo|sora|lyria|chirp)(?:[-_.\d]|$)/.test(name)) return false;
  if (/^gpt-3(?:\.5)?(?:[-_.]|$)/.test(name)) return false;
  if (/^gpt-4(?:-\d{4}|-0314|-0613|-32k)?$/.test(name)) return false;
  if (/^o1-(?:mini|preview)(?:[-_.]|$)/.test(name)) return false;
  if (/^o3-mini(?:[-_.]|$)/.test(name)) return false;
  if (/^claude-(?:1|2(?:\.\d+)?|instant)(?:[-_.]|$)/.test(name)) return false;
  if (/^gemini-(?:1(?:\.0)?-pro|pro(?:-1(?:\.0)?)?)$/.test(name)) return false;
  if (/^grok-(?:1|2(?!.*vision)|3-mini)(?:[-_.]|$)/.test(name)) return false;
  if (/^deepseek-(?:chat|reasoner|flash|r1|v[234]|coder|prover)(?:[-_.]|$)/.test(name))
    return false;
  if (/^gemma-(?:[12]|3-1b)(?:[-_.]|$)/.test(name)) return false;

  // 2. 明确的视觉 / 多模态关键词
  if (
    /(?:^|[-_.])(?:vision|vl\d*|vlm|llava|pixtral|omni|qvq|internvl|cogvlm|minicpm-v)(?:[-_.]|$)/.test(
      name,
    )
  )
    return true;

  // 3. 家族 + 版本号下限
  // OpenAI
  if (/^(?:gpt-4o|chatgpt-4o|gpt-4-turbo)(?:[-_.]|$)/.test(name)) return true;
  const gptVer = matchVersion(/^gpt-(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (gptVer && (gptVer[0] >= 5 || (gptVer[0] === 4 && gptVer[1] >= 1))) return true;
  const chatgptVer = matchVersion(/^chatgpt-(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (chatgptVer && chatgptVer[0] >= 5) return true;
  const oVer = matchVersion(/^o(\d+)(?:[-_.]|$)/, name);
  if (oVer && (oVer[0] === 1 || oVer[0] >= 3)) return true;

  // Anthropic
  const claudeNumVer = matchVersion(/^claude-(\d+)(?:[.-](\d+))?(?:[-_.]|$)/, name);
  if (claudeNumVer && claudeNumVer[0] >= 3) return true;
  const claudeFamilyVer = matchVersion(
    /^claude-(?:opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?(?:[-_.]|$)/,
    name,
  );
  if (claudeFamilyVer && claudeFamilyVer[0] >= 3) return true;
  if (/^claude-mythos(?:[-_.]|$)/.test(name)) return true;

  // Google
  const geminiVer = matchVersion(/^gemini-(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (geminiVer && (geminiVer[0] >= 2 || (geminiVer[0] === 1 && geminiVer[1] >= 5))) return true;
  if (/^gemini-(?:exp|flash|pro|ultra|nano|helium|hydrogen|neon|carbon)(?:[-_.]|$)/.test(name))
    return true;
  const gemmaVer = matchVersion(/^gemma-(\d+)(?:[-_.]|$)/, name);
  if (gemmaVer && gemmaVer[0] >= 3) return true;

  // xAI
  const grokVer = matchVersion(/^grok-(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (grokVer && grokVer[0] >= 3) return true;

  // MiniMax
  if (/^minimax-01(?:[-_.]|$)/.test(name)) return true;
  const minimaxVer = matchVersion(/^minimax-m(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (minimaxVer && (minimaxVer[0] >= 3 || (minimaxVer[0] === 2 && minimaxVer[1] >= 5)))
    return true;

  // Qwen
  const qwenVer = matchVersion(/^qwen-?(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (qwenVer && (qwenVer[0] >= 4 || (qwenVer[0] === 3 && qwenVer[1] >= 5))) return true;

  // Zhipu GLM
  if (/^glm-\d+(?:\.\d+)?v(?:[-_.]|$)/.test(name)) return true;
  const glmVer = matchVersion(/^glm-(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (glmVer && glmVer[0] >= 5) return true;

  // Moonshot Kimi
  const kimiVer = matchVersion(/^kimi-k(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (kimiVer && (kimiVer[0] >= 3 || (kimiVer[0] === 2 && kimiVer[1] >= 5))) return true;

  // ByteDance Doubao / Seed
  const seedVer = matchVersion(/^(?:doubao-)?seed-(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (seedVer && (seedVer[0] >= 2 || (seedVer[0] === 1 && seedVer[1] >= 6))) return true;

  // Meta Llama
  const llamaVer = matchVersion(/^llama-(\d+)(?:\.(\d+))?(?:[-_.]|$)/, name);
  if (llamaVer && llamaVer[0] >= 4) return true;

  // Mistral
  const mistralVer = matchVersion(
    /^mistral-(?:small|medium|large)-(\d+)(?:\.(\d+))?(?:[-_.]|$)/,
    name,
  );
  if (mistralVer && (mistralVer[0] >= 4 || (mistralVer[0] === 3 && mistralVer[1] >= 1)))
    return true;

  // StepFun
  if (/^step-\d+(?:\.\d+)?[vo](?:[-_.]|$)/.test(name)) return true;
  const stepVer = matchVersion(/^step-(\d+)(?:[-_.]|$)/, name);
  if (stepVer && stepVer[0] >= 3) return true;

  // Amazon Nova
  if (/^nova-(?:lite|pro|premier|2)(?:[-_.]|$)/.test(name)) return true;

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
  if (!matched) return modelDefaults(settings.advanced, model);
  if (matched.vision_mode === "auto") {
    return {
      ...matched.advanced,
      supports_vision: inferModelVision(model) ?? settings.advanced.supports_vision,
    };
  }
  if (matched.vision_mode === "enabled") {
    return { ...matched.advanced, supports_vision: true };
  }
  if (matched.vision_mode === "disabled") {
    return { ...matched.advanced, supports_vision: false };
  }
  return matched.advanced;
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

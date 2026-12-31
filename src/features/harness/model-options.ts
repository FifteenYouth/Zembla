import type { AgentEffort, AgentSettingsStatus } from "../../ipc/client";
import {
  effectiveModelAdvanced,
  baseEfforts,
  editableProviderEfforts,
  gatewayEffortProfile,
  reasoningProvider,
} from "../agent/reasoning-effort";

const VENDOR_RULES: readonly [RegExp, string][] = [
  [/gemini|gemma|palm|imagen|veo/, "Google"],
  [/gpt[-.\d]|chatgpt|codex|^o[134](?:[-./]|$)|dall-e/, "OpenAI"],
  [/claude/, "Anthropic"],
  [/minimax|abab/, "MiniMax"],
  [/grok/, "xAI"],
  [/deepseek/, "DeepSeek"],
  [/qwen|qwq|qvq/, "Qwen"],
  [/glm-|chatglm|cogview/, "Zhipu"],
  [/kimi|moonshot/, "Moonshot"],
  [/doubao|seed-/, "ByteDance"],
  [/llama/, "Meta"],
  [/mistral|mixtral|pixtral|devstral/, "Mistral"],
  [/command-r|cohere/, "Cohere"],
  [/(?:^|[-/])yi-/, "01.AI"],
  [/(?:^|[-/])step-/, "StepFun"],
  [/hunyuan/, "Tencent"],
  [/ernie/, "Baidu"],
];

function capitalizeSegment(seg: string): string {
  const cleaned = seg.trim();
  if (!cleaned) return "其他";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** 根据模型 ID（优先匹配模型主体，再回退渠道前缀）归类厂商名称。 */
export function inferModelVendor(modelId: string): string {
  const trimmed = modelId.trim();
  const slashIdx = trimmed.indexOf("/");
  const prefix = slashIdx >= 0 ? trimmed.slice(0, slashIdx).toLowerCase() : "";
  const body = slashIdx >= 0 ? trimmed.slice(slashIdx + 1).toLowerCase() : trimmed.toLowerCase();

  for (const [pattern, vendor] of VENDOR_RULES) {
    if (pattern.test(body)) return vendor;
  }
  if (prefix) {
    for (const [pattern, vendor] of VENDOR_RULES) {
      if (pattern.test(prefix)) return vendor;
    }
    return capitalizeSegment(prefix);
  }
  return "其他";
}

/** 拆分聚合渠道前缀与短模型名，便于窄列表清晰显示。 */
export function formatModelShortName(modelId: string): { display: string; channel?: string } {
  const trimmed = modelId.trim();
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
    return {
      channel: trimmed.slice(0, slashIdx),
      display: trimmed.slice(slashIdx + 1),
    };
  }
  return { display: trimmed };
}

export function modelOptions(providers: AgentSettingsStatus[]) {
  return providers.flatMap(({ settings, endpoint, has_key, key_required }) =>
    [...new Set([settings.model, ...settings.extra_models])].filter(Boolean).map((model) => {
      const direct = reasoningProvider(settings.provider, endpoint);
      const available = editableProviderEfforts(direct);
      const custom = settings.effort_overrides?.find(
        (o) => o.model === model && o.endpoint === endpoint,
      );
      const levels: readonly AgentEffort[] = custom
        ? ["default", ...custom.levels.filter((l) => available.includes(l))]
        : baseEfforts(
            direct ??
              (settings.provider === "compatible"
                ? gatewayEffortProfile(model, settings.name)
                : undefined),
          );
      return {
        key: JSON.stringify([settings.id, model, endpoint]),
        label: settings.name + " · " + model,
        provider: settings.name,
        preferred: settings.preferred,
        ready: has_key || !key_required,
        levels,
        advanced: effectiveModelAdvanced(settings, model),
        route: {
          provider_id: settings.id,
          model,
          endpoint,
          effort: levels[0]!,
          native_effort: true,
        },
      };
    }),
  );
}
export type Option = ReturnType<typeof modelOptions>[number];

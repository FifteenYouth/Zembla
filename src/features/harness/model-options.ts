import type { AgentEffort, AgentSettingsStatus } from "../../ipc/client";
import {
  effectiveModelAdvanced,
  baseEfforts,
  editableProviderEfforts,
  gatewayEffortProfile,
  reasoningProvider,
} from "../agent/reasoning-effort";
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

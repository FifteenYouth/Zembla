import { useSyncExternalStore } from "react";
import type { AgentEffort, AgentSettings } from "../../ipc/client";
import catalog from "../../../crates/llm-proxy/reasoning-providers.json";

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
  const effective = !nativeEffort && provider === "open_ai" && saved === "max"
    ? "xhigh"
    : !nativeEffort && provider === "deep_seek" && saved === "medium"
      ? "high"
      : saved;
  return choices.includes(effective) ? effective : "default";
}

// Desktop WebView preference: isolated per configured profile, endpoint and model.
const event = "zembla-reasoning-efforts-changed";
const keyFor = (profileId: string, endpoint: string, model: string) =>
  "zembla.reasoning-efforts.v1:" + JSON.stringify([profileId, endpoint, model]);

function subscribe(notify: () => void) {
  window.addEventListener(event, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(event, notify);
    window.removeEventListener("storage", notify);
  };
}

export function useEffortOverride(profileId: string, endpoint: string, model: string) {
  const key = keyFor(profileId, endpoint, model);
  const saved = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    () => null,
  );
  try {
    const values: unknown = saved === null ? null : JSON.parse(saved);
    return Array.isArray(values)
      ? selectableEfforts.filter((effort) => values.includes(effort))
      : null;
  } catch {
    return null;
  }
}

export function saveEffortOverride(
  profileId: string,
  endpoint: string,
  model: string,
  efforts: readonly ExplicitEffort[] | null,
) {
  const key = keyFor(profileId, endpoint, model);
  if (efforts === null) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(efforts));
  window.dispatchEvent(new Event(event));
}

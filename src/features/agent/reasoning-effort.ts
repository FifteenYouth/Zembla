import { useSyncExternalStore } from "react";
import type { AgentEffort, AgentSettings } from "../../ipc/client";

export const selectableEfforts = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
type ExplicitEffort = (typeof selectableEfforts)[number];
type RouteProfile = Pick<AgentSettings, "provider" | "id">;
const defaultOnly = ["default"] as const;
const balanced = ["low", "medium", "high"] as const;

function family(model: string, name: string) {
  return (
    model === name ||
    (model.startsWith(name + "-") && /^\d{4}-\d{2}-\d{2}$/.test(model.slice(name.length + 1)))
  );
}

export function baseEfforts(
  provider: RouteProfile["provider"] | undefined,
  model: string,
): readonly AgentEffort[] {
  const id = model
    .trim()
    .toLowerCase()
    .replace(/^(models|openai|google|deepseek)\//, "");
  const is = (...names: string[]) => names.some((name) => family(id, name));
  let explicit: readonly ExplicitEffort[] = [];
  if (provider === "deep_seek") {
    if (is("deepseek-flash", "deepseek-v4-pro")) explicit = ["none", "low", "high", "max"];
    else if (is("deepseek-chat", "deepseek-reasoner")) return defaultOnly;
  }
  if (provider === "open_ai" || provider === "compatible") {
    if (is("gpt-5", "gpt-5-mini", "gpt-5-nano")) explicit = ["minimal", ...balanced];
    else if (is("gpt-5.1")) explicit = ["none", ...balanced];
    else if (is("gpt-5.2", "gpt-5.3-codex", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano")) {
      explicit = ["none", ...balanced, "xhigh"];
    } else if (is("gpt-5.6", "gpt-6.1-sol")) {
      explicit = [...(is("gpt-5.6") ? ["none" as const] : []), ...balanced, "xhigh", "max"];
    } else if (is("gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna")) {
      explicit = [...balanced, "xhigh", "max"];
    }
  }
  if (provider === "compatible") {
    if (
      is(
        "gemini-3-flash",
        "gemini-3-flash-preview",
        "gemini-3.1-flash-lite",
        "gemini-3.1-flash-lite-preview",
        "gemini-3.6-flash",
        "gemini-3.5-flash-lite",
      )
    ) {
      explicit = ["minimal", ...balanced];
    } else if (is("gemini-3-pro", "gemini-3-pro-preview")) explicit = ["low", "high"];
    else if (is("gemini-3.1-pro", "gemini-3.1-pro-preview", "gemini-3.1-pro-preview-customtools")) {
      explicit = balanced;
    } else if (is("gemini-2.5-flash", "gemini-2.5-flash-lite")) explicit = ["none", ...balanced];
    else if (is("gemini-2.5-pro", "gemini-4-carbon", "gemini-3.8-flash")) explicit = balanced;
    else if (is("gemini-4-neon", "gemini-4-hydrogen")) explicit = [...balanced, "xhigh"];
  }
  return explicit.length ? ["default", ...explicit] : defaultOnly;
}

// Old saves used "max" for OpenAI's xhigh, and DeepSeek treated "medium" as "high".
export function resolveEffort(
  saved: AgentEffort,
  choices: readonly AgentEffort[],
  provider?: RouteProfile["provider"],
): AgentEffort {
  if (choices.includes(saved)) return saved;
  if (provider === "open_ai" && saved === "max" && choices.includes("xhigh")) return "xhigh";
  if (provider === "deep_seek" && saved === "medium" && choices.includes("high")) return "high";
  return "default";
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

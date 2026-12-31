import { describe, expect, it } from "vitest";
import {
  baseEfforts,
  editableProviderEfforts,
  effectiveModelAdvanced,
  inferModelVision,
  gatewayEffortProfile,
  reasoningProvider,
  reasoningProviders,
  resolveEffort,
} from "./reasoning-effort";

describe("model image input", () => {
  it.each([
    "openai/GPT-5.4-mini",
    "gpt-4o-mini",
    "anthropic/claude-sonnet-4-5",
    "claude-3-5-haiku-latest",
    "gemini-2.5-pro",
    "Qwen/Qwen2.5-VL-7B-Instruct:free",
    "glm-4.5v",
    "deepseek-vl2",
  ])("recognizes %s", (id) => expect(inferModelVision(id)).toBe(true));

  it("keeps explicit overrides and falls back for unknown aliases", () => {
    const advanced = { ...effectiveModelAdvanced(undefined, ""), supports_vision: true };
    const settings = {
      id: "gateway",
      provider: "compatible" as const,
      model: "gpt-5.4",
      base_url: "",
      name: "gateway",
      disabled: false,
      preferred: false,
      advanced,
      extra_models: [],
      model_overrides: [{ model: "gpt-5.4", advanced: { ...advanced, supports_vision: false } }],
    };
    expect(effectiveModelAdvanced(settings, "gpt-5.4").supports_vision).toBe(false);
    expect(effectiveModelAdvanced(settings, "deepseek-flash").supports_vision).toBe(false);
    expect(effectiveModelAdvanced(settings, "custom").supports_vision).toBe(true);
    expect(
      effectiveModelAdvanced(
        { ...settings, advanced: { ...advanced, supports_vision: false } },
        "gpt-4o",
      ).supports_vision,
    ).toBe(true);
    expect(inferModelVision("gpt-4o-transcribe")).toBe(false);
    expect(inferModelVision("revision-v1")).toBeUndefined();
  });
});

describe("provider reasoning effort", () => {
  it("identifies gateway model families without using arbitrary substrings", () => {
    for (const model of ["gemini-helium", "gemini-web/gemini-4-hydrogen", "gemini-4-neon"]) {
      expect(gatewayEffortProfile(model, "relay")?.id).toBe("google");
    }
    expect(gatewayEffortProfile("alias", "AI Studio")?.id).toBe("google");
    expect(gatewayEffortProfile("goodapi/grok-4.7", "multi")?.id).toBe("xai");
    expect(gatewayEffortProfile("workbuddy/minimax-m4", "multi")?.id).toBe("minimax");
    expect(gatewayEffortProfile("gpt-5.4-mini", "multi")?.id).toBe("openai");
    expect(gatewayEffortProfile("test-not-gemini", "multi")).toBeUndefined();
  });

  it("chooses by configured API host, never by a model ID or URL text", () => {
    expect(reasoningProvider("open_ai", "")?.id).toBe("openai");
    expect(reasoningProvider("deep_seek", "")?.id).toBe("deepseek");
    expect(
      reasoningProvider("compatible", "https://generativelanguage.googleapis.com/v1beta/openai")
        ?.id,
    ).toBe("google");
    expect(reasoningProvider("compatible", "https://openrouter.ai/api/v1")?.id).toBe("openrouter");
    expect(reasoningProvider("compatible", "https://openrouter.ai.example.com/v1")).toBeUndefined();
    expect(
      reasoningProvider("compatible", "https://example.com/api.openai.com/claude-sonnet"),
    ).toBeUndefined();
    expect(reasoningProvider("compatible", "https://mini.openai.azure.com/openai/v1")?.id).toBe(
      "azure",
    );
    expect(reasoningProvider("compatible", "https://bedrock-mantle.us-east-1.api.aws/v1")?.id).toBe(
      "bedrock",
    );
    expect(reasoningProvider("compatible", "https://other.us-east-1.api.aws/v1")).toBeUndefined();
  });

  it("offers provider-specific choices, separates conditional choices and lists non-working routes", () => {
    const google = reasoningProvider(
      "compatible",
      "https://generativelanguage.googleapis.com/v1beta/openai",
    );
    expect(baseEfforts(google)).toEqual(["default", "low", "medium", "high", "xhigh"]);
    expect(editableProviderEfforts(google)).toContain("minimal");
    expect(baseEfforts(reasoningProvider("deep_seek", ""))).toEqual([
      "default",
      "none",
      "low",
      "high",
      "max",
    ]);
    const claude = reasoningProvider("compatible", "https://api.anthropic.com/v1");
    expect(baseEfforts(claude)).toEqual(["default"]);
    expect(editableProviderEfforts(claude)).toEqual([]);
    expect(baseEfforts(undefined)).toEqual(["default"]);
    expect(new Set(reasoningProviders.map((item) => item.id)).size).toBe(reasoningProviders.length);
    for (const entry of reasoningProviders) {
      expect(entry.doc).toMatch(/^https:\/\//);
      expect(editableProviderEfforts(entry)).toHaveLength(
        new Set([...entry.levels, ...entry.extra]).size,
      );
      if (entry.base_url)
        expect(reasoningProvider("compatible", entry.base_url)?.id).toBe(entry.id);
    }
  });

  it("uses a safe fallback for unsupported saved values and preserves old DeepSeek medium", () => {
    expect(
      resolveEffort("medium", baseEfforts(reasoningProvider("deep_seek", "")), "deep_seek"),
    ).toBe("high");
    const openAI = baseEfforts(reasoningProvider("open_ai", ""));
    expect(resolveEffort("max", openAI, "open_ai")).toBe("xhigh");
    expect(resolveEffort("max", openAI, "open_ai", true)).toBe("max");
    expect(resolveEffort("max", ["default", "max"], "open_ai")).toBe("default");
    expect(resolveEffort("max", openAI, "compatible")).toBe("max");
    expect(resolveEffort("xhigh", ["default", "low"])).toBe("default");
    expect(resolveEffort("none", ["default", "none"])).toBe("none");
  });
});

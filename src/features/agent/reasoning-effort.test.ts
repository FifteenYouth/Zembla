import { describe, expect, it } from "vitest";
import {
  baseEfforts,
  editableProviderEfforts,
  gatewayEffortProfile,
  reasoningProvider,
  reasoningProviders,
  resolveEffort,
} from "./reasoning-effort";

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

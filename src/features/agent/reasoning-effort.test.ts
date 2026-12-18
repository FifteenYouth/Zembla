import { describe, expect, it } from "vitest";
import { baseEfforts, resolveEffort } from "./reasoning-effort";

describe("model reasoning effort", () => {
  it("distinguishes OpenAI snapshots and nearby model families", () => {
    expect(baseEfforts("open_ai", "gpt-5.4-mini-2026-03-17")).toEqual([
      "default",
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(baseEfforts("open_ai", "gpt-5-mini")).toEqual([
      "default",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(baseEfforts("open_ai", "gpt-4.1")).toEqual(["default"]);
    expect(baseEfforts("open_ai", "gpt-5.4-future")).toEqual(["default"]);
  });

  it("does not reuse GPT presets for Gemini or assume all Gemini models have the same levels", () => {
    expect(baseEfforts("compatible", "google/gemini-3-flash-preview")).toEqual([
      "default",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(baseEfforts("compatible", "gemini-3.1-pro-preview")).toEqual([
      "default",
      "low",
      "medium",
      "high",
    ]);
    expect(baseEfforts("compatible", "gemini-2.5-pro")).not.toContain("none");
    expect(baseEfforts("compatible", "writing-gateway")).toEqual(["default"]);
  });

  it("uses safe fallbacks for unsupported saved levels and preserves legacy mappings", () => {
    expect(resolveEffort("max", baseEfforts("open_ai", "gpt-5.4"), "open_ai")).toBe("xhigh");
    expect(resolveEffort("medium", baseEfforts("deep_seek", "deepseek-flash"), "deep_seek")).toBe(
      "high",
    );
    expect(resolveEffort("xhigh", baseEfforts("compatible", "gemini-3-flash-preview"))).toBe(
      "default",
    );
    expect(resolveEffort("none", ["default", "none"])).toBe("none");
  });
});

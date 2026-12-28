import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { zhCN } from "../../i18n/zh-CN";
import { ComposerOptions } from "./composer-options";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  container.remove();
});

describe("ComposerOptions compact effort selector", () => {
  it("applies reasoning effort in a single click with no slider or customization form", () => {
    const onModel = vi.fn();
    const onEffort = vi.fn();

    act(() => {
      root.render(
        <ComposerOptions
          providerId="p1"
          model="gemini-2.5-pro"
          effort="default"
          effortChoices={["default", "low", "medium", "high", "xhigh"]}
          groups={[{ id: "p1", name: "Google Gemini", models: ["gemini-2.5-pro"] }]}
          disabled={false}
          onModel={onModel}
          onEffort={onEffort}
        />,
      );
    });

    const effortBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zhCN.agent.effort}"]`,
    );
    expect(effortBtn).not.toBeNull();

    act(() => {
      effortBtn?.click();
    });

    // 无滑块、无二次确认「应用」、无自定义档位表单
    expect(container.querySelector('input[type="range"]')).toBeNull();
    expect(container.querySelector("details")).toBeNull();

    const highBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("high") && !btn.textContent.includes("xhigh"),
    );
    expect(highBtn).toBeDefined();

    act(() => {
      highBtn?.click();
    });

    expect(onEffort).toHaveBeenCalledWith("high");
    expect(effortBtn?.getAttribute("aria-expanded")).toBe("false");
  });

  it("hides effort button when the model exposes no selectable effort levels", () => {
    act(() => {
      root.render(
        <ComposerOptions
          providerId="p1"
          model="plain-model"
          effort="default"
          effortChoices={["default"]}
          groups={[{ id: "p1", name: "Local", models: ["plain-model"] }]}
          disabled={false}
          onModel={vi.fn()}
          onEffort={vi.fn()}
        />,
      );
    });

    expect(
      container.querySelector(`button[aria-label="${zhCN.agent.effort}"]`),
    ).toBeNull();
  });
});

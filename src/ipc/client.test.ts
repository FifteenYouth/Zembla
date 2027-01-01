import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attachmentImport: vi.fn(),
  attachmentImageData: vi.fn(),
  agentGetSettings: vi.fn(),
  agentSaveSettings: vi.fn(),
  agentComplete: vi.fn(),
  agentCancelComplete: vi.fn(),
}));

vi.mock("./bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: ((value: unknown) => void) | null = null;
  },
}));

import {
  AppErrorException,
  agentComplete,
  attachmentImageData,
  attachmentImport,
  getAgentSettings,
  saveAgentSettings,
} from "./client";
import { effectiveModelAdvanced } from "../features/agent/reasoning-effort";
import type { AppError } from "./bindings";

describe("AppErrorException", () => {
  it("保留错误码与中文消息", () => {
    const err: AppError = {
      code: "INVALID_NAME",
      message: "文件名不合法：含有 /",
      detail: null,
    };
    const ex = new AppErrorException(err);
    expect(ex.code).toBe("INVALID_NAME");
    expect(ex.message).toBe("文件名不合法：含有 /");
    expect(ex.detail).toBeNull();
    expect(ex).toBeInstanceOf(Error);
  });

  it("把缺失的 detail 归一为 null", () => {
    const ex = new AppErrorException({ code: "IO", message: "读写失败" });
    expect(ex.detail).toBeNull();
  });
});

describe("attachment IPC wrappers", () => {
  beforeEach(() => {
    mocks.attachmentImport.mockReset();
    mocks.attachmentImageData.mockReset();
  });

  it("校验并返回附件导入结果", async () => {
    mocks.attachmentImport.mockResolvedValue({
      imported: [
        {
          path: "资料/附件/笔记.md",
          name: "笔记.md",
          kind: "document",
          extension: "md",
          size_bytes: 12,
          hash: "a".repeat(64),
        },
      ],
      rejected: [{ name: "归档.zip", message: "不支持的文件类型" }],
    });
    const result = await attachmentImport("work-1", ["C:/tmp/笔记.md", "C:/tmp/归档.zip"]);
    expect(result.imported[0]?.path).toBe("资料/附件/笔记.md");
    expect(result.rejected[0]?.message).toContain("不支持");
    expect(mocks.attachmentImport).toHaveBeenCalledWith("work-1", [
      "C:/tmp/笔记.md",
      "C:/tmp/归档.zip",
    ]);
  });

  it("拒绝不符合契约的附件返回载荷", async () => {
    mocks.attachmentImport.mockResolvedValue({
      imported: [{ path: "资料/附件/笔记.md", name: "笔记.md", kind: "unknown" }],
      rejected: [],
    });
    await expect(attachmentImport("work-1", ["C:/tmp/笔记.md"])).rejects.toBeInstanceOf(
      Error,
    );
  });

  it("校验并返回图片 data URL", async () => {
    mocks.attachmentImageData.mockResolvedValue({
      data_url: "data:image/png;base64,AAAA",
      mime: "image/png",
      width: 8,
      height: 8,
    });
    const result = await attachmentImageData("work-1", "资料/附件/图.png");
    expect(result.mime).toBe("image/png");
    expect(mocks.attachmentImageData).toHaveBeenCalledWith(
      "work-1",
      "资料/附件/图.png",
    );
    mocks.attachmentImageData.mockResolvedValue({
      data_url: "not-a-data-url",
      mime: "image/png",
      width: 8,
      height: 8,
    });
    await expect(
      attachmentImageData("work-1", "资料/附件/图.png"),
    ).rejects.toBeInstanceOf(Error);
  });
});

describe("provider settings schema", () => {
  it("旧服务商配置缺少 supports_vision 时按 false 解析", async () => {
    mocks.agentGetSettings.mockResolvedValue([
      {
        settings: {
          id: "legacy",
          name: "DeepSeek",
          provider: "deep_seek",
          base_url: "",
          model: "deepseek-flash",
          extra_models: [],
          disabled: false,
          preferred: false,
          advanced: { temperature: null, max_output_tokens: null, timeout_seconds: 90 },
        },
        endpoint: "https://api.deepseek.com/chat/completions",
        has_key: true,
        key_required: true,
      },
    ]);
    const statuses = await getAgentSettings();
    expect(statuses[0]?.settings.advanced.supports_vision).toBe(false);
  });

  it("按模型覆盖高级选项并向服务商默认兜底", async () => {
    mocks.agentGetSettings.mockResolvedValue([
      {
        settings: {
          id: "gateway",
          name: "Gateway",
          provider: "compatible",
          base_url: "https://example.com/v1",
          model: "gemini-2.5-pro",
          extra_models: ["deepseek-chat"],
          disabled: false,
          preferred: false,
          advanced: {
            temperature: null,
            max_output_tokens: null,
            timeout_seconds: 90,
            context_window_tokens: 64_000,
            auto_compact_threshold: 82,
            supports_vision: false,
          },
          model_overrides: [
            {
              model: "gemini-2.5-pro",
              advanced: {
                temperature: 0.7,
                max_output_tokens: 16384,
                timeout_seconds: 120,
                context_window_tokens: 1_048_576,
                auto_compact_threshold: 85,
                supports_vision: true,
              },
            },
          ],
        },
        endpoint: "https://example.com/v1/chat/completions",
        has_key: true,
        key_required: true,
      },
    ]);
    const statuses = await getAgentSettings();
    const settings = statuses[0]?.settings;
    expect(effectiveModelAdvanced(settings, "gemini-2.5-pro")).toMatchObject({
      context_window_tokens: 1_048_576,
      supports_vision: true,
      timeout_seconds: 120,
    });
    expect(effectiveModelAdvanced(settings, "deepseek-chat")).toMatchObject({
      context_window_tokens: 64_000,
      supports_vision: false,
      timeout_seconds: 90,
    });
  });

  it("解析 vision_mode 并在保存时透传给 Rust 命令", async () => {
    const statusPayload = {
      settings: {
        id: "gateway",
        name: "Gateway",
        provider: "compatible" as const,
        base_url: "https://example.com/v1",
        model: "gemini-web/gemini-4-neon",
        extra_models: ["goodapi/grok-4.7", "custom-vl", "legacy-model"],
        disabled: false,
        preferred: false,
        advanced: {
          temperature: null,
          max_output_tokens: null,
          timeout_seconds: 90,
          context_window_tokens: null,
          auto_compact_threshold: null,
          supports_vision: false,
        },
        model_overrides: [
          {
            model: "gemini-web/gemini-4-neon",
            advanced: {
              temperature: null,
              max_output_tokens: null,
              timeout_seconds: 120,
              context_window_tokens: null,
              auto_compact_threshold: null,
              supports_vision: false,
            },
            vision_mode: "auto" as const,
          },
          {
            model: "goodapi/grok-4.7",
            advanced: {
              temperature: null,
              max_output_tokens: null,
              timeout_seconds: 90,
              context_window_tokens: null,
              auto_compact_threshold: null,
              supports_vision: true,
            },
            vision_mode: "disabled" as const,
          },
          {
            model: "custom-vl",
            advanced: {
              temperature: null,
              max_output_tokens: null,
              timeout_seconds: 90,
              context_window_tokens: null,
              auto_compact_threshold: null,
              supports_vision: false,
            },
            vision_mode: "enabled" as const,
          },
          {
            model: "legacy-model",
            advanced: {
              temperature: null,
              max_output_tokens: null,
              timeout_seconds: 90,
              context_window_tokens: null,
              auto_compact_threshold: null,
              supports_vision: true,
            },
          },
        ],
      },
      endpoint: "https://example.com/v1/chat/completions",
      has_key: true,
      key_required: true,
    };

    mocks.agentGetSettings.mockResolvedValue([statusPayload]);
    mocks.agentSaveSettings.mockResolvedValue(statusPayload);

    const [loaded] = await getAgentSettings();
    const overrides = loaded?.settings.model_overrides ?? [];
    expect(overrides.map((entry) => [entry.model, entry.vision_mode])).toEqual([
      ["gemini-web/gemini-4-neon", "auto"],
      ["goodapi/grok-4.7", "disabled"],
      ["custom-vl", "enabled"],
      ["legacy-model", undefined],
    ]);

    await saveAgentSettings(loaded!.settings);
    expect(mocks.agentSaveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        model_overrides: [
          expect.objectContaining({ model: "gemini-web/gemini-4-neon", vision_mode: "auto" }),
          expect.objectContaining({ model: "goodapi/grok-4.7", vision_mode: "disabled" }),
          expect.objectContaining({ model: "custom-vl", vision_mode: "enabled" }),
          expect.objectContaining({ model: "legacy-model", vision_mode: null }),
        ],
      }),
    );
  });
});

describe("agentComplete cancellation", () => {
  beforeEach(() => {
    mocks.agentComplete.mockReset();
    mocks.agentCancelComplete.mockReset();
  });

  it("传递 request_id 并在 AbortSignal 中止时调用 agentCancelComplete", async () => {
    const controller = new AbortController();
    let capturedRequestId: string | null = null;
    let resolveRequest: ((value: string) => void) | undefined;
    mocks.agentComplete.mockImplementationOnce(
      (_input: string, route: { request_id?: string | null }) => {
        capturedRequestId = route.request_id ?? null;
        return new Promise((resolve) => {
          resolveRequest = resolve;
        });
      },
    );
    mocks.agentCancelComplete.mockResolvedValue(true);

    const pending = agentComplete(
      "{}",
      { endpoint: "https://api.deepseek.com/chat/completions", model: "demo", effort: "default" },
      () => {},
      undefined,
      controller.signal,
    );
    expect(typeof capturedRequestId).toBe("string");
    controller.abort();
    expect(mocks.agentCancelComplete).toHaveBeenCalledWith(capturedRequestId);
    resolveRequest?.("{}");
    await pending;
  });
  it("用量收据只送回归属会话，不渲染为正文或发给厂商", async () => {
    const report=vi.fn(), shown=vi.fn();
    const stats={requests:1,settled:1,reported:1,tokens:120,cached:80,cache_input:100,cache_samples:1,speed_output:20,speed_ms:500,speed_estimates:0};
    const receipt={session:stats,rounds:{"0":stats}};
    const usage_scope={work_id:"work",area:"outline",session_id:"session",through_seq:0};
    mocks.agentComplete.mockImplementationOnce((_input:string, route:Record<string,unknown>, channel:{onmessage:(chunk:unknown)=>void})=>{
      expect(route.usage_scope).toEqual(usage_scope);
      expect(typeof route.request_id).toBe("string");
      expect(route.onUsage).toBeUndefined();
      channel.onmessage({kind:"usage",text:JSON.stringify(receipt)});
      return Promise.resolve("{}");
    });
    const prefs={endpoint:"http://localhost:8888",model:"demo",effort:"default" as const, usage_scope,onUsage:report};
    await agentComplete("{}",prefs,shown);
    expect(report).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(shown).not.toHaveBeenCalled();
  });

});

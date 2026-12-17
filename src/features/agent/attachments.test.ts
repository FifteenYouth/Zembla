import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSettingsStatus, MessageAttachment } from "../../ipc/client";

const ipc = vi.hoisted(() => ({
  agentExtractMaterial: vi.fn(),
  attachmentImageData: vi.fn(),
}));
vi.mock("../../ipc/client", () => ipc);

import {
  buildUserModelContent,
  enrichAttachmentExcerpts,
  providerSupportsVision,
  resolveChatImages,
  type ChatMessage,
} from "./attachments";

const docAttachment: MessageAttachment = {
  path: "资料/附件/资料.pdf",
  name: "资料.pdf",
  kind: "document",
  extension: "pdf",
  size_bytes: 1024,
  hash: "a".repeat(64),
  excerpt: "第一段摘录内容",
};
const imageAttachment: MessageAttachment = {
  path: "资料/附件/人物.png",
  name: "人物.png",
  kind: "image",
  extension: "png",
  size_bytes: 2048,
  hash: "b".repeat(64),
};

function settings(value: boolean): AgentSettingsStatus {
  return {
    settings: {
      id: "legacy",
      name: "DeepSeek",
      provider: "deep_seek",
      base_url: "",
      model: "deepseek-flash",
      extra_models: [],
      disabled: false,
      preferred: false,
      advanced: {
        temperature: null,
        max_output_tokens: null,
        timeout_seconds: 90,
        context_window_tokens: null,
        auto_compact_threshold: null,
        supports_vision: value,
      },
    },
    endpoint: "https://example.com/v1/chat/completions",
    has_key: true,
    key_required: true,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("attachment message assembly", () => {
  it("reads the provider vision switch and defaults to false when absent", () => {
    const preferences = {
      endpoint: "https://example.com/v1/chat/completions",
      model: "demo",
    };
    expect(providerSupportsVision([settings(true)], preferences)).toBe(true);
    expect(providerSupportsVision([settings(false)], preferences)).toBe(false);
    expect(providerSupportsVision([], preferences)).toBe(false);
    const withoutVision = settings(false);
    withoutVision.settings.advanced.supports_vision = false;
    expect(providerSupportsVision([withoutVision], preferences)).toBe(false);
  });

  it("builds a text context block and multimodal content parts for images", () => {
    const plain = buildUserModelContent("请阅读附件", [docAttachment]);
    expect(typeof plain).toBe("string");
    expect(plain).toContain("文本附件：资料.pdf");
    expect(plain).toContain("资料/附件/资料.pdf");
    expect(plain).toContain("第一段摘录内容");
    expect(plain).toContain("extract_material");

    const multimodal = buildUserModelContent("看看图片", [docAttachment, imageAttachment], [
      { name: "人物.png", dataUrl: "data:image/png;base64,AAAA" },
    ]);
    expect(Array.isArray(multimodal)).toBe(true);
    if (!Array.isArray(multimodal)) throw new Error("应返回内容段数组");
    expect(multimodal[0]?.type).toBe("text");
    if (multimodal[0]?.type === "text") {
      expect(multimodal[0].text).toContain("图片附件：人物.png");
    }
    expect(multimodal[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAAA" },
    });

    const missing = buildUserModelContent("看看图片", [imageAttachment], [
      { name: "人物.png", missing: true },
    ]);
    expect(typeof missing).toBe("string");
    expect(missing).toContain("暂时无法读取");
  });

  it("extracts excerpts with per-file and total budget plus truncation notes", async () => {
    ipc.agentExtractMaterial.mockResolvedValue({
      path: "资料/附件/资料.pdf",
      format: "pdf",
      size_bytes: 1024,
      total_lines: 300,
      start_line: 1,
      end_line: 120,
      truncated: true,
      text: "摘".repeat(5000),
      warning: null,
    });
    const longDoc: MessageAttachment = { ...docAttachment };
    const enriched = await enrichAttachmentExcerpts("work-1", [longDoc, imageAttachment]);
    expect(ipc.agentExtractMaterial).toHaveBeenCalledWith(
      "work-1",
      "资料/附件/资料.pdf",
      1,
      120,
    );
    expect(enriched[0]?.excerpt).toContain("摘".repeat(3900));
    expect((enriched[0]?.excerpt ?? "").length).toBeLessThanOrEqual(4000);
    expect(enriched[0]?.excerpt).toContain("摘录已截断");
    expect(enriched[1]).toEqual(imageAttachment);

    ipc.agentExtractMaterial.mockRejectedValue(new Error("提取失败"));
    const failed = await enrichAttachmentExcerpts("work-1", [{ ...docAttachment }]);
    expect(failed[0]?.excerpt).toBeUndefined();
  });

  it("resolves and caches image data URLs across history and marks missing files", async () => {
    ipc.attachmentImageData.mockImplementation((_workId: string, path: string) =>
      path.endsWith("人物.png")
        ? Promise.resolve({
            data_url: "data:image/png;base64,AAAA",
            mime: "image/png",
            width: 8,
            height: 8,
          })
        : Promise.reject(new Error("文件缺失")),
    );
    const missingImage: MessageAttachment = {
      ...imageAttachment,
      path: "资料/附件/缺失.png",
      name: "缺失.png",
    };
    const messages: ChatMessage[] = [
      { role: "user", content: "第一轮", attachments: [imageAttachment] },
      { role: "assistant", content: "好的" },
      { role: "user", content: "第二轮", attachments: [imageAttachment, missingImage] },
    ];
    const resolved = await resolveChatImages("work-1", messages);
    expect(ipc.attachmentImageData).toHaveBeenCalledTimes(2);
    expect(resolved[0]?.images).toEqual([
      { name: "人物.png", dataUrl: "data:image/png;base64,AAAA" },
    ]);
    expect(resolved[2]?.images).toEqual([
      { name: "人物.png", dataUrl: "data:image/png;base64,AAAA" },
      { name: "缺失.png", missing: true },
    ]);
  });

  it("omits older image turns beyond maxImageTurns and enforces byte budget (Q9)", async () => {
    const bigDataUrl = `data:image/png;base64,${"A".repeat(400)}`;
    ipc.attachmentImageData.mockResolvedValue({
      data_url: bigDataUrl,
      mime: "image/png",
      width: 64,
      height: 64,
    });
    const img1: MessageAttachment = { ...imageAttachment, path: "资料/附件/图1.png", name: "图1.png" };
    const img2: MessageAttachment = { ...imageAttachment, path: "资料/附件/图2.png", name: "图2.png" };
    const img3: MessageAttachment = { ...imageAttachment, path: "资料/附件/图3.png", name: "图3.png" };
    const messages: ChatMessage[] = [
      { role: "user", content: "第一轮", attachments: [img1] },
      { role: "assistant", content: "收到1" },
      { role: "user", content: "第二轮", attachments: [img2] },
      { role: "assistant", content: "收到2" },
      { role: "user", content: "第三轮", attachments: [img3] },
    ];
    // 仅允许保留最近 2 轮含图，第 1 轮自动降级且不触发磁盘读取
    const resolved = await resolveChatImages("work-1", messages, {
      maxImageTurns: 2,
      maxTotalBytes: 600,
    });
    expect(ipc.attachmentImageData).toHaveBeenCalledTimes(2);
    expect(resolved[0]?.images).toEqual([{ name: "图1.png", omitted: true }]);
    // 第三轮（最新）在预算内保留原图；第二轮累加超 600 字节降级为 omitted
    expect(resolved[4]?.images).toEqual([{ name: "图3.png", dataUrl: bigDataUrl }]);
    expect(resolved[2]?.images).toEqual([{ name: "图2.png", omitted: true }]);

    const downgraded = buildUserModelContent("第一轮", [img1], resolved[0]?.images);
    expect(typeof downgraded).toBe("string");
    expect(downgraded).toContain("早期轮次已省略原图");
  });
});

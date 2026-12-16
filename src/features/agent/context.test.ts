import { describe, expect, it } from "vitest";
import {
  buildCompactedHistoryPayload,
  computeContextBreakdown,
  emptyTelemetry,
  estimateTextTokens,
  formatCompactTokens,
  inferContextWindow,
  recordStepMetrics,
} from "./context";

describe("context metrics and breakdown", () => {
  it("infers context windows by model family and respects explicit overrides", () => {
    expect(inferContextWindow("gemini-4-neon")).toBe(1_000_000);
    expect(inferContextWindow("claude-sonnet-4")).toBe(200_000);
    expect(inferContextWindow("deepseek-flash")).toBe(128_000);
    expect(inferContextWindow("gpt-5.4")).toBe(256_000);
    expect(inferContextWindow("custom-model", 65_536)).toBe(65_536);
  });

  it("formats compact token numbers and records streaming telemetry cleanly", () => {
    expect(formatCompactTokens(850)).toBe("850");
    expect(formatCompactTokens(99_900)).toBe("99.9k");
    expect(formatCompactTokens(512_000)).toBe("512k");
    expect(formatCompactTokens(1_250_000)).toBe("1.3M");

    const t1 = recordStepMetrics(
      emptyTelemetry(),
      {
        prompt_tokens: 1000,
        completion_tokens: 200,
        cached_tokens: 900,
        ttft_ms: 500,
        duration_ms: 2500,
      },
      "",
    );
    expect(t1.lastTtftSec).toBe(0.5);
    expect(t1.lastTokPerSec).toBe(100);
    expect(t1.lastCacheRatio).toBe(90);
    expect(t1.avgCacheRatio).toBe(90);

    const t2 = recordStepMetrics(
      t1,
      {
        prompt_tokens: 1000,
        completion_tokens: 100,
        cached_tokens: 500,
        ttft_ms: 400,
        duration_ms: 1400,
      },
      "",
    );
    expect(t2.lastCacheRatio).toBe(50);
    expect(t2.avgCacheRatio).toBe(70);
  });

  it("slices active history after the latest compaction boundary and computes breakdown", () => {
    const messages = [
      { role: "user" as const, content: "非常早的第一条提问" },
      { role: "assistant" as const, content: "非常早的第一条回复" },
      {
        role: "notice" as const,
        content: "已压缩 2 条早期对话",
        compaction: {
          summary: "关键人物林晚设定完成。",
          compacted_count: 2,
          before_tokens: 400,
          after_tokens: 40,
          created_at: "2026-12-14T10:00:00Z",
        },
      },
      { role: "user" as const, content: "继续写第二章雨夜" },
    ];
    const payload = buildCompactedHistoryPayload(messages);
    expect(payload).toHaveLength(2);
    expect(payload[0]?.content).toContain("关键人物林晚设定完成");
    expect(payload[1]?.content).toBe("继续写第二章雨夜");

    const breakdown = computeContextBreakdown({
      model: "deepseek-flash",
      messages,
      autoCompactThreshold: 80,
    });
    expect(breakdown.limitTokens).toBe(128_000);
    expect(breakdown.thresholdPercent).toBe(80);
    expect(breakdown.systemTokens).toBeGreaterThan(0);
    expect(breakdown.messageTokens).toBeGreaterThan(estimateTextTokens("关键人物林晚设定完成。"));
    expect(breakdown.percentage + breakdown.remainingPercentage).toBe(100);
  });

  it("attachments contribute excerpt tokens and images use a small fixed estimate", () => {
    const baseMessages = [{ role: "user" as const, content: "提问" }];
    const documentMessages = [
      {
        role: "user" as const,
        content: "提问",
        attachments: [
          {
            path: "资料/附件/长文.pdf",
            name: "长文.pdf",
            kind: "document" as const,
            extension: "pdf",
            size_bytes: 100,
            hash: "a".repeat(64),
            excerpt: "长".repeat(1000),
          },
        ],
      },
    ];
    const imageMessages = [
      {
        role: "user" as const,
        content: "提问",
        attachments: [
          {
            path: "资料/附件/图.png",
            name: "图.png",
            kind: "image" as const,
            extension: "png",
            size_bytes: 100,
            hash: "b".repeat(64),
          },
        ],
      },
    ];
    const base = computeContextBreakdown({
      model: "deepseek-flash",
      messages: baseMessages,
    });
    const documentBreakdown = computeContextBreakdown({
      model: "deepseek-flash",
      messages: documentMessages,
    });
    const imageBreakdown = computeContextBreakdown({
      model: "deepseek-flash",
      messages: imageMessages,
    });
    expect(documentBreakdown.messageTokens).toBeGreaterThan(base.messageTokens + 500);
    expect(imageBreakdown.messageTokens - base.messageTokens).toBeLessThan(400);
    const payload = buildCompactedHistoryPayload(documentMessages);
    expect(payload[0]?.attachments?.[0]?.path).toBe("资料/附件/长文.pdf");
  });
});

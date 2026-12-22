import { describe, expect, it } from "vitest";
import {
  buildCompactedHistoryPayload,
  computeContextBreakdown,
  computeRuntimeContextBreakdown,
  emptyTelemetry,
  estimateTextTokens,
  extractLatestPlan,
  findArchivedCompactionCutoff,
  formatCompactTokens,
  inferContextWindow,
  recordStepMetrics,
  sliceAfterLatestCompaction,
  updateInference,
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

  it("按输入 token 加权，0% 不等于未知，且不把旧的命中率搬进新请求", () => {
    const t1 = recordStepMetrics(emptyTelemetry(), {prompt_tokens:100,cached_tokens:80,
      completion_tokens:30,duration_ms:1000,decode_ms:500}, "");
    expect(t1).toMatchObject({lastCacheRatio:80,avgCacheRatio:80,lastTokPerSec:60,speedSource:"reported",speedWindow:"generation"});
    const ongoing = updateInference(t1, {kind:"started"});
    expect(ongoing).toMatchObject({
      inferenceActive: true,
      lastCacheRatio: null,
      avgCacheRatio: 80,
      lastTokPerSec: null,
      lastPromptTokens: 100,
      lastCompletionTokens: 30,
    });
    const duringBreakdown = computeContextBreakdown({
      model: "deepseek-chat",
      contextWindowTokens: 1000,
      messages: [{ role: "user", content: "hi" }],
      toolSchemaBytes: 0,
      systemPromptChars: 0,
      telemetry: ongoing,
    });
    expect(duringBreakdown.usedTokens).toBe(130);
    const zero = recordStepMetrics(ongoing,{prompt_tokens:900,cached_tokens:0,duration_ms:600,decode_ms:null},"所见输出");
    expect(zero).toMatchObject({inferenceActive:false,lastCacheRatio:0,avgCacheRatio:8,cacheSampleCount:2,speedSource:"estimate",speedWindow:"request",lastPromptTokens:900});
    for (const invalid of [{prompt_tokens:1000},{prompt_tokens:1000,cached_tokens:1200}]) {
      const missing=recordStepMetrics(zero,invalid,"");
      expect(missing).toMatchObject({lastCacheRatio:null,avgCacheRatio:8,cacheSampleCount:2,lastTokPerSec:null,lastPromptTokens:1000});
    }
    const noPrompt = recordStepMetrics(zero, { duration_ms: 400 }, "继续");
    expect(noPrompt).toMatchObject({ lastCacheRatio: null, lastPromptTokens: 900, avgCacheRatio: 8 });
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

  it("preserves kept_recent_count messages across single and chained compactions (Q2)", () => {
    const messages = [
      { role: "user" as const, content: "第一轮提问" },
      { role: "assistant" as const, content: "第一轮回复" },
      { role: "user" as const, content: "第二轮提问" },
      { role: "assistant" as const, content: "第二轮回复" },
      { role: "user" as const, content: "第三轮提问" },
      { role: "assistant" as const, content: "第三轮回复" },
      {
        role: "notice" as const,
        content: "已压缩 4 条对话",
        compaction: {
          summary: "第一阶段摘要",
          compacted_count: 4,
          before_tokens: 1000,
          after_tokens: 100,
          created_at: "2026-12-16T10:00:00Z",
          kept_recent_count: 2,
        },
      },
      { role: "user" as const, content: "第四轮提问" },
    ];

    const payload = buildCompactedHistoryPayload(messages);
    expect(payload.map((m) => m.content)).toEqual([
      "[早期对话摘要]\n第一阶段摘要",
      "第三轮提问",
      "第三轮回复",
      "第四轮提问",
    ]);
    expect(payload[0]?.role).toBe("assistant");

    // 连续二次压缩且中间仅新增 1 条消息时，仍能精确保留活跃区末尾 2 条而不越界捞回旧消息
    const chained = [
      ...messages,
      {
        role: "notice" as const,
        content: "二次压缩",
        compaction: {
          summary: "第二阶段摘要",
          compacted_count: 1,
          before_tokens: 500,
          after_tokens: 80,
          created_at: "2026-12-16T10:05:00Z",
          kept_recent_count: 2,
        },
      },
    ];
    const sliced = sliceAfterLatestCompaction(chained);
    expect(sliced.compactionCount).toBe(2);
    expect(sliced.compactionSummary).toBe("第二阶段摘要");
    expect(sliced.activeMessages.map((m) => m.content)).toEqual(["第三轮回复", "第四轮提问"]);
    // 尾部首条为 assistant 时摘要角色切换为 user 避免同角色连排
    const chainedPayload = buildCompactedHistoryPayload(chained);
    expect(chainedPayload[0]?.role).toBe("user");
    expect(chainedPayload[1]?.role).toBe("assistant");
  });

  it("counts runtime tool outputs and calibrates from provider prompt_tokens (Q3)", () => {
    const messages = [
      { role: "system" as const, content: "你是写作助手" },
      { role: "user" as const, content: "检查第一章" },
      {
        role: "assistant" as const,
        content: null,
        tool_calls: [
          { id: "call_1", type: "function" as const, function: { name: "read_file", arguments: '{"path":"正文/01.md"}' } },
        ],
      },
      {
        role: "tool" as const,
        tool_call_id: "call_1",
        content: "第一章雨夜灯影正文内容。".repeat(400),
      },
    ];
    const breakdown = computeRuntimeContextBreakdown({
      model: "deepseek-flash",
      contextWindowTokens: 8192,
      autoCompactThreshold: 60,
      messages,
    });
    expect(breakdown.toolTokens).toBeGreaterThan(3500);
    expect(breakdown.percentage).toBeGreaterThanOrEqual(60);

    // 校准值叠加新增 tool 增量
    const calibrated = computeRuntimeContextBreakdown({
      model: "deepseek-flash",
      contextWindowTokens: 16_384,
      messages,
      calibration: { promptTokens: 5000, completionTokens: 300, messageCountAtCalibration: 3 },
    });
    expect(calibrated.usedTokens).toBeGreaterThan(9000);
  });

  it("attaches concise tool_summary to assistant turns and extracts latest persisted plan (Q8)", () => {
    const messages = [
      { role: "user" as const, content: "检查第一章并列计划" },
      {
        role: "notice" as const,
        content: "读取 正文/01.md",
        tool_event: { tool: "read_file", target: "正文/01.md", status: "ok" as const, summary: "120 行", shell: null },
      },
      {
        role: "notice" as const,
        content: "更新计划",
        plan: {
          title: "第一章润色",
          steps: [
            { title: "核对设定", status: "done" as const },
            { title: "修改对话", status: "in_progress" as const },
          ],
        },
      },
      { role: "assistant" as const, content: "已读完第一章。" },
    ];
    const payload = buildCompactedHistoryPayload(messages);
    expect(payload[1]?.tool_summary).toContain("read_file");
    expect(payload[1]?.tool_summary).toContain("正文/01.md");
    const plan = extractLatestPlan(messages);
    expect(plan?.title).toBe("第一章润色");
    expect(plan?.steps).toHaveLength(2);
  });

  it("computes archived compaction cutoff while preserving kept_recent_count turns (Q10)", () => {
    const emptyCutoff = findArchivedCompactionCutoff([
      { role: "user", content: "普通一" },
      { role: "assistant", content: "普通二" },
    ]);
    expect(emptyCutoff).toBe(0);

    const msgs = [
      { role: "user" as const, content: "old-u1" },
      { role: "assistant" as const, content: "old-a1" },
      { role: "notice" as const, content: "step-note" },
      { role: "user" as const, content: "kept-u2" },
      { role: "assistant" as const, content: "kept-a2" },
      {
        role: "notice" as const,
        content: "已压缩",
        compaction: {
          summary: "旧阶段总结",
          compacted_count: 2,
          before_tokens: 1000,
          after_tokens: 200,
          created_at: "2026-12-17T00:00:00Z",
          kept_recent_count: 2,
        },
      },
      { role: "user" as const, content: "new-u3" },
    ];
    // index 0..2 被折叠，保留 3(kept-u2), 4(kept-a2), 5(compaction), 6(new-u3)
    expect(findArchivedCompactionCutoff(msgs)).toBe(3);
  });
});

import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { suggestOrganization } from "./organize";

const ipc = vi.hoisted(() => ({
  agentOrganizeInventory: vi.fn(),
  agentOrganizeRead: vi.fn(),
  agentComplete: vi.fn(),
  agentProjectMemory: vi.fn(),
}));
vi.mock("../../ipc/client", () => ipc);

const preferences = { endpoint: "https://example.test", model: "demo", effort: "default" } as const;
const file = (path: string) => ({ path, base_hash: "a".repeat(64) });
const reply = (body: unknown) =>
  JSON.stringify({ role: "assistant", content: JSON.stringify(body) });
const suggest = (signal = new AbortController().signal) =>
  suggestOrganization("1", "按内容分区", preferences, signal);
const document = (text: string) => ({ text, warning: null });

function parseRequest(payload: string) {
  const message = z.object({ content: z.string() });
  const { messages } = z
    .object({ messages: z.tuple([message, message]) })
    .parse(JSON.parse(payload));
  const data = z
    .object({
      overview: z.string(),
      documents: z.array(
        z.object({ id: z.number(), text: z.string(), previous: z.string().optional() }),
      ),
    })
    .parse(JSON.parse(messages[1].content));
  return { ...data, reading: messages[0].content.includes("只做阅读笔记") };
}

beforeEach(() => {
  vi.resetAllMocks();
  ipc.agentProjectMemory.mockResolvedValue("");
  ipc.agentOrganizeInventory.mockResolvedValue([file("杂稿/甲.md")]);
});

it("混放的正文和人物卡逐篇分类，无法提取的文档标明原因且不按名称猜测", async () => {
  ipc.agentOrganizeInventory.mockResolvedValue([
    file("杂稿/甲.md"),
    file("杂稿/乙.md"),
    file("杂稿/丙.doc"),
  ]);
  ipc.agentOrganizeRead
    .mockResolvedValueOnce(document("夜色沉了下来。"))
    .mockResolvedValueOnce(document("姓名：林秋，出生地：青岛。"))
    .mockResolvedValueOnce({ text: "", warning: "无法提取" });
  ipc.agentComplete.mockResolvedValue(
    reply({
      summary: "同目录混有正文和设定。",
      suggestions: [
        { id: 1, target: "entry", reason: "出生地等人物信息" },
        { id: 0, target: "manuscript", reason: "场景叙述" },
      ],
    }),
  );
  const { plan } = await suggest();
  expect(plan?.groups.map((g) => g.target)).toEqual(["manuscript", "entry", "skip"]);
  expect(plan?.groups[2]?.reason).toBe("无法提取");
  expect(ipc.agentComplete.mock.calls[0]?.[0]).not.toContain("丙.doc");
  expect(JSON.stringify(plan)).not.toContain("夜色沉了下来");
});

it("长稿每段按顺序读到末尾，综合所有阅读笔记后才给出建议", async () => {
  const content = "夜".repeat(31928) + "🌙" + "雨".repeat(40000) + "末尾人物资料";
  ipc.agentOrganizeRead.mockResolvedValue(document(content));
  let received = "";
  let pass = 0;
  ipc.agentComplete.mockImplementation((payload: string) => {
    const { documents, overview, reading } = parseRequest(payload);
    const part = documents[0]!;
    if (reading) {
      expect(part.previous).toBe(pass ? "笔记" + pass : undefined);
      expect(part.text).not.toMatch(/[\uD800-\uDFFF]/u);
      received += part.text;
      pass++;
      return Promise.resolve(
        reply({ summary: "概览" + pass, notes: [{ id: 0, note: "笔记" + pass }] }),
      );
    }
    expect(received).toBe(content);
    expect(overview).toBe("概览" + pass);
    expect(part.text).toBe("笔记" + pass);
    return Promise.resolve(
      reply({
        summary: "混合用途",
        suggestions: [{ id: 0, target: "skip", reason: "末尾夹有人物资料" }],
      }),
    );
  });
  const result = await suggest();
  expect(pass).toBeGreaterThan(1);
  expect(result.plan?.groups[0]?.reason).toBe("末尾夹有人物资料");
});

it("目录超过原先的 100 组上限时，最后一篇也参与分析和建议", async () => {
  const files = Array.from({ length: 101 }, (_, i) => file(i + ".md"));
  ipc.agentOrganizeInventory.mockResolvedValue(files);
  ipc.agentOrganizeRead.mockResolvedValue(document("场景描写"));
  const seen: number[] = [];
  ipc.agentComplete.mockImplementation((payload: string) => {
    const { documents, reading } = parseRequest(payload);
    if (reading) {
      seen.push(...documents.map((doc) => doc.id));
      return Promise.resolve(
        reply({ summary: "全书", notes: documents.map(({ id }) => ({ id, note: "场景" })) }),
      );
    }
    expect(seen).toEqual(files.map((_, i) => i));
    return Promise.resolve(
      reply({
        summary: "全书",
        suggestions: documents.map(({ id }) => ({ id, target: "manuscript", reason: "叙事" })),
      }),
    );
  });
  const { plan } = await suggest();
  expect(plan?.omitted).toBe(0);
  expect(plan?.groups[100]?.target).toBe("manuscript");
});

it("没有可读正文时不调用模型", async () => {
  ipc.agentOrganizeRead.mockResolvedValue({ text: "", warning: "无文字层" });
  const { plan } = await suggest();
  expect(plan?.omitted).toBe(1);
  expect(plan?.groups[0]?.target).toBe("skip");
  expect(ipc.agentComplete).not.toHaveBeenCalled();
});

it("模型漏读编号时拒绝生成不完整清单", async () => {
  ipc.agentOrganizeRead.mockResolvedValue(document("旧稿"));
  ipc.agentComplete.mockResolvedValue(reply({ summary: "已读", suggestions: [] }));
  await expect(suggest()).rejects.toThrow("无法生成有效的整理建议");
});

it("取消分析后不再继续读取或生成建议", async () => {
  const controller = new AbortController();
  ipc.agentOrganizeInventory.mockResolvedValue([file("甲.md"), file("乙.md")]);
  ipc.agentOrganizeRead.mockImplementation(() => {
    controller.abort();
    return Promise.resolve(document("旧稿"));
  });
  await expect(suggest(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(ipc.agentOrganizeRead).toHaveBeenCalledTimes(1);
  expect(ipc.agentComplete).not.toHaveBeenCalled();
});

it("Folio 全书整理读取同一作品的引用区资料而非系统指令", async () => {
  ipc.agentProjectMemory.mockResolvedValue("共用书签：渡口已封");
  ipc.agentOrganizeRead.mockResolvedValue(document("渡船系在岸边。"));
  ipc.agentComplete.mockResolvedValueOnce(reply({summary:"一篇正文",suggestions:[{id:0,target:"manuscript",reason:"叙事场景"}]}));
  // A 4k model still has room for a short document *and* the retrieval guide.
  await suggestOrganization("1","归类",preferences,new AbortController().signal,{contextWindow:4096});
  for (const args of ipc.agentComplete.mock.calls) {
    const payload = z.object({messages:z.array(z.object({role:z.string(),content:z.string()}))}).parse(JSON.parse(String(args[0])));
    expect(payload.messages[0]?.content).not.toContain("共用书签");
    const input=z.object({project_memory:z.string()}).parse(JSON.parse(payload.messages[1]!.content));
    expect(input.project_memory).toBe("共用书签：渡口已封");
  }
  expect(ipc.agentProjectMemory).toHaveBeenCalledWith("1",400,undefined,true);
});

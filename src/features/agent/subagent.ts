import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentCheckLinks,
  agentComplete,
  agentCountWords,
  agentDiffSnapshots,
  agentExtractMaterial,
  agentFindBacklinks,
  agentGetWorkOverview,
  agentListAnnotations,
  agentListDirectory,
  agentListFiles,
  agentListGuides,
  agentListMaterials,
  agentListSnapshots,
  agentReadFile,
  agentReadGuide,
  agentReadSnapshot,
  agentSearchEntries,
  agentSearchText,
  type AgentSession,
} from "../../ipc/client";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { toolArgs, toolRegistry, type ToolName } from "./tools/registry";
import { serializeToolResult } from "./tools/truncate";

const READ_ONLY_RESEARCH_TOOLS = [
  "list_files",
  "list_directory",
  "read_file",
  "search_text",
  "get_work_overview",
  "search_entries",
  "find_backlinks",
  "check_links",
  "count_words",
  "list_guides",
  "read_guide",
  "list_snapshots",
  "read_snapshot",
  "diff_snapshots",
  "list_annotations",
  "list_materials",
  "extract_material",
] as const satisfies readonly ToolName[];

type ResearchToolName = (typeof READ_ONLY_RESEARCH_TOOLS)[number];

const toolCallSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.literal("function"),
  function: z.object({ name: z.string(), arguments: z.string() }),
});

const assistantSchema = z.object({
  role: z.literal("assistant"),
  content: z.string().nullish(),
  tool_calls: z.array(toolCallSchema).max(6).optional(),
  reasoning_content: z.string().nullish(),
});

type SubagentMessage =
  | { role: "system" | "user"; content: string }
  | z.infer<typeof assistantSchema>
  | { role: "tool"; tool_call_id: string; content: string };

export interface ResearchSubagentResult {
  goal: string;
  steps_used: number;
  files_read: string[];
  findings: string;
}

const subagentPrompt = [
  "你是微火的只读调研子任务代理（Subagent）。",
  "职责：在独立上下文中围绕给定 goal 快速查阅作品正文、大纲、设定、双链、历史快照、审稿批注或参考资料，核查冲突、时间线、伏笔与线索后返回清晰结论。",
  "约束：只能调用提供的只读工具，禁止修改文件、运行命令或向作者追问。引用事实时给出作品相对路径与行号或出处片段。",
  "收到足够证据后立即汇总结果并输出简明中文报告（不超过 2500 字）。",
].join("\n");

function buildResearchToolSchemas() {
  return READ_ONLY_RESEARCH_TOOLS.map((name) => ({
    type: "function" as const,
    function: {
      name,
      description: toolRegistry[name].description,
      parameters: z.toJSONSchema(toolArgs[name]),
    },
  }));
}

export async function runResearchSubagent({
  workId,
  area,
  preferences,
  goal,
  focusPaths,
  maxSteps = 6,
  signal,
  onProgress,
}: {
  workId: string;
  area: WorkspaceArea;
  preferences: AgentSession["preferences"];
  goal: string;
  focusPaths?: string[] | undefined;
  maxSteps?: number | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: (step: number, maxSteps: number, toolName: ToolName, target: string) => void;
}): Promise<ResearchSubagentResult> {
  const stepsCap = Math.min(Math.max(1, maxSteps), 10);
  const tools = buildResearchToolSchemas();
  const filesRead = new Set<string>();
  const userGoal = [
    `调研目标：${goal.trim()}`,
    focusPaths?.length ? `优先关注路径：${focusPaths.map((p) => `\`${p}\``).join("、")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const messages: SubagentMessage[] = [
    { role: "system", content: subagentPrompt },
    { role: "user", content: userGoal },
  ];

  let stepsUsed = 0;

  async function runReadOnlyTool(name: ResearchToolName, rawArgs: string): Promise<unknown> {
    const args: unknown = JSON.parse(rawArgs);
    switch (name) {
      case "list_files": {
        const parsed = toolArgs.list_files.parse(args);
        const dir = !parsed.directory || parsed.directory === "." ? null : parsed.directory;
        return { files: await agentListFiles(workId, area, dir) };
      }
      case "list_directory": {
        const parsed = toolArgs.list_directory.parse(args);
        const dir = !parsed.directory || parsed.directory === "." ? null : parsed.directory;
        return await agentListDirectory(
          workId,
          area,
          dir,
          parsed.pattern ?? null,
          Boolean(parsed.recursive),
          parsed.limit ?? null,
        );
      }
      case "read_file": {
        const parsed = toolArgs.read_file.parse(args);
        filesRead.add(parsed.path);
        return await agentReadFile(
          workId,
          area,
          parsed.path,
          parsed.start_line ?? null,
          parsed.end_line ?? null,
        );
      }
      case "search_text": {
        const parsed = toolArgs.search_text.parse(args);
        const dir = !parsed.directory || parsed.directory === "." ? null : parsed.directory;
        return await agentSearchText(
          workId,
          area,
          parsed.query,
          Boolean(parsed.regex),
          Boolean(parsed.case_sensitive),
          dir,
          parsed.max_matches ?? null,
        );
      }
      case "get_work_overview": {
        toolArgs.get_work_overview.parse(args);
        return await agentGetWorkOverview(workId, area);
      }
      case "search_entries": {
        const parsed = toolArgs.search_entries.parse(args);
        return await agentSearchEntries(
          workId,
          area,
          parsed.query ?? null,
          parsed.category ?? null,
          parsed.limit ?? null,
        );
      }
      case "find_backlinks": {
        const parsed = toolArgs.find_backlinks.parse(args);
        return await agentFindBacklinks(workId, area, parsed.target, parsed.max_results ?? null);
      }
      case "check_links": {
        const parsed = toolArgs.check_links.parse(args);
        const dir = !parsed.directory || parsed.directory === "." ? null : parsed.directory;
        return await agentCheckLinks(workId, area, dir, parsed.max_issues ?? null);
      }
      case "count_words": {
        const parsed = toolArgs.count_words.parse(args);
        const targetPath = !parsed.path || parsed.path === "." ? null : parsed.path;
        return await agentCountWords(
          workId,
          area,
          targetPath,
          parsed.group_by_directory ?? true,
        );
      }
      case "list_guides": {
        toolArgs.list_guides.parse(args);
        return await agentListGuides(workId, area);
      }
      case "read_guide": {
        const parsed = toolArgs.read_guide.parse(args);
        filesRead.add(parsed.name_or_path);
        return await agentReadGuide(workId, area, parsed.name_or_path);
      }
      case "list_snapshots": {
        const parsed = toolArgs.list_snapshots.parse(args);
        return await agentListSnapshots(workId, area, parsed.path, parsed.limit ?? null);
      }
      case "read_snapshot": {
        const parsed = toolArgs.read_snapshot.parse(args);
        return await agentReadSnapshot(
          workId,
          area,
          parsed.snapshot_id,
          parsed.start_line ?? null,
          parsed.end_line ?? null,
        );
      }
      case "diff_snapshots": {
        const parsed = toolArgs.diff_snapshots.parse(args);
        return await agentDiffSnapshots(
          workId,
          area,
          parsed.path,
          parsed.from_snapshot_id,
          parsed.to_snapshot_id ?? null,
        );
      }
      case "list_annotations": {
        const parsed = toolArgs.list_annotations.parse(args);
        const filePath = !parsed.path || parsed.path === "." ? null : parsed.path;
        return await agentListAnnotations(
          workId,
          area,
          filePath,
          Boolean(parsed.include_resolved),
          parsed.limit ?? null,
        );
      }
      case "list_materials": {
        const parsed = toolArgs.list_materials.parse(args);
        return await agentListMaterials(workId, parsed.shelf ?? null);
      }
      case "extract_material": {
        const parsed = toolArgs.extract_material.parse(args);
        filesRead.add(parsed.path);
        return await agentExtractMaterial(
          workId,
          parsed.path,
          parsed.start_line ?? null,
          parsed.end_line ?? null,
        );
      }
    }
  }

  for (let step = 0; step < stepsCap; step++) {
    if (signal?.aborted) {
      throw new Error(zhCN.agent.stopped);
    }
    stepsUsed = step + 1;
    const raw = await agentComplete(
      JSON.stringify({ messages, tools }),
      preferences,
      () => {},
    );
    if (signal?.aborted) {
      throw new Error(zhCN.agent.stopped);
    }
    const parsed = assistantSchema.parse(JSON.parse(raw));
    if (!parsed.tool_calls?.length) {
      const content = parsed.content?.trim() || zhCN.agent.emptyReply;
      const findings = content.length > 8192 ? `${content.slice(0, 8192)}\n…` : content;
      return {
        goal,
        steps_used: stepsUsed,
        files_read: Array.from(filesRead),
        findings,
      };
    }
    messages.push({
      role: "assistant",
      content: parsed.content ?? null,
      ...(parsed.reasoning_content !== undefined
        ? { reasoning_content: parsed.reasoning_content }
        : {}),
      tool_calls: parsed.tool_calls,
    });
    for (const call of parsed.tool_calls) {
      if (signal?.aborted) {
        throw new Error(zhCN.agent.stopped);
      }
      const allowedName = READ_ONLY_RESEARCH_TOOLS.find((t) => t === call.function.name);
      let result: unknown;
      if (!allowedName) {
        result = { error: `Read-only subagent cannot call "${call.function.name}".` };
      } else {
        onProgress?.(stepsUsed, stepsCap, allowedName, call.function.name);
        try {
          result = await runReadOnlyTool(allowedName, call.function.arguments);
        } catch (err) {
          result = {
            error: err instanceof Error ? err.message : zhCN.agent.toolFailed,
          };
        }
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: serializeToolResult(result),
      });
    }
  }

  return {
    goal,
    steps_used: stepsUsed,
    files_read: Array.from(filesRead),
    findings: "调研步数已达上限，请缩小范围或查看已读取文件继续深入。",
  };
}

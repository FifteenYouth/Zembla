import { z } from "zod";
import type { WorkspaceArea } from "../../workspace/useWorkspaceFolder";

export type ToolRisk = "read_only" | "ui_only" | "workspace_write" | "destructive" | "shell";

const pathSchema = z.string().min(1).max(1024);
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const contentSchema = z.string().max(2 * 1024 * 1024);

export const toolArgs = {
  list_files: z.object({ directory: z.string().max(1024).nullish() }).strict(),
  list_directory: z
    .object({
      directory: z.string().max(1024).nullish(),
      pattern: z.string().max(128).nullish(),
      recursive: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  read_file: z
    .object({
      path: pathSchema,
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    })
    .strict(),
  search_text: z
    .object({
      query: z.string().min(1).max(256),
      regex: z.boolean().optional(),
      case_sensitive: z.boolean().optional(),
      directory: z.string().max(1024).nullish(),
      max_matches: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  get_editor_context: z.object({}).strict(),
  propose_patch: z
    .object({
      path: pathSchema,
      base_hash: hashSchema,
      edits: z
        .array(
          z
            .object({
              old_text: z.string().min(1).max(256 * 1024),
              new_text: z.string().max(256 * 1024),
            })
            .strict(),
        )
        .min(1)
        .max(20),
    })
    .strict(),
  propose_edit: z
    .object({
      path: pathSchema,
      base_hash: hashSchema,
      content: contentSchema,
    })
    .strict(),
  propose_create_file: z
    .object({
      name: z.string().min(4).max(255),
      directory: pathSchema.optional(),
      content: contentSchema,
    })
    .strict(),
  propose_trash_file: z.object({ path: pathSchema, base_hash: hashSchema }).strict(),
  run_command: z
    .object({
      command: z.string().min(1).max(4096),
      cwd: z.string().max(1024).nullish(),
      timeout_seconds: z.number().int().min(1).max(120).optional(),
    })
    .strict(),
};

export type ToolName = keyof typeof toolArgs;

export interface ToolSpec {
  name: ToolName;
  risk: ToolRisk;
  areas: readonly WorkspaceArea[] | "all";
  description: string;
}

export const toolRegistry: Record<ToolName, ToolSpec> = {
  list_files: {
    name: "list_files",
    risk: "read_only",
    areas: "all",
    description:
      "List up to 200 Markdown paths in the active work. Optionally use a work-relative directory prefix. Prefer list_directory when metadata or pattern filtering helps.",
  },
  list_directory: {
    name: "list_directory",
    risk: "read_only",
    areas: "all",
    description:
      "List directories and Markdown files in the active work with metadata (kind, size_bytes, title, status, word_count). Supports work-relative directory prefix, glob pattern, recursive flag, and limit.",
  },
  read_file: {
    name: "read_file",
    risk: "read_only",
    areas: "all",
    description:
      "Read a Markdown document by full work-relative path. Supports optional 1-based start_line and end_line for large files (up to 2 MiB). Always returns full-file base_hash and frontmatter entry_refs.",
  },
  search_text: {
    name: "search_text",
    risk: "read_only",
    areas: "all",
    description:
      "Search managed Markdown files in the active work by keyword or regular expression. Returns file path, 1-based line, column, and truncated snippet.",
  },
  get_editor_context: {
    name: "get_editor_context",
    risk: "ui_only",
    areas: "all",
    description:
      "Inspect the currently open editor: active_path, edit/source mode, dirty unsaved state, read_only flag, selected text, line range, and surrounding context.",
  },
  propose_patch: {
    name: "propose_patch",
    risk: "workspace_write",
    areas: "all",
    description:
      "Preferred way to edit an existing editable Markdown file. Supply base_hash from read_file and 1..20 exact unique old_text -> new_text replacements without rewriting unrelated text.",
  },
  propose_edit: {
    name: "propose_edit",
    risk: "workspace_write",
    areas: "all",
    description:
      "Suggest a full-file replacement for an existing editable Markdown file. Use only for short files or complete rewrites; prefer propose_patch for targeted edits.",
  },
  propose_create_file: {
    name: "propose_create_file",
    risk: "workspace_write",
    areas: ["manuscript"],
    description:
      "Propose a new manuscript Markdown file. Give a filename ending in .md and its initial text. Omit directory for the manuscript root, or supply an existing work-relative manuscript directory.",
  },
  propose_trash_file: {
    name: "propose_trash_file",
    risk: "destructive",
    areas: ["manuscript"],
    description:
      "Propose moving one manuscript Markdown file to the system Recycle Bin. Only use for a deletion the user requested. Read the file first and reuse its exact base_hash.",
  },
  run_command: {
    name: "run_command",
    risk: "shell",
    areas: "all",
    description:
      "Execute a shell command inside the active work directory using the detected Windows shell. Prefer dedicated file tools for reading, searching, or editing managed Markdown.",
  },
};

export function toolsForArea(area: WorkspaceArea) {
  return (Object.keys(toolArgs) as ToolName[])
    .filter((name) => {
      const allowed = toolRegistry[name].areas;
      return allowed === "all" || allowed.includes(area);
    })
    .map((name) => ({
      type: "function" as const,
      function: {
        name,
        description: toolRegistry[name].description,
        parameters: z.toJSONSchema(toolArgs[name]),
      },
    }));
}

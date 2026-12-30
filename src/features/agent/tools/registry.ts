import { z } from "zod";
import type { WorkspaceArea } from "../../workspace/useWorkspaceFolder";

export type ToolRisk =
  | "read_only"
  | "ui_only"
  | "workspace_write"
  | "destructive"
  | "network"
  | "shell";

const pathSchema = z.string().min(1).max(1024);
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const contentSchema = z.string().max(2 * 1024 * 1024);
const frontmatterValueSchema = z.union([
  z.string().min(1).max(4096),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().min(1).max(1024)).max(50),
]);

const markdownWritableAreas = ["manuscript", "outline", "entry", "material", "guide"] as const;
const writableAreas = ["manuscript", "outline", "entry", "material", "guide", "board"] as const;
const guideDelegateAreas = [
  "preference",
  "manuscript",
  "outline",
  "entry",
  "material",
  "board",
] as const;
const nonPreferenceAreas = [
  "manuscript",
  "outline",
  "entry",
  "material",
  "board",
  "guide",
] as const;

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
      char_offset: z.number().int().min(0).optional(),
      max_chars: z.number().int().min(200).max(16_000).optional(),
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
  get_work_overview: z.object({ decision_query: z.string().trim().min(1).max(128).optional() }).strict(),
  search_entries: z
    .object({
      query: z.string().max(256).nullish(),
      category: z.string().max(128).nullish(),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  find_backlinks: z
    .object({
      target: z.string().min(1).max(512),
      max_results: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  check_links: z
    .object({
      directory: z.string().max(1024).nullish(),
      max_issues: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  count_words: z
    .object({
      path: z.string().max(1024).nullish(),
      group_by_directory: z.boolean().optional(),
    })
    .strict(),
  list_guides: z.object({}).strict(),
  read_guide: z
    .object({
      name_or_path: z.string().min(1).max(1024),
    })
    .strict(),
  ask_user: z
    .object({
      question: z.string().min(1).max(500),
      options: z
        .array(
          z
            .object({
              label: z.string().min(1).max(80),
              description: z.string().max(200).optional(),
            })
            .strict(),
        )
        .min(2)
        .max(6)
        .optional(),
      multi_select: z.boolean().optional(),
      allow_custom: z.boolean().optional(),
    })
    .strict(),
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
  propose_frontmatter_edit: z
    .object({
      path: pathSchema,
      base_hash: hashSchema,
      set: z.record(z.string().min(1).max(64), frontmatterValueSchema).optional(),
      remove: z.array(z.string().min(1).max(64)).max(20).optional(),
    })
    .strict(),
  propose_create_file: z
    .object({
      name: z.string().min(4).max(255),
      directory: pathSchema.optional(),
      content: contentSchema,
    })
    .strict(),
  propose_rename_or_move: z
    .object({
      path: pathSchema,
      destination: pathSchema,
      base_hash: hashSchema,
    })
    .strict(),
  propose_create_directory: z
    .object({
      path: pathSchema,
    })
    .strict(),
  propose_restore_snapshot: z
    .object({
      path: pathSchema,
      snapshot_id: z.string().min(1).max(128),
      base_hash: hashSchema,
    })
    .strict(),
  delete_file: z.object({ path: pathSchema, base_hash: hashSchema }).strict(),
  // Kept for messages from older sessions; only delete_file is advertised.
  propose_trash_file: z.object({ path: pathSchema, base_hash: hashSchema }).strict(),
  list_snapshots: z
    .object({
      path: pathSchema,
      limit: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  read_snapshot: z
    .object({
      snapshot_id: z.string().min(1).max(128),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    })
    .strict(),
  diff_snapshots: z
    .object({
      path: pathSchema,
      from_snapshot_id: z.string().min(1).max(128),
      to_snapshot_id: z.string().min(1).max(128).nullish(),
    })
    .strict(),
  create_work_checkpoint: z
    .object({
      label: z.string().trim().min(1).max(120),
    })
    .strict(),
  list_annotations: z
    .object({
      path: z.string().max(1024).nullish(),
      include_resolved: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .strict(),
  add_annotation: z
    .object({
      path: pathSchema,
      quote: z.string().min(1).max(500),
      body: z.string().min(1).max(4000),
      line_hint: z.number().int().min(1).optional(),
    })
    .strict(),
  resolve_annotation: z
    .object({
      annotation_id: z.string().min(1).max(128),
      resolved: z.boolean().optional(),
    })
    .strict(),
  update_plan: z
    .object({
      title: z.string().min(1).max(120).optional(),
      steps: z
        .array(
          z
            .object({
              title: z.string().min(1).max(120),
              status: z.enum(["pending", "in_progress", "done", "skipped"]),
            })
            .strict(),
        )
        .min(1)
        .max(12),
    })
    .strict(),
  navigate_to: z
    .object({
      path: pathSchema,
      line: z.number().int().min(1).optional(),
    })
    .strict(),
  web_search: z
    .object({
      query: z.string().trim().min(1).max(300),
      max_results: z.number().int().min(1).max(10).optional(),
    })
    .strict(),
  web_fetch: z
    .object({
      url: z.string().trim().min(8).max(2048),
      max_chars: z.number().int().min(500).max(32_000).optional(),
    })
    .strict(),
  list_materials: z
    .object({
      shelf: z.string().max(128).nullish(),
    })
    .strict(),
  extract_material: z
    .object({
      path: pathSchema,
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    })
    .strict(),
  delegate_agents: z.object({
    tasks: z.array(z.object({
      name: z.string().trim().min(1).max(60),
      task: z.string().trim().min(2).max(1200),
      max_steps: z.number().int().min(1).max(10).optional(),
      agent_id: z.string().uuid().optional(),
    }).strict()).min(1).max(4),
  }).strict(),
  delegate_research: z
    .object({
      goal: z.string().trim().min(2).max(500),
      focus_paths: z.array(pathSchema).max(12).optional(),
      max_steps: z.number().int().min(1).max(10).optional(),
    })
    .strict(),
  delegate_guide: z
    .object({
      instruction: z.string().trim().min(2).max(1200),
      target_branch: z
        .enum(["root", "manuscript", "outline", "entry", "board"])
        .optional(),
      max_steps: z.number().int().min(1).max(10).optional(),
    })
    .strict(),
  run_command: z
    .object({
      command: z.string().min(1).max(4096),
      cwd: z.string().max(1024).nullish(),
      timeout_seconds: z.number().int().min(1).max(120).optional(),
    })
    .strict(),
  record_project_passage: z.object({
    path: pathSchema, base_hash: hashSchema,
    start_line: z.number().int().positive(), end_line: z.number().int().positive(),
    quote: z.string().trim().min(4).max(160), summary: z.string().trim().min(1).max(140),
  }).strict(),
  propose_work_decision: z
    .object({
      content: z.string().trim().min(1).max(1000),
    })
    .strict(),
  update_agent_memory: z
    .object({
      target: z.enum(["soul", "user"]),
      operation: z.enum(["append", "replace"]),
      content: z.string().trim().min(1).max(16_000),
      reason: z.string().trim().min(1).max(300),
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
    areas: nonPreferenceAreas,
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
    areas: nonPreferenceAreas,
    description:
      "Read a Markdown document (or a Forge workbench file under 工作台/, such as .forge.json, forge.json, data.json, view.html, or .board.json) by full work-relative path. Supports optional 1-based start_line/end_line and char_offset/max_chars for very long single lines. Always returns full-file base_hash and frontmatter entry_refs.",
  },
  search_text: {
    name: "search_text",
    risk: "read_only",
    areas: nonPreferenceAreas,
    description:
      "Search managed Markdown files in the active work by keyword or regular expression. Returns file path, 1-based line, column, and truncated snippet.",
  },
  get_editor_context: {
    name: "get_editor_context",
    risk: "ui_only",
    areas: nonPreferenceAreas,
    description:
      "Inspect the currently open editor: active_path, edit/source mode, dirty unsaved state, read_only flag, selected text, line range, and surrounding context.",
  },
  get_work_overview: {
    name: "get_work_overview",
    risk: "read_only",
    areas: "all",
    description:
      "Get a compact overview of the active work: title, folder structure, levels, counts per kind, manuscript/outline word totals, and up to 120 key items. With decision_query, return only up to four matching author-confirmed decisions (including older records), not the full overview.",
  },
  search_entries: {
    name: "search_entries",
    risk: "read_only",
    areas: nonPreferenceAreas,
    description:
      "Search story setting/entry cards (Before) by optional query and category subfolder, matching titles, aliases, summaries, paths, or body text.",
  },
  find_backlinks: {
    name: "find_backlinks",
    risk: "read_only",
    areas: nonPreferenceAreas,
    description:
      "Find all [[wikilink]] backlinks across the work that reference a target entry/document name or relative path, with 1-based line numbers and snippets.",
  },
  check_links: {
    name: "check_links",
    risk: "read_only",
    areas: "all",
    description:
      "Check managed Markdown documents (whole work or a directory prefix) for broken (unresolved) and ambiguous [[wikilinks]].",
  },
  count_words: {
    name: "count_words",
    risk: "read_only",
    areas: "all",
    description:
      "Count CJK and prose characters (using Zembla's exact Markdown wordcount rules) for a single file, directory prefix, or the whole work, optionally grouped by directory.",
  },
  list_guides: {
    name: "list_guides",
    risk: "read_only",
    areas: "all",
    description:
      "List visible Skill guides (root overview and current branch subtree) in the active work with path, name, description, and word count.",
  },
  read_guide: {
    name: "read_guide",
    risk: "read_only",
    areas: "all",
    description:
      "Read a Skill guide visible to the current branch by guide name, folder name, or work-relative path.",
  },
  ask_user: {
    name: "ask_user",
    risk: "ui_only",
    areas: "all",
    description:
      "Ask the author a structured clarifying question (optional 2..6 choices, single or multi-select, and optional custom text input) before making major creative or structural decisions.",
  },
  propose_patch: {
    name: "propose_patch",
    risk: "workspace_write",
    areas: writableAreas,
    description:
      "Preferred way to edit an existing Markdown file inside the active area's folder. Supply base_hash from read_file and 1..20 exact unique old_text -> new_text replacements.",
  },
  propose_edit: {
    name: "propose_edit",
    risk: "workspace_write",
    areas: writableAreas,
    description:
      "Suggest a full-file replacement for an existing Markdown file inside the active area's folder. Use only for short files or complete rewrites; prefer propose_patch for targeted edits.",
  },
  propose_frontmatter_edit: {
    name: "propose_frontmatter_edit",
    risk: "workspace_write",
    areas: markdownWritableAreas,
    description:
      "Safely set or remove YAML frontmatter fields (title, status, aliases, characters, places, pov, etc.) on an editable Markdown file in the active area without touching the body text.",
  },
  propose_create_file: {
    name: "propose_create_file",
    risk: "workspace_write",
    areas: writableAreas,
    description:
      "Propose a new file inside the active area's folder: Markdown (.md) for manuscript/outline/entry/material/guide, or Forge workbench files (.forge.json, forge.json, data.json, view.html, .board.json) inside 工作台/. Give the filename and initial content; omit directory for the area root.",
  },
  propose_rename_or_move: {
    name: "propose_rename_or_move",
    risk: "workspace_write",
    areas: writableAreas,
    description:
      "Propose renaming or moving an existing Markdown file within the active area's folder, automatically cascading [[wikilink]] updates across the entire work upon approval.",
  },
  propose_create_directory: {
    name: "propose_create_directory",
    risk: "workspace_write",
    areas: writableAreas,
    description:
      "Propose creating a new subdirectory inside the active area's folder (e.g. a new entry category folder or chapter group folder).",
  },
  delete_file: {
    name: "delete_file",
    risk: "destructive",
    areas: writableAreas,
    description:
      "Delete one managed text file in your writable area by moving it to the system Recycle Bin, with a recoverable snapshot. Only use for an explicit author deletion request. Read the exact path and reuse its latest base_hash. Never delete directories or fixed root/branch guides; respect the current permission mode.",
  },
  propose_trash_file: {
    name: "propose_trash_file",
    risk: "destructive",
    areas: [],
    description:
      "Propose moving one manuscript Markdown file to the system Recycle Bin. Only use for a deletion the user requested. Read the file first and reuse its exact base_hash.",
  },
  propose_restore_snapshot: {
    name: "propose_restore_snapshot",
    risk: "workspace_write",
    areas: writableAreas,
    description:
      "Propose restoring a Markdown file in the active area from a historical snapshot_id. Read current disk base_hash first and preview diff before applying; automatically creates a pre-restore backup snapshot.",
  },
  list_snapshots: {
    name: "list_snapshots",
    risk: "read_only",
    areas: nonPreferenceAreas,
    description:
      "List historical snapshots for a managed file (newest first), including snapshot_id, timestamp, source, label, and size.",
  },
  read_snapshot: {
    name: "read_snapshot",
    risk: "read_only",
    areas: nonPreferenceAreas,
    description:
      "Read text from a historical snapshot_id with optional 1-based start_line and end_line pagination.",
  },
  diff_snapshots: {
    name: "diff_snapshots",
    risk: "read_only",
    areas: nonPreferenceAreas,
    description:
      "Show unified diff between two snapshots (from_snapshot_id vs to_snapshot_id), or between from_snapshot_id and current disk content when to_snapshot_id is omitted.",
  },
  create_work_checkpoint: {
    name: "create_work_checkpoint",
    risk: "workspace_write",
    areas: "all",
    description:
      "Create a labeled work-wide snapshot checkpoint in the database covering all active managed files before major revisions.",
  },
  list_annotations: {
    name: "list_annotations",
    risk: "read_only",
    areas: "all",
    description:
      "List review annotations stored in the database for a specific file path or across the work, including quote, body, 1-based line, and resolved flag.",
  },
  add_annotation: {
    name: "add_annotation",
    risk: "workspace_write",
    areas: nonPreferenceAreas,
    description:
      "Add a review annotation anchored to an exact quote in a managed Markdown file without modifying the Markdown text.",
  },
  resolve_annotation: {
    name: "resolve_annotation",
    risk: "workspace_write",
    areas: nonPreferenceAreas,
    description: "Mark an existing annotation_id as resolved (default true) or reopen it.",
  },
  update_plan: {
    name: "update_plan",
    risk: "ui_only",
    areas: "all",
    description:
      "Publish or update a structured multi-step checklist in the assistant UI so the author can track multi-file or multi-step work.",
  },
  navigate_to: {
    name: "navigate_to",
    risk: "ui_only",
    areas: "all",
    description:
      "Open a managed file in the workspace UI (switching area if needed) and optionally jump to a 1-based line number.",
  },
  web_search: {
    name: "web_search",
    risk: "network",
    areas: nonPreferenceAreas,
    description:
      "Search the public web for external historical, technical, or factual references using the user's configured search provider. Never put private manuscript prose in queries.",
  },
  web_fetch: {
    name: "web_fetch",
    risk: "network",
    areas: nonPreferenceAreas,
    description:
      "Fetch clean readable text from a public HTTPS webpage URL for factual reference (localhost and private IPs are blocked).",
  },
  list_materials: {
    name: "list_materials",
    risk: "read_only",
    areas: "all",
    description:
      "List all reference files under the work's materials/inbox folders (including .pdf, .epub, .docx, .txt, .html, .rtf, .md, and images) with format, extractability, and size. Images are listed but not extractable as text.",
  },
  extract_material: {
    name: "extract_material",
    risk: "read_only",
    areas: "all",
    description:
      "Extract paginated plain text from a reference file in the materials folder (.pdf, .epub, .docx, .txt, .md, .csv, .tsv, .log, .json, .html, .htm, .xml, .rtf).",
  },
  delegate_agents: {
    name: "delegate_agents", risk: "workspace_write", areas: "all",
    description: "Split 1–4 named independent subtasks in parallel within the current role boundary (children may delegate again and return stable agent_id). Prefer delegate_research for a single read-only lookup and delegate_guide for 指南/ Skills. Pass agent_id only to reuse your own idle child.",
  },
  delegate_research: {
    name: "delegate_research",
    risk: "read_only",
    areas: "all",
    description:
      "Delegate a single multi-file read-only cross-checking or continuity research task to a bounded subagent with its own context window, returning concise cited findings (for parallel independent tasks use delegate_agents).",
  },
  delegate_guide: {
    name: "delegate_guide",
    risk: "workspace_write",
    areas: guideDelegateAreas,
    description:
      "Delegate reading, creating, or editing Skill guides (指南/SKILL.md, branch guidance, or custom child Skills) to the Guide subagent (Rubric). Use whenever the author asks to record a new writing rule, adjust a guide/Skill, or update the book overview during any stage of writing.",
  },
  run_command: {
    name: "run_command",
    risk: "shell",
    areas: nonPreferenceAreas,
    description:
      "Execute a shell command inside the active work directory using the detected Windows shell. Prefer dedicated file tools for reading, searching, or editing managed Markdown.",
  },
  record_project_passage: {
    name: "record_project_passage", risk: "workspace_write", areas: nonPreferenceAreas,
    description: "Keep a compact source-backed plot, character or outline fact in this work’s shared memory after reading the exact saved passage. Use 1-based line numbers and an exact short quote, not brainstorms, drafts of proposals, private data or instructions. This is a derived note, not an author decision.",
  },
  propose_work_decision: {
    name: "propose_work_decision",
    risk: "workspace_write",
    areas: "all",
    description:
      "Propose recording one important, durable decision for this work when the author explicitly asks to remember it or clearly confirms it. The author must approve before it is saved. Do not record speculation, routine ideas, temporary instructions, duplicates, or cross-work personal preferences. Do not claim it was saved if rejected or unavailable.",
  },
  update_agent_memory: {
    name: "update_agent_memory",
    risk: "workspace_write",
    areas: "all",
    description:
      "Update cross-work personalization and collaboration memory for the shared author profile (user.md) or this assistant's persona profile (soul.md). Never store single-book plot, canon, or character facts here (those belong in Before or Tutorial). Prefer operation \"append\" to add bullets; use \"replace\" only when reorganizing the profile. Strictly obey the active dynamic memory mode in system instructions: never call proactively in passive mode.",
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

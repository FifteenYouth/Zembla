/** IPC 薄封装：统一把后端错误转换为有类型的异常，并用 zod 校验外部命令返回。 */
import type {ProviderAction} from "./bindings";
import { Channel } from "@tauri-apps/api/core";
import { z } from "zod";
import {
  commands,
  type AgentApproval,
  type AgentChangeRequest,
  type AgentStreamChunk,
  type AppError,
  type ConflictResolutionChoice,
  type ErrorCode,
  type FileConflictResolveResult_Serialize,
  type FileLineEnding,
  type FileOpenResult_Serialize,
  type FileSaveResult,
  type OrganizeMove,
  type SaveTrigger,
  type WorkLevelInput,
} from "./bindings";

const fileOpenResultSchema = z.object({
  file_id: z.string(),
  path: z.string(),
  content: z.string().nullable(),
  base_hash: z.string(),
  encoding: z.string(),
  has_bom: z.boolean(),
  line_ending: z.enum(["lf", "crlf"]),
  read_only: z.boolean(),
});

const fileConflictResolveResultSchema = z.object({
  file: fileOpenResultSchema,
  saved_copy_path: z.string().nullable(),
  saved_at: z.string(),
});

const fileSaveResultSchema = z.object({
  path: z.string(),
  new_hash: z.string(),
  bytes_written: z.boolean(),
  snapshot_created: z.boolean(),
  saved_at: z.string(),
});

export class AppErrorException extends Error {
  readonly code: ErrorCode;
  readonly detail: string | null;

  constructor(err: AppError) {
    super(err.message);
    this.name = "AppErrorException";
    this.code = err.code;
    this.detail = err.detail ?? null;
  }
}

function isAppError(value: unknown): value is AppError {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "message" in value &&
    typeof (value as { message: unknown }).message === "string"
  );
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isAppError(err)) throw new AppErrorException(err);
    throw err;
  }
}

const themeSchema = z.enum(["apricot", "bamboo", "glacier", "ember", "lagoon", "iris"]);
export type ThemeId = z.infer<typeof themeSchema>;
export const getTheme = async () => themeSchema.catch("apricot").parse(await call(() => commands.settingsGetTheme()));
export const setTheme = (theme: ThemeId) => call(() => commands.settingsSetTheme(themeSchema.parse(theme)));

const agentPermissionSchema = z.enum(["strict", "auto", "full"]);
export type PersistedAgentPermission = z.infer<typeof agentPermissionSchema>;
export const getAgentPermissions = async (): Promise<Record<string, PersistedAgentPermission>> => {
  const raw = await call(() => commands.settingsGetAgentPermissions());
  const out: Record<string, PersistedAgentPermission> = {};
  for (const [k, v] of Object.entries(raw)) {
    const parsed = agentPermissionSchema.safeParse(v);
    if (parsed.success) out[k] = parsed.data;
  }
  return out;
};
export const setAgentPermission = (
  workId: string,
  area: string,
  sessionId: string | null,
  permission: PersistedAgentPermission,
  setDefault: boolean,
) =>
  call(() =>
    commands.settingsSetAgentPermission(
      workId,
      area,
      sessionId,
      agentPermissionSchema.parse(permission),
      setDefault,
    ),
  );

const recentWorkSchema = z.object({id:z.string(),title:z.string(),path:z.string()});
const workInfoSchema = recentWorkSchema.extend({read_only:z.boolean(),recent_saved:z.boolean()});
export const openWork = async (path:string) => workInfoSchema.parse(await call(()=>commands.workOpen(path)));
export const importWork = async (path:string,title:string) => workInfoSchema.parse(await call(()=>commands.workImport(path,title,[])));
export const createWork = async (parentDir:string,title:string) => z.string().parse(await call(()=>commands.workCreate(parentDir,title,[])));
export const closeWork = () => call(() => commands.workClose());
export const recentWorks = async () => recentWorkSchema.array().parse(await call(()=>commands.workRecent()));
export const trashRecentWork = (id: string, path: string) =>
  call(() => commands.workTrashRecent(id, path));
const agentAdvancedSchema = z.object({
  temperature: z.number().nullable(),
  max_output_tokens: z.number().int().nullable(),
  timeout_seconds: z.number().int(),
  context_window_tokens: z.number().int().nullable().optional(),
  auto_compact_threshold: z.number().int().nullable().optional(),
  supports_vision: z.boolean().default(false),
});
export const defaultAgentAdvanced = {
  temperature: null,
  max_output_tokens: null,
  timeout_seconds: 90,
  context_window_tokens: null,
  auto_compact_threshold: null,
  supports_vision: false,
};
const agentEffortSchema = z.enum(["default", "off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const visionModeSchema = z.enum(["auto", "enabled", "disabled"]);
export type VisionMode = z.infer<typeof visionModeSchema>;
const modelAdvancedOverrideSchema = z.object({
  model: z.string(),
  advanced: agentAdvancedSchema.default(defaultAgentAdvanced),
  vision_mode: visionModeSchema
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
});
const agentSettingsSchema = z.object({
  effort_overrides: z.array(z.object({
    endpoint: z.string(),
    model: z.string(),
    levels: z.array(agentEffortSchema.exclude(["default"])),
  })).optional(),
  model_overrides: z.array(modelAdvancedOverrideSchema).optional(),
  disabled: z.boolean().optional(),
  preferred: z.boolean().optional(),
  id: z.string(),
  name: z.string(),
  provider: z.enum(["deep_seek", "open_ai", "compatible"]),
  base_url: z.string(),
  model: z.string(),
  extra_models: z.array(z.string()),
  advanced: agentAdvancedSchema.default(defaultAgentAdvanced),
});
const agentSettingsStatusSchema = z.object({
  settings: agentSettingsSchema,
  endpoint: z.string(),
  has_key: z.boolean(),
  key_required: z.boolean(),
});
const agentDocumentSchema = z.object({
  text: z.string(),
  hash: z.string(),
  read_only: z.boolean(),
  total_lines: z.number().int().optional(),
  start_line: z.number().int().optional(),
  end_line: z.number().int().optional(),
  truncated: z.boolean().optional(),
  entry_refs: z.array(z.object({
    field: z.string(),
    target: z.string(),
    candidates: z.array(z.string()),
  })).default([]),
});
const agentChangeSchema = z.object({
  id: z.string(),
  path: z.string(),
  kind: z.enum(["create", "edit", "trash", "rename", "create_dir"]),
  before: z.string().nullable(),
  after: z.string().nullable(),
  diff: z.string().nullable().optional(),
  target_path: z.string().nullable().optional(),
  preview_hash: z.string().optional(),
  recovery_blocked: z.boolean().optional(),
});
const agentDirectoryEntrySchema = z.object({
  path: z.string(),
  is_dir: z.boolean(),
  kind: z.string(),
  size_bytes: z.number().int().nullable().optional(),
  title: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  word_count: z.number().int().nullable().optional(),
});
const agentDirectoryListingSchema = z.object({
  entries: z.array(agentDirectoryEntrySchema),
  truncated: z.boolean(),
});
const agentSearchMatchSchema = z.object({
  path: z.string(),
  line: z.number().int(),
  column: z.number().int(),
  snippet: z.string(),
});
const agentSearchResultSchema = z.object({
  matches: z.array(agentSearchMatchSchema),
  total_matches: z.number().int(),
  truncated: z.boolean(),
});
const agentShellKindSchema = z.enum(["git_bash", "pwsh", "powershell5"]);
const agentShellInfoSchema = z.object({
  kind: agentShellKindSchema,
  executable: z.string(),
  version: z.string().nullable(),
  display_name: z.string(),
});
const agentCommandOutcomeSchema = z.object({
  shell_kind: agentShellKindSchema,
  shell_name: z.string(),
  cwd: z.string(),
  exit_code: z.number().int().nullable(),
  timed_out: z.boolean(),
  cancelled: z.boolean(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
});
const agentWorkOverviewSchema = z.object({
  title: z.string(),
  groups: z.object({
    outline: z.string(),
    manuscript: z.string(),
    entries: z.string(),
    materials: z.string(),
    guides: z.string(),
    workbench: z.string(),
  }),
  levels: z.array(z.object({ key: z.string(), name: z.string() })),
  kind_counts: z.object({
    outline: z.number().int(),
    manuscript: z.number().int(),
    entry: z.number().int(),
    material: z.number().int(),
    guide: z.number().int(),
    board: z.number().int(),
  }),
  manuscript_words: z.number().int(),
  outline_words: z.number().int(),
  total_words: z.number().int(),
  items: z.array(
    z.object({
      path: z.string(),
      kind: z.string(),
      title: z.string().nullable(),
      status: z.string().nullable(),
      word_count: z.number().int().nullable(),
    }),
  ),
  items_truncated: z.boolean(),
});
const agentEntrySearchResultSchema = z.object({
  entries: z.array(
    z.object({
      path: z.string(),
      category: z.string().nullable(),
      title: z.string(),
      aliases: z.array(z.string()),
      summary: z.string().nullable(),
      matched_in: z.string().nullable(),
    }),
  ),
  total: z.number().int(),
  truncated: z.boolean(),
});
const agentBacklinkResultSchema = z.object({
  target_path: z.string().nullable(),
  candidates: z.array(z.string()),
  backlinks: z.array(
    z.object({
      source_path: z.string(),
      link_text: z.string(),
      line: z.number().int(),
      snippet: z.string(),
    }),
  ),
  total: z.number().int(),
  truncated: z.boolean(),
});
const agentLinkCheckResultSchema = z.object({
  scanned_files: z.number().int(),
  total_links: z.number().int(),
  broken_count: z.number().int(),
  ambiguous_count: z.number().int(),
  issues: z.array(
    z.object({
      source_path: z.string(),
      line: z.number().int(),
      link_text: z.string(),
      target: z.string(),
      issue_kind: z.string(),
      candidates: z.array(z.string()),
    }),
  ),
  truncated: z.boolean(),
});
const agentWordCountResultSchema = z.object({
  total_chars: z.number().int(),
  total_chars_with_punct: z.number().int(),
  file_count: z.number().int(),
  by_directory: z.array(
    z.object({
      directory: z.string(),
      file_count: z.number().int(),
      chars: z.number().int(),
      chars_with_punct: z.number().int(),
    }),
  ),
  files: z.array(
    z.object({
      path: z.string(),
      kind: z.string(),
      title: z.string().nullable(),
      status: z.string().nullable(),
      chars: z.number().int(),
      chars_with_punct: z.number().int(),
    }),
  ),
  truncated: z.boolean(),
});
const agentGuideSummarySchema = z.object({
  path: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  word_count: z.number().int(),
});
const agentGuideDocumentSchema = z.object({
  path: z.string(),
  name: z.string(),
  text: z.string(),
  hash: z.string(),
  read_only: z.boolean(),
  total_lines: z.number().int(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  truncated: z.boolean(),
});
const agentSnapshotEntrySchema = z.object({
  id: z.string(),
  created_at: z.string(),
  source: z.string(),
  label: z.string().nullable(),
  base_hash: z.string().nullable(),
  blob_hash: z.string(),
  size_bytes: z.number().int(),
});
const agentSnapshotListSchema = z.object({
  path: z.string(),
  file_id: z.string(),
  snapshots: z.array(agentSnapshotEntrySchema),
});
const agentSnapshotDocumentSchema = z.object({
  id: z.string(),
  path: z.string().nullable(),
  created_at: z.string(),
  source: z.string(),
  label: z.string().nullable(),
  blob_hash: z.string(),
  text: z.string(),
  total_lines: z.number().int(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  truncated: z.boolean(),
});
const agentSnapshotDiffSchema = z.object({
  path: z.string(),
  from_id: z.string(),
  to_id: z.string().nullable(),
  diff: z.string(),
  added_lines: z.number().int(),
  removed_lines: z.number().int(),
  identical: z.boolean(),
  truncated: z.boolean(),
});
const agentWorkCheckpointSchema = z.object({
  id: z.string(),
  label: z.string(),
  created_at: z.string(),
  file_count: z.number().int(),
  new_snapshots: z.number().int(),
});
const agentAnnotationSchema = z.object({
  id: z.string(),
  file_id: z.string(),
  path: z.string(),
  anchor_hash: z.string(),
  context: z.string(),
  byte_start: z.number().int(),
  byte_end: z.number().int(),
  line: z.number().int(),
  author: z.string(),
  body: z.string(),
  resolved: z.boolean(),
  created_at: z.string(),
});
export type AgentSnapshotEntry = z.infer<typeof agentSnapshotEntrySchema>;
export type AgentSnapshotList = z.infer<typeof agentSnapshotListSchema>;
export type AgentSnapshotDocument = z.infer<typeof agentSnapshotDocumentSchema>;
export type AgentSnapshotDiff = z.infer<typeof agentSnapshotDiffSchema>;
export type AgentWorkCheckpoint = z.infer<typeof agentWorkCheckpointSchema>;
export type AgentAnnotation = z.infer<typeof agentAnnotationSchema>;
const agentShellEventSchema = z.object({
  label: z.string(),
  cwd: z.string(),
  command: z.string(),
  exit_code: z.number().int().nullable().optional(),
  timed_out: z.boolean().default(false),
  cancelled: z.boolean().default(false),
  stdout: z.string().nullable().optional(),
  stderr: z.string().nullable().optional(),
  truncated: z.boolean().default(false),
});
const agentToolEventSchema = z.object({
  tool: z.string(),
  target: z.string().nullable().optional(),
  status: z.enum(["ok", "error"]),
  summary: z.string().nullable().optional(),
  shell: agentShellEventSchema.nullable().optional(),
});
const agentCompactionRecordSchema = z.object({
  summary: z.string(),
  compacted_count: z.number().int(),
  before_tokens: z.number().int(),
  after_tokens: z.number().int(),
  created_at: z.string(),
  kept_recent_count: z.number().int().nonnegative().nullable().optional(),
});
const agentPlanStepSchema = z.object({
  title: z.string(),
  status: z.enum(["pending", "in_progress", "done", "skipped"]),
});
const agentPlanRecordSchema = z.object({
  title: z.string().nullable().optional(),
  steps: z.array(agentPlanStepSchema),
});
const agentSessionSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  updated_at: z.string(),
  archived: z.boolean().optional(),
  pinned: z.boolean().optional(),
});
export const messageAttachmentSchema = z.object({
  path: z.string(),
  name: z.string(),
  kind: z.enum(["image", "document", "selection", "reference"]),
  extension: z.string(),
  size_bytes: z.number().int(),
  hash: z.string(),
  excerpt: z.string().nullable().optional(),
});
const agentMessageSchema = z.object({
  continue_turn: z.boolean().optional(),
  role: z.enum(["user", "assistant", "notice"]),
  content: z.string(),
  reasoning: z.string().nullable().optional(),
  model_context: z.array(z.unknown()).optional(),
  tool_event: agentToolEventSchema.nullable().optional(),
  compaction: agentCompactionRecordSchema.nullable().optional(),
  plan: agentPlanRecordSchema.nullable().optional(),
  attachments: z.array(messageAttachmentSchema).optional(),
});
const agentRecoveryRecordSchema = z.object({
  id: z.string(),
  area: z.enum(["manuscript", "outline", "entry", "material", "guide", "board", "preference"]),
  request: z.unknown(),
  preview: agentChangeSchema,
  state: z.enum(["preparing", "pending", "in_flight"]),
});
const workDecisionSchema = z.object({
  id: z.string(), content: z.string(), source_conversation_id: z.string(), updated_at: z.string(),
});
const usageCount = z.number().int().nonnegative();
const usageSchema = z.object({
  requests: usageCount, settled: usageCount, speed_estimates: usageCount, reported: usageCount, tokens: usageCount,
  cached: usageCount, cache_input: usageCount, cache_samples: usageCount,
  speed_output: usageCount, speed_ms: usageCount,
});
export type AgentUsage = z.infer<typeof usageSchema>;
const usageRounds = z.record(z.string(), usageSchema);
const receiptSchema = z.object({session:usageSchema, rounds:usageRounds});
export type UsageReceipt = z.infer<typeof receiptSchema>;
const agentSessionSchema = z.object({
  summary: agentSessionSummarySchema,
  usage: usageSchema.optional(),
  round_usage: usageRounds.optional(),
  preferences: z.object({
    endpoint: z.string(),
    provider_id: z.string().nullable().optional(),
    model: z.string(),
    effort: agentEffortSchema,
    native_effort: z.boolean().optional(),
  }),
  messages: z.array(agentMessageSchema),
  recovery: z.array(agentRecoveryRecordSchema).optional(),
  latest_plan: agentPlanRecordSchema.nullable().optional(),
  decisions: z.array(workDecisionSchema).optional(),
  has_unanswered_user: z.boolean().optional(),
  total_messages: z.number().int().nonnegative().optional(),
  oldest_seq: z.number().int().nonnegative().optional(),
  has_more: z.boolean().optional(),
});
const agentMessagePageSchema = z.object({
  round_usage: usageRounds.optional(),
  messages: z.array(agentMessageSchema),
  total_messages: z.number().int().nonnegative(),
  oldest_seq: z.number().int().nonnegative(),
  has_more: z.boolean(),
});
const webSearchProviderSchema = z.enum(["duck_duck_go", "tavily", "brave", "custom"]);
const webSearchSettingsSchema = z.object({
  enabled: z.boolean(),
  provider: webSearchProviderSchema,
  endpoint: z.string(),
  max_results: z.number().int(),
  timeout_seconds: z.number().int(),
});
const webSearchSettingsStatusSchema = z.object({
  settings: webSearchSettingsSchema,
  has_key: z.boolean(),
  key_required: z.boolean(),
});
const webSearchItemSchema = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
});
const webSearchResultSchema = z.object({
  query: z.string(),
  provider: webSearchProviderSchema,
  items: z.array(webSearchItemSchema),
});
const webFetchResultSchema = z.object({
  url: z.string(),
  final_url: z.string(),
  title: z.string().nullable(),
  content_type: z.string(),
  text: z.string(),
  truncated: z.boolean(),
});
const materialItemSchema = z.object({
  path: z.string(),
  shelf: z.string().nullable(),
  file_name: z.string(),
  extension: z.string(),
  is_markdown: z.boolean(),
  extractable: z.boolean(),
  size_bytes: z.number().int(),
});
const extractedMaterialSchema = z.object({
  path: z.string(),
  format: z.string(),
  size_bytes: z.number().int(),
  total_lines: z.number().int(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  truncated: z.boolean(),
  text: z.string(),
  warning: z.string().nullable(),
});

export type AgentAdvanced = z.infer<typeof agentAdvancedSchema>;
export type ModelAdvancedOverride = z.infer<typeof modelAdvancedOverrideSchema>;
export type AgentSettings = z.infer<typeof agentSettingsSchema>;
export type AgentSettingsStatus = z.infer<typeof agentSettingsStatusSchema>;
export type AgentChange = z.infer<typeof agentChangeSchema>;
export type WorkDecision = z.infer<typeof workDecisionSchema>;
export type AgentDirectoryListing = z.infer<typeof agentDirectoryListingSchema>;
export type AgentSearchResult = z.infer<typeof agentSearchResultSchema>;
export type AgentShellInfo = z.infer<typeof agentShellInfoSchema>;
export type AgentCommandOutcome = z.infer<typeof agentCommandOutcomeSchema>;
export type AgentWorkOverview = z.infer<typeof agentWorkOverviewSchema>;
export type AgentEntrySearchResult = z.infer<typeof agentEntrySearchResultSchema>;
export type AgentBacklinkResult = z.infer<typeof agentBacklinkResultSchema>;
export type AgentLinkCheckResult = z.infer<typeof agentLinkCheckResultSchema>;
export type AgentWordCountResult = z.infer<typeof agentWordCountResultSchema>;
export type AgentGuideSummary = z.infer<typeof agentGuideSummarySchema>;
export type AgentGuideDocument = z.infer<typeof agentGuideDocumentSchema>;
export type {
  AgentApproval,
  AgentChangeRequest,
  AgentFrontmatterEntry,
  AgentFrontmatterValue,
  AgentPatchEdit,
} from "./bindings";
export type AgentEffort = z.infer<typeof agentEffortSchema>;
export type AgentShellEvent = z.infer<typeof agentShellEventSchema>;
export type AgentToolEvent = z.infer<typeof agentToolEventSchema>;
export type AgentCompactionRecord = z.infer<typeof agentCompactionRecordSchema>;
export type AgentRecoveryRecord = z.infer<typeof agentRecoveryRecordSchema>;
export type AgentSession = z.infer<typeof agentSessionSchema>;
export type AgentSessionSummary = z.infer<typeof agentSessionSummarySchema>;
export type AgentMessage = AgentSession["messages"][number];
export type AgentMessagePage = z.infer<typeof agentMessagePageSchema>;
export type MessageAttachment = z.infer<typeof messageAttachmentSchema>;
export type AgentWebSearchProvider = z.infer<typeof webSearchProviderSchema>;
export type AgentWebSearchSettings = z.infer<typeof webSearchSettingsSchema>;
export type AgentWebSearchSettingsStatus = z.infer<typeof webSearchSettingsStatusSchema>;
export type AgentWebSearchResult = z.infer<typeof webSearchResultSchema>;
export type AgentWebFetchResult = z.infer<typeof webFetchResultSchema>;
export type AgentMaterialItem = z.infer<typeof materialItemSchema>;
export type AgentExtractedMaterial = z.infer<typeof extractedMaterialSchema>;
export const getAgentSettings = async () =>
  agentSettingsStatusSchema.array().parse(await call(() => commands.agentGetSettings()));
export const saveEffortOverride = (
  profileId: string,
  endpoint: string,
  model: string,
  levels: readonly Exclude<AgentEffort, "default">[] | null,
) => call(() => commands.agentSaveEffortOverride(profileId, endpoint, model, levels && [...levels]));
export const saveAgentSettings = async (settings: AgentSettings) =>
  agentSettingsStatusSchema.parse(
    await call(() =>
      commands.agentSaveSettings({
        ...settings,
        effort_overrides: [],
        model_overrides: (settings.model_overrides ?? []).map((entry) => ({
          model: entry.model,
          advanced: {
            ...entry.advanced,
            context_window_tokens: entry.advanced.context_window_tokens ?? null,
            auto_compact_threshold: entry.advanced.auto_compact_threshold ?? null,
          },
          vision_mode: entry.vision_mode ?? null,
        })),
        disabled: settings.disabled ?? false,
        preferred: settings.preferred ?? false,
        advanced: {
          ...settings.advanced,
          context_window_tokens: settings.advanced.context_window_tokens ?? null,
          auto_compact_threshold: settings.advanced.auto_compact_threshold ?? null,
        },
      }),
    ),
  );
export const saveAgentKey = async (
  profileId: string,
  provider: AgentSettings["provider"],
  baseUrl: string,
  key: string,
) =>
  z
    .object({ endpoint: z.string(), has_key: z.boolean() })
    .parse(await call(() => commands.agentSaveKey(profileId, provider, baseUrl, key)));
export const discoverAgentModels = async (
  profileId: string,
  provider: AgentSettings["provider"],
  baseUrl: string,
) =>
  z
    .array(z.string())
    .parse(await call(() => commands.agentDiscoverModels(profileId, provider, baseUrl)));
export const testAgentConnection = async (profileId: string, endpoint: string) =>
  z.string().parse(await call(() => commands.agentTestConnection(profileId, endpoint)));
const agentStreamChunkSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("reasoning"), text: z.string() }),
  z.object({kind:z.literal("usage"),text:z.string()}),
]);
export const agentComplete = async (
  input: string,
  preferences: AgentSession["preferences"] & {
    onUsage?: (receipt: UsageReceipt) => void;
    usage_scope?: { work_id: string; area: string; session_id: string; through_seq: number } | null;
  },
  onText: (text: string) => void,
  onReasoning?: (text: string) => void,
  signal?: AbortSignal,
) => {
  const {onUsage, ...route} = preferences;
  const output = new Channel<AgentStreamChunk>();
  output.onmessage = (chunk) => {
    const parsed = agentStreamChunkSchema.parse(chunk);
    if (parsed.kind === "usage") onUsage?.(receiptSchema.parse(JSON.parse(parsed.text)));
    else if (parsed.kind === "reasoning") onReasoning?.(parsed.text);
    else onText(parsed.text);
  };
  const canCancel = Boolean(signal && typeof commands.agentCancelComplete === "function");
  const requestId = canCancel || "usage_scope" in preferences ? crypto.randomUUID() : null;
  const onAbort = () => {
    if (requestId) {
      void agentCancelComplete(requestId).catch(() => undefined);
    }
  };
  if (signal && requestId) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }
  try {
    return z
      .string()
      .parse(
        await call(() =>
          commands.agentComplete(
            input,
            {
              ...route,
              provider_id: preferences.provider_id ?? null,
              request_id: requestId,
            },
            output,
          ),
        ),
      );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
};
export const agentCancelComplete = async (requestId: string) =>
  z.boolean().parse(await call(() => commands.agentCancelComplete(requestId)));
export const agentListSessions = async (workId: string, area: string) =>
  agentSessionSummarySchema
    .array()
    .parse(JSON.parse(await call(() => commands.agentListSessions(workId, area))));
export type AgentSessionManagement =
  | { action: "rename"; title: string }
  | { action: "archive"; archived: boolean }
  | { action: "pin"; pinned: boolean }
  | { action: "delete" };
export const agentManageSession = async (workId: string, area: string, id: string, action: AgentSessionManagement) =>
  agentSessionSummarySchema.nullable().parse(
    JSON.parse(await call(() => commands.agentManageSession(workId, area, id, JSON.stringify(action)))),
  );
export const agentLoadSession = async (workId: string, area: string, id: string) =>
  agentSessionSchema.parse(
    JSON.parse(await call(() => commands.agentLoadSession(workId, area, id))),
  );
export const agentLoadSessionMessages = async (
  workId: string,
  area: string,
  id: string,
  beforeSeq: number,
  limit?: number | null,
) =>
  agentMessagePageSchema.parse(
    JSON.parse(
      await call(() =>
        commands.agentLoadSessionMessages(workId, area, id, beforeSeq, limit ?? null),
      ),
    ),
  );
export const agentCreateSession = async (
  workId: string,
  area: string,
  preferences: AgentSession["preferences"],
) =>
  agentSessionSchema.parse(
    JSON.parse(
      await call(() =>
        commands.agentCreateSession(workId, area, {
          ...preferences,
          provider_id: preferences.provider_id ?? null,
        }),
      ),
    ),
  );
export const agentUpdateSession = async (
  workId: string,
  area: string,
  id: string,
  update:
    | { action: "append" | "continue_turn"; messages: AgentMessage[] }
    | { action: "options"; model: string; effort: AgentEffort; provider?: { id: string; endpoint: string } }
    | { action: "recovery"; records: AgentRecoveryRecord[] }
    | { action: "save_decision"; id: string | null; content: string }
    | { action: "remove_decision"; id: string },
) =>
  agentSessionSchema.parse(
    JSON.parse(
      await call(() => commands.agentUpdateSession(workId, area, id, JSON.stringify(update))),
    ),
  );
export type { OrganizeMove };
const organizeInventorySchema = z.array(z.object({
  path: z.string().min(1),
  base_hash: z.string().regex(/^[a-f0-9]{64}$/),
}));
export type OrganizeFile = z.infer<typeof organizeInventorySchema>[number];
export const agentOrganizeInventory = async (workId: string) =>
  organizeInventorySchema.parse(JSON.parse(await call(() => commands.agentOrganizeInventory(workId, "preference"))));
const organizeDocumentSchema = z.object({
  text: z.string(),
  warning: z.string().nullable(),
});
export const agentOrganizeRead = async (workId: string, file: OrganizeFile) =>
  organizeDocumentSchema.parse(JSON.parse(await call(() =>
    commands.agentOrganizeRead(workId, "preference", file.path, file.base_hash),
  )));
export const agentOrganizeApply = (workId: string, moves: OrganizeMove[]) =>
  call(() => commands.agentOrganizeApply(workId, "preference", moves));

export const agentListFiles = async (workId: string, area: string, directory: string | null) =>
  z.array(z.string()).parse(await call(() => commands.agentListFiles(workId, area, directory)));
export const agentListDirectory = async (
  workId: string,
  area: string,
  directory: string | null,
  pattern: string | null,
  recursive: boolean,
  limit: number | null,
) =>
  agentDirectoryListingSchema.parse(
    await call(() =>
      commands.agentListDirectory(workId, area, directory, pattern, recursive, limit),
    ),
  );
export const agentSearchText = async (
  workId: string,
  area: string,
  query: string,
  regex: boolean,
  caseSensitive: boolean,
  directory: string | null,
  maxMatches: number | null,
) =>
  agentSearchResultSchema.parse(
    await call(() =>
      commands.agentSearchText(workId, area, {
        query,
        regex,
        case_sensitive: caseSensitive,
        directory,
        max_matches: maxMatches,
      }),
    ),
  );
export const agentGetShellInfo = async () =>
  agentShellInfoSchema.nullable().parse(await call(() => commands.agentGetShellInfo()));
export const agentRunCommand = async (
  workId: string,
  area: string,
  command: string,
  cwd: string | null,
  timeoutSeconds: number | null,
  runId: string | null,
) =>
  agentCommandOutcomeSchema.parse(
    await call(() =>
      commands.agentRunCommand(workId, area, command, cwd, timeoutSeconds, runId),
    ),
  );
export const agentCancelCommand = async (runId: string) =>
  z.boolean().parse(await call(() => commands.agentCancelCommand(runId)));
export const agentReadFile = async (
  workId: string,
  area: string,
  file: string,
  startLine?: number | null,
  endLine?: number | null,
) =>
  agentDocumentSchema.parse(
    await call(() =>
      commands.agentReadFile(workId, area, file, startLine ?? null, endLine ?? null),
    ),
  );
export const agentProposeChange = async (
  workId: string,
  area: string,
  request: AgentChangeRequest,
) => agentChangeSchema.parse(await call(() => commands.agentProposeChange(workId, area, request)));
export const agentApplyChange = async (
  workId: string,
  area: string,
  changeId: string,
  approval: AgentApproval,
  expectedPath?: string | null,
  expectedPreviewHash?: string | null,
  changeSetId?: string | null,
) =>
  z.string().parse(
    await call(() =>
      commands.agentApplyChange(
        workId,
        area,
        changeId,
        approval,
        expectedPath != null || expectedPreviewHash != null || changeSetId != null
          ? {
              expected_path: expectedPath ?? null,
              expected_preview_hash: expectedPreviewHash ?? null,
              change_set_id: changeSetId ?? null,
            }
          : null,
      ),
    ),
  );
export const agentDiscardChange = (changeId: string) =>
  call(() => commands.agentDiscardChange(changeId));
export const agentSearchWorkDecisions = async (workId: string, query: string) =>
  z.array(z.string()).max(4).parse(await call(() => commands.agentSearchWorkDecisions(workId, query)));

const projectMemoryNoteSchema = z.object({
  path: z.string(),
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
  quote: z.string(),
  summary: z.string(),
});
export type ProjectMemoryNote = z.infer<typeof projectMemoryNoteSchema>;

export const agentProjectMemory = async (
  workId: string,
  maxChars: number,
  passage?: {
    path: string; base_hash: string; start_line: number; end_line: number; quote: string; summary: string;
  },
  includeDecisions = true,
) =>
  z.string().max(8000).parse(
    await call(() =>
      commands.agentProjectMemory(
        workId,
        passage ? JSON.stringify(passage) : null,
        maxChars,
        includeDecisions,
      ),
    ),
  );

export const agentProjectMemoryNotes = async (workId: string, remove?: ProjectMemoryNote) =>
  z.array(projectMemoryNoteSchema).parse(
    await call(() => commands.agentProjectMemoryNotes(workId, remove ?? null)),
  );

export const agentGetWorkOverview = async (workId: string, area: string) =>
  agentWorkOverviewSchema.parse(await call(() => commands.agentGetWorkOverview(workId, area)));
export const agentSearchEntries = async (
  workId: string,
  area: string,
  query: string | null,
  category: string | null,
  limit: number | null,
) =>
  agentEntrySearchResultSchema.parse(
    await call(() => commands.agentSearchEntries(workId, area, query, category, limit)),
  );
export const agentFindBacklinks = async (
  workId: string,
  area: string,
  target: string,
  maxResults: number | null,
) =>
  agentBacklinkResultSchema.parse(
    await call(() => commands.agentFindBacklinks(workId, area, target, maxResults)),
  );
export const agentCheckLinks = async (
  workId: string,
  area: string,
  directory: string | null,
  maxIssues: number | null,
) =>
  agentLinkCheckResultSchema.parse(
    await call(() => commands.agentCheckLinks(workId, area, directory, maxIssues)),
  );
export const agentCountWords = async (
  workId: string,
  area: string,
  targetPath: string | null,
  groupByDirectory: boolean,
) =>
  agentWordCountResultSchema.parse(
    await call(() => commands.agentCountWords(workId, area, targetPath, groupByDirectory)),
  );
export const agentListGuides = async (workId: string, area: string) =>
  agentGuideSummarySchema.array().parse(await call(() => commands.agentListGuides(workId, area)));
export const agentReadGuide = async (workId: string, area: string, nameOrPath: string) =>
  agentGuideDocumentSchema.parse(
    await call(() => commands.agentReadGuide(workId, area, nameOrPath)),
  );
export const agentListSnapshots = async (
  workId: string,
  area: string,
  file: string,
  limit?: number | null,
) =>
  agentSnapshotListSchema.parse(
    await call(() => commands.agentListSnapshots(workId, area, file, limit ?? null)),
  );
export const agentReadSnapshot = async (
  workId: string,
  area: string,
  snapshotId: string,
  startLine?: number | null,
  endLine?: number | null,
) =>
  agentSnapshotDocumentSchema.parse(
    await call(() =>
      commands.agentReadSnapshot(workId, area, snapshotId, startLine ?? null, endLine ?? null),
    ),
  );
export const agentDiffSnapshots = async (
  workId: string,
  area: string,
  file: string,
  fromSnapshotId: string,
  toSnapshotId?: string | null,
) =>
  agentSnapshotDiffSchema.parse(
    await call(() =>
      commands.agentDiffSnapshots(workId, area, file, fromSnapshotId, toSnapshotId ?? null),
    ),
  );
export const agentCreateWorkCheckpoint = async (
  workId: string,
  area: string,
  label: string,
) =>
  agentWorkCheckpointSchema.parse(
    await call(() => commands.agentCreateWorkCheckpoint(workId, area, label)),
  );
export const agentListAnnotations = async (
  workId: string,
  area: string,
  file?: string | null,
  includeResolved?: boolean | null,
  limit?: number | null,
) =>
  z.array(agentAnnotationSchema).parse(
    await call(() =>
      commands.agentListAnnotations(
        workId,
        area,
        file ?? null,
        includeResolved ?? null,
        limit ?? null,
      ),
    ),
  );
export const agentAddAnnotation = async (
  workId: string,
  area: string,
  input: {
    file: string;
    quote: string;
    body: string;
    author?: string | null;
    line_hint?: number | null;
  },
) =>
  agentAnnotationSchema.parse(
    await call(() =>
      commands.agentAddAnnotation(workId, area, {
        file: input.file,
        quote: input.quote,
        body: input.body,
        author: input.author ?? null,
        line_hint: input.line_hint ?? null,
      }),
    ),
  );
export const agentResolveAnnotation = async (
  workId: string,
  area: string,
  annotationId: string,
  resolved?: boolean | null,
) =>
  agentAnnotationSchema.parse(
    await call(() => commands.agentResolveAnnotation(workId, area, annotationId, resolved ?? null)),
  );
export const getWebSearchSettings = async () =>
  webSearchSettingsStatusSchema.parse(await call(() => commands.agentGetWebSearchSettings()));
export const saveWebSearchSettings = async (input: AgentWebSearchSettings) =>
  webSearchSettingsStatusSchema.parse(
    await call(() => commands.agentSaveWebSearchSettings(input)),
  );
export const saveWebSearchKey = async (
  provider: AgentWebSearchProvider,
  endpoint: string,
  key: string,
) => z.boolean().parse(await call(() => commands.agentSaveWebSearchKey(provider, endpoint, key)));
export const agentWebSearch = async (
  workId: string | null,
  query: string,
  maxResults?: number | null,
) =>
  webSearchResultSchema.parse(
    await call(() => commands.agentWebSearch(workId, query, maxResults ?? null)),
  );
export const agentWebFetch = async (
  workId: string,
  url: string,
  maxChars?: number | null,
) =>
  webFetchResultSchema.parse(
    await call(() => commands.agentWebFetch(workId, url, maxChars ?? null)),
  );
export const agentListMaterials = async (workId: string, shelf?: string | null) =>
  z
    .array(materialItemSchema)
    .parse(await call(() => commands.agentListMaterials(workId, shelf ?? null)));
export const agentExtractMaterial = async (
  workId: string,
  path: string,
  startLine?: number | null,
  endLine?: number | null,
) =>
  extractedMaterialSchema.parse(
    await call(() =>
      commands.agentExtractMaterial(workId, path, startLine ?? null, endLine ?? null),
    ),
  );

const attachmentKindSchema = z.enum(["image", "document"]);
const attachmentInfoSchema = z.object({
  path: z.string(),
  name: z.string(),
  kind: attachmentKindSchema,
  extension: z.string(),
  size_bytes: z.number().int(),
  hash: z.string(),
});
export type AttachmentInfo = z.infer<typeof attachmentInfoSchema>;
const attachmentImportResultSchema = z.object({
  imported: z.array(attachmentInfoSchema),
  rejected: z.array(z.object({ name: z.string(), message: z.string() })),
});
export type AttachmentImportResult = z.infer<typeof attachmentImportResultSchema>;
const attachmentImageDataSchema = z.object({
  data_url: z.string().startsWith("data:image/"),
  mime: z.string(),
  width: z.number().int(),
  height: z.number().int(),
});
export type AttachmentImageData = z.infer<typeof attachmentImageDataSchema>;
export const attachmentImport = async (workId: string, paths: string[]) =>
  attachmentImportResultSchema.parse(
    await call(() => commands.attachmentImport(workId, paths)),
  );
export const attachmentPaste = async (workId: string, name: string, encoded: string) =>
  attachmentInfoSchema.parse(await call(() => commands.attachmentPaste(workId, name, encoded)));
export const attachmentImageData = async (workId: string, path: string) =>
  attachmentImageDataSchema.parse(
    await call(() => commands.attachmentImageData(workId, path)),
  );

const bookLengthSchema = z.enum(["short", "novella", "long"]);
const skillTriggerSchema = z.enum(["always", "manual"]);
const skillBranchSchema = z.enum(["manuscript", "outline", "entry", "board"]);
const bookMetaSchema = z.object({
  title: z.string(),
  genre: z.string(),
  style: z.string(),
  length: bookLengthSchema,
  summary: z.string(),
  audience: z.string(),
});
export type BookLength = z.infer<typeof bookLengthSchema>;
export type SkillTrigger = z.infer<typeof skillTriggerSchema>;
export type SkillBranch = z.infer<typeof skillBranchSchema>;
export type BookMeta = z.infer<typeof bookMetaSchema>;

export interface SkillNode {
  id: string;
  parent_id: string | null;
  dir_path: string;
  file_path: string;
  depth: number;
  branch: SkillBranch | null;
  is_root: boolean;
  is_builtin_branch: boolean;
  on_disk: boolean;
  name: string;
  description: string;
  command: string;
  trigger: SkillTrigger;
  enabled: boolean;
  scope_paths: string[];
  body: string;
  book_meta: BookMeta | null;
  children: SkillNode[];
}

const skillNodeSchema: z.ZodType<SkillNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    parent_id: z.string().nullable(),
    dir_path: z.string(),
    file_path: z.string(),
    depth: z.number().int(),
    branch: skillBranchSchema.nullable(),
    is_root: z.boolean(),
    is_builtin_branch: z.boolean(),
    on_disk: z.boolean(),
    name: z.string(),
    description: z.string(),
    command: z.string(),
    trigger: skillTriggerSchema,
    enabled: z.boolean(),
    scope_paths: z.array(z.string()),
    body: z.string(),
    book_meta: bookMetaSchema.nullable(),
    children: z.array(skillNodeSchema),
  }),
);
const skillTreeSchema = z.object({
  work_id: z.string(),
  guides_dir: z.string(),
  root: skillNodeSchema,
});

export type SkillTree = z.infer<typeof skillTreeSchema>;

export const skillTreeGet = async (workId: string) =>
  skillTreeSchema.parse(await call(() => commands.skillTreeGet(workId)));

const workFolderIdSchema = z.enum(["outline", "manuscript", "entry", "material", "guide", "board"]);
const workFoldersSchema = z.array(
  z.object({
    id: workFolderIdSchema,
    directory: z.string(),
    files: z.array(z.string()),
    directories: z.array(z.string()),
  }),
);
const workFileEntrySchema = z.object({ path: z.string(), is_dir: z.boolean() });

export type WorkFolderId = z.infer<typeof workFolderIdSchema>;
export type WorkFolder = z.infer<typeof workFoldersSchema>[number];
export type WorkFileEntry = z.infer<typeof workFileEntrySchema>;
export const listLooseTexts = async () =>
  z.array(z.string()).parse(await call(() => commands.fileListLooseTexts()));
export const listWorkFolders = async (): Promise<WorkFolder[]> =>
  workFoldersSchema.parse(await call(() => commands.fileListFolders()));
export const createWorkDraft = async (folder: WorkFolderId, title: string, parent: string | null) =>
  fileOpenResultSchema.parse(await call(() => commands.fileCreateDraft(folder, title, parent)));
export const createWorkFolder = (folder: WorkFolderId, title: string, parent: string | null) =>
  call(() => commands.fileCreateFolder(folder, title, parent));
export const previewWorkTrash = async (folder: WorkFolderId, path: string) =>
  z.array(workFileEntrySchema).parse(await call(() => commands.filePreviewTrash(folder, path)));
export const trashWorkEntry = (folder: WorkFolderId, path: string, confirmed: WorkFileEntry[]) =>
  call(() => commands.fileTrashEntry(folder, path, confirmed));

export const openFile = async (path: string): Promise<FileOpenResult_Serialize> => {
  const raw = await call(() => commands.fileOpen(path));
  return fileOpenResultSchema.parse(raw);
};

export const saveFile = async (
  path: string,
  content: string,
  baseHash: string,
  trigger: SaveTrigger,
): Promise<FileSaveResult> => {
  const raw = await call(() => commands.fileSave(path, content, baseHash, trigger));
  return fileSaveResultSchema.parse(raw);
};

export const convertFileToUtf8 = async (path: string): Promise<FileOpenResult_Serialize> => {
  const raw = await call(() => commands.fileConvertToUtf8(path));
  return fileOpenResultSchema.parse(raw);
};

export const resolveFileConflict = async (
  path: string,
  content: string,
  resolution: ConflictResolutionChoice,
): Promise<FileConflictResolveResult_Serialize> => {
  const raw = await call(() => commands.fileResolveConflict(path, content, resolution));
  return fileConflictResolveResultSchema.parse(raw);
};

export const confirmAppClose = () => call(() => commands.appConfirmClose());

export type FileOpenResult = FileOpenResult_Serialize;
export type FileConflictResolveResult = FileConflictResolveResult_Serialize;
export type {
  AppError,
  ConflictResolutionChoice,
  ErrorCode,
  FileLineEnding,
  FileSaveResult,
  SaveTrigger,
  WorkLevelInput,
};

const desktopSchema = z.object({
  reopen: z.boolean(),
  remember: z.boolean(),
  parent_dir: z.string(),
  font: z.enum(["serif", "sans", "kai", "wenkai"]),
  font_size: z.int().min(14).max(22),
  line_height: z.int().min(130).max(260),
  paragraph_gap: z.int().min(0).max(30),
  width: z.int().min(40).max(100),
  indent: z.boolean(),
  source: z.boolean(),
  focus: z.boolean(),
  typewriter: z.boolean(),
  save_delay: z.int().min(500).max(10000),
  snapshot_minutes: z.int().min(1).max(60),
  backup_dir: z.string(),
  backup_minutes: z.int().min(0).max(360),
  shell: z.boolean(),
  agent_request_logs: z.boolean().default(false),
  auto_update: z.boolean().default(true),
});
export type DesktopPreferences = z.infer<typeof desktopSchema>;
export const getDesktopPreferences = async () =>
  desktopSchema.parse(await call(() => commands.settingsGetPreferences()));
export const openAgentRequestLogs = () => call(() => commands.settingsOpenAgentRequestLogs());
export const saveDesktopPreferences = (value: DesktopPreferences) =>
  call(() => commands.settingsSavePreferences(desktopSchema.parse(value)));

const appUpdateInfoSchema = z.object({
  current_version: z.string(),
  latest_version: z.string(),
  has_update: z.boolean(),
  release_url: z.string(),
  notes: z.string(),
  asset_name: z.string().nullable(),
  download_url: z.string().nullable(),
  blake3: z.string().nullable(),
  size: z.number().int().nonnegative().nullable(),
  verified_manifest: z.boolean(),
  staged: z.boolean(),
});
export type AppUpdateInfo = z.infer<typeof appUpdateInfoSchema>;
export const appGetVersion = () => call(() => commands.appGetVersion());
export const appCheckUpdate = async () =>
  appUpdateInfoSchema.parse(await call(() => commands.appCheckUpdate()));
export const appDownloadUpdate = (
  version: string,
  assetName: string,
  downloadUrl: string,
  blake3: string,
  size: number,
) =>
  call(() => commands.appDownloadUpdate(version, assetName, downloadUrl, blake3, size));
export const appApplyUpdateNow = () => call(() => commands.appApplyUpdateNow());
const positionSchema = z.object({
  file: z.string().min(1),
  outline: z.boolean(),
  source: z.boolean(),
  offset: z.int().nonnegative(),
});
export type ReadingPosition = z.infer<typeof positionSchema>;
export const workPosition = async (id: string, root: string, position: ReadingPosition | null) =>
  positionSchema.nullable().parse(await call(() => commands.settingsPosition(id, root, position)));
export const backupWork = async (id: string, dir: string) =>
  z.string().parse(await call(() => commands.workBackup(id, dir)));
export const snapshotUsage = async (id: string) =>
  z.tuple([z.int(), z.string().regex(/^\d+$/)]).parse(await call(() => commands.snapshotUsage(id)));
export const restoreSnapshot = (
  workId: string,
  outline: boolean,
  file: string,
  snapshotId: string,
  hash: string,
) => call(() => commands.snapshotRestore(workId, outline, file, snapshotId, hash));
export type { ProviderAction } from "./bindings";
export const manageProvider = (id: string, endpoint: string, action: ProviderAction) =>
  call(() => commands.agentManageProvider(id, endpoint, action));
export const clearAgentKey = (id: string, provider: AgentSettings["provider"], base: string) =>
  call(() => commands.agentClearKey(id, provider, base));
export const clearSearchKey = (provider: AgentWebSearchProvider, endpoint: string) =>
  call(() => commands.agentClearWebSearchKey(provider, endpoint));

const agentNameFieldSchema = z.string().max(32).nullable();
const agentNamesSchema = z.object({
  preference: agentNameFieldSchema,
  manuscript: agentNameFieldSchema,
  outline: agentNameFieldSchema,
  entry: agentNameFieldSchema,
  board: agentNameFieldSchema,
  guide: agentNameFieldSchema,
});
export type AgentNames = z.infer<typeof agentNamesSchema>;

export const getGlobalAgentNames = async () =>
  agentNamesSchema.parse(await call(() => commands.settingsGetAgentNames()));

export const saveGlobalAgentNames = async (input: AgentNames) =>
  agentNamesSchema.parse(await call(() => commands.settingsSaveAgentNames(agentNamesSchema.parse(input))));

export const getWorkAgentNames = async (workId: string) =>
  agentNamesSchema.parse(await call(() => commands.workGetAgentNames(workId)));

export const saveWorkAgentNames = async (workId: string, input: AgentNames) =>
  agentNamesSchema.parse(
    await call(() => commands.workSaveAgentNames(workId, agentNamesSchema.parse(input))),
  );

const agentMemoryModeSchema = z.enum(["passive", "proactive", "free"]);
export type AgentMemoryMode = z.infer<typeof agentMemoryModeSchema>;

const agentProfileTargetSchema = z.enum([
  "user",
  "preference",
  "manuscript",
  "outline",
  "entry",
  "board",
  "guide",
]);
export type AgentProfileTarget = z.infer<typeof agentProfileTargetSchema>;

const memoryWriteOpSchema = z.enum(["append", "replace"]);
export type MemoryWriteOp = z.infer<typeof memoryWriteOpSchema>;

const agentSoulsSchema = z.object({
  preference: z.string(),
  manuscript: z.string(),
  outline: z.string(),
  entry: z.string(),
  board: z.string(),
  guide: z.string(),
});
export type AgentSouls = z.infer<typeof agentSoulsSchema>;

const agentProfilesSchema = z.object({
  memory_mode: agentMemoryModeSchema,
  user_profile: z.string(),
  souls: agentSoulsSchema,
});
export type AgentProfiles = z.infer<typeof agentProfilesSchema>;

export const getAgentProfiles = async () =>
  agentProfilesSchema.parse(await call(() => commands.settingsGetAgentProfiles()));

export const saveAgentMemoryMode = async (mode: AgentMemoryMode) =>
  agentProfilesSchema.parse(
    await call(() => commands.settingsSaveAgentMemoryMode(agentMemoryModeSchema.parse(mode))),
  );

export const saveAgentProfile = async (target: AgentProfileTarget, content: string) =>
  agentProfilesSchema.parse(
    await call(() =>
      commands.settingsSaveAgentProfile(agentProfileTargetSchema.parse(target), content),
    ),
  );

export const updateAgentMemory = async (
  target: AgentProfileTarget,
  operation: MemoryWriteOp,
  content: string,
) =>
  agentProfilesSchema.parse(
    await call(() =>
      commands.settingsUpdateAgentMemory(
        agentProfileTargetSchema.parse(target),
        memoryWriteOpSchema.parse(operation),
        content,
      ),
    ),
  );

const forgeViewKindSchema = z.enum(["file", "bundle"]);
export type ForgeViewKind = z.infer<typeof forgeViewKindSchema>;

const forgeViewSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  renderer: z.string(),
  kind: forgeViewKindSchema,
  manifest_path: z.string(),
  data_path: z.string().nullable(),
  html_path: z.string().nullable(),
  valid: z.boolean(),
  error: z.string().nullable(),
});
export type ForgeViewSummary = z.infer<typeof forgeViewSummarySchema>;

const forgeViewDetailSchema = z.object({
  summary: forgeViewSummarySchema,
  manifest_raw: z.string(),
  manifest_hash: z.string(),
  data_raw: z.string(),
  data_hash: z.string(),
  html_raw: z.string().nullable(),
  html_hash: z.string().nullable(),
});
export type ForgeViewDetail = z.infer<typeof forgeViewDetailSchema>;

export const forgeListViews = async (workId: string) =>
  z.array(forgeViewSummarySchema).parse(await call(() => commands.forgeListViews(workId)));

export const forgeLoadView = async (workId: string, viewId: string) =>
  forgeViewDetailSchema.parse(await call(() => commands.forgeLoadView(workId, viewId)));

const papyrusRecordsSchema = z.array(
  z.object({
    area: z.enum(["manuscript", "outline", "entry", "material", "board", "guide", "preference"]),
    session: z.string(),
    nodes: z.array(z.unknown()),
  }),
);
export const agentLoadPapyrus = async (workId: string) =>
  papyrusRecordsSchema.parse(JSON.parse(await call(() => commands.agentPapyrus(workId, null))));
export const agentSavePapyrus = (
  workId: string,
  area: string,
  session: string,
  nodes: unknown[],
) =>
  call(() => commands.agentPapyrus(workId, JSON.stringify({ area, session, nodes }))).then(
    () => undefined,
  );

// ── 阶段 4：新一代 Harness / StudioDb / ContextPool / Forge IPC 包装 ──

const harnessAssistantSchema = z.object({
  personal_persona:z.string().optional(),
  id: z.string(),
  display_name: z.string(),
  persona_doc_path: z.string(),
  personal_instructions: z.string(),
  status: z.string(),
});
export type HarnessAssistant = z.infer<typeof harnessAssistantSchema>;

const harnessStudioWorkSchema = z.object({
  work_id: z.string(),
  title: z.string(),
  path: z.string(),
  pinned: z.boolean(),
});
export type HarnessStudioWork = z.infer<typeof harnessStudioWorkSchema>;

const harnessSkillItemSchema = z.object({
  owner_scope_id: z.string().optional(),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source_kind: z.string(),
  owner_scope_kind: z.string(),
  command_slug: z.string().nullable(),
  trigger_mode: z.string(),
  enabled: z.boolean(),
  required: z.boolean().optional(),
  priority: z.number().int().optional(),
  revision: z.number().int(),
});
export type HarnessSkillItem = z.infer<typeof harnessSkillItemSchema>;

const harnessMemoryItemSchema = z.object({
  id: z.string(),
  scope_kind: z.string(),
  owner_id: z.string(),
  topic: z.string(),
  statement: z.string(),
  status: z.string(),
  revision: z.number().int(),
  disclosure_chapter_order: z.number().int().nullable().optional(),
  spoiler_sensitive: z.boolean().optional(),
});
export type HarnessMemoryItem = z.infer<typeof harnessMemoryItemSchema>;

const harnessStudioOverviewSchema = z.object({
  default_assistant_id:z.string().nullable().optional(),
  studio_id: z.string(),
  studio_name: z.string(),
  assistants: z.array(harnessAssistantSchema),
  works: z.array(harnessStudioWorkSchema),
  skills: z.array(harnessSkillItemSchema),
  memories: z.array(harnessMemoryItemSchema),
});
export type HarnessStudioOverview = z.infer<typeof harnessStudioOverviewSchema>;

const harnessWorkRoleSchema = z.object({
  role_template_id:z.string().nullable().optional(),
  id: z.string(),
  parent_work_role_id: z.string().nullable(),
  name: z.string(),
  kind: z.string(),
  responsibilities: z.string(),
  custom_prompt: z.string(),
  deliverable_spec: z.string(),
  status: z.string(),
});
export type HarnessWorkRole = z.infer<typeof harnessWorkRoleSchema>;

const harnessAssignmentSchema = z.object({
  custom_instructions:z.string().optional(),
  id: z.string(),
  work_role_id: z.string(),
  assistant_id: z.string(),
  slot_key: z.string(),
  display_alias: z.string().nullable(),
  status: z.string(),
});
export type HarnessAssignment = z.infer<typeof harnessAssignmentSchema>;

const harnessWorkflowStepSchema = z.object({
  id: z.string(),
  step_key: z.string(),
  title: z.string(),
  work_role_id: z.string().nullable(),
  assignment_id: z.string().nullable(),
  status: z.string(),
});
export type HarnessWorkflowStep = z.infer<typeof harnessWorkflowStepSchema>;

const harnessOpenQuestionSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  topic_key: z.string(),
  prompt: z.string(),
  options: z.array(z.string()),
  recommended_option: z.string().nullable(),
  status: z.string(),
  answer_text: z.string().nullable(),
});
export type HarnessOpenQuestion = z.infer<typeof harnessOpenQuestionSchema>;

const harnessWorkflowRunSchema = z.object({
  id: z.string(),
  work_id: z.string(),
  goal_text: z.string(),
  status: z.string(),
  checkpoint_seq: z.number().int(),
  steps: z.array(harnessWorkflowStepSchema),
  open_questions: z.array(harnessOpenQuestionSchema),
  updated_at: z.string(),
});
export type HarnessWorkflowRun = z.infer<typeof harnessWorkflowRunSchema>;

const harnessForgePluginSchema = z.object({
  plugin_id: z.string(),
  name: z.string(),
  version: z.number().int(),
  status: z.string(),
  description: z.string(),
});
export type HarnessForgePlugin = z.infer<typeof harnessForgePluginSchema>;

const harnessForgeProvenanceSchema = z.object({
  id: z.string(),
  plugin_id: z.string(),
  target_kind: z.string(),
  target_id: z.string(),
  source_path: z.string(),
  excerpt_text: z.string(),
  stale: z.boolean(),
  stale_reason: z.string().nullable(),
});
export type HarnessForgeProvenance = z.infer<typeof harnessForgeProvenanceSchema>;

const harnessWorkOverviewSchema = z.object({
  work_id: z.string(),
  roles: z.array(harnessWorkRoleSchema),
  assignments: z.array(harnessAssignmentSchema),
  runs: z.array(harnessWorkflowRunSchema),
  skill_bindings: z.array(harnessSkillItemSchema),
  memories: z.array(harnessMemoryItemSchema),
  forge_plugins: z.array(harnessForgePluginSchema),
  forge_record_count: z.number().int(),
  forge_event_count: z.number().int(),
});
export type HarnessWorkOverview = z.infer<typeof harnessWorkOverviewSchema>;

const harnessMigrationPreviewSchema = z.object({
  work_id: z.string(),
  markdown_file_count: z.number().int(),
  legacy_profile_count: z.number().int(),
  legacy_skill_count: z.number().int(),
  legacy_conversation_count: z.number().int(),
  legacy_papyrus_count: z.number().int(),
  legacy_decision_count: z.number().int(),
  review_item_count: z.number().int(),
});
export type HarnessMigrationPreview = z.infer<typeof harnessMigrationPreviewSchema>;

const harnessForgeEventItemSchema = z.object({
  id: z.string(),
  plugin_id: z.string(),
  event_kind: z.string(),
  title: z.string(),
  story_order: z.number().int().nullable(),
  narrative_chapter_order: z.number().int().nullable(),
  confirmation_status: z.string(),
  updated_at: z.string(),
});
export type HarnessForgeEventItem = z.infer<typeof harnessForgeEventItemSchema>;

const harnessForgeRecordItemSchema = z.object({
  id: z.string(),
  plugin_id: z.string(),
  record_type: z.string(),
  title: z.string(),
  story_order: z.number().int().nullable(),
  narrative_chapter_order: z.number().int().nullable(),
  confirmation_status: z.string(),
  updated_at: z.string(),
});
export type HarnessForgeRecordItem = z.infer<typeof harnessForgeRecordItemSchema>;

const harnessForgeItemsSchema = z.object({
  work_id: z.string(),
  installed: z.boolean(),
  events: z.array(harnessForgeEventItemSchema),
  records: z.array(harnessForgeRecordItemSchema),
});
export type HarnessForgeItems = z.infer<typeof harnessForgeItemsSchema>;

const harnessPreferencesSchema = z.object({
  studio_prefs_json: z.string(),
  book_prefs_json: z.string().nullable(),
  active_work_id: z.string().nullable(),
});
export type HarnessPreferencesPayload = z.infer<typeof harnessPreferencesSchema>;

export const harnessStudioOverview = async () =>
  harnessStudioOverviewSchema.parse(await call(() => commands.harnessStudioOverview()));

export const harnessCreateAssistant = async (
  displayName: string,
  personalInstructions: string,
) =>
  harnessAssistantSchema.parse(
    await call(() => commands.harnessCreateAssistant(displayName, personalInstructions)),
  );

export const harnessUpdateAssistant = async (
  assistantId: string,
  displayName: string,
  personalInstructions: string,
  personalPersona?:string,
) =>
  harnessAssistantSchema.parse(
    await call(() =>
      commands.harnessUpdateAssistant(assistantId, displayName, personalInstructions,personalPersona??null),
    ),
  );

export const harnessSaveStudioSkill = async (
  name: string,
  description: string,
  body: string,
  commandSlug: string | null,
) =>
  harnessSkillItemSchema.parse(
    await call(() => commands.harnessSaveStudioSkill(name, description, body, commandSlug)),
  );

export const harnessSaveStudioMemory = async (
  scopeKind: "author" | "assistant",
  ownerId: string,
  topic: string,
  statement: string,
) =>
  harnessMemoryItemSchema.parse(
    await call(() => commands.harnessSaveStudioMemory(scopeKind, ownerId, topic, statement)),
  );

export const harnessForgetStudioMemory = (memoryId: string) =>
  call(() => commands.harnessForgetStudioMemory(memoryId)).then(() => undefined);

export const harnessGetPreferences = async () =>
  harnessPreferencesSchema.parse(await call(() => commands.harnessGetPreferences()));

export const harnessSaveStudioPreferences = (prefsJson: string) =>
  call(() => commands.harnessSaveStudioPreferences(prefsJson)).then(() => undefined);

export const harnessSaveBookPreferences = (expectedWorkId: string, prefsJson: string) =>
  call(() => commands.harnessSaveBookPreferences(expectedWorkId, prefsJson)).then(() => undefined);

export const harnessWorkOverview = async () =>
  harnessWorkOverviewSchema.parse(await call(() => commands.harnessWorkOverview()));

export const harnessCreateWorkRole = async (
  expectedWorkId: string,
  name: string,
  kind: "editor_in_chief" | "standard",
  responsibilities: string,
  deliverableSpec: string,
  parentWorkRoleId: string | null = null,
) =>
  harnessWorkRoleSchema.parse(
    await call(() =>
      commands.harnessCreateWorkRole(
        expectedWorkId,
        name,
        kind,
        responsibilities,
        deliverableSpec,
        parentWorkRoleId,
      ),
    ),
  );

export const harnessUpdateWorkRole = async (
  expectedWorkId: string,
  roleId: string,
  name: string,
  responsibilities: string,
  deliverableSpec: string,
  customPrompt: string,
  parentWorkRoleId: string | null,
) =>
  harnessWorkRoleSchema.parse(
    await call(() =>
      commands.harnessUpdateWorkRole({
        expected_work_id: expectedWorkId,
        role_id: roleId,
        name,
        responsibilities,
        deliverable_spec: deliverableSpec,
        custom_prompt: customPrompt,
        parent_work_role_id: parentWorkRoleId,
      }),
    ),
  );

export const harnessCreateAssignment = async (
  expectedWorkId: string,
  workRoleId: string,
  assistantId: string,
  slotKey: string,
  displayAlias: string | null,
) =>
  harnessAssignmentSchema.parse(
    await call(() =>
      commands.harnessCreateAssignment(
        expectedWorkId,
        workRoleId,
        assistantId,
        slotKey,
        displayAlias,
      ),
    ),
  );

export const harnessCreateWorkflowRun = async (
  expectedWorkId: string,
  goalText: string,
  steps: {
    step_key: string;
    title: string;
    work_role_id: string | null;
    assignment_id: string | null;
    depends_on?: string[];
  }[],
  threadId: string | null = null,
  goalId: string | null = null,
) =>
  harnessWorkflowRunSchema.parse(
    await call(() =>
      commands.harnessCreateWorkflowRun(
        expectedWorkId,
        goalText,
        steps.map((s) => ({ ...s, depends_on: s.depends_on ?? [] })),
        threadId,
        goalId,
      ),
    ),
  );

export const harnessControlRun = async (
  expectedWorkId: string,
  runId: string,
  action: "pause" | "resume" | "cancel",
) => z.string().parse(await call(() => commands.harnessControlRun(expectedWorkId, runId, action)));

export const harnessAnswerQuestion = (
  expectedWorkId: string,
  questionId: string,
  answerText: string,
) =>
  call(() => commands.harnessAnswerQuestion(expectedWorkId, questionId, answerText)).then(
    () => undefined,
  );

export const harnessPreviewMigration = async () =>
  harnessMigrationPreviewSchema.parse(await call(() => commands.harnessPreviewMigration()));

export const harnessInstallOfficialForge = async () =>
  harnessForgePluginSchema.parse(await call(() => commands.harnessInstallOfficialForge()));

export const harnessListForgeItems = async () =>
  harnessForgeItemsSchema.parse(await call(() => commands.harnessListForgeItems()));

export const harnessForgeSources = async (workId:string,targetId:string) =>
  z.array(harnessForgeProvenanceSchema).parse(await call(()=>commands.harnessForgeSources(workId,targetId)));

export const harnessSaveForgeEvent = async (
  workId: string,
  title: string,
  storyOrder: number | null,
  narrativeChapterOrder: number | null,
  sourcePath: string | null,
  excerptText: string | null,
) =>
  harnessForgeEventItemSchema.parse(
    await call(() =>
      commands.harnessSaveForgeEvent(
        workId,
        title,
        storyOrder,
        narrativeChapterOrder,
        sourcePath,
        excerptText,
      ),
    ),
  );

export const harnessForgeReverseLookup = async (
  sourcePath: string,
  cutoffChapterOrder: number | null,
) =>
  z
    .array(harnessForgeProvenanceSchema)
    .parse(await call(() => commands.harnessForgeReverseLookup(sourcePath, cutoffChapterOrder)));

export const deskThreads=async(workId:string,offset=0)=>
  z.array(z.string()).parse(await call(()=>commands.harnessDeskThreads(offset,workId)));
export const saveDeskThread=(workId:string,payload:string)=>
  call(()=>commands.harnessSaveDeskThread(workId,payload));
export const studioSkillBody=async(skillId:string)=>
  z.string().parse(await call(()=>commands.harnessStudioSkillBody(skillId)));

const reconcileSummarySchema = z.object({
  runs_marked_reconcile: z.number().int(),
  attempts_marked_unknown: z.number().int(),
  approvals_expired: z.number().int().optional().default(0),
  change_sets_applied: z.number().int().optional().default(0),
  change_sets_stale: z.number().int().optional().default(0),
  change_sets_pending: z.number().int().optional().default(0),
});
export type HarnessReconcileSummary = z.infer<typeof reconcileSummarySchema>;

const idempotentIdSchema = z.object({
  id: z.string(),
  duplicate: z.boolean(),
});
export type HarnessIdempotentId = z.infer<typeof idempotentIdSchema>;

const harnessAttemptSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  step_id: z.string(),
  attempt_number: z.number().int(),
  assistant_id: z.string().nullable(),
  assignment_id: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type HarnessAttempt = z.infer<typeof harnessAttemptSchema>;

const harnessArtifactSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  step_id: z.string(),
  attempt_id: z.string(),
  kind: z.string(),
  title: z.string(),
  content_json: z.string(),
  evidence_ids: z.array(z.string()),
  created_at: z.string(),
});
export type HarnessArtifact = z.infer<typeof harnessArtifactSchema>;

const harnessApprovalRecordSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  step_id: z.string(),
  attempt_id: z.string(),
  operation_id: z.string(),
  capability_id: z.string(),
  target_summary: z.string(),
  target_revision: z.string(),
  approval_mode: z.string(),
  outcome: z.string(),
  decided_by: z.string().nullable(),
  reason: z.string().nullable(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
});
export type HarnessApprovalRecord = z.infer<typeof harnessApprovalRecordSchema>;

const harnessChangeSetRecordSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  step_id: z.string(),
  attempt_id: z.string(),
  target_path: z.string(),
  operation_kind: z.string(),
  base_hash: z.string(),
  snapshot_id: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type HarnessChangeSetRecord = z.infer<typeof harnessChangeSetRecordSchema>;

const harnessEventRecordSchema = z.object({
  event_id: z.string(),
  run_id: z.string().nullable(),
  step_id: z.string().nullable(),
  attempt_id: z.string().nullable(),
  event_type: z.string(),
  idempotency_key: z.string(),
  payload_json: z.string(),
  created_at: z.string(),
});
export type HarnessEventRecord = z.infer<typeof harnessEventRecordSchema>;

const harnessRunRecordsSchema = z.object({
  run_id: z.string(),
  attempts: z.array(harnessAttemptSchema),
  artifacts: z.array(harnessArtifactSchema),
  approvals: z.array(harnessApprovalRecordSchema),
  change_sets: z.array(harnessChangeSetRecordSchema),
  events: z.array(harnessEventRecordSchema),
});
export type HarnessRunRecords = z.infer<typeof harnessRunRecordsSchema>;

const contextPoolHitSchema = z.object({
  id: z.string(),
  record_kind: z.string(),
  canonical_name: z.string(),
  aliases: z.array(z.string()),
  source_path: z.string(),
  disclosure_chapter_order: z.number().int().nullable(),
  stale: z.boolean(),
  updated_at: z.string(),
});
export type HarnessContextPoolHit = z.infer<typeof contextPoolHitSchema>;

const roleTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  responsibilities: z.string(),
  role_prompt: z.string(),
  deliverable_spec: z.string(),
  source: z.string(),
  status: z.string(),
  revision: z.number().int(),
});
export type HarnessRoleTemplate = z.infer<typeof roleTemplateSchema>;

const staffRoleResultSchema = z.object({
  role: harnessWorkRoleSchema,
  assignment: harnessAssignmentSchema,
  deduplicated: z.boolean(),
});
export type HarnessStaffRoleResult = z.infer<typeof staffRoleResultSchema>;

const migrationExecuteResultSchema = z.object({
  migration_id: z.string(),
  work_id: z.string(),
  markdown_files_verified: z.number().int(),
  assistants_migrated: z.number().int(),
  roles_migrated: z.number().int(),
  skills_migrated: z.number().int(),
  historical_papyrus_runs_migrated: z.number().int(),
  decisions_migrated: z.number().int(),
  backup_checkpoint_id: z.string().nullable(),
  review_item_count: z.number().int(),
  deduplicated: z.boolean(),
});
export type HarnessMigrationExecuteResult = z.infer<typeof migrationExecuteResultSchema>;

const migrationRunSummarySchema = z.object({
  id: z.string(),
  status: z.string(),
  review_item_count: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type HarnessMigrationRunSummary = z.infer<typeof migrationRunSummarySchema>;

export const harnessReconcileRuns = async (expectedWorkId: string) =>
  reconcileSummarySchema.parse(await call(() => commands.harnessReconcileRuns(expectedWorkId)));

export const harnessStartStepAttempt = async (
  input: Parameters<typeof commands.harnessStartStepAttempt>[0],
) => harnessAttemptSchema.parse(await call(() => commands.harnessStartStepAttempt(input)));

export const harnessFinishStepAttempt = async (
  input: Parameters<typeof commands.harnessFinishStepAttempt>[0],
) =>
  harnessArtifactSchema
    .nullable()
    .parse(await call(() => commands.harnessFinishStepAttempt(input)));

export const harnessReassignStep = (
  expectedWorkId: string,
  stepId: string,
  newAssignmentId: string,
) => call(() => commands.harnessReassignStep(expectedWorkId, stepId, newAssignmentId)).then(() => undefined);

export const harnessRecordApproval = async (
  input: Parameters<typeof commands.harnessRecordApproval>[0],
) => idempotentIdSchema.parse(await call(() => commands.harnessRecordApproval(input)));

export const harnessDecideApproval = async (
  expectedWorkId: string,
  decisionId: string,
  outcome: "approved" | "denied" | "revoked" | "expired",
  decidedBy: string,
  reason: string | null = null,
) =>
  z
    .string()
    .parse(
      await call(() =>
        commands.harnessDecideApproval(expectedWorkId, decisionId, outcome, decidedBy, reason),
      ),
    );

export const harnessRecordChangeSet = async (
  input: Parameters<typeof commands.harnessRecordChangeSet>[0],
) => idempotentIdSchema.parse(await call(() => commands.harnessRecordChangeSet(input)));

export const harnessUpdateChangeSet = (
  expectedWorkId: string,
  changeSetId: string,
  status: "proposed" | "approved" | "applied" | "rejected" | "stale" | "reconciling",
  snapshotId: string | null = null,
) =>
  call(() =>
    commands.harnessUpdateChangeSet(expectedWorkId, changeSetId, status, snapshotId),
  ).then(() => undefined);

export const harnessListRunRecords = async (expectedWorkId: string, runId: string) =>
  harnessRunRecordsSchema.parse(
    await call(() => commands.harnessListRunRecords(expectedWorkId, runId)),
  );

export const harnessSaveWorkMemory = async (
  input: Parameters<typeof commands.harnessSaveWorkMemory>[0],
) => harnessMemoryItemSchema.parse(await call(() => commands.harnessSaveWorkMemory(input)));

export const harnessUpdateMemoryStatus = (
  layer: "studio" | "work",
  expectedWorkId: string | null,
  memoryId: string,
  nextStatus: "active" | "candidate" | "excluded" | "needs_review" | "superseded" | "forgotten",
  statementOverride: string | null = null,
) =>
  call(() =>
    commands.harnessUpdateMemoryStatus(
      layer,
      expectedWorkId,
      memoryId,
      nextStatus,
      statementOverride,
    ),
  ).then(() => undefined);

export const harnessToggleStudioSkill = (skillId: string, enabled: boolean) =>
  call(() => commands.harnessToggleStudioSkill(skillId, enabled)).then(() => undefined);

export const harnessUpsertWorkSkillBinding = async (
  input: Parameters<typeof commands.harnessUpsertWorkSkillBinding>[0],
) => z.string().parse(await call(() => commands.harnessUpsertWorkSkillBinding(input)));

export const harnessSearchContextPool = async (
  expectedWorkId: string,
  keyword: string,
  allowedPrefixes: string[] = [],
  blindRead = false,
  cutoffChapterOrder: number | null = null,
) =>
  z
    .array(contextPoolHitSchema)
    .parse(
      await call(() =>
        commands.harnessSearchContextPool(
          expectedWorkId,
          keyword,
          allowedPrefixes,
          blindRead,
          cutoffChapterOrder,
        ),
      ),
    );

export const harnessStaffRoleIdempotent = async (
  input: Parameters<typeof commands.harnessStaffRoleIdempotent>[0],
) => staffRoleResultSchema.parse(await call(() => commands.harnessStaffRoleIdempotent(input)));

export const harnessCreateOpenQuestion = async (
  input: Parameters<typeof commands.harnessCreateOpenQuestion>[0],
) => z.boolean().parse(await call(() => commands.harnessCreateOpenQuestion(input)));

export const harnessListRoleTemplates = async () =>
  z.array(roleTemplateSchema).parse(await call(() => commands.harnessListRoleTemplates()));

export const harnessCreateRoleTemplate = async (
  name: string,
  kind: "editor_in_chief" | "standard",
  responsibilities: string,
  rolePrompt: string,
  deliverableSpec: string,
) =>
  roleTemplateSchema.parse(
    await call(() =>
      commands.harnessCreateRoleTemplate(name, kind, responsibilities, rolePrompt, deliverableSpec),
    ),
  );

export const harnessExecuteMigration = async (expectedWorkId: string) =>
  migrationExecuteResultSchema.parse(
    await call(() => commands.harnessExecuteMigration(expectedWorkId)),
  );

export const harnessRollbackMigration = (expectedWorkId: string, migrationId: string) =>
  call(() => commands.harnessRollbackMigration(expectedWorkId, migrationId)).then(() => undefined);

export const harnessListMigrationRuns = async (expectedWorkId: string) =>
  z
    .array(migrationRunSummarySchema)
    .parse(await call(() => commands.harnessListMigrationRuns(expectedWorkId)));

export const reviseGoal=(workId:string,runId:string,expected:string,next:string)=>call(()=>commands.harnessReviseGoal(workId,runId,expected,next));

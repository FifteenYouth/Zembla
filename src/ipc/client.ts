/** IPC 薄封装：统一把后端错误转换为有类型的异常，并用 zod 校验外部命令返回。 */
import { Channel } from "@tauri-apps/api/core";
import { z } from "zod";
import {
  commands,
  type AgentApproval,
  type AgentChangeRequest,
  type AffectedLinkFileInfo,
  type AppError,
  type ConflictResolutionChoice,
  type ErrorCode,
  type FileConflictResolveResult_Serialize,
  type FileLineEnding,
  type FileOpenResult_Serialize,
  type FileSaveResult,
  type ImpactPreviewInfo,
  type InsertLevelPreviewInfo_Serialize,
  type LevelDefInfo,
  type LevelDefInput,
  type OutlineTreeNodeInfo_Serialize,
  type RemoveLevelPreviewInfo_Serialize,
  type ResourceGroupInfo_Serialize,
  type ResourceTreeNodeInfo_Serialize,
  type SaveTrigger,
  type TreeMutationResult_Serialize,
  type TreeNodeStatus,
  type WorkLevelInput,
  type WorkTreeInfo_Serialize,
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

export const ping = (name: string) => call(() => commands.ping(name));
export const openWork = (path: string) => call(() => commands.workOpen(path));
export const importWork = (path: string, title: string) =>
  call(() => commands.workImport(path, title, []));
export const createWork = (parentDir: string, title: string) =>
  call(() => commands.workCreate(parentDir, title, []));
export const closeWork = () => call(() => commands.workClose());
export const recentWorks = () => call(() => commands.workRecent());
export const trashRecentWork = (id: string, path: string) =>
  call(() => commands.workTrashRecent(id, path));
const agentAdvancedSchema = z.object({
  temperature: z.number().nullable(),
  max_output_tokens: z.number().int().nullable(),
  timeout_seconds: z.number().int(),
});
export const defaultAgentAdvanced = {
  temperature: null,
  max_output_tokens: null,
  timeout_seconds: 90,
};
const agentSettingsSchema = z.object({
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
  kind: z.enum(["create", "edit", "trash"]),
  before: z.string().nullable(),
  after: z.string().nullable(),
  diff: z.string().nullable().optional(),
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
const agentEffortSchema = z.enum(["default", "low", "medium", "high", "max"]);
const agentSessionSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  updated_at: z.string(),
});
const agentSessionSchema = z.object({
  summary: agentSessionSummarySchema,
  preferences: z.object({
    endpoint: z.string(),
    provider_id: z.string().nullable().optional(),
    model: z.string(),
    effort: agentEffortSchema,
  }),
  messages: z.array(
    z.object({
      role: z.enum(["user", "assistant", "notice"]),
      content: z.string(),
      model_context: z.array(z.unknown()).optional(),
    }),
  ),
});

export type AgentSettings = z.infer<typeof agentSettingsSchema>;
export type AgentSettingsStatus = z.infer<typeof agentSettingsStatusSchema>;
export type AgentChange = z.infer<typeof agentChangeSchema>;
export type AgentDirectoryListing = z.infer<typeof agentDirectoryListingSchema>;
export type AgentSearchResult = z.infer<typeof agentSearchResultSchema>;
export type AgentShellInfo = z.infer<typeof agentShellInfoSchema>;
export type AgentCommandOutcome = z.infer<typeof agentCommandOutcomeSchema>;
export type { AgentApproval, AgentChangeRequest, AgentPatchEdit } from "./bindings";
export type AgentEffort = z.infer<typeof agentEffortSchema>;
export type AgentSession = z.infer<typeof agentSessionSchema>;
export type AgentSessionSummary = z.infer<typeof agentSessionSummarySchema>;
export type AgentMessage = AgentSession["messages"][number];
export const agentEfforts = agentEffortSchema.options;
export const getAgentSettings = async () =>
  agentSettingsStatusSchema.array().parse(await call(() => commands.agentGetSettings()));
export const saveAgentSettings = async (settings: AgentSettings) =>
  agentSettingsStatusSchema.parse(await call(() => commands.agentSaveSettings(settings)));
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
export const agentComplete = async (
  input: string,
  preferences: AgentSession["preferences"],
  onText: (text: string) => void,
) => {
  const output = new Channel<string>();
  output.onmessage = (chunk) => onText(z.string().parse(chunk));
  return z
    .string()
    .parse(
      await call(() =>
        commands.agentComplete(
          input,
          { ...preferences, provider_id: preferences.provider_id ?? null },
          output,
        ),
      ),
    );
};
export const agentListSessions = async (workId: string, area: string) =>
  agentSessionSummarySchema
    .array()
    .parse(JSON.parse(await call(() => commands.agentListSessions(workId, area))));
export const agentLoadSession = async (workId: string, area: string, id: string) =>
  agentSessionSchema.parse(
    JSON.parse(await call(() => commands.agentLoadSession(workId, area, id))),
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
    | { action: "append"; messages: AgentMessage[] }
    | { action: "options"; model: string; effort: AgentEffort },
) =>
  agentSessionSchema.parse(
    JSON.parse(
      await call(() => commands.agentUpdateSession(workId, area, id, JSON.stringify(update))),
    ),
  );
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
) =>
  z.string().parse(await call(() => commands.agentApplyChange(workId, area, changeId, approval)));
export const agentDiscardChange = (changeId: string) =>
  call(() => commands.agentDiscardChange(changeId));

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
export const listWorkFolders = async (): Promise<WorkFolder[]> =>
  workFoldersSchema.parse(await call(() => commands.fileListFolders()));
export const createWorkDraft = async (folder: WorkFolderId, title: string, parent: string | null) =>
  fileOpenResultSchema.parse(await call(() => commands.fileCreateDraft(folder, title, parent)));
const entryCardSchema = z.object({
  path: z.string(),
  title: z.string().nullable(),
  summary: z.string().nullable(),
});
export type EntryCard = z.infer<typeof entryCardSchema>;
export const listEntryCards = async (directory: string | null) =>
  z.array(entryCardSchema).parse(await call(() => commands.fileListEntryCards(directory)));
export const createEntry = async (parent: string | null, content: string) =>
  fileOpenResultSchema.parse(await call(() => commands.fileCreateEntry(parent, content)));
export const createWorkFolder = (folder: WorkFolderId, title: string, parent: string | null) =>
  call(() => commands.fileCreateFolder(folder, title, parent));
export const previewWorkTrash = async (folder: WorkFolderId, path: string) =>
  z.array(workFileEntrySchema).parse(await call(() => commands.filePreviewTrash(folder, path)));
export const trashWorkEntry = (folder: WorkFolderId, path: string, confirmed: WorkFileEntry[]) =>
  call(() => commands.fileTrashEntry(folder, path, confirmed));

export const listWorkTree = () => call(() => commands.treeList());
export const previewTreeImpact = (path: string) => call(() => commands.treePreviewImpact(path));
export const createTreeNode = (parentPath: string | null, group: string, displayName: string) =>
  call(() => commands.treeCreateNode(parentPath, group, displayName));
export const renameTreeNode = (path: string, newDisplayName: string) =>
  call(() => commands.treeRenameNode(path, newDisplayName));
export const deleteTreeNode = (path: string) => call(() => commands.treeDeleteNode(path));
export const reorderTreeNodes = (parentPath: string | null, orderedPaths: string[]) =>
  call(() => commands.treeReorderNodes(parentPath, orderedPaths));
export const moveTreeNode = (path: string, targetParentPath: string | null) =>
  call(() => commands.treeMoveNode(path, targetParentPath));

export const getHierarchyLevels = () => call(() => commands.hierarchyGetLevels());
export const updateHierarchyLevels = (newLevels: LevelDefInput[]) =>
  call(() => commands.hierarchyUpdateLevels(newLevels));
export const previewInsertLevel = (
  insertIndex: number,
  newLevel: LevelDefInput,
  defaultContainerName: string,
) => call(() => commands.hierarchyPreviewInsertLevel(insertIndex, newLevel, defaultContainerName));
export const executeInsertLevel = (
  insertIndex: number,
  newLevel: LevelDefInput,
  defaultContainerName: string,
) => call(() => commands.hierarchyExecuteInsertLevel(insertIndex, newLevel, defaultContainerName));
export const previewRemoveLevel = (removeIndex: number) =>
  call(() => commands.hierarchyPreviewRemoveLevel(removeIndex));
export const executeRemoveLevel = (removeIndex: number) =>
  call(() => commands.hierarchyExecuteRemoveLevel(removeIndex));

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

export const createManuscriptFile = async (
  outlinePath: string,
): Promise<FileOpenResult_Serialize> => {
  const raw = await call(() => commands.fileCreateManuscript(outlinePath));
  return fileOpenResultSchema.parse(raw);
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

export type WorkTree = WorkTreeInfo_Serialize;
export type OutlineTreeNode = OutlineTreeNodeInfo_Serialize;
export type ResourceGroup = ResourceGroupInfo_Serialize;
export type ResourceTreeNode = ResourceTreeNodeInfo_Serialize;
export type ImpactPreview = ImpactPreviewInfo;
export type AffectedLinkFile = AffectedLinkFileInfo;
export type TreeMutationResult = TreeMutationResult_Serialize;
export type LevelDef = LevelDefInfo;
export type InsertLevelPreview = InsertLevelPreviewInfo_Serialize;
export type RemoveLevelPreview = RemoveLevelPreviewInfo_Serialize;
export type FileOpenResult = FileOpenResult_Serialize;
export type FileConflictResolveResult = FileConflictResolveResult_Serialize;
export type {
  AppError,
  ConflictResolutionChoice,
  ErrorCode,
  FileLineEnding,
  FileSaveResult,
  LevelDefInput,
  SaveTrigger,
  TreeNodeStatus,
  WorkLevelInput,
};

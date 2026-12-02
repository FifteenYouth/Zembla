/** IPC 薄封装：统一把后端错误转换为有类型的异常，并用 zod 校验外部命令返回。 */
import { z } from "zod";
import {
  commands,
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

export const ping = (name: string) => call(() => commands.ping(name));
export const openWork = (path: string) => call(() => commands.workOpen(path));
export const importWork = (path: string, title: string) =>
  call(() => commands.workImport(path, title, []));
export const createWork = (parentDir: string, title: string) =>
  call(() => commands.workCreate(parentDir, title, []));
export const closeWork = () => call(() => commands.workClose());
export const recentWorks = () => call(() => commands.workRecent());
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

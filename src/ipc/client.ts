/** IPC 薄封装：统一把后端错误转换为有类型的异常。 */
import {
  commands,
  type AppError,
  type ErrorCode,
  type OutlineTreeNodeInfo_Serialize,
  type ResourceGroupInfo_Serialize,
  type ResourceTreeNodeInfo_Serialize,
  type TreeNodeStatus,
  type WorkLevelInput,
  type WorkTreeInfo_Serialize,
} from "./bindings";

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
export const importWork = (path: string, title: string, levels: WorkLevelInput[]) =>
  call(() => commands.workImport(path, title, levels));
export const createWork = (parentDir: string, title: string, levels: WorkLevelInput[]) =>
  call(() => commands.workCreate(parentDir, title, levels));
export const closeWork = () => call(() => commands.workClose());
export const recentWorks = () => call(() => commands.workRecent());
export const listWorkTree = () => call(() => commands.treeList());
export type WorkTree = WorkTreeInfo_Serialize;
export type OutlineTreeNode = OutlineTreeNodeInfo_Serialize;
export type ResourceGroup = ResourceGroupInfo_Serialize;
export type ResourceTreeNode = ResourceTreeNodeInfo_Serialize;
export type { AppError, ErrorCode, TreeNodeStatus };

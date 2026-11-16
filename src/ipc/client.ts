/**
 * IPC 薄封装。
 *
 * 唯一职责：把后端抛出的 `AppError` 转成带类型的 `AppErrorException`，
 * 让调用方用 try/catch 并拿到 `code`。生成的 `bindings.ts` 不手改，
 * 所有适配都放这里。
 */
import { commands, type AppError, type ErrorCode } from "./bindings";

/** 后端返回错误时抛出的异常。 */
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

/** 判断一个未知值是否是后端返回的 `AppError`。 */
function isAppError(value: unknown): value is AppError {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "message" in value &&
    typeof (value as { message: unknown }).message === "string"
  );
}

/**
 * 调用命令并把失败统一转成 {@link AppErrorException}。
 *
 * tauri-specta 生成的命令在失败时直接 reject，reject 的值就是 `AppError`。
 * 这里把它包成 Error 子类，既保留 `code`，又有正常的堆栈。
 */
async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isAppError(err)) {
      throw new AppErrorException(err);
    }
    throw err;
  }
}

/** 连通性检查。 */
export function ping(name: string): Promise<string> {
  return call(() => commands.ping(name));
}

export type { AppError, ErrorCode };

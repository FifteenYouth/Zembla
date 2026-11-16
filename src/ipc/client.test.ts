import { describe, expect, it } from "vitest";
import { AppErrorException } from "./client";
import type { AppError } from "./bindings";

describe("AppErrorException", () => {
  it("保留错误码与中文消息", () => {
    const err: AppError = {
      code: "INVALID_NAME",
      message: "文件名不合法：含有 /",
      detail: null,
    };
    const ex = new AppErrorException(err);
    expect(ex.code).toBe("INVALID_NAME");
    expect(ex.message).toBe("文件名不合法：含有 /");
    expect(ex.detail).toBeNull();
    expect(ex).toBeInstanceOf(Error);
  });

  it("把缺失的 detail 归一为 null", () => {
    const ex = new AppErrorException({ code: "IO", message: "读写失败" });
    expect(ex.detail).toBeNull();
  });
});

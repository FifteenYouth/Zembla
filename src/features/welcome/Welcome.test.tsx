import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkInfo } from "../../ipc/bindings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => {
  class AppErrorException extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  return {
    AppErrorException,
    select: vi.fn(),
    openWork: vi.fn(),
    importWork: vi.fn(),
    createWork: vi.fn(),
    closeWork: vi.fn(),
    recentWorks: vi.fn(),
  };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.select }));
vi.mock("../../ipc/client", () => ({
  AppErrorException: mocks.AppErrorException,
  openWork: mocks.openWork,
  importWork: mocks.importWork,
  createWork: mocks.createWork,
  closeWork: mocks.closeWork,
  recentWorks: mocks.recentWorks,
}));
import { Welcome } from "./Welcome";

const sample: WorkInfo = {
  id: "1",
  title: "测试作品",
  path: "D:\\测试作品",
  read_only: false,
  recent_saved: true,
};
let node: HTMLDivElement;
let root: Root;
function Harness() {
  const [work, setWork] = useState<WorkInfo | null>(null);
  return <Welcome work={work} onWorkChange={setWork} />;
}
async function click(label: string) {
  const button = Array.from(node.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.recentWorks.mockResolvedValue([]);
  mocks.closeWork.mockResolvedValue(undefined);
  node = document.createElement("div");
  document.body.appendChild(node);
  root = createRoot(node);
  await act(async () => {
    root.render(<Harness />);
    await Promise.resolve();
  });
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  node.remove();
});
describe("作品交互", () => {
  it("打开已有作品并关闭，释放会话", async () => {
    mocks.select.mockResolvedValue(sample.path);
    mocks.openWork.mockResolvedValue(sample);
    await click("打开作品");
    expect(mocks.openWork).toHaveBeenCalledWith(sample.path);
    expect(node.textContent).toContain("作品已打开");
    expect(node.textContent).toContain("测试作品");
    await click("关闭作品");
    expect(mocks.closeWork).toHaveBeenCalledOnce();
    expect(node.textContent).toContain("还没有打开作品");
  });
  it("无清单时必须确认，取消不会导入", async () => {
    mocks.select.mockResolvedValue(sample.path);
    mocks.openWork.mockRejectedValue(
      new mocks.AppErrorException("NOT_FOUND", "请导入"),
    );
    await click("打开作品");
    expect(node.textContent).toContain("导入这个文件夹？");
    expect(mocks.importWork).not.toHaveBeenCalled();
    await click("取消");
    expect(mocks.importWork).not.toHaveBeenCalled();
  });
  it("确认导入才执行并打开作品", async () => {
    mocks.select.mockResolvedValue(sample.path);
    mocks.openWork.mockRejectedValue(
      new mocks.AppErrorException("NOT_FOUND", "请导入"),
    );
    mocks.importWork.mockResolvedValue(sample);
    await click("打开作品");
    await click("确认导入");
    expect(mocks.importWork).toHaveBeenCalledWith(
      sample.path,
      "测试作品",
      expect.any(Array),
    );
    expect(node.textContent).toContain("作品已打开");
  });
  it("锁冲突显示错误，不提示导入", async () => {
    mocks.select.mockResolvedValue(sample.path);
    mocks.openWork.mockRejectedValue(
      new mocks.AppErrorException("WORK_LOCKED", "该作品已在另一个窗口打开。"),
    );
    await click("打开作品");
    expect(node.textContent).toContain("该作品已在另一个窗口打开。");
    expect(node.textContent).not.toContain("确认导入");
  });
  it("新建作品后打开，并能关闭", async () => {
    mocks.select.mockResolvedValue("D:\\作品");
    mocks.createWork.mockResolvedValue(sample.path);
    mocks.openWork.mockResolvedValue(sample);
    await click("新建作品");
    const input = node.querySelector("#work-title") as HTMLInputElement;
    // 调用原生 setter 才能模拟受控输入的真实编辑。
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(input, sample.title);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await click("创建并打开");
    expect(mocks.createWork).toHaveBeenCalledWith(
      "D:\\作品",
      sample.title,
      expect.arrayContaining([
        expect.objectContaining({ key: "volume" }),
        expect.objectContaining({ key: "chapter" }),
      ]),
    );
    expect(mocks.openWork).toHaveBeenCalledWith(sample.path);
    expect(node.textContent).toContain("作品已打开");
  });
  it("新建作品（空白创建）传递空层级数组", async () => {
    mocks.select.mockResolvedValue("D:\\作品");
    mocks.createWork.mockResolvedValue(sample.path);
    mocks.openWork.mockResolvedValue(sample);
    await click("新建作品");
    const input = node.querySelector("#work-title") as HTMLInputElement;
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(input, "空白作品");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    const blankRadio = Array.from(node.querySelectorAll("input[type=radio]")).find(
      (el) => (el as HTMLInputElement).value === "blank",
    ) as HTMLInputElement | undefined;
    expect(blankRadio).toBeDefined();
    await act(async () => {
      blankRadio?.click();
      await Promise.resolve();
    });
    await click("创建并打开");
    expect(mocks.createWork).toHaveBeenCalledWith("D:\\作品", "空白作品", []);
    expect(mocks.openWork).toHaveBeenCalledWith(sample.path);
  });
  it("取消选择文件夹时不请求打开", async () => {
    mocks.select.mockResolvedValue(null);
    await click("打开作品");
    expect(mocks.openWork).not.toHaveBeenCalled();
    expect(node.textContent).toContain("还没有打开作品");
  });
  it("从最近作品列表打开", async () => {
    mocks.recentWorks.mockResolvedValue([
      { id: sample.id, title: sample.title, path: sample.path },
    ]);
    mocks.openWork.mockResolvedValue(sample);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    root = createRoot(node);
    await act(async () => {
      root.render(<Harness />);
      await Promise.resolve();
    });
    await click(`测试作品${sample.path}`);
    expect(mocks.openWork).toHaveBeenCalledWith(sample.path);
  });
});

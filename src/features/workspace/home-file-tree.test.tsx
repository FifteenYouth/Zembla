import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { HomeFileTree } from "./home-file-tree";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function getFileButton(path: string) {
  return Array.from(container.querySelectorAll("button")).find((button) => button.title === path);
}

it("浏览六个分区、自定义根目录和嵌套空目录，并原样传出非 Markdown 资料路径", () => {
  const workFolders: WorkFolder[] = [
    { id: "manuscript", directory: "正文", files: ["正文/序章.md"], directories: [] },
    { id: "outline", directory: "大纲", files: [], directories: [] },
    { id: "entry", directory: "设定", files: [], directories: [] },
    {
      id: "material",
      directory: "档案/资料",
      files: ["档案/资料/地方志/19世纪/馆藏.pdf"],
      directories: ["档案/资料/地方志/待归档"],
    },
    { id: "guide", directory: "指南", files: ["指南/SKILL.md"], directories: [] },
    { id: "board", directory: "工作台", files: [], directories: [] },
  ];
  const onOpen = vi.fn(async () => {});
  act(() => root.render(<HomeFileTree folders={workFolders} onOpen={onOpen} />));

  expect(Array.from(container.querySelectorAll("section"), (section) => section.ariaLabel)).toEqual(
    workFolders.map((folder) => folder.directory),
  );

  const materials = getFileButton("档案/资料");
  expect(materials?.getAttribute("aria-expanded")).toBe("true");
  const archive = getFileButton("档案/资料/地方志");
  expect(archive?.getAttribute("aria-expanded")).toBe("false");
  act(() => archive?.click());

  const empty = getFileButton("档案/资料/地方志/待归档");
  expect(empty).toBeDefined();
  act(() => empty?.click());
  expect(empty?.parentElement?.textContent).toContain(zhCN.workFolders.empty);

  const century = getFileButton("档案/资料/地方志/19世纪");
  expect(century).toBeDefined();
  act(() => century?.click());
  const report = getFileButton("档案/资料/地方志/19世纪/馆藏.pdf");
  expect(report?.textContent).toBe("馆藏.pdf");
  act(() => report?.click());
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("档案/资料/地方志/19世纪/馆藏.pdf");

  act(() => materials?.click());
  expect(getFileButton("档案/资料/地方志")).toBeUndefined();
  expect(getFileButton("指南/SKILL.md")).toBeDefined();
});

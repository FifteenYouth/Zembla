import { useEffect, useEffectEvent } from "react";
import { listWorkFolders, workPosition, type ReadingPosition } from "../../ipc/client";
import { usePreferences } from "./store";
import { useEditorStore } from "../editor/store";
import { zhCN } from "../../i18n/zh-CN";

let cursor: (() => number) | null = null;
let resume: ReadingPosition | null = null;
let previous = "";
let queue = Promise.resolve();

export function registerCursor(getter: (() => number) | null) {
  cursor = getter;
}
export function rememberPosition() {
  const { prefs, work, outline } = usePreferences.getState();
  const editor = useEditorStore.getState();
  if (
    !prefs.remember ||
    !work ||
    !cursor ||
    !editor.activePath ||
    editor.loading ||
    editor.error ||
    editor.composing
  )
    return queue;
  const input = {
    outline,
    file: editor.activePath,
    source: editor.editorMode === "source",
    offset: cursor(),
  };
  const key = JSON.stringify([work.id, work.path, input]);
  if (key === previous) return queue;
  previous = key;
  queue = queue
    .then(() => workPosition(work.id, work.path, input))
    .then(
      () => {},
      () => {
        previous = "";
        useEditorStore.setState({ externalNotice: zhCN.settings.positionSaveError });
      },
    );
  return queue;
}
export function resumeOffset(source: boolean) {
  const pos = resume;
  const editor = useEditorStore.getState();
  if (
    !pos ||
    editor.loading ||
    editor.error ||
    pos.file !== editor.activePath ||
    pos.source !== source
  )
    return null;
  queueMicrotask(() => {
    if (resume === pos) resume = null;
  });
  return pos.offset;
}

export function useReadingPosition(
  id: string | undefined,
  root: string | undefined,
  selectFolder: (area: "outline" | "manuscript") => Promise<boolean>,
  notify: (message: string) => void,
) {
  const switchTo = useEffectEvent(selectFolder);
  useEffect(() => {
    let live = true;
    previous = "";
    resume = null;
    if (!id || !root) return;
    const initial = useEditorStore.getState().loadSeq;
    async function load(workId: string, path: string) {
      await queue;
      const pos = await workPosition(workId, path, null);
      const editor = useEditorStore.getState();
      if (
        !live ||
        !pos ||
        editor.activePath ||
        initial !== editor.loadSeq ||
        !usePreferences.getState().prefs.remember
      )
        return;
      const folders = await listWorkFolders();
      if (
        !live ||
        useEditorStore.getState().activePath ||
        useEditorStore.getState().loadSeq !== initial
      )
        return;
      const target = pos.outline ? "outline" : "manuscript";
      if (!folders.some((folder) => folder.id === target && folder.files.includes(pos.file))) {
        notify(zhCN.settings.positionError);
        return;
      }
      if (pos.outline && !(await switchTo("outline"))) return;
      if (!live || useEditorStore.getState().activePath) return;
      resume = pos;
      editor.setEditorMode(pos.source ? "source" : "edit");
      await editor.openTargetFile(pos.file);
    }
    if (usePreferences.getState().prefs.remember)
      void load(id, root).catch(() => {
        if (live) notify(zhCN.settings.positionError);
      });
    const timer = setInterval(() => void rememberPosition(), 1500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [id, root, notify]);
}

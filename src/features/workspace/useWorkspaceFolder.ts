import { useCallback, useRef } from "react";
import { useEditorStore } from "../editor/store";
import { type WorkFolderId } from "../../ipc/client";

export type WorkspaceArea = WorkFolderId | "preference";

export function isWritingFolder(folder: WorkspaceArea): folder is "outline" | "manuscript" {
  return folder === "outline" || folder === "manuscript";
}

export function useWorkspaceFolder() {
  const switchingFile = useRef(false);
  const followRenamedFile = useCallback((from: string, to: string, isWorkOpen: () => boolean) => {
    const editor = useEditorStore.getState();
    if (isWorkOpen() && editor.activePath?.toLowerCase() === from.toLowerCase())
      editor.handleExternalFileRenamed(from, to);
  }, []);

  return {
    beginFileAction: () => {
      if (switchingFile.current) return false;
      switchingFile.current = true;
      return true;
    },
    endFileAction: () => {
      switchingFile.current = false;
    },
    followRenamedFile,
  };
}

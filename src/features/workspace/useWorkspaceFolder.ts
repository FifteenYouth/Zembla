import { useCallback, useRef, useState } from "react";
import { useEditorStore } from "../editor/store";
import { listWorkFolders, type WorkFolderId } from "../../ipc/client";

export type WorkspaceArea = Exclude<WorkFolderId, "guide"> | "preference";

export function isWritingFolder(folder: WorkspaceArea): folder is "outline" | "manuscript" {
  return folder === "outline" || folder === "manuscript";
}

export function useWorkspaceFolder() {
  const switchingFile = useRef(false);
  const [selectedFolder, setSelectedFolder] = useState<WorkspaceArea>("manuscript");

  const selectFolder = useCallback(
    async (folder: WorkspaceArea) => {
      if (switchingFile.current || folder === selectedFolder) return false;
      switchingFile.current = true;
      try {
        await useEditorStore.getState().openTargetFile(null);
        if (useEditorStore.getState().activePath !== null) return false;
        setSelectedFolder(folder);
        return true;
      } finally {
        switchingFile.current = false;
      }
    },
    [selectedFolder],
  );

  const followRenamedFile = useCallback(
    async (from: string, to: string, isWorkOpen: () => boolean) => {
      const editor = useEditorStore.getState();
      if (!isWorkOpen() || editor.activePath?.toLowerCase() !== from.toLowerCase()) return;
      editor.handleExternalFileRenamed(from, to);

      // Resolve membership using the indexed folders, including custom directory names.
      try {
        const folders = await listWorkFolders();
        if (!isWorkOpen() || useEditorStore.getState().activePath !== to || switchingFile.current)
          return;
        const folder = folders.find((item) => item.files.includes(to))?.id;
        const destination = folder === "guide" ? "board" : folder;
        if (destination && isWritingFolder(destination)) {
          setSelectedFolder(destination);
          return;
        }
        switchingFile.current = true;
        try {
          await useEditorStore.getState().openTargetFile(null);
          if (destination && isWorkOpen() && useEditorStore.getState().activePath === null) {
            setSelectedFolder(destination);
          }
        } finally {
          switchingFile.current = false;
        }
      } catch {
        // Keep the live document available if its new folder could not be read.
      }
    },
    [],
  );

  return {
    beginFileAction: () => {
      if (switchingFile.current) return false;
      switchingFile.current = true;
      return true;
    },
    endFileAction: () => {
      switchingFile.current = false;
    },
    selectedFolder,
    selectFolder,
    followRenamedFile,
    resetFolder: () => setSelectedFolder("manuscript"),
  };
}

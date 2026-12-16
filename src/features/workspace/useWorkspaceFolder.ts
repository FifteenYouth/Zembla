import { useCallback, useRef, useState } from "react";
import { useEditorStore } from "../editor/store";
import { listWorkFolders, type WorkFolderId } from "../../ipc/client";

export type WorkspaceArea = WorkFolderId | "preference";
export type WorkspaceView = WorkspaceArea | "home";

export function isWritingFolder(folder: WorkspaceView): folder is "outline" | "manuscript" {
  return folder === "outline" || folder === "manuscript";
}

export function useWorkspaceFolder() {
  const switchingFile = useRef(false);
  const [selectedFolder, setSelectedFolder] = useState<WorkspaceView>("manuscript");
  const currentFolder = useRef<WorkspaceView>("manuscript");
  const getSelectedFolder = useCallback(() => currentFolder.current, []);
  const updateSelectedFolder = useCallback((folder: WorkspaceView) => {
    currentFolder.current = folder;
    setSelectedFolder(folder);
  }, []);

  const selectFolder = useCallback(
    async (folder: WorkspaceView) => {
      if (switchingFile.current || folder === currentFolder.current) return false;
      switchingFile.current = true;
      try {
        await useEditorStore.getState().openTargetFile(null);
        if (useEditorStore.getState().activePath !== null) return false;
        updateSelectedFolder(folder);
        return true;
      } finally {
        switchingFile.current = false;
      }
    },
    [updateSelectedFolder],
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
        const destination: WorkspaceArea | undefined = folder;
        if (destination && isWritingFolder(destination)) {
          updateSelectedFolder(destination);
          return;
        }
        switchingFile.current = true;
        try {
          await useEditorStore.getState().openTargetFile(null);
          if (destination && isWorkOpen() && useEditorStore.getState().activePath === null) {
            updateSelectedFolder(destination);
          }
        } finally {
          switchingFile.current = false;
        }
      } catch {
        // Keep the live document available if its new folder could not be read.
      }
    },
    [updateSelectedFolder],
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
    getSelectedFolder,
    selectFolder,
    followRenamedFile,
    resetFolder: () => updateSelectedFolder("manuscript"),
  };
}

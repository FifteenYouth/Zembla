import { useEffect } from "react";
import { create } from "zustand";
import { backupWork } from "../../ipc/client";
import type { WorkInfo } from "../../ipc/bindings";
import { zhCN } from "../../i18n/zh-CN";
import { useEditorStore } from "../editor/store";
import { usePreferences } from "./store";
const t = zhCN.settings;
export const useBackup = create(() => ({ busy: false, path: "", error: "" }));
export async function createBackup(work: WorkInfo) {
  const { prefs, saving } = usePreferences.getState();
  if (!prefs.backup_dir || saving || useBackup.getState().busy) return;
  useBackup.setState({ busy: true, path: "", error: "" });
  try {
    const editor = useEditorStore.getState();
    if (editor.dirty && !(await editor.flushBeforeSwitchOrClose())) throw new Error(t.cleanFirst);
    const current = useEditorStore.getState();
    if (current.dirty || current.composing || current.saving || current.conflictMessage)
      throw new Error(t.cleanFirst);
    if (usePreferences.getState().work?.path !== work.path) return;
    const path = await backupWork(work.id, prefs.backup_dir);
    if (usePreferences.getState().work?.path === work.path) useBackup.setState({ path });
  } catch (err) {
    if (usePreferences.getState().work?.path === work.path)
      useBackup.setState({ error: err instanceof Error ? err.message : t.backupError });
  } finally {
    useBackup.setState({ busy: false });
  }
}
export function useBackupTimer(work: WorkInfo | null) {
  const minutes = usePreferences((s) => s.prefs.backup_minutes);
  const dir = usePreferences((s) => s.prefs.backup_dir);
  useEffect(() => {
    useBackup.setState({ error: "", path: "" });
    if (!work || !minutes || !dir) return;
    const timer = setInterval(() => void createBackup(work), minutes * 60000);
    return () => clearInterval(timer);
  }, [work, minutes, dir]);
}

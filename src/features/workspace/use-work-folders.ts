import { useEffect, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkInfo } from "../../ipc/bindings";
import { listLooseTexts, listWorkFolders, type WorkFolder } from "../../ipc/client";

export function useWorkFolders(work: WorkInfo | null, revision: number) {
  const [result, setResult] = useState<{
    work: WorkInfo;
    folders: WorkFolder[] | null;
    loose: string[];
    error: string;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!work) return;
    let current = true;
    void Promise.all([listWorkFolders(), listLooseTexts()]).then(
      ([folders, loose]) => {
        if (current) setResult({ work, folders, loose, error: "" });
      },
      (err: unknown) => {
        if (current) {
          setResult({
            work,
            folders: null,
            loose: [],
            error: err instanceof Error ? err.message : zhCN.workFolders.loadFailed,
          });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [work, revision, attempt]);

  const active = result?.work === work ? result : null;
  return {
    loose: active?.loose ?? [],
    folders: active?.folders ?? null,
    error: active?.error ?? "",
    retry: () => setAttempt((n) => n + 1),
  };
}

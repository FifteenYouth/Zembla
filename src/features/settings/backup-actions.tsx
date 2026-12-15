import { useEffect, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkInfo } from "../../ipc/bindings";
import {
  agentCreateWorkCheckpoint,
  agentListSnapshots,
  agentReadSnapshot,
  restoreSnapshot,
  snapshotUsage,
} from "../../ipc/client";
import { useEditorStore } from "../editor/store";
import { usePreferences } from "./store";
import { createBackup, useBackup } from "./backup";
import { ConfirmButton } from "./confirm-button";
import { actionClass } from "./settings-controls";
const t = zhCN.settings;

export function BackupActions({ work }: { work: WorkInfo }) {
  const { prefs, saving, outline } = usePreferences();
  const { busy, path, error: backupError } = useBackup();
  const file = useEditorStore((s) => s.activePath);
  const saved = useEditorStore((s) => s.lastSavedAt);
  const hash = useEditorStore((s) => s.baseHash);
  const [usage, setUsage] = useState("");
  const [history, setHistory] = useState<Awaited<ReturnType<typeof agentListSnapshots>> | null>(
    null,
  );
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof agentReadSnapshot>> | null>(
    null,
  );
  const [previewHash, setPreviewHash] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const area = outline ? "outline" : "manuscript";
  useEffect(() => {
    let live = true;
    void snapshotUsage(work.id).then(
      ([count, size]) => {
        if (live) setUsage(t.usage(count, Number(size)));
      },
      () => {
        if (live) setUsage(t.historyError);
      },
    );
    return () => {
      live = false;
    };
  }, [work.id, revision, saved, hash]);
  async function run(fn: () => Promise<void>) {
    if (working) return;
    setWorking(true);
    setNotice("");
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.historyError);
    } finally {
      setWorking(false);
    }
  }
  async function checkpoint() {
    if (
      !(await useEditorStore.getState().flushBeforeSwitchOrClose()) ||
      useEditorStore.getState().dirty
    )
      throw new Error(t.cleanFirst);
    const result = await agentCreateWorkCheckpoint(work.id, area, t.checkpointLabel);
    setNotice(t.checkpointDone(result.file_count));
    setHistory(null);
    setPreview(null);
    refresh((n) => n + 1);
  }
  async function restore() {
    if (!preview || !file || !hash || preview.path !== file) return;
    if (previewHash !== hash) throw new Error(t.previewStale);
    const editor = useEditorStore.getState();
    if (
      editor.dirty ||
      editor.composing ||
      editor.saving ||
      editor.conflictMessage ||
      editor.activePath !== file ||
      editor.baseHash !== hash
    )
      throw new Error(t.cleanFirst);
    await restoreSnapshot(work.id, outline, file, preview.id, hash);
    if (usePreferences.getState().work?.path !== work.path) return;
    await editor.handleExternalFileChanged(file, "modified");
    const after = useEditorStore.getState();
    if (
      after.activePath !== file ||
      after.conflictMessage ||
      (after.baseHash === hash && hash !== preview.blob_hash)
    ) {
      setHistory(null);
      setPreview(null);
      refresh((n) => n + 1);
      setNotice(t.refreshAfterRestore);
      return;
    }
    setHistory(null);
    setPreview(null);
    refresh((n) => n + 1);
    setNotice(t.restored);
  }
  return (
    <div
      className="mt-2 space-y-2 rounded-lg border border-line bg-panel/60 p-3 text-xs text-ink-soft"
      data-settings-busy={working || busy}
    >
      <div className="flex flex-wrap justify-between gap-1">
        <strong>{work.title}</strong>
        <span>{usage}</span>
      </div>
      {file && (
        <p className="break-all">
          {file} · {saved ? t.savedAt + " " + saved : t.noSave}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          className={actionClass}
          disabled={working || work.read_only || busy}
          onClick={() => void run(checkpoint)}
        >
          {t.checkpoint}
        </button>
        <button
          className={actionClass}
          disabled={working || !file}
          onClick={() =>
            void run(async () => {
              setPreview(null);
              setHistory(
                history || !file ? null : await agentListSnapshots(work.id, area, file, 50),
              );
            })
          }
        >
          {history ? t.hideHistory : t.history}
        </button>
        <button
          className={actionClass}
          disabled={working || busy || saving || !prefs.backup_dir}
          onClick={() => void createBackup(work)}
        >
          {busy ? t.working : t.backupNow}
        </button>
      </div>
      <p>{t.historyHint}</p>
      {history?.path === file && (
        <div>
          {!history.snapshots.length && <p>{t.noHistory}</p>}
          <div className="max-h-32 overflow-y-auto">
            {history.snapshots.map((s) => (
              <button
                key={s.id}
                className="block w-full rounded px-2 py-1 text-left hover:bg-bg-muted aria-pressed:bg-accent-soft"
                aria-pressed={preview?.id === s.id}
                disabled={working}
                onClick={() =>
                  void run(async () => {
                    const version = await agentReadSnapshot(work.id, area, s.id);
                    setPreviewHash(hash);
                    setPreview(version);
                  })
                }
              >
                {new Date(s.created_at).toLocaleString()} ·{" "}
                {s.label || t.sources[s.source as keyof typeof t.sources] || s.source} ·{" "}
                {s.size_bytes} B
              </button>
            ))}
          </div>
          {preview && (
            <div className="space-y-2">
              <pre className="selectable max-h-44 overflow-auto rounded bg-bg p-3 whitespace-pre-wrap text-ink">
                {preview.text}
              </pre>
              {preview.truncated && <p>{t.previewCut}</p>}
              <ConfirmButton
                disabled={working || work.read_only || !hash || preview.path !== file}
                title={t.restore}
                prompt={
                  t.confirmRestore +
                  " " +
                  file +
                  " · " +
                  new Date(preview.created_at).toLocaleString()
                }
                onConfirm={() => void run(restore)}
              />
            </div>
          )}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {path && (
        <p className="selectable break-all">
          {t.backupOk} · {path}
        </p>
      )}
      {(error || backupError) && (
        <p role="alert" className="text-danger">
          {error || backupError}
        </p>
      )}
    </div>
  );
}

import { useEffect, useId, useRef } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFileEntry } from "../../ipc/client";

const t = zhCN.workFolders;

export function WorkTrashDialog({ entries, busy, title, onClose, onConfirm }: {
  entries: WorkFileEntry[] | null;
  busy: boolean;
  title: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (entries && dialog.current && !dialog.current.open) dialog.current.showModal();
    if (!entries && dialog.current?.open) dialog.current.close();
  }, [entries]);
  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      onKeyDown={(event) => event.stopPropagation()}
      className="m-auto w-[calc(100%_-_3rem)] max-w-[460px] rounded-[10px] border border-line bg-bg p-6 text-ink shadow-pop backdrop:bg-ink/35">
      {entries && (
        <>
          <h2 id={titleId} className="text-[15px] font-semibold">{title}</h2>
          <p className="mt-2 text-[12px] text-ink-soft">{t.trashDescription}</p>
          <ul className="mt-2 max-h-52 overflow-y-auto rounded-sm bg-bg-subtle px-3 py-2 text-[12px] break-all" aria-label={t.trashDescription}>
            {entries.map((entry) => <li key={entry.path}>{entry.path}{entry.is_dir ? "/" : ""}</li>)}
          </ul>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={onClose}
              className="h-7 rounded-sm border border-line px-3 text-[12px] hover:bg-bg-muted">{t.cancel}</button>
            <button type="button" disabled={busy} onClick={onConfirm}
              className="h-7 rounded-sm bg-danger px-3 text-[12px] text-white disabled:opacity-50">{t.trashConfirm}</button>
          </div>
        </>
      )}
    </dialog>
  );
}

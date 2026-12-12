import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Archive, BookCopy, PenLine, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { createEntry, openFile, saveFile } from "../../ipc/client";
import { MessageMarkdown } from "../agent/message-markdown";
import { splitFrontmatter } from "../editor/frontmatter";
import { EntryCategoryBadge } from "./entry-category-badge";
import { categoryForEntry } from "./entry-category";
import { emptyEntryDraft, entryFileName, readEntryDraft, writeEntryDraft } from "./entry-format";

const t = zhCN.before;
type Loaded = { path: string; hash: string; readOnly: boolean; content: string | null };
export type EntryTarget = { kind: "new"; parent: string | null } | { kind: "existing" | "material"; path: string };

const secondaryButton = "rounded-md border border-line px-3.5 py-1.5 text-[13px] text-ink hover:bg-bg-muted disabled:opacity-55";
const inputClass = "block w-full rounded-md border border-line bg-bg px-3 py-2 text-[14px] text-ink focus:border-accent focus:outline-none";

export function EntryDialog({
  target,
  rootDirectory,
  readOnly,
  closeRequestRef,
  onClose,
  onSaved,
}: {
  target: EntryTarget;
  rootDirectory: string;
  readOnly: boolean;
  closeRequestRef: RefObject<(() => void) | null>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [baseline, setBaseline] = useState(emptyEntryDraft);
  const [draft, setDraft] = useState(emptyEntryDraft);
  const [editing, setEditing] = useState(target.kind === "new");
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  useEffect(() => {
    if (target.kind === "new") return;
    let active = true;
    void openFile(target.path).then(
      (file) => {
        if (!active) return;
        setLoaded({ path: file.path, hash: file.base_hash, readOnly: file.read_only, content: file.content });
        const entry = readEntryDraft(file.content ?? "", entryFileName(target.path));
        setDraft(entry);
        setBaseline(entry);
      },
      (err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : target.kind === "material" ? t.openMaterialFailed : t.openFailed);
      },
    );
    return () => { active = false; };
  }, [target]);

  const dirty = draft.title !== baseline.title || draft.summary !== baseline.summary ||
    draft.body !== baseline.body;
  const invalid = loaded?.content != null && splitFrontmatter(loaded.content).status === "invalid";
  const material = target.kind === "material";
  const canEdit = !material && !readOnly && (target.kind === "new" || (loaded && !loaded.readOnly && loaded.content !== null));

  useEffect(() => {
    closeRequestRef.current = () => {
      if (busy) return;
      if (dirty) setDiscard(true);
      else onClose();
    };
    return () => { closeRequestRef.current = null; };
  }, [busy, dirty, closeRequestRef, onClose]);

  function keepEditing() {
    setDiscard(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !canEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      const content = writeEntryDraft(loaded?.content ?? "", draft, baseline);
      if (loaded) {
        const saved = await saveFile(loaded.path, content, loaded.hash, "manual");
        setLoaded({ ...loaded, content, hash: saved.new_hash });
        const entry = readEntryDraft(content, entryFileName(loaded.path));
        setBaseline(entry);
        setDraft(entry);
        setEditing(false);
      } else if (target.kind === "new") {
        await createEntry(target.parent, content);
        onClose();
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  const label = target.kind === "new" ? t.create : draft.title || entryFileName(target.path);
  const location = target.kind === "new" ? target.parent : target.path;
  const category = target.kind === "new"
    ? ((target.parent ?? rootDirectory).split("/").at(-1) || t.root)
    : categoryForEntry(target.path);
  const closeLabel = material ? t.closeMaterial : t.close;
  const HeaderIcon = material ? BookCopy : Archive;
  return (
    <dialog ref={dialogRef} aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        if (discard) keepEditing();
        else closeRequestRef.current?.();
      }}
      className="fixed inset-0 m-auto max-h-[min(88dvh,860px)] w-[min(840px,calc(100%-2rem))] max-w-none overflow-hidden rounded-2xl border border-line bg-bg text-ink shadow-pop backdrop:bg-black/45">
      <form onSubmit={(event) => void submit(event)} className="flex max-h-[min(88dvh,860px)] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-line bg-panel px-6 py-5 sm:px-8">
          <div className="min-w-0">
            <div className="mb-2 flex items-center gap-2 text-[11px] text-ink-soft">
              <HeaderIcon size={15} strokeWidth={1.5} className="shrink-0 text-accent" />
              <span className="truncate" title={location ?? undefined}>{location ?? t.root}</span>
            </div>
            <h2 id={heading} className="line-clamp-2 wrap-anywhere font-[family-name:var(--font-serif)] text-[28px] leading-snug font-semibold">{label}</h2>
          </div>
          <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-bg-muted" title={closeLabel}
            aria-label={closeLabel} disabled={busy} onClick={() => closeRequestRef.current?.()}>
            <X size={17} strokeWidth={1.6} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto px-6 py-5 sm:px-8">
          {editing ? (
            <div className="space-y-4">
              {invalid ? (
                <p className="text-[13px] text-danger">{t.invalidFrontmatter}</p>
              ) : (
                <>
                  <label className="block text-[13px] font-medium">
                    {t.title}
                    <input className={`mt-1 ${inputClass}`} required value={draft.title} disabled={busy} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
                  </label>
                  <label className="block text-[13px] font-medium">
                    {t.summary}
                    <textarea className={`mt-1 ${inputClass}`} rows={2} required value={draft.summary} disabled={busy} onChange={(event) => setDraft({ ...draft, summary: event.target.value })} />
                  </label>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px]">
                    <span className="font-medium">{t.categoryLabel}</span>
                    <EntryCategoryBadge category={category} />
                    <span className="text-ink-soft">{t.categoryHelp}</span>
                  </div>
                </>
              )}
              <label className="block text-[13px] font-medium">
                {invalid ? t.raw : t.body}
                <textarea className={`mt-1 min-h-40 resize-y font-mono leading-7 ${inputClass}`} rows={7} spellCheck={false}
                  value={draft.body} disabled={busy} onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
              </label>
            </div>
          ) : loaded ? (
            <>
              {!material && (
                <div className="mb-6 border-b border-line pb-5">
                  <EntryCategoryBadge category={category} />
                  <p className="mt-3 whitespace-pre-wrap wrap-anywhere text-[14px] leading-7 text-ink-soft">{draft.summary || t.noSummary}</p>
                </div>
              )}
              <div className="selectable min-h-28 text-[15px] leading-[1.9]">
                {loaded.content === null ? <p className="text-ink-soft">{t.binary}</p>
                  : invalid ? <pre className="whitespace-pre-wrap wrap-anywhere font-mono text-[13px]">{draft.body}</pre>
                    : draft.body.trim() ? <MessageMarkdown content={draft.body} />
                      : <p className="text-ink-soft">{t.noBody}</p>}
              </div>
            </>
          ) : !error && <p role="status" className="text-ink-soft">{material ? t.loadingMaterial : t.loading}</p>}
          {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
        </div>
        {!material && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-panel px-6 py-3 sm:px-8">
          {discard ? (
            <>
              <p role="alert" className="mr-auto text-[12px] text-danger">{t.discardPrompt}</p>
              <button type="button" className={secondaryButton} onClick={keepEditing}>{t.keepEditing}</button>
              <button type="button" className="rounded-md bg-danger px-3.5 py-1.5 text-[13px] text-white" onClick={onClose}>{t.discard}</button>
            </>
          ) : (
            <>
              {editing && target.kind === "new" && <button type="button" className={secondaryButton} disabled={busy} onClick={() => closeRequestRef.current?.()}>{zhCN.workFolders.cancel}</button>}
              {editing && canEdit && <button type="submit" disabled={busy} className="rounded-md bg-accent px-3.5 py-1.5 text-[13px] text-white disabled:opacity-55">{busy ? t.saving : t.save}</button>}
              {!editing && canEdit && <button type="button" className={`inline-flex items-center gap-2 ${secondaryButton}`} onClick={() => setEditing(true)}><PenLine size={14} />{t.edit}</button>}
            </>
          )}
        </footer>}
      </form>
    </dialog>
  );
}

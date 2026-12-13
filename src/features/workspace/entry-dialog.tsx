import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Archive, FolderOpen, PenLine, X } from "lucide-react";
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
const inputClass = "block w-full rounded-md border border-line bg-bg px-3 py-2 text-[14px] text-ink focus:border-accent";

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
  const contentPanel = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    const panel = contentPanel.current;
    if (!panel) return;
    panel.scrollTop = 0;
    if (editing) panel.querySelector<HTMLElement>("input, textarea")?.focus();
  }, [editing]);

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
  const body = draft.body.replace(/^\s*#[ \t]+([^\r\n]+)\r?\n?/, (heading: string, name: string) =>
    name.trim() === label ? "" : heading);
  const closeLabel = material ? t.closeMaterial : t.close;
  const HeaderIcon = material ? FolderOpen : Archive;
  return (
    <dialog ref={dialogRef} aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        if (discard) keepEditing();
        else closeRequestRef.current?.();
      }}
      className="fixed inset-0 m-auto max-h-[min(88dvh,860px)] w-[min(744px,calc(100%-2rem))] max-w-none overflow-hidden rounded-[10px] border border-line bg-bg text-ink shadow-pop backdrop:bg-ink/35">
      <form onSubmit={(event) => void submit(event)} className="flex max-h-[min(88dvh,860px)] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-line bg-panel/60 px-6 py-5 sm:px-9">
          <div className="min-w-0">
            <div className="mb-2 flex items-center gap-2 text-[11px] text-ink-soft">
              <HeaderIcon size={15} strokeWidth={1.5} className="shrink-0 text-accent" />
              <span className="truncate" title={location ?? undefined}>
                {target.kind === "new" ? location ?? t.root : location?.split("/").slice(0,-1).join("  /  ")}
              </span>
            </div>
            <h2 id={heading} className="line-clamp-2 wrap-anywhere font-[family-name:var(--font-serif)] text-[25px] leading-snug font-semibold">{label}</h2>
          </div>
          <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-bg-muted" title={closeLabel}
            aria-label={closeLabel} disabled={busy} onClick={() => closeRequestRef.current?.()}>
            <X size={17} strokeWidth={1.6} />
          </button>
        </header>
        <div ref={contentPanel} className="min-h-0 flex-1 overflow-auto overscroll-contain px-6 py-6 sm:px-9">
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
              {!material && draft.summary && (
                <p className="selectable mb-6 whitespace-pre-wrap wrap-anywhere border-l-2 border-accent/55 pl-4 font-serif text-[15px] leading-7 text-ink-soft">{draft.summary}</p>
              )}
              <div className="selectable min-h-28 font-[family-name:var(--font-body-serif)] text-[16px] leading-[1.95]">
                {loaded.content === null ? <p className="text-ink-soft">{t.binary}</p>
                  : invalid ? <pre className="whitespace-pre-wrap wrap-anywhere font-mono text-[13px]">{draft.body}</pre>
                    : body.trim() ? <MessageMarkdown content={body} />
                      : <p className="text-ink-soft">{t.noBody}</p>}
              </div>
            </>
          ) : !error && <p role="status" className="text-ink-soft">{material ? t.loadingMaterial : t.loading}</p>}
        </div>
        {error && <p role="alert" className="selectable max-h-24 shrink-0 overflow-auto bg-danger/5 px-8 py-3 text-[13px] wrap-anywhere text-danger">{error}</p>}
        {!material && canEdit && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-panel/50 px-6 py-3 sm:px-9">
          {discard ? (
            <>
              <p role="alert" className="mr-auto text-[12px] text-danger">{t.discardPrompt}</p>
              <button type="button" className={secondaryButton} onClick={keepEditing}>{t.keepEditing}</button>
              <button type="button" className="rounded-md bg-danger px-3.5 py-1.5 text-[13px] text-white hover:opacity-90" onClick={onClose}>{t.discard}</button>
            </>
          ) : (
            <>
              {editing && target.kind === "new" && <button type="button" className={secondaryButton} disabled={busy} onClick={() => closeRequestRef.current?.()}>{zhCN.workFolders.cancel}</button>}
              {editing && <button type="submit" disabled={busy} className="rounded-md bg-accent px-3.5 py-1.5 text-[13px] text-white enabled:hover:opacity-90 disabled:opacity-55">{busy ? t.saving : t.save}</button>}
              {!editing && <button type="button" className={`inline-flex items-center gap-2 ${secondaryButton}`} onClick={() => setEditing(true)}><PenLine size={14} />{t.edit}</button>}
            </>
          )}
        </footer>}
      </form>
    </dialog>
  );
}

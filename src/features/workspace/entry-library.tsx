import { useEffect, useState } from "react";
import { ArrowUpRight, BookOpen, Ellipsis, FilePlus, FolderOpen, Trash2 } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { listEntryCards, previewWorkTrash, type EntryCard, type WorkFileEntry } from "../../ipc/client";
import { categoryForEntry, categoryTone } from "./entry-category";
import { EntryCategoryBadge } from "./entry-category-badge";
import { entryFileName } from "./entry-format";
import { FileAreaContextMenu } from "./file-area-context-menu";
import { WorkTrashDialog } from "./work-trash-dialog";

const t = zhCN.before;

export function EntryLibrary({
  directory,
  revision,
  readOnly,
  onOpen,
  onCreate,
  onTrash,
}: {
  directory: string | null;
  revision: number;
  readOnly: boolean;
  onOpen: (path: string) => void;
  onCreate: () => void;
  onTrash: (path: string, entries: WorkFileEntry[]) => Promise<void>;
}) {
  const [result, setResult] = useState<{ cards: EntryCard[]; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [menu, setMenu] = useState<{ path: string; x: number; y: number; trigger: HTMLElement } | null>(null);
  const [trash, setTrash] = useState<WorkFileEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [trashError, setTrashError] = useState("");
  useEffect(() => {
    let active = true;
    void listEntryCards(directory).then(
      (cards) => {
        if (active) setResult({ cards, error: "" });
      },
      (error: unknown) => {
        if (active) setResult({ cards: [], error: error instanceof Error ? error.message : t.entriesFailed });
      },
    );
    return () => { active = false; };
  }, [directory, revision, attempt]);

  async function requestTrash(path: string) {
    if (readOnly || busy) return;
    setBusy(true);
    setTrashError("");
    try {
      const entries = await previewWorkTrash("entry", path);
      if (entries[0]?.path !== path) throw new Error(zhCN.workFolders.previewTrashFailed);
      setTrash(entries);
    } catch (error) {
      setTrashError(error instanceof Error ? error.message : zhCN.workFolders.previewTrashFailed);
    } finally {
      setBusy(false);
    }
  }

  async function confirmTrash() {
    const path = trash?.[0]?.path;
    if (!trash || !path || readOnly || busy) return;
    setBusy(true);
    try {
      await onTrash(path, trash);
    } catch (error) {
      setTrashError(error instanceof Error ? error.message : zhCN.workFolders.trashFailed);
    } finally {
      setTrash(null);
      setBusy(false);
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto px-[clamp(1.25rem,4vw,4rem)] py-[clamp(1.75rem,4vw,3.5rem)]">
      <section className="mx-auto max-w-[1120px]" aria-labelledby="entry-library-title">
        <header className="mb-7 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
          <div className="min-w-0">
            <p className="mb-2 flex items-center gap-1.5 text-[11px] text-ink-soft">
              <FolderOpen size={14} strokeWidth={1.5} />{t.location}
            </p>
            <h1 id="entry-library-title" title={directory ?? undefined} className="wrap-anywhere font-[family-name:var(--font-serif)] text-[32px] leading-tight font-semibold tracking-wide text-ink">
              {directory?.split("/").at(-1) ?? t.root}
            </h1>
            {result && !result.error && <p className="mt-2 text-[12px] text-ink-soft">{t.entryCount(result.cards.length)}</p>}
          </div>
          {!readOnly && (
            <button type="button" onClick={onCreate} className="inline-flex h-9 items-center gap-2 rounded-md bg-accent px-3.5 text-[13px] font-medium text-white hover:opacity-90">
              <FilePlus size={15} strokeWidth={1.6} />{t.create}
            </button>
          )}
        </header>
        {trashError && <p role="alert" className="mb-4 text-danger">{trashError}</p>}
        {!result ? (
          <p role="status" className="text-ink-soft">{t.loading}</p>
        ) : result.error ? (
          <div className="space-y-2">
            <p role="alert" className="text-danger">{result.error}</p>
            <button type="button" className="underline" onClick={() => setAttempt((value) => value + 1)}>
              {zhCN.workFolders.retry}
            </button>
          </div>
        ) : result.cards.length === 0 ? (
          <div className="flex min-h-44 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-line text-ink-soft">
            <BookOpen size={24} strokeWidth={1.3} className="text-accent" />
            <p>{t.empty}</p>
          </div>
        ) : (
          <ul className="grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,230px),1fr))] gap-4 p-0">
            {result.cards.map((card) => {
              const category = categoryForEntry(card.path);
              const name = card.title ?? entryFileName(card.path);
              const tone = categoryTone(category);
              return (
              <li key={card.path} className="group/card relative min-w-0"
                onContextMenu={(event) => {
                  if (readOnly || busy) return;
                  const trigger = event.currentTarget.querySelector("button");
                  if (!trigger) return;
                  event.preventDefault();
                  setMenu({ path: card.path, x: event.clientX, y: event.clientY, trigger });
                }}>
                <button type="button" onClick={() => onOpen(card.path)} title={card.path}
                  className="relative flex min-h-[172px] w-full flex-col gap-3 overflow-hidden rounded-xl border border-line bg-panel px-5 pt-5 pb-4 text-left transition-[border-color,box-shadow] hover:border-accent/55 hover:shadow-pop focus-visible:outline-2 focus-visible:outline-accent">
                  <span aria-hidden="true" className={`absolute inset-y-5 left-0 w-0.5 rounded-full opacity-65 ${tone.mark}`} />
                  <span className="flex w-full items-start justify-between gap-2">
                    <span className="line-clamp-2 wrap-anywhere font-[family-name:var(--font-serif)] text-[20px] leading-snug font-semibold text-ink">
                      {name}
                    </span>
                    <ArrowUpRight size={16} strokeWidth={1.5} className={`mt-1 shrink-0 text-ink-faint ${readOnly ? "" : "group-hover/card:opacity-0 group-focus-within/card:opacity-0"}`} />
                  </span>
                  <span className="line-clamp-3 wrap-anywhere text-[13px] leading-relaxed text-ink-soft">{card.summary ?? t.noSummary}</span>
                  <span className="mt-auto"><EntryCategoryBadge category={category} /></span>
                </button>
                {!readOnly && (
                  <button type="button" aria-label={`${t.openActions}：${name}`} disabled={busy}
                    className="absolute top-4 right-4 grid size-7 place-items-center rounded-md text-ink-soft opacity-0 hover:bg-bg-muted group-hover/card:opacity-100 group-focus-within/card:opacity-100"
                    onClick={(event) => {
                      const trigger = event.currentTarget;
                      const { left, bottom } = trigger.getBoundingClientRect();
                      setMenu({ path: card.path, x: left, y: bottom, trigger });
                    }}>
                    <Ellipsis size={16} />
                  </button>
                )}
              </li>
              );
            })}
          </ul>
        )}
      </section>
      {menu && !readOnly && (
        <FileAreaContextMenu x={menu.x} y={menu.y} trigger={menu.trigger} label={t.openActions}
          actions={[
            { label: t.openEntry, Icon: ArrowUpRight, run: () => onOpen(menu.path) },
            { label: t.deleteEntry, Icon: Trash2, destructive: true, run: () => void requestTrash(menu.path) },
          ]}
          onClose={() => setMenu(null)} />
      )}
      <WorkTrashDialog entries={trash} busy={busy} title={t.deleteEntry}
        onClose={() => setTrash(null)} onConfirm={() => void confirmTrash()} />
    </div>
  );
}

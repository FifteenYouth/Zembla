import { childFolders } from "./file-tree-paths";
import { LibraryFolders } from "./library-folders";
import { workFileDrag } from "./file-drag";
import { useEffect, useState } from "react";
import { ArrowUpRight, BookOpen, Ellipsis, Plus, Trash2 } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  listEntryCards,
  previewWorkTrash,
  type EntryCard,
  type WorkFileEntry,
  type WorkFolder,
} from "../../ipc/client";
import { entryFileName } from "./entry-format";
import { FileAreaContextMenu } from "./file-area-context-menu";
import { WorkTrashDialog } from "./work-trash-dialog";

const t = zhCN.before;

export function EntryLibrary({
  directory,
  folder,
  onSelectFolder,
  revision,
  readOnly,
  onOpen,
  onCreate,
  onTrash,
}: {
  directory: string | null;
  folder: WorkFolder | undefined;
  onSelectFolder: (path: string) => void;
  revision: number;
  readOnly: boolean;
  onOpen: (path: string) => void;
  onCreate: () => void;
  onTrash: (path: string, entries: WorkFileEntry[]) => Promise<void>;
}) {
  const [result, setResult] = useState<{ cards: EntryCard[]; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [menu, setMenu] = useState<{
    path: string;
    x: number;
    y: number;
    trigger: HTMLElement;
  } | null>(null);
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
        if (active)
          setResult({ cards: [], error: error instanceof Error ? error.message : t.entriesFailed });
      },
    );
    return () => {
      active = false;
    };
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

  const subfolders = childFolders(folder, directory);
  return (
    <div className="min-h-0 flex-1 overflow-auto px-[clamp(1rem,5cqw,4rem)] py-[clamp(1.25rem,5cqw,3.5rem)]">
      <section className="mx-auto max-w-[1080px]" aria-labelledby="entry-library-title">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1
              id="entry-library-title"
              title={directory ?? undefined}
              className="wrap-anywhere font-serif text-[clamp(22px,4.4cqw,27px)] leading-tight font-semibold tracking-wide"
            >
              {directory?.split("/").at(-1) ?? t.root}
            </h1>
            {result && !result.error && (
              <p className="text-[12px] text-ink-soft">{t.entryCount(result.cards.length)}</p>
            )}
          </div>
          {!readOnly && (
            <button
              type="button"
              onClick={onCreate}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-accent/35 bg-accent-soft/60 px-3 text-[12px] font-medium text-accent hover:bg-accent-soft"
            >
              <Plus size={14} strokeWidth={1.7} />
              {t.create}
            </button>
          )}
        </header>
        <LibraryFolders childrenPaths={subfolders} onSelect={onSelectFolder}
          parent={directory && directory.slice(0, directory.lastIndexOf("/")) !== folder?.directory
            ? directory.slice(0, directory.lastIndexOf("/")) : null} />
        {trashError && (
          <p role="alert" className="mb-4 text-danger">
            {trashError}
          </p>
        )}
        {!result ? (
          <p role="status" className="text-ink-soft">
            {t.loading}
          </p>
        ) : result.error ? (
          <div className="space-y-2">
            <p role="alert" className="text-danger">
              {result.error}
            </p>
            <button
              type="button"
              className="underline"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {zhCN.workFolders.retry}
            </button>
          </div>
        ) : result.cards.length === 0 ? subfolders.length ? null : (
          <div className="flex min-h-44 flex-col items-center justify-center gap-2.5 rounded-lg border border-dashed border-line text-ink-soft">
            <BookOpen size={24} strokeWidth={1.3} className="text-accent" />
            <p className="px-3 text-center">{directory ? t.empty : t.emptyRoot}</p>
          </div>
        ) : (
          <ul className="grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,224px),1fr))] gap-x-4 gap-y-5 p-0">
            {result.cards.map((card, index) => {
              const name = card.title ?? entryFileName(card.path);
              return (
                <li
                  key={card.path}
                  className="group/card relative min-w-0"
                  onContextMenu={(event) => {
                    if (readOnly || busy) return;
                    const trigger = event.currentTarget.querySelector("button");
                    if (!trigger) return;
                    event.preventDefault();
                    setMenu({ path: card.path, x: event.clientX, y: event.clientY, trigger });
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onOpen(card.path)}
                    title={card.path}
                    {...(workFileDrag(card.path))}
                    className="entry-paper relative flex h-full min-h-36 w-full flex-col overflow-hidden rounded-md border border-line bg-panel/45 px-4 pt-3 pb-4 text-left transition-colors hover:border-accent/50 hover:bg-panel"
                  >
                    <span
                      className="mb-3 flex w-full items-center gap-2 text-[11px] text-ink-soft"
                      aria-hidden="true"
                    >
                      <span className="font-mark text-[13px] italic tabular-nums">
                        № {String(index + 1).padStart(2, "0")}
                      </span>
                      <span className="h-px flex-1 bg-line" />
                      <span className="size-4" />
                    </span>
                    <span className="flex w-full items-center gap-2.5">
                      <span aria-hidden="true" className="entry-seal">
                        {Array.from(name)[0]}
                      </span>
                      <span className="line-clamp-2 wrap-anywhere font-serif text-[20px] leading-snug font-semibold tracking-wide">
                        {name}
                      </span>
                    </span>
                    {card.summary ? (
                      <span className="mt-3 line-clamp-3 wrap-anywhere text-[13px] leading-[1.8] text-ink-soft">
                        {card.summary}
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        className="mt-4 h-6 w-full border-y border-dashed border-line"
                      />
                    )}
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      aria-label={`${t.openActions}：${name}`}
                      disabled={busy}
                      className="absolute top-2 right-2.5 grid size-7 place-items-center rounded-md text-ink-faint hover:bg-bg-muted hover:text-ink group-focus-within/card:text-ink"
                      onClick={(event) => {
                        const trigger = event.currentTarget;
                        const { left, bottom } = trigger.getBoundingClientRect();
                        setMenu({ path: card.path, x: left, y: bottom, trigger });
                      }}
                    >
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
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={t.openActions}
          actions={[
            { label: t.openEntry, Icon: ArrowUpRight, run: () => onOpen(menu.path) },
            {
              label: t.deleteEntry,
              Icon: Trash2,
              destructive: true,
              run: () => void requestTrash(menu.path),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      <WorkTrashDialog
        entries={trash}
        busy={busy}
        title={t.deleteEntry}
        onClose={() => setTrash(null)}
        onConfirm={() => void confirmTrash()}
      />
    </div>
  );
}

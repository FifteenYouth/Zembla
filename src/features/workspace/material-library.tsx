import { childFolders } from "./file-tree-paths";
import { LibraryFolders } from "./library-folders";
import { workFileDrag } from "./file-drag";
import { Check, Copy, FileText, Folders, LoaderCircle, MessageSquare, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentExtractMaterial,
  agentListMaterials,
  type AgentExtractedMaterial,
  type AgentMaterialItem,
  type WorkFolder,
} from "../../ipc/client";
import { useAgentName } from "../settings/store";
import { entryFileName } from "./entry-format";
import { materialShelfName } from "./material-path";

const t = zhCN.before;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function MaterialLibrary({
  workId,
  folder,
  shelf,
  onSelectFolder,
  revision = 0,
  onOpen,
  onAskAssistant,
}: {
  workId?: string;
  folder: WorkFolder | undefined;
  shelf: string | null;
  onSelectFolder: (path: string | null) => void;
  revision?: number;
  onOpen: (path: string) => void;
  onAskAssistant?: (path: string) => void;
}) {
  const [nonMarkdownItems, setNonMarkdownItems] = useState<AgentMaterialItem[]>([]);
  const [previewTarget, setPreviewTarget] = useState<AgentMaterialItem | null>(null);

  useEffect(() => {
    if (!workId || typeof agentListMaterials !== "function") return;
    let cancelled = false;
    void agentListMaterials(workId, shelf)
      .then((list) => {
        if (!cancelled) {
          setNonMarkdownItems(list.filter((item) => !item.is_markdown));
        }
      })
      .catch(() => {
        if (!cancelled) setNonMarkdownItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workId, shelf, revision]);

  const directory = folder && shelf ? folder.directory + "/" + shelf : null;
  const subfolders = childFolders(folder, directory);
  const markdownFiles =
    folder?.files.filter(
      (path) => /\.md$/i.test(path) && materialShelfName(path, folder.directory) === shelf,
    ) ?? [];
  const markdownSet = new Set(markdownFiles.map((path) => path.toLowerCase()));
  const extraMaterials = nonMarkdownItems.filter(
    (item) => (item.shelf ?? null) === shelf && !markdownSet.has(item.path.toLowerCase()),
  );
  const totalCount = markdownFiles.length + extraMaterials.length;

  return (
    <div className="min-h-0 flex-1 overflow-auto px-[clamp(1rem,5cqw,4rem)] py-[clamp(1.25rem,5cqw,3.5rem)]">
      <section className="mx-auto max-w-[1080px]" aria-labelledby="material-library-title">
        <header className="mb-6 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line pb-4">
          <h1
            id="material-library-title"
            className="wrap-anywhere font-serif text-[clamp(22px,4.4cqw,27px)] leading-tight font-semibold tracking-wide"
          >
            {shelf ?? zhCN.workFolders.areas.material.cn}
          </h1>
          <p className="text-[12px] text-ink-soft">{t.materialCount(totalCount)}</p>
        </header>
        <LibraryFolders childrenPaths={subfolders}
          parent={directory?.slice(0, directory.lastIndexOf("/")) ?? null}
          onSelect={(path) => onSelectFolder(path.slice((folder?.directory.length ?? 0) + 1) || null)} />
        {totalCount === 0 ? subfolders.length ? null : (
          <div className="flex min-h-44 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-line text-ink-soft">
            <Folders size={24} strokeWidth={1.3} className="text-accent" />
            <p>{t.noMaterials}</p>
          </div>
        ) : (
          <ul className="grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,224px),1fr))] gap-x-4 gap-y-6 p-0">
            {markdownFiles.map((path, index) => (
              <li key={path} className="min-w-0">
                <button
                  type="button"
                  title={path}
                  {...(workFileDrag(path))}
                  aria-label={entryFileName(path)}
                  onClick={() => onOpen(path)}
                  className="archive-file group relative block h-40 w-full rounded-md text-left"
                >
                  <span className="archive-tab">
                    <span className="truncate">
                      {materialShelfName(path, folder?.directory ?? "") ?? t.general}
                    </span>
                  </span>
                  <span className="archive-sheet" aria-hidden="true" />
                  <span className="archive-cover">
                    <span className="mb-3 flex items-center gap-2 text-[11px] tracking-widest text-ink-soft">
                      {t.fileMark}
                      <span className="font-mark text-[12px] tabular-nums">
                        {String(index + 1).padStart(3, "0")}
                      </span>
                    </span>
                    <span className="block rounded-sm border border-ink/15 bg-bg/75 px-3 py-2">
                      <span className="line-clamp-2 wrap-anywhere font-serif text-[18px] leading-snug font-semibold">
                        {entryFileName(path)}
                      </span>
                    </span>
                    <span className="archive-tie" aria-hidden="true" />
                  </span>
                </button>
              </li>
            ))}
            {extraMaterials.map((item, offset) => (
              <li key={item.path} className="min-w-0">
                <button
                  type="button"
                  title={item.path}
                  {...(workFileDrag(item.path))}
                  aria-label={item.file_name}
                  onClick={() => setPreviewTarget(item)}
                  className="archive-file group relative block h-40 w-full rounded-md text-left"
                >
                  <span className="archive-tab">
                    <span className="truncate">{item.shelf ?? t.general}</span>
                  </span>
                  <span className="archive-sheet" aria-hidden="true" />
                  <span className="archive-cover">
                    <span className="mb-2.5 flex items-center justify-between gap-2 text-[11px] text-ink-soft">
                      <span className="flex items-center gap-1.5 tracking-widest">
                        {t.fileMark}
                        <span className="font-mark text-[12px] tabular-nums">
                          {String(markdownFiles.length + offset + 1).padStart(3, "0")}
                        </span>
                      </span>
                      <span className="rounded-sm border border-accent/35 bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent">
                        {t.materialFormatBadge(item.extension)}
                      </span>
                    </span>
                    <span className="block rounded-sm border border-ink/15 bg-bg/75 px-3 py-2">
                      <span className="line-clamp-2 wrap-anywhere font-serif text-[16px] leading-snug font-semibold">
                        {item.file_name}
                      </span>
                    </span>
                    <span className="mt-2 block text-[11px] text-ink-soft tabular-nums">
                      {formatBytes(item.size_bytes)}
                    </span>
                    <span className="archive-tie" aria-hidden="true" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {previewTarget && workId && (
        <MaterialPreviewDialog
          workId={workId}
          item={previewTarget}
          onClose={() => setPreviewTarget(null)}
          onAskAssistant={
            onAskAssistant
              ? (path) => {
                  setPreviewTarget(null);
                  onAskAssistant(path);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

export function MaterialPreviewDialog({
  workId,
  item,
  onClose,
  onAskAssistant,
}: {
  workId: string;
  item: AgentMaterialItem;
  onClose: () => void;
  onAskAssistant?: ((path: string) => void) | undefined;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [extracted, setExtracted] = useState<AgentExtractedMaterial | null>(null);
  const [accumulatedText, setAccumulatedText] = useState("");
  const beforeAgentName = useAgentName("entry");
  const [loading, setLoading] = useState(item.extractable);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    if (!item.extractable) return;
    let cancelled = false;
    void agentExtractMaterial(workId, item.path, 1, 300)
      .then((res) => {
        if (cancelled) return;
        setExtracted(res);
        setAccumulatedText(res.text);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : t.materialExtractFailed);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workId, item]);

  async function handleLoadMore() {
    if (!extracted || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const next = await agentExtractMaterial(workId, item.path, extracted.end_line + 1, null);
      setExtracted(next);
      setAccumulatedText((prev) => (prev ? `${prev}\n${next.text}` : next.text));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.materialExtractFailed);
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleCopy() {
    if (!accumulatedText) return;
    try {
      await navigator.clipboard?.writeText(accumulatedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API 不可用时静默忽略
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={item.file_name}
      onClose={onClose}
      onKeyDown={(event) => event.stopPropagation()}
      className="m-auto flex h-[min(620px,calc(100dvh-3rem))] w-[min(760px,calc(100%-3rem))] flex-col overflow-hidden rounded-xl border border-line bg-bg text-ink shadow-pop backdrop:bg-ink/35"
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <FileText size={16} className="shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="truncate font-serif text-[17px] font-semibold text-ink">
              {item.file_name}
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-ink-soft tabular-nums">
              <span className="rounded-sm bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent">
                {t.materialFormatBadge(item.extension)}
              </span>
              <span>{t.materialSizeLabel(formatBytes(item.size_bytes))}</span>
              {extracted && extracted.total_lines > 0 && (
                <span>
                  {t.materialLinesRange(1, extracted.end_line, extracted.total_lines)}
                </span>
              )}
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label={t.closeMaterial}
          title={t.closeMaterial}
          onClick={onClose}
          className="grid size-8 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-bg-muted hover:text-ink"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <div className="selectable min-h-0 flex-1 overflow-y-auto px-6 py-4">
        {!item.extractable ? (
          <p className="rounded-lg border border-dashed border-line bg-bg-subtle/45 px-4 py-6 text-[13px] text-ink-soft">
            {t.materialBinaryNotice}
          </p>
        ) : loading ? (
          <p role="status" className="flex items-center gap-2 text-[13px] text-ink-soft">
            <LoaderCircle size={15} className="motion-safe:animate-spin text-accent" />
            {t.loadingMaterial}
          </p>
        ) : error ? (
          <p role="alert" className="rounded-md bg-danger/5 px-3 py-2 text-[13px] text-danger">
            {error}
          </p>
        ) : (
          <div className="space-y-3">
            {extracted?.warning && (
              <p className="rounded-md border border-accent/35 bg-accent-soft/50 px-3 py-2 text-[12px] text-accent">
                {extracted.warning}
              </p>
            )}
            {accumulatedText ? (
              <pre className="wrap-anywhere whitespace-pre-wrap font-sans text-[13.5px] leading-7 text-ink">
                {accumulatedText}
              </pre>
            ) : (
              <p className="text-[13px] text-ink-soft">{t.materialEmptyText}</p>
            )}
            {extracted?.truncated && extracted.end_line < extracted.total_lines && (
              <div className="pt-2">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg-subtle px-3 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50"
                >
                  {loadingMore ? t.materialLoadingMore : t.materialLoadMore}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-bg-subtle/60 px-5 py-3">
        <span className="text-[11.5px] text-ink-soft">
          {item.extractable ? t.materialNonMdNotice : item.path}
        </span>
        <div className="flex items-center gap-2">
          {accumulatedText && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
            >
              {copied ? (
                <Check size={13} className="text-ok" aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              {copied ? t.copiedPlainText : t.copyPlainText}
            </button>
          )}
          {item.extractable && onAskAssistant && (
            <button
              type="button"
              onClick={() => onAskAssistant(item.path)}
              className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-accent px-3 text-[12px] text-white hover:opacity-90"
            >
              <MessageSquare size={13} aria-hidden="true" />
              {t.askMaterialAssistant(beforeAgentName)}
            </button>
          )}
        </div>
      </footer>
    </dialog>
  );
}

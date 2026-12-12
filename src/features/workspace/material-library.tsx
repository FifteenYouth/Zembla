import { ArrowUpRight, BookCopy, FileText } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { entryFileName } from "./entry-format";
import { materialShelfName } from "./material-path";

const t = zhCN.before;

export function MaterialLibrary({ folder, shelf, onOpen }: {
  folder: WorkFolder | undefined;
  shelf: string | null;
  onOpen: (path: string) => void;
}) {
  const files = folder?.files.filter(
    (path) => shelf === null || materialShelfName(path, folder.directory) === shelf,
  ) ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-auto px-[clamp(1.25rem,4vw,4rem)] py-[clamp(1.75rem,4vw,3.5rem)]">
      <section className="mx-auto max-w-[1120px]" aria-labelledby="material-library-title">
        <header className="mb-7 border-b border-line pb-5">
          {shelf && <p className="mb-2 text-[12px] text-ink-soft">{t.materialShelf}</p>}
          <h1 id="material-library-title" className="wrap-anywhere font-[family-name:var(--font-serif)] text-[32px] leading-tight font-semibold tracking-wide">
            {shelf ?? zhCN.workFolders.areas.material.cn}
          </h1>
          <p className="mt-2 text-[12px] text-ink-soft">{t.materialCount(files.length)}</p>
        </header>
        {files.length === 0 ? (
          <div className="flex min-h-44 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-line text-ink-soft">
            <BookCopy size={24} strokeWidth={1.3} className="text-accent" />
            <p>{t.noMaterials}</p>
          </div>
        ) : (
          <ul className="grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-x-5 gap-y-6 p-0">
            {files.map((path) => (
              <li key={path} className="min-w-0 pt-2.5">
                <button type="button" title={path} onClick={() => onOpen(path)}
                  className="group relative flex min-h-32 w-full flex-col items-start justify-between gap-4 rounded-r-xl rounded-bl-xl border border-line border-l-[3px] border-l-accent/35 bg-panel px-4 py-4 text-left shadow-[0_2px_0_var(--color-line)] transition-colors hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-accent">
                  <span aria-hidden="true" className="absolute -top-[9px] -left-[3px] h-[9px] w-[38%] rounded-t-lg border border-b-0 border-line bg-panel group-hover:border-accent/50" />
                  <span className="flex w-full items-start justify-between gap-3">
                    <FileText size={16} strokeWidth={1.5} className="shrink-0 text-accent" />
                    <ArrowUpRight size={15} strokeWidth={1.5} className="shrink-0 text-ink-faint group-hover:text-accent" />
                  </span>
                  <span className="line-clamp-3 wrap-anywhere font-[family-name:var(--font-serif)] text-[19px] leading-snug font-semibold">{entryFileName(path)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

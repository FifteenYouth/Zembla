import { Folders } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { entryFileName } from "./entry-format";
import { materialShelfName } from "./material-path";

const t = zhCN.before;

export function MaterialLibrary({
  folder,
  shelf,
  onOpen,
}: {
  folder: WorkFolder | undefined;
  shelf: string | null;
  onOpen: (path: string) => void;
}) {
  const files =
    folder?.files.filter(
      (path) => shelf === null || materialShelfName(path, folder.directory) === shelf,
    ) ?? [];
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
          <p className="text-[12px] text-ink-soft">{t.materialCount(files.length)}</p>
        </header>
        {files.length === 0 ? (
          <div className="flex min-h-44 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-line text-ink-soft">
            <Folders size={24} strokeWidth={1.3} className="text-accent" />
            <p>{t.noMaterials}</p>
          </div>
        ) : (
          <ul className="grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,224px),1fr))] gap-x-4 gap-y-6 p-0">
            {files.map((path, index) => (
              <li key={path} className="min-w-0">
                <button
                  type="button"
                  title={path}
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
          </ul>
        )}
      </section>
    </div>
  );
}

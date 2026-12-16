import { workFileDrag } from "./file-drag";
import { useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  LayoutGrid,
  ListTree,
  Paperclip,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { directoryKey, entryName, groupFileTreeEntries } from "./file-tree-paths";

const t = zhCN.workFolders;

const rootIcons = {
  outline: ListTree,
  manuscript: BookOpen,
  entry: Archive,
  material: Paperclip,
  guide: BookMarked,
  board: LayoutGrid,
};

export function HomeFileTree({
  folders,
  onOpen,
}: {
  folders: WorkFolder[];
  onOpen: (path: string) => Promise<void>;
}) {
  return (
    <nav className="space-y-2" aria-label={t.navigation}>
      {folders.map((folder) => (
        <HomeFileTreeSection key={folder.id} folder={folder} onOpen={onOpen} />
      ))}
    </nav>
  );
}

function HomeFileTreeSection({
  folder,
  onOpen,
}: {
  folder: WorkFolder;
  onOpen: (path: string) => Promise<void>;
}) {
  const [rootOpen, setRootOpen] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const childrenByParent = useMemo(() => groupFileTreeEntries(folder), [folder]);
  const label = folder.directory || t.folders[folder.id];
  const RootIcon = rootIcons[folder.id];
  const RootChevron = rootOpen ? ChevronDown : ChevronRight;

  function renderChildren(parent: string, depth: number): ReactNode {
    const children = childrenByParent.get(directoryKey(parent));
    if (!children?.length) {
      return (
        <p
          className="py-1 text-[12px] text-ink-faint"
          style={{ paddingInlineStart: 27 + Math.min(depth, 7) * 11 }}
        >
          {t.empty}
        </p>
      );
    }
    return (
      <ul className="m-0 list-none p-0">
        {children.map(({ path, is_dir: isDir }) => {
          const key = directoryKey(path);
          const open = expanded[key] ?? false;
          const Chevron = open ? ChevronDown : ChevronRight;
          return (
            <li key={path}>
              <button
                type="button"
                title={path}
                aria-label={path}
                aria-expanded={isDir ? open : undefined}
                {...(!isDir && workFileDrag(path))}
                onClick={() => {
                  if (isDir) setExpanded((current) => ({ ...current, [key]: !open }));
                  else void onOpen(path);
                }}
                style={{ paddingInlineStart: 12 + Math.min(depth, 7) * 11 }}
                className="flex min-h-[34px] w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[13px] text-ink hover:bg-row-hover focus-visible:outline-offset-[-2px]"
              >
                {isDir ? (
                  <>
                    <Chevron
                      size={12}
                      strokeWidth={1.5}
                      className="shrink-0 text-ink-faint"
                      aria-hidden="true"
                    />
                    <Folder
                      size={14}
                      strokeWidth={1.5}
                      className="shrink-0 text-ink-soft"
                      aria-hidden="true"
                    />
                  </>
                ) : (
                  <FileText
                    size={14}
                    strokeWidth={1.5}
                    className="ml-[18px] shrink-0 text-ink-soft"
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 truncate">{entryName(path)}</span>
              </button>
              {isDir && open && renderChildren(path, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section aria-label={label}>
      <button
        type="button"
        title={label}
        aria-expanded={rootOpen}
        onClick={() => setRootOpen((open) => !open)}
        className="mb-1 flex h-9 w-full items-center gap-1.5 rounded-md border border-rail-line bg-bg/60 px-2 text-left text-[13px] font-semibold text-ink hover:bg-row-hover focus-visible:outline-offset-[-2px]"
      >
        <RootChevron
          size={12}
          strokeWidth={1.5}
          className="shrink-0 text-ink-faint"
          aria-hidden="true"
        />
        <RootIcon size={15} strokeWidth={1.5} className="shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 truncate">{label}</span>
      </button>
      {rootOpen && renderChildren(folder.directory, 0)}
    </section>
  );
}

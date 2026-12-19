import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, Folders, Files } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { directoryKey, entryName, groupFileTreeEntries } from "./file-tree-paths";
import { SidebarSectionHeading } from "./sidebar-section-heading";

const t = zhCN.before;

export function MaterialShelf({
  folder,
  selection,
  active,
  onSelect,
}: {
  folder: WorkFolder;
  selection: string | null;
  active: boolean;
  onSelect: (shelf: string | null) => void;
}) {
  const [open, setOpen] = useState(true);
  const shelfId = useId();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const tree = groupFileTreeEntries(folder);
  const children = (path: string) => tree.get(directoryKey(path)) ?? [];
  function branches(parent: string): ReactNode {
    return children(parent).filter((entry) => entry.is_dir).map(({ path }) => {
      const shelf = path.slice(folder.directory.length + 1);
      const selected = active && selection === shelf;
      const nested = children(path).some((entry) => entry.is_dir);
      const unfolded = expanded[path] ?? (selected || selection?.startsWith(shelf + "/") || false);
      const Icon = unfolded && nested ? FolderOpen : Folder;
      const Arrow = unfolded ? ChevronDown : ChevronRight;
      const count = children(path).filter((entry) => !entry.is_dir).length;
      return (
        <li key={path}>
          <div className={`flex items-center rounded-md border ${selected ? "border-line bg-bg text-accent shadow-xs" : "border-transparent text-ink-soft hover:bg-row-hover hover:text-ink"}`}>
            {nested ? (
              <button type="button" aria-label={t.toggleFolder(shelf)} aria-expanded={unfolded}
                className="grid size-6 shrink-0 place-items-center rounded hover:bg-bg-muted"
                onClick={() => setExpanded({ ...expanded, [path]: !unfolded })}>
                <Arrow size={14} />
              </button>
            ) : <span className="w-6 shrink-0" />}
            <button type="button" aria-label={shelf} title={path} aria-current={selected ? "true" : undefined}
              className="flex h-9 min-w-0 flex-1 items-center gap-2 pr-2.5 text-left text-[13px]"
              onClick={() => { setExpanded({ ...expanded, [path]: true }); onSelect(shelf); }}>
              <Icon size={15} strokeWidth={1.6} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate font-medium">{entryName(path)}</span>
              <span className="tabular-nums opacity-80" title={t.materialCount(count)}>{count}</span>
            </button>
          </div>
          {nested && unfolded && <ul className="ml-3 space-y-1 border-l border-line pl-1">{branches(path)}</ul>}
        </li>
      );
    });
  }
  return (
    <section className="mt-2 border-t border-line pt-2" aria-label={t.materialShelf}>
      <SidebarSectionHeading
        label={t.materialShelf}
        Icon={Folders}
        expanded={open}
        controls={shelfId}
        onToggle={() => setOpen((value) => !value)}
      />
      <div id={shelfId} hidden={!open} className="px-1.5 pt-1">
        <ul className="space-y-1 p-0 pb-1.5">
          <li>
            <button type="button" aria-label={t.allMaterials} aria-current={active && selection === null ? "true" : undefined}
              onClick={() => onSelect(null)}
              className="flex h-9 w-full items-center gap-2 rounded-md border border-transparent px-2.5 text-[13px] text-ink-soft hover:bg-row-hover aria-current:border-line aria-current:bg-bg aria-current:text-accent">
              <Files size={15} /><span className="flex-1 text-left">{t.allMaterials}</span>{folder.files.length}
            </button>
          </li>
          {branches(folder.directory)}
        </ul>
      </div>
    </section>
  );
}

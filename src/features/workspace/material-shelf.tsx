import { useId, useState } from "react";
import { FolderClosed, Folders, Files } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { materialShelfName } from "./material-path";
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
  const counts = new Map<string, number>();
  for (const file of folder.files) {
    const shelf = materialShelfName(file, folder.directory);
    if (shelf) counts.set(shelf, (counts.get(shelf) ?? 0) + 1);
  }
  const groups = [
    { shelf: null, label: t.allMaterials, count: folder.files.length },
    ...Array.from(counts, ([shelf, count]) => ({ shelf, label: shelf, count })),
  ];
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
          {groups.map(({ shelf, label, count }) => {
            const Icon = shelf ? FolderClosed : Files;
            const selected = active && selection === shelf;
            return (
              <li key={shelf ?? ""} className="w-full">
                <button
                  type="button"
                  aria-label={label}
                  aria-current={selected ? "true" : undefined}
                  title={label}
                  onClick={() => onSelect(shelf)}
                  className={`flex h-9 w-full items-center gap-2.5 rounded-md border px-2.5 text-left text-[13px] transition-colors ${selected ? "border-line bg-bg text-accent shadow-xs" : "border-transparent text-ink-soft hover:bg-row-hover hover:text-ink"}`}
                >
                  <Icon size={15} strokeWidth={1.6} className="shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
                  <span className="shrink-0 tabular-nums opacity-80" title={t.materialCount(count)}>
                    {count}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

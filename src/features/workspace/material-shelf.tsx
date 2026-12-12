import { useId, useState } from "react";
import { BookCopy } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { materialShelfName } from "./material-path";
import { SidebarSectionHeading } from "./sidebar-section-heading";

const t = zhCN.before;
const spineTones = ["border-line bg-bg-subtle", "border-line bg-bg", "border-line bg-panel"];

export function MaterialShelf({ folder, selection, active, onSelect }: {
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
  const spines = [
    { shelf: null, label: t.allMaterials, count: folder.files.length },
    ...Array.from(counts, ([shelf, count]) => ({ shelf, label: shelf, count })),
  ];
  return (
    <section className="mt-2 border-t border-line pt-2" aria-label={t.materialShelf}>
      <SidebarSectionHeading label={t.materialShelf} Icon={BookCopy} expanded={open} controls={shelfId}
        onToggle={() => setOpen((value) => !value)} />
      <div id={shelfId} hidden={!open} className="px-1.5 pt-1">
        <ul className="space-y-1 p-0 pb-1.5">
          {spines.map(({ shelf, label, count }, index) => {
            const selected = active && selection === shelf;
            return (
              <li key={shelf ?? ""} className="w-full">
                <button type="button" aria-label={label} aria-current={selected ? "true" : undefined}
                  title={label} onClick={() => onSelect(shelf)}
                  className={`flex h-9 w-full items-center gap-2.5 rounded-md border border-l-[3px] px-2 text-left text-[12px] shadow-[0_1px_0_rgba(68,45,27,0.06)] transition-colors hover:border-accent/45 ${selected ? "border-accent/45 border-l-accent bg-accent-soft text-accent" : `${spineTones[index % spineTones.length]} text-ink-soft`}`}>
                  <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center"><span className="h-3 w-1 shrink-0 border-x border-current opacity-40" /></span>
                  <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
                  <span className="shrink-0 tabular-nums opacity-80" title={t.materialCount(count)}>{count}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <div aria-hidden="true" className="h-1 rounded-sm border-t border-accent/20 bg-bg-muted shadow-[0_2px_3px_rgba(80,50,30,0.08)]" />
      </div>
    </section>
  );
}

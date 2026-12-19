import { CornerLeftUp, Folder } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { entryName } from "./file-tree-paths";

export function LibraryFolders({ childrenPaths, parent, onSelect }: {
  childrenPaths: string[];
  parent: string | null;
  onSelect: (path: string) => void;
}) {
  if (!childrenPaths.length && !parent) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {parent && <button type="button" className="grid size-9 place-items-center rounded-md text-ink-soft hover:bg-bg-muted"
        aria-label={zhCN.before.parentFolder} title={zhCN.before.parentFolder} onClick={() => onSelect(parent)}>
        <CornerLeftUp size={16} />
      </button>}
      {childrenPaths.map((path) => (
        <button key={path} type="button" title={path} onClick={() => onSelect(path)}
          className="inline-flex h-9 min-w-0 max-w-full items-center gap-2 rounded-md border border-line bg-panel px-3 text-[13px] font-medium text-ink hover:border-accent/50 hover:bg-accent-soft">
          <Folder className="shrink-0 text-accent" size={16} /><span className="truncate">{entryName(path)}</span>
        </button>
      ))}
    </div>
  );
}

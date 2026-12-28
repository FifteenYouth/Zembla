import { useImperativeHandle, useEffect, useMemo, useRef, useState } from "react";
import {
  AtSign,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  RefreshCw,
  Scan,
  Trash2,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder, WorkFolderId, WorkFileEntry } from "../../ipc/client";
import { workFileDrag } from "./file-drag";
import { directoryKey, entryName, groupFileTreeEntries } from "./file-tree-paths";
import { FileAreaContextMenu, type MenuAction } from "./file-area-context-menu";

const t = zhCN.studio;
const tc = t.contextMenu;
const f = zhCN.workFolders;
type Creation = "draft" | "folder";
type Destination = { folder: WorkFolderId; parent: string | null; path: string };
export type TreeActions = { create: (kind: Creation) => void; reveal: () => void };

type TreeContextMenu =
  | { kind: "file"; x: number; y: number; trigger: HTMLElement; path: string }
  | { kind: "folder"; x: number; y: number; trigger: HTMLElement; path: string; expanded: boolean }
  | { kind: "empty"; x: number; y: number; trigger: HTMLElement };

type Props = {
  workTitle: string;
  folders: WorkFolder[] | null;
  files: string[];
  error: string;
  activePath: string | null;
  readOnly: boolean;
  onRetry: () => void;
  onSelectFile: (path: string) => void;
  onReferenceFile?: (path: string) => void;
  onRequestTrash?: (folder: WorkFolderId, path: string, isDir: boolean) => void;
  onCreateDraft: (folder: WorkFolderId, title: string, parent: string | null) => Promise<void>;
  onCreateFolder: (folder: WorkFolderId, title: string, parent: string | null) => Promise<void>;
  actions: React.RefObject<TreeActions | null>;
};

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

function copyText(value: string) {
  void navigator.clipboard?.writeText(value).catch(() => {});
}

export function WorkFileTree({
  workTitle,
  folders,
  files,
  error,
  activePath,
  readOnly,
  onRetry,
  onSelectFile,
  onReferenceFile,
  onRequestTrash,
  onCreateDraft,
  onCreateFolder,
  actions,
}: Props) {
  const tree = useMemo(() => {
    const map = groupFileTreeEntries({
      directory: "",
      directories: (folders ?? []).flatMap((folder) => [folder.directory, ...folder.directories]),
      files,
    });
    for (const list of map.values())
      list.sort(
        (a, b) =>
          Number(b.is_dir) - Number(a.is_dir) ||
          a.path.localeCompare(b.path, "zh-CN", { numeric: true }),
      );
    return map;
  }, [folders, files]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState<(Destination & { kind: Creation }) | null>(null);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const [menu, setMenu] = useState<TreeContextMenu>();
  const list = useRef<HTMLDivElement>(null);
  const [rootOpen, setRootOpen] = useState(true);
  const [revealCount, setRevealCount] = useState(0);

  function reveal(path: string) {
    setRootOpen(true);
    setOpen((prev) => {
      const next = { ...prev };
      for (let p = path; p; p = parentOf(p)) next[directoryKey(p)] = true;
      return next;
    });
    setRevealCount((n) => n + 1);
  }

  const [lastPath, setLastPath] = useState<string | null>(null);
  if (lastPath !== activePath) {
    setLastPath(activePath);
    setSelected(null);
    if (activePath) reveal(parentOf(activePath));
  }

  useEffect(() => {
    list.current?.querySelector("[aria-current=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [revealCount, tree]);

  function findWritableFolder(path: string): { root: WorkFolder; isRootDir: boolean } | null {
    if (readOnly || !folders) return null;
    const key = directoryKey(path);
    const root = folders.find(
      (item) =>
        key === directoryKey(item.directory) || key.startsWith(directoryKey(item.directory) + "/"),
    );
    if (!root || !(root.id === "manuscript" || root.id === "outline" || root.id === "entry")) {
      return null;
    }
    return { root, isRootDir: key === directoryKey(root.directory) };
  }

  function destination(path: string | null, kind: Creation): Destination | null {
    if (readOnly) return null;
    const target = path ?? folders?.find((item) => item.id === "manuscript")?.directory;
    if (!target) return null;
    const match = findWritableFolder(target);
    if (!match) return null;
    const { root } = match;
    if (!(root.id === "manuscript" || root.id === "outline" || (kind === "folder" && root.id === "entry"))) {
      return null;
    }
    return { folder: root.id, parent: root.directory === target ? null : target, path: target };
  }

  const location = selected ?? (activePath ? parentOf(activePath) : null);

  function create(kind: Creation, path = location) {
    const dest = destination(path, kind);
    if (!dest || saving) return;
    setSelected(dest.path);
    reveal(dest.path);
    setProblem("");
    setCreating({ ...dest, kind });
  }

  useImperativeHandle(actions, () => ({
    create: (kind) => create(kind, destination(location, kind) ? location : null),
    reveal: () => {
      if (activePath) reveal(parentOf(activePath));
    },
  }));

  async function submit(title: string) {
    if (saving || !creating || !title.trim()) return;
    setSaving(true);
    setProblem("");
    try {
      await (creating.kind === "draft" ? onCreateDraft : onCreateFolder)(
        creating.folder,
        title.trim(),
        creating.parent,
      );
      setCreating(null);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : f.createFailed);
    } finally {
      setSaving(false);
    }
  }

  function collapseAll() {
    setCollapsed(true);
    setOpen({});
    setSelected(null);
  }

  function buildMenuActions(activeMenu: TreeContextMenu): MenuAction[] {
    if (activeMenu.kind === "empty") {
      return [
        {
          label: t.newDraft,
          Icon: FilePlus2,
          disabled: !destination(null, "draft"),
          run: () => create("draft", null),
        },
        {
          label: t.newFolder,
          Icon: FolderPlus,
          disabled: !destination(null, "folder"),
          run: () => create("folder", null),
        },
        {
          label: t.refresh,
          Icon: RefreshCw,
          divider: true,
          run: onRetry,
        },
        {
          label: t.collapse,
          Icon: ChevronsDownUp,
          run: collapseAll,
        },
      ];
    }

    if (activeMenu.kind === "folder") {
      const key = directoryKey(activeMenu.path);
      const writable = findWritableFolder(activeMenu.path);
      const canDraft = Boolean(destination(activeMenu.path, "draft"));
      const canFolder = Boolean(destination(activeMenu.path, "folder"));
      const items: MenuAction[] = [
        {
          label: activeMenu.expanded ? tc.collapseFolder : tc.expandFolder,
          Icon: activeMenu.expanded ? Folder : FolderOpen,
          run: () => setOpen((prev) => ({ ...prev, [key]: !activeMenu.expanded })),
        },
      ];
      if (canDraft || canFolder) {
        items.push(
          {
            label: t.newDraft,
            Icon: FilePlus2,
            divider: true,
            disabled: !canDraft,
            run: () => create("draft", activeMenu.path),
          },
          {
            label: t.newFolder,
            Icon: FolderPlus,
            disabled: !canFolder,
            run: () => create("folder", activeMenu.path),
          },
        );
      }
      items.push({
        label: tc.copyPath,
        Icon: Copy,
        divider: true,
        run: () => copyText(activeMenu.path),
      });
      if (writable && !writable.isRootDir && onRequestTrash) {
        items.push({
          label: f.deleteFolder,
          Icon: Trash2,
          destructive: true,
          run: () => onRequestTrash(writable.root.id, activeMenu.path, true),
        });
      }
      return items;
    }

    // kind === "file"
    const dir = parentOf(activeMenu.path);
    const writable = findWritableFolder(activeMenu.path);
    const canDraft = Boolean(dir && destination(dir, "draft"));
    const canFolder = Boolean(dir && destination(dir, "folder"));
    const items: MenuAction[] = [
      {
        label: tc.openFile,
        Icon: FileText,
        run: () => {
          setSelected(null);
          onSelectFile(activeMenu.path);
        },
      },
      ...(onReferenceFile && !readOnly
        ? [
            {
              label: tc.referenceInAgent,
              Icon: AtSign,
              run: () => onReferenceFile(activeMenu.path),
            },
          ]
        : []),
      {
        label: tc.copyPath,
        Icon: Copy,
        run: () => copyText(activeMenu.path),
      },
    ];
    if (canDraft || canFolder) {
      items.push(
        {
          label: t.newDraft,
          Icon: FilePlus2,
          divider: true,
          disabled: !canDraft,
          run: () => create("draft", dir),
        },
        {
          label: t.newFolder,
          Icon: FolderPlus,
          disabled: !canFolder,
          run: () => create("folder", dir),
        },
      );
    }
    if (writable && !writable.isRootDir && onRequestTrash) {
      items.push({
        label: f.deleteFile,
        Icon: Trash2,
        destructive: true,
        run: () => onRequestTrash(writable.root.id, activeMenu.path, false),
      });
    }
    return items;
  }

  function rows(parent: string, depth: number): React.ReactNode {
    const entries = tree.get(directoryKey(parent)) ?? [];
    return (
      <>
        {creating?.path === parent && (
          <form
            key={creating.kind + parent}
            style={{ paddingLeft: 12 + depth * 15 }}
            onSubmit={(e) => {
              e.preventDefault();
              const name = new FormData(e.currentTarget).get("name");
              if (typeof name === "string") void submit(name);
            }}
          >
            <input
              autoFocus
              name="name"
              required
              disabled={saving}
              placeholder={
                creating.kind === "draft" ? t.newDraftPlaceholder : t.newFolderPlaceholder
              }
              onKeyDown={(e) => {
                if (!e.nativeEvent.isComposing && e.key === "Escape") setCreating(null);
              }}
            />
            {problem && <p role="alert">{problem}</p>}
          </form>
        )}
        {entries.map(({ path, is_dir }: WorkFileEntry) => {
          const key = directoryKey(path);
          const expanded =
            open[key] ??
            (!collapsed &&
              (folders ?? []).some(
                (item) =>
                  (item.id === "manuscript" || item.id === "outline") &&
                  (item.directory === path ||
                    (depth === 1 &&
                      item.id === "manuscript" &&
                      path.startsWith(item.directory + "/"))),
              ));
          const FileIcon = is_dir ? (expanded ? FolderOpen : Folder) : FileText;
          const Arrow = expanded ? ChevronDown : ChevronRight;
          return (
            <div key={path} style={{ "--guide": `${14 + depth * 15}px` } as React.CSSProperties}>
              <button
                type="button"
                role="treeitem"
                aria-level={depth + 1}
                aria-expanded={is_dir ? expanded : undefined}
                aria-current={!is_dir && path === activePath}
                aria-selected={is_dir ? selected === path : !selected && path === activePath}
                {...(!is_dir ? workFileDrag(path) : {})}
                title={path}
                className="tree-item"
                style={{ paddingLeft: 8 + depth * 15 + (is_dir ? 0 : 18) }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (is_dir) {
                    setSelected(path);
                    setMenu({
                      kind: "folder",
                      x: e.clientX,
                      y: e.clientY,
                      trigger: e.currentTarget,
                      path,
                      expanded,
                    });
                  } else {
                    setMenu({
                      kind: "file",
                      x: e.clientX,
                      y: e.clientY,
                      trigger: e.currentTarget,
                      path,
                    });
                  }
                }}
                onClick={() => {
                  if (!is_dir) {
                    setSelected(null);
                    onSelectFile(path);
                    return;
                  }
                  setSelected(path);
                  setOpen((prev) => ({ ...prev, [key]: !expanded }));
                }}
              >
                {is_dir && <Arrow size={12} />}
                <FileIcon size={15} className={is_dir ? "folder-glyph" : "file-glyph"} />
                <span>{entryName(path)}</span>
              </button>
              {is_dir && expanded && rows(path, depth + 1)}
            </div>
          );
        })}
      </>
    );
  }

  return (
    <aside className="studio-tree" aria-label={t.explorer}>
      <header className="tree-root">
        <button aria-expanded={rootOpen} title={workTitle} onClick={() => setRootOpen(!rootOpen)}>
          {rootOpen ? <ChevronDown /> : <ChevronRight />}
          <span>{workTitle}</span>
        </button>
        <button
          aria-label={t.newDraft}
          title={t.newDraft}
          disabled={!destination(location, "draft")}
          onClick={() => create("draft")}
        >
          <FilePlus2 />
        </button>
        <button
          aria-label={t.newFolder}
          title={t.newFolder}
          disabled={!destination(location, "folder")}
          onClick={() => create("folder")}
        >
          <FolderPlus />
        </button>
        <div className="tree-tools">
          <button title={t.locate} disabled={!activePath} onClick={() => actions.current?.reveal()}>
            <Scan />
          </button>
          <button title={t.refresh} onClick={onRetry}>
            <RefreshCw />
          </button>
          <button title={t.collapse} onClick={collapseAll}>
            <ChevronsDownUp />
          </button>
        </div>
      </header>
      {rootOpen && (
        <div
          ref={list}
          className="tree-scroll"
          role="tree"
          aria-label={workTitle}
          onContextMenu={(e) => {
            if ((e.target as Element).closest("[role=treeitem], input, form")) return;
            e.preventDefault();
            e.stopPropagation();
            setMenu({
              kind: "empty",
              x: e.clientX,
              y: e.clientY,
              trigger: e.currentTarget,
            });
          }}
          onKeyDown={(e) => {
            if (!(e.target instanceof HTMLButtonElement)) return;
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=treeitem]"),
            );
            const at = items.indexOf(e.target);
            const exp = e.target.getAttribute("aria-expanded");
            const depth = Number(e.target.getAttribute("aria-level"));
            switch (e.key) {
              case "ArrowDown":
                items[at + 1]?.focus();
                break;
              case "ArrowUp":
                items[at - 1]?.focus();
                break;
              case "ArrowRight":
                if (exp === "false") e.target.click();
                else if (exp) items[at + 1]?.focus();
                break;
              case "ArrowLeft":
                if (exp === "true") e.target.click();
                else
                  items
                    .slice(0, at)
                    .reverse()
                    .find((el) => Number(el.getAttribute("aria-level")) < depth)
                    ?.focus();
                break;
              case "Home":
                items[0]?.focus();
                break;
              case "End":
                items.at(-1)?.focus();
                break;
              default:
                return;
            }
            e.preventDefault();
          }}
        >
          {error ? (
            <p role="alert">
              {error}
              <button onClick={onRetry}>{f.retry}</button>
            </p>
          ) : !folders ? (
            <p>{f.loading}</p>
          ) : (
            rows("", 0)
          )}
        </div>
      )}
      {menu && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={menu.kind === "empty" ? tc.treeEmptyMenu : f.contextMenu}
          onClose={() => setMenu(undefined)}
          actions={buildMenuActions(menu)}
        />
      )}
    </aside>
  );
}

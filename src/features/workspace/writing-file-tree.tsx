import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  Archive,
  BookOpenText,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  ListTree,
  Trash2,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { previewWorkTrash, type WorkFileEntry, type WorkFolder } from "../../ipc/client";
import { FileAreaContextMenu } from "./file-area-context-menu";
import { categoryTone } from "./entry-category";
import { WorkTrashDialog } from "./work-trash-dialog";
import { SidebarSectionHeading } from "./sidebar-section-heading";

const t = zhCN.workFolders;

type CreateEntry = (title: string, parent: string | null) => Promise<void>;
type CreateKind = "file" | "folder";
type Creation = { kind: CreateKind; parent: string | null; title: string };
type MenuTarget = { kind: "root" } | { kind: "folder" | "file"; path: string };
type ContextMenu = { target: MenuTarget; x: number; y: number; trigger: HTMLElement };

function parentKey(path: string) {
  return directoryKey(path.slice(0, path.lastIndexOf("/")));
}

function directoryKey(path: string) {
  return path.normalize("NFC").toLowerCase();
}

function entryName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function EntryAction({
  label,
  path,
  disabled,
  children,
  onClick,
}: {
  label: string;
  path?: string | undefined;
  disabled: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={path ? `${label}：${path}` : label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink disabled:opacity-50"
    >
      {children}
    </button>
  );
}

export function WritingFileTree({
  folder,
  activePath,
  readOnly,
  onOpen,
  onCreateFile,
  onCreateFolder,
  onTrash,
  entryView,
}: {
  folder: WorkFolder;
  activePath: string | null;
  readOnly: boolean;
  onOpen: (path: string) => Promise<void>;
  onCreateFile: CreateEntry;
  onCreateFolder: CreateEntry;
  onTrash: (path: string, entries: WorkFileEntry[]) => Promise<void>;
  entryView?: {
    directory: string | null;
    active: boolean;
    onSelect: (directory: string | null) => void;
    onCreate: (directory: string | null) => void;
  };
}) {
  const [rootOpen, setRootOpen] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [creation, setCreation] = useState<Creation | null>(null);
  const [trash, setTrash] = useState<WorkFileEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const rootButtonRef = useRef<HTMLButtonElement>(null);
  const draftId = useId();
  const categoriesId = useId();
  const trashTarget = trash?.[0];
  const createLabel = entryView ? zhCN.before.create : t.create;
  const folderLabel = entryView ? zhCN.before.createFolder : t.createFolder;
  const deleteFolderLabel = entryView ? zhCN.before.deleteFolder : t.deleteFolder;
  const deleteFileLabel = entryView ? zhCN.before.deleteEntry : t.deleteFile;

  const childrenByParent = new Map<string, WorkFileEntry[]>();
  for (const entry of [
    ...folder.directories.map((path) => ({ path, is_dir: true })),
    ...folder.files.map((path) => ({ path, is_dir: false })),
  ]) {
    const key = parentKey(entry.path);
    const children = childrenByParent.get(key) ?? [];
    children.push(entry);
    childrenByParent.set(key, children);
  }

  function startCreation(kind: CreateKind, parent: string | null) {
    setRootOpen(true);
    if (parent) setExpanded((current) => ({ ...current, [parent]: true }));
    setError("");
    if (kind === "file" && entryView) {
      entryView.onCreate(parent);
      return;
    }
    setCreation({ kind, parent, title: "" });
  }

  async function submitCreation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = creation?.title.trim();
    if (!creation || !title || busy || readOnly) return;
    const create = creation.kind === "folder" ? onCreateFolder : onCreateFile;
    setBusy(true);
    setError("");
    try {
      await create(title, creation.parent);
      setCreation(null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : creation.kind === "folder"
            ? t.createFolderFailed
            : t.createFailed,
      );
    } finally {
      setBusy(false);
    }
  }

  async function requestTrash(path: string) {
    if (busy || readOnly) return;
    setBusy(true);
    setCreation(null);
    setError("");
    try {
      const entries = await previewWorkTrash(folder.id, path);
      if (entries[0]?.path !== path) throw new Error(t.previewTrashFailed);
      setTrash(entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.previewTrashFailed);
    } finally {
      setBusy(false);
    }
  }

  function closeTrash() {
    setTrash(null);
    setError("");
  }

  async function submitTrash() {
    if (!trash || !trashTarget || busy || readOnly) return;
    setBusy(true);
    setError("");
    try {
      await onTrash(trashTarget.path, trash);
      closeTrash();
    } catch (err) {
      // 重新打开确认时，必须重新检查当前磁盘上的条目。
      closeTrash();
      setError(err instanceof Error ? err.message : t.trashFailed);
    } finally {
      setBusy(false);
    }
  }

  function creationActions(parent: string | null) {
    return (
      <>
        <EntryAction
          label={createLabel}
          path={parent ?? undefined}
          disabled={busy}
          onClick={() => startCreation("file", parent)}
        >
          <FilePlus size={14} strokeWidth={1.5} aria-hidden="true" />
        </EntryAction>
        <EntryAction
          label={folderLabel}
          path={parent ?? undefined}
          disabled={busy}
          onClick={() => startCreation("folder", parent)}
        >
          <FolderPlus size={14} strokeWidth={1.5} aria-hidden="true" />
        </EntryAction>
      </>
    );
  }

  function openPointerMenu(
    event: MouseEvent<HTMLElement>,
    target: MenuTarget,
    trigger: HTMLElement,
  ) {
    if (event.target instanceof Element && event.target.closest("form, dialog")) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy || readOnly) return;
    setContextMenu({ target, x: event.clientX, y: event.clientY, trigger });
  }

  function openKeyboardMenu(event: KeyboardEvent<HTMLButtonElement>, target: MenuTarget) {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    if (busy || readOnly) return;
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget;
    const { left, bottom } = trigger.getBoundingClientRect();
    setContextMenu({ target, x: left, y: bottom, trigger });
  }

  function menuActions(target: MenuTarget) {
    const parent = target.kind === "root" ? null : target.path;
    const actions = [];
    if (target.kind !== "file") {
      actions.push(
        { label: createLabel, Icon: FilePlus, run: () => startCreation("file", parent) },
        { label: folderLabel, Icon: FolderPlus, run: () => startCreation("folder", parent) },
      );
    }
    if (target.kind !== "root") {
      actions.push({
        label: target.kind === "folder" ? deleteFolderLabel : deleteFileLabel,
        Icon: Trash2,
        destructive: true,
        run: () => void requestTrash(target.path),
      });
    }
    return actions;
  }

  function renderCategories(parent: string, depth = 0): ReactNode {
    const children = childrenByParent.get(directoryKey(parent)) ?? [];
    const categories = children.filter((entry) => entry.is_dir);
    if (categories.length === 0) return null;
    return (
      <ul className={`space-y-1 ${depth ? "ml-4 mt-1 border-l border-line pl-2" : ""}`}>
        {categories.map(({ path }) => {
          const name = entryName(path);
          const tone = categoryTone(name);
          const selected = entryView?.active && path === entryView.directory;
          const branch = path === entryView?.directory || entryView?.directory?.startsWith(`${path}/`);
          const count = childrenByParent.get(directoryKey(path))?.filter((entry) => !entry.is_dir).length ?? 0;
          const target: MenuTarget = { kind: "folder", path };
          return (
            <li key={path}>
              <div
                className={`group/category relative flex items-center rounded-md border transition-colors ${selected ? `${tone.tint} ${tone.edge}` : "border-transparent hover:border-line hover:bg-row-hover"}`}
                onContextMenu={(event) => {
                  const trigger = event.currentTarget.querySelector("button");
                  if (trigger) openPointerMenu(event, target, trigger);
                }}
              >
                <button type="button" title={path} aria-label={path} aria-current={selected ? "true" : undefined}
                  aria-keyshortcuts={readOnly ? undefined : "Shift+F10"}
                  onKeyDown={(event) => openKeyboardMenu(event, target)}
                  onClick={() => entryView?.onSelect(path)}
                  className="flex h-9 min-w-0 flex-1 items-center gap-2.5 px-2.5 text-left">
                  <span aria-hidden="true" className={`grid size-5 shrink-0 place-items-center rounded-md ${tone.tint}`}>
                    <span className={`size-[7px] rounded-full ${tone.mark}`} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{name}</span>
                  <span className="text-[12px] text-ink-soft tabular-nums group-hover/category:pr-6 group-focus-within/category:pr-6" title={zhCN.before.entryCount(count)}>{count}</span>
                </button>
                {!readOnly && (
                  <button type="button" aria-label={`${zhCN.before.openActions}：${name}`} disabled={busy}
                    className="pointer-events-none absolute right-1.5 grid size-6 place-items-center rounded-md text-ink-soft opacity-0 hover:bg-bg-muted focus:pointer-events-auto focus:opacity-100 group-hover/category:pointer-events-auto group-hover/category:opacity-100"
                    onClick={(event) => {
                      const trigger = event.currentTarget;
                      const { left, bottom } = trigger.getBoundingClientRect();
                      setContextMenu({ target, x: left, y: bottom, trigger });
                    }}>
                    <Ellipsis size={15} />
                  </button>
                )}
              </div>
              {branch && renderCategories(path, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  function renderChildren(parent: string, depth: number): ReactNode {
    const children = childrenByParent.get(directoryKey(parent));
    if (!children?.length) return null;
    return (
      <ul className="m-0 list-none p-0">
        {children.map(({ path, is_dir: isDir }) => {
          const open = expanded[path] ?? (activePath?.startsWith(`${path}/`) || false);
          const selected = path === activePath;
          const Chevron = open ? ChevronDown : ChevronRight;
          const target: MenuTarget = { kind: isDir ? "folder" : "file", path };
          return (
            <li key={path}>
              <div
                style={{ paddingInlineStart: 20 + Math.min(depth, 7) * 11 }}
                onContextMenu={(event) => {
                  const trigger = event.currentTarget.querySelector("button");
                  if (trigger) openPointerMenu(event, target, trigger);
                }}
                className={`group/row flex min-h-[34px] items-center rounded-md pr-1 hover:bg-row-hover ${selected ? "bg-accent-soft text-accent" : "text-ink"}`}
              >
                <button
                  type="button"
                  title={path}
                  aria-label={path}
                  aria-expanded={isDir ? open : undefined}
                  aria-current={selected ? "true" : undefined}
                  aria-keyshortcuts={readOnly ? undefined : "Shift+F10"}
                  onKeyDown={(event) => openKeyboardMenu(event, target)}
                  onClick={() => {
                    if (isDir) setExpanded((current) => ({ ...current, [path]: !open }));
                    else void onOpen(path);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-[13px]"
                >
                  {isDir ? (
                    <>
                      <Chevron size={12} className="shrink-0 text-ink-faint" aria-hidden="true" />
                      <Folder size={14} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
                    </>
                  ) : (
                    <FileText
                      size={14}
                      strokeWidth={1.5}
                      className="ml-[18px] shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">{entryName(path)}</span>
                </button>
                {!readOnly && (
                  <div className="flex shrink-0 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100">
                    {isDir && creationActions(path)}
                    <EntryAction
                      label={isDir ? deleteFolderLabel : deleteFileLabel}
                      path={path}
                      disabled={busy}
                      onClick={() => void requestTrash(path)}
                    >
                      <Trash2 size={13} strokeWidth={1.5} aria-hidden="true" />
                    </EntryAction>
                  </div>
                )}
              </div>
              {isDir && open && renderChildren(path, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  const RootChevron = rootOpen ? ChevronDown : ChevronRight;
  const RootIcon = folder.id === "outline" ? ListTree : BookOpenText;
  const rootTarget: MenuTarget = { kind: "root" };
  const uncategorized = childrenByParent.get(directoryKey(folder.directory))?.filter((entry) => !entry.is_dir).length ?? 0;
  return (
    <section
      aria-label={t.folders[folder.id]}
      className={entryView ? "" : "min-h-full pb-3"}
      onContextMenu={(event) => {
        if (rootButtonRef.current) openPointerMenu(event, rootTarget, rootButtonRef.current);
      }}
    >
      {entryView ? (
        <SidebarSectionHeading label={zhCN.before.categories} Icon={Archive}
          expanded={rootOpen} controls={categoriesId} buttonRef={rootButtonRef}
          onKeyDown={(event) => openKeyboardMenu(event, rootTarget)}
          onToggle={() => setRootOpen((open) => !open)}
          actions={!readOnly && creationActions(null)} />
      ) : (
      <div className="mb-1 flex h-10 items-center gap-1 rounded-md border border-rail-line bg-row-hover px-2 text-[13px] font-semibold text-ink">
        <button
          ref={rootButtonRef}
          type="button"
          aria-expanded={rootOpen}
          aria-keyshortcuts={readOnly ? undefined : "Shift+F10"}
          onKeyDown={(event) => openKeyboardMenu(event, rootTarget)}
          onClick={() => setRootOpen((open) => !open)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <RootChevron size={12} strokeWidth={1.5} className="text-ink-faint" aria-hidden="true" />
          <RootIcon
            size={18}
            strokeWidth={1.5}
            className="shrink-0 text-accent"
            aria-hidden="true"
          />
          <span>{t.folders[folder.id]}</span>
        </button>
        {!readOnly && creationActions(null)}
      </div>
      )}

      {creation && !readOnly && (
        <form
          key={`${creation.kind}:${creation.parent ?? ""}`}
          className="px-[9px] py-2"
          onSubmit={(event) => void submitCreation(event)}
        >
          <label htmlFor={draftId} className="block text-[12px] text-ink-soft">
            {creation.kind === "folder" ? (entryView ? zhCN.before.folderTitle : t.folderTitle) : t.draftTitle}
          </label>
          {creation.parent && (
            <p className="mt-1 truncate text-[11px] text-ink-soft" title={creation.parent}>
              {t.folderLocation}：{creation.parent}
            </p>
          )}
          <div className="mt-1 flex h-8 items-center rounded-sm border border-line bg-bg text-[13px] text-ink">
            <input
              id={draftId}
              autoFocus
              value={creation.title}
              disabled={busy}
              onChange={(event) => setCreation({ ...creation, title: event.target.value })}
              className="h-full min-w-0 flex-1 rounded-sm px-2"
            />
            {creation.kind === "file" && !/\.md$/i.test(creation.title.trim()) && (
              <span aria-hidden="true" className="pr-2 text-ink-faint">
                {t.markdownSuffix}
              </span>
            )}
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCreation(null);
                setError("");
              }}
              className="h-7 rounded-sm px-2 text-[12px] text-ink-soft hover:bg-row-hover"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={busy || !creation.title.trim()}
              className="h-7 rounded-sm bg-accent px-3 text-[12px] text-white disabled:opacity-50"
            >
              {t.confirmCreate}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="px-[9px] py-2 text-[12px] text-danger">
          {error}
        </p>
      )}
      {entryView ? (
        <div id={categoriesId} hidden={!rootOpen} className="space-y-1 px-1.5 pt-1">
          {uncategorized > 0 && (
            <button type="button" onClick={() => entryView.onSelect(null)}
              aria-current={entryView.active && entryView.directory === null ? "true" : undefined}
              className={`flex h-9 w-full items-center gap-2.5 rounded-md border px-2.5 text-left text-[12px] ${entryView.active && entryView.directory === null ? "border-line bg-bg-muted" : "border-transparent hover:bg-row-hover"}`}>
              <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-md bg-bg-muted">
                <span className="size-[7px] rounded-full bg-ink-faint" />
              </span>
              <span className="flex-1 font-medium">{zhCN.before.uncategorized}</span>
              <span className="text-ink-soft tabular-nums">{uncategorized}</span>
            </button>
          )}
          {renderCategories(folder.directory)}
        </div>
      ) : rootOpen &&
        (renderChildren(folder.directory, 0) ?? (
          <p className="px-6 py-1 text-[12px] text-ink-faint">{t.empty}</p>
        ))}

      {contextMenu && !readOnly && (
        <FileAreaContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          trigger={contextMenu.trigger}
          label={t.contextMenu}
          actions={menuActions(contextMenu.target)}
          onClose={() => setContextMenu(null)}
        />
      )}

      <WorkTrashDialog entries={trash} busy={busy}
        title={trashTarget?.is_dir ? deleteFolderLabel : deleteFileLabel}
        onClose={() => setTrash(null)} onConfirm={() => void submitTrash()} />
    </section>
  );
}

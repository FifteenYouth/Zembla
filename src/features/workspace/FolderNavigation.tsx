import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from "react";
import {
  Archive,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  LayoutGrid,
  Paperclip,
  PenLine,
  Plus,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { listWorkFolders, type WorkFolder, type WorkFolderId } from "../../ipc/client";
import { ActivityRailView } from "../tree/ActivityRail";
import { clampSidebarWidth, DEFAULT_SIDEBAR_WIDTH } from "../tree/store";
import type { WorkspaceArea } from "./useWorkspaceFolder";

const t = zhCN.workFolders;
const tt = zhCN.tree;

function VagueIcon() {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
    >
      <path d="M4 5.5h16M8 12h12M12 18.5h8" />
    </svg>
  );
}

const railItems = [
  { id: "manuscript", ...t.areas.manuscript, icon: <BookOpen size={20} strokeWidth={1.5} /> },
  { id: "outline", ...t.areas.outline, icon: <VagueIcon /> },
  { id: "entry", ...t.areas.entry, icon: <Archive size={20} strokeWidth={1.5} /> },
  { id: "material", ...t.areas.material, icon: <Paperclip size={20} strokeWidth={1.5} /> },
  { id: "board", ...t.areas.board, icon: <LayoutGrid size={20} strokeWidth={1.5} /> },
  {
    id: "preference",
    ...t.areas.preference,
    icon: <SlidersHorizontal size={20} strokeWidth={1.5} />,
  },
] as const;

const areaFolders: Record<WorkspaceArea, readonly WorkFolderId[]> = {
  manuscript: ["manuscript"],
  outline: ["outline"],
  entry: ["entry"],
  material: ["material"],
  board: ["guide", "board"],
  preference: [],
};

const sectionIcons = {
  outline: BookOpen,
  manuscript: PenLine,
  entry: Archive,
  material: Paperclip,
  guide: FileText,
  board: LayoutGrid,
};

interface FolderNavigationProps {
  selected: WorkspaceArea;
  onSelect: (folder: WorkspaceArea) => Promise<boolean>;
  activePath: string | null;
  visible: boolean;
  onCollapse: () => void;
  workTitle: string;
  revision: number;
  readOnly: boolean;
  canEditFiles: boolean;
  onOpen: (path: string) => Promise<void>;
  onCreate: (folder: WorkFolderId, title: string) => Promise<void>;
}

function useWorkFolders(revision: number) {
  const [folders, setFolders] = useState<WorkFolder[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    void listWorkFolders().then(
      (next) => {
        if (!current) return;
        setError("");
        setFolders(next);
      },
      (err: unknown) => {
        if (!current) return;
        setError(err instanceof Error ? err.message : t.loadFailed);
      },
    );
    return () => {
      current = false;
    };
  }, [revision, retry]);

  return { folders, error, retry: () => setRetry((n) => n + 1) };
}

export function FolderNavigation({
  selected,
  onSelect,
  activePath,
  visible,
  onCollapse,
  workTitle,
  revision,
  readOnly,
  canEditFiles,
  onOpen,
  onCreate,
}: FolderNavigationProps) {
  const [draftTitle, setDraftTitle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [collapsed, setCollapsed] = useState<Partial<Record<WorkFolderId, boolean>>>({});
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [resizing, setResizing] = useState(false);
  const resizeStart = useRef<{ x: number; width: number } | null>(null);
  const { folders, error, retry } = useWorkFolders(revision);
  const area = t.areas[selected];
  const FileRow = canEditFiles ? "button" : "span";

  function startResize(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeStart.current = { x: event.clientX, width: sidebarWidth };
    setResizing(true);
  }

  function moveResize(event: PointerEvent<HTMLDivElement>) {
    if (!resizeStart.current) return;
    setSidebarWidth(
      clampSidebarWidth(resizeStart.current.width + event.clientX - resizeStart.current.x),
    );
  }

  function finishResize() {
    resizeStart.current = null;
    setResizing(false);
  }

  async function submitDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draftTitle?.trim();
    if (
      !title ||
      creating ||
      readOnly ||
      !canEditFiles ||
      (selected !== "outline" && selected !== "manuscript")
    )
      return;
    setCreating(true);
    setCreateError("");
    try {
      await onCreate(selected, title);
      setDraftTitle(null);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t.createFailed);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="relative flex h-full shrink-0">
      <ActivityRailView
        items={railItems}
        selected={selected}
        disabled={creating}
        onSelect={(id) => {
          void onSelect(id).then((changed) => {
            if (!changed) return;
            setDraftTitle(null);
            setCreateError("");
          });
        }}
      />
      <aside
        aria-label={area.en}
        aria-hidden={!visible}
        style={{ width: visible ? sidebarWidth : 0 }}
        className={`h-full overflow-hidden bg-panel ${resizing ? "" : "transition-[width] duration-160 ease-out motion-reduce:transition-none"} ${visible ? "border-r border-line" : "border-r-0"}`}
      >
        <div className="flex h-full flex-col" style={{ width: sidebarWidth }} hidden={!visible}>
          <div className="shrink-0 px-[19px] pt-[22px] pb-[14px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold tracking-[0.17em] text-ink-faint select-none">
                {tt.navEyebrow}
              </span>
              <button
                type="button"
                title={tt.collapseSidebar}
                aria-label={tt.collapseSidebar}
                onClick={onCollapse}
                className="flex h-6 w-6 items-center justify-center rounded-[5px] text-ink-faint hover:bg-bg-muted/70 hover:text-ink"
              >
                <ChevronLeft size={15} strokeWidth={1.5} />
              </button>
            </div>
            <div className="mt-1.5 mb-[15px] flex items-baseline gap-2.5">
              <h1 className="font-[family-name:var(--font-serif)] text-[23px] leading-tight font-semibold tracking-[0.01em] text-ink">
                {area.en}
              </h1>
              <span className="text-[12.5px] text-ink-soft">{area.cn}</span>
            </div>
            <div className="flex h-9 items-center gap-2 rounded-[7px] border border-line bg-row-hover px-2.5 text-[12.5px] text-ink-soft">
              <Search size={14} strokeWidth={1.5} className="shrink-0" />
              <span>{tt.searchPlaceholder}</span>
              <kbd className="ml-auto font-[family-name:var(--font-sans)] text-[11px] text-ink-faint">
                {tt.searchShortcut}
              </kbd>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2.5 pb-5">
            {selected !== "preference" &&
              (error ? (
                <div className="px-2 py-2 text-[12px] text-danger">
                  <p role="alert">{error}</p>
                  <button
                    type="button"
                    className="mt-1 rounded-sm border border-line bg-bg px-2 py-0.5 text-ink hover:bg-bg-muted"
                    onClick={retry}
                  >
                    {t.retry}
                  </button>
                </div>
              ) : !folders ? (
                <p className="px-2 py-2 text-[12px] text-ink-faint">{t.loading}</p>
              ) : (
                areaFolders[selected].map((id) => {
                  const files = folders.find((folder) => folder.id === id)?.files ?? [];
                  const Icon = sectionIcons[id];
                  const Chevron = collapsed[id] ? ChevronRight : ChevronDown;
                  return (
                    <section key={id} className="mb-3" aria-label={t.folders[id]}>
                      <div className="group/sec flex h-9 items-center justify-between rounded-sm px-[9px] text-[13px] font-semibold text-ink-soft hover:bg-row-hover/70 hover:text-ink">
                        <button
                          type="button"
                          aria-expanded={!collapsed[id]}
                          onClick={() =>
                            setCollapsed((current) => ({ ...current, [id]: !current[id] }))
                          }
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <Chevron size={12} strokeWidth={1.5} className="text-ink-faint" />
                          <Icon size={14} strokeWidth={1.5} className="shrink-0" />
                          <span>{t.folders[id]}</span>
                        </button>
                        {canEditFiles && !readOnly && (
                          <button
                            type="button"
                            title={t.create}
                            aria-label={t.create}
                            onClick={() => {
                              setCollapsed((current) => ({ ...current, [id]: false }));
                              setDraftTitle("");
                            }}
                            className="flex h-5 w-5 items-center justify-center rounded-sm text-ink-faint opacity-0 transition-opacity group-focus-within/sec:opacity-100 group-hover/sec:opacity-100 hover:bg-bg-muted hover:text-ink"
                          >
                            <Plus size={13} strokeWidth={1.6} />
                          </button>
                        )}
                        {files.length > 0 && (
                          <span className="ml-1 font-normal text-ink-faint tabular-nums">
                            {files.length}
                          </span>
                        )}
                      </div>
                      {canEditFiles && !readOnly && draftTitle !== null && (
                        <form
                          className="px-[9px] py-2"
                          onSubmit={(event) => void submitDraft(event)}
                        >
                          <label htmlFor="draft-title" className="block text-[12px] text-ink-soft">
                            {t.draftTitle}
                          </label>
                          <input
                            id="draft-title"
                            value={draftTitle}
                            disabled={creating}
                            onChange={(event) => setDraftTitle(event.target.value)}
                            className="mt-1 h-8 w-full rounded-sm border border-line bg-bg px-2 text-[13px] text-ink"
                          />
                          {createError && (
                            <p role="alert" className="mt-2 text-[12px] text-danger">
                              {createError}
                            </p>
                          )}
                          <div className="mt-2 flex justify-end gap-2">
                            <button
                              type="button"
                              disabled={creating}
                              onClick={() => {
                                setDraftTitle(null);
                                setCreateError("");
                              }}
                              className="h-7 rounded-sm px-2 text-[12px] text-ink-soft hover:bg-row-hover"
                            >
                              {t.cancel}
                            </button>
                            <button
                              type="submit"
                              disabled={creating || !draftTitle.trim()}
                              className="h-7 rounded-sm bg-accent px-3 text-[12px] text-white disabled:opacity-50"
                            >
                              {t.confirmCreate}
                            </button>
                          </div>
                        </form>
                      )}
                      {!collapsed[id] &&
                        (files.length === 0 ? (
                          <p className="px-6 py-1 text-[12px] text-ink-faint">{t.empty}</p>
                        ) : (
                          <ul aria-label={t.folders[id]} className="m-0 list-none p-0 pt-0.5">
                            {files.map((path) => (
                              <li key={path} title={path}>
                                <FileRow
                                  type={canEditFiles ? "button" : undefined}
                                  aria-label={canEditFiles ? path : undefined}
                                  aria-current={path === activePath ? "true" : undefined}
                                  onClick={canEditFiles ? () => void onOpen(path) : undefined}
                                  className={`relative flex min-h-[34px] w-full items-center gap-1.5 rounded-sm pr-2 pl-[27px] text-left text-[13px] ${path === activePath ? "bg-accent-soft font-semibold text-ink before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-[2px] before:rounded-full before:bg-accent" : "text-ink"} ${canEditFiles && path !== activePath ? "hover:bg-row-hover" : ""}`}
                                >
                                  <FileText
                                    aria-hidden="true"
                                    size={14}
                                    strokeWidth={1.5}
                                    className="shrink-0"
                                  />
                                  <span className="min-w-0 break-all py-1">
                                    {path.slice(path.lastIndexOf("/") + 1)}
                                    {path.indexOf("/") !== path.lastIndexOf("/") && (
                                      <span className="block text-[11px] text-ink-soft">
                                        {path.slice(path.indexOf("/") + 1, path.lastIndexOf("/"))}
                                      </span>
                                    )}
                                  </span>
                                </FileRow>
                              </li>
                            ))}
                          </ul>
                        ))}
                    </section>
                  );
                })
              ))}
          </div>
          <div className="shrink-0 border-t border-line px-[19px] py-3 text-[11px] leading-relaxed text-ink-faint">
            <strong className="block text-[12px] font-medium text-ink-soft">{workTitle}</strong>
            {tt.navFoot}
          </div>
        </div>
      </aside>
      {visible && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={tt.resizeSidebar}
          onPointerDown={startResize}
          onPointerMove={moveResize}
          onLostPointerCapture={finishResize}
          className="absolute top-0 right-0 z-10 h-full w-[6px] translate-x-1/2 cursor-col-resize touch-none"
        />
      )}
    </div>
  );
}

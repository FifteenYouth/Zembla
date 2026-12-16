import { useRef, useState, type PointerEvent } from "react";
import {
  Archive,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  LayoutGrid,
  Paperclip,
  PenLine,
  SlidersHorizontal,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFileEntry, WorkFolderId } from "../../ipc/client";
import { ForgeSidebar } from "../forge/ForgeSidebar";
import { PreferenceSidebar } from "../preference/PreferenceSidebar";
import { SkillTreeSidebar } from "../skills/SkillTreeSidebar";
import { ActivityRailView } from "../tree/ActivityRail";
import { clampSidebarWidth, DEFAULT_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from "../tree/store";
import type { WorkspaceArea, WorkspaceView } from "./useWorkspaceFolder";
import type { useWorkFolders } from "./use-work-folders";
import { WritingFileTree } from "./writing-file-tree";
import { MaterialShelf } from "./material-shelf";
import { HomeFileTree } from "./home-file-tree";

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
  { id: "board", ...t.areas.board, icon: <LayoutGrid size={20} strokeWidth={1.5} /> },
  { id: "guide", ...t.areas.guide, icon: <BookMarked size={20} strokeWidth={1.5} /> },
  {
    id: "preference",
    ...t.areas.preference,
    icon: <SlidersHorizontal size={20} strokeWidth={1.5} />,
  },
] as const;

const areaFolders: Record<WorkspaceArea, readonly WorkFolderId[]> = {
  manuscript: ["manuscript"],
  outline: ["outline"],
  entry: ["entry", "material"],
  material: ["entry", "material"],
  board: ["board"],
  guide: ["guide"],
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
  workId: string;
  selected: WorkspaceView;
  onSelect: (folder: WorkspaceView) => Promise<boolean>;
  onJumpToSkill: (skillId?: string) => void;
  onJumpToPreference: () => void;
  activePath: string | null;
  visible: boolean;
  onCollapse: () => void;
  workTitle: string;
  folderState: ReturnType<typeof useWorkFolders>;
  readOnly: boolean;
  canEditFiles: boolean;
  entryDirectory: string | null;
  onSelectEntryDirectory: (directory: string | null) => void;
  onCreateEntry: (directory: string | null) => void;
  materialShelf: string | null;
  onSelectMaterialShelf: (shelf: string | null) => void;
  onOpen: (path: string) => Promise<void>;
  onCreate: (folder: WorkFolderId, title: string, parent: string | null) => Promise<void>;
  onCreateFolder: (folder: WorkFolderId, title: string, parent: string | null) => Promise<void>;
  onTrash: (folder: WorkFolderId, path: string, entries: WorkFileEntry[]) => Promise<void>;
  onAskAtlas?: (prompt: string) => void;
}

export function FolderNavigation({
  workId,
  selected,
  onSelect,
  onJumpToSkill,
  onJumpToPreference,
  activePath,
  visible,
  onCollapse,
  workTitle,
  folderState,
  readOnly,
  canEditFiles,
  entryDirectory,
  onSelectEntryDirectory,
  onCreateEntry,
  materialShelf,
  onSelectMaterialShelf,
  onOpen,
  onCreate,
  onCreateFolder,
  onTrash,
  onAskAtlas,
}: FolderNavigationProps) {
  const [collapsed, setCollapsed] = useState<Partial<Record<WorkFolderId, boolean>>>({});
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_SIDEBAR_WIDTH);
  const [resizing, setResizing] = useState(false);
  const resizeStart = useRef<{ x: number; width: number } | null>(null);
  const { folders, error, retry } = folderState;
  const inBefore = selected === "entry" || selected === "material";
  const area = t.areas[inBefore ? "entry" : selected];
  const railSelection = selected === "home" ? null : inBefore ? "entry" : selected;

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

  return (
    <div className="relative flex h-full shrink-0">
      <ActivityRailView
        items={railItems}
        selected={railSelection}
        onSelect={(id) => void onSelect(id)}
      />
      <aside
        aria-label={area.en}
        aria-hidden={!visible}
        inert={!visible}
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
            <div className="mt-1.5 mb-1 flex items-baseline gap-2.5">
              <h1 className="font-[family-name:var(--font-serif)] text-[23px] leading-tight font-semibold tracking-[0.01em] text-ink">
                {area.en}
              </h1>
              <span className="text-[12.5px] text-ink-soft">{inBefore ? tt.tabMeta.before.cn : area.cn}</span>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2.5 pb-5">
            {selected === "preference" ? (
              <PreferenceSidebar onJumpToSkill={(skillId) => onJumpToSkill(skillId)} />
            ) : selected === "guide" ? (
              <SkillTreeSidebar
                workId={workId}
                readOnly={readOnly}
                onJumpToPreference={onJumpToPreference}
              />
            ) : selected === "board" ? (
              <ForgeSidebar
                workId={workId}
                readOnly={readOnly}
                onAskAtlas={onAskAtlas ?? (() => {})}
              />
            ) : (
              error ? (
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
              ) : selected === "home" ? (
                <HomeFileTree folders={folders} onOpen={onOpen} />
              ) : (
                areaFolders[selected].map((id) => {
                  const folder = folders.find((folder) => folder.id === id);
                  if (id === "material") {
                    return folder && <MaterialShelf key={id} folder={folder}
                      selection={materialShelf} active={selected === "material"} onSelect={onSelectMaterialShelf} />;
                  }
                  if (folder && (canEditFiles || id === "entry")) {
                    return (
                      <WritingFileTree
                        key={id}
                        folder={folder}
                        activePath={activePath}
                        readOnly={readOnly}
                        onOpen={onOpen}
                        onCreateFile={(title, parent) => onCreate(id, title, parent)}
                        onCreateFolder={(title, parent) => onCreateFolder(id, title, parent)}
                        onTrash={(path, entries) => onTrash(id, path, entries)}
                        {...(id === "entry" ? {
                          entryView: {
                            directory: entryDirectory,
                            active: selected === "entry",
                            onSelect: onSelectEntryDirectory,
                            onCreate: onCreateEntry,
                          },
                        } : {})}
                      />
                    );
                  }
                  const files = folder?.files ?? [];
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
                        {files.length > 0 && (
                          <span className="ml-1 font-normal text-ink-faint tabular-nums">
                            {files.length}
                          </span>
                        )}
                      </div>
                      {!collapsed[id] &&
                        (files.length === 0 ? (
                          <p className="px-6 py-1 text-[12px] text-ink-faint">{t.empty}</p>
                        ) : (
                          <ul aria-label={t.folders[id]} className="m-0 list-none p-0 pt-0.5">
                            {files.map((path) => (
                              <li key={path} title={path}>
                                <span className="flex min-h-[34px] w-full items-center gap-1.5 pr-2 pl-[27px] text-left text-[13px] text-ink">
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
                                </span>
                              </li>
                            ))}
                          </ul>
                        ))}
                    </section>
                  );
                })
              )
            )}
          </div>
          <div className="shrink-0 border-t border-line px-[19px] py-3 text-[11px] leading-relaxed text-ink-faint">
            <strong title={workTitle} className="block truncate text-[12px] font-medium text-ink-soft">{workTitle}</strong>
          </div>
        </div>
      </aside>
      {visible && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={tt.resizeSidebar}
          tabIndex={0}
          aria-valuenow={sidebarWidth}
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            setSidebarWidth(clampSidebarWidth(sidebarWidth + (event.key === "ArrowLeft" ? -10 : 10)));
          }}
          onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
          onPointerDown={startResize}
          onPointerMove={moveResize}
          onLostPointerCapture={finishResize}
          className="absolute top-0 right-0 z-10 h-full w-[6px] translate-x-1/2 cursor-col-resize touch-none hover:bg-accent/20 focus-visible:bg-accent/25 focus-visible:outline-offset-[-2px]"
        />
      )}
    </div>
  );
}

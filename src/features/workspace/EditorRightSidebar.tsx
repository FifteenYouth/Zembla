import { useState, type ReactNode } from "react";
import {
  AtSign,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  FileText,
  Layers,
  Search,
  Sparkles,
  Terminal,
  Users,
  Waypoints,
  X,
} from "lucide-react";
import { ForgeInspector } from "../forge/forge-inspector";
import { useDraggableFloat } from "../harness/use-draggable-float";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { FileAreaContextMenu } from "./file-area-context-menu";
import { entryName } from "./file-tree-paths";

const t = zhCN.studio;
const tc = t.contextMenu;
const td = zhCN.desk;
const tr = zhCN.harness.r3;

/** 右侧悬浮工具栏材质开关：改回 `"frosted"` 即可一键恢复原微雾毛玻璃样式。 */
export const EDITOR_RAIL_SURFACE: "liquid-glass" | "frosted" = "liquid-glass";

export type EditorRightSlot = "assistant" | "resources" | "forge";

export function EditorRightSidebar({
  workId,
  hasWork,
  files,
  readOnly = false,
  ask,
  slot,
  open,
  select,
  close,
  folders,
  openFile,
  onReferenceFile,
  searchOpen,
  terminalOpen,
  onToggleSearch,
  onQuickOpen,
  onOpenStaffing,
  onOpenCollab,
  onToggleTerminal,
  children,
}: {
  workId: string;
  hasWork: boolean;
  files: string[];
  readOnly?: boolean;
  ask: (text: string) => void;
  slot: EditorRightSlot;
  open: boolean;
  select: (slot: EditorRightSlot) => void;
  close: () => void;
  folders: WorkFolder[] | null;
  openFile: (path: string) => void;
  onReferenceFile?: (path: string) => void;
  searchOpen: boolean;
  terminalOpen: boolean;
  onToggleSearch: () => void;
  onQuickOpen: () => void;
  onOpenStaffing: () => void;
  onOpenCollab: () => void;
  onToggleTerminal: () => void;
  children: ReactNode;
}) {
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement; path: string }>();
  const { cardRef, dragging, transformStyle, handleProps } = useDraggableFloat({
    enabled: open,
    wholeSurface: slot === "assistant",
    padding: 12,
  });
  const resources = folders?.filter(
    (f) => f.id === "entry" || f.id === "material" || f.id === "guide",
  );
  const isAssistant = slot === "assistant";

  return (
    <>
      {open && (
        <section
          ref={cardRef}
          className={
            isAssistant
              ? "editor-dock detached wb-assistant-popup"
              : "editor-dock detached wb-float-card wb-tool-popup"
          }
          data-editor-right-sidebar=""
          data-popup-slot={slot}
          data-rail-collapsed={railCollapsed ? "true" : "false"}
          data-dragging={dragging ? "true" : "false"}
          style={transformStyle}
          {...(isAssistant ? handleProps : {})}
        >
          {!isAssistant && (
            <header className="wb-float-head" title={tr.dragHint} {...handleProps}>
              <span className="wb-float-grip" aria-hidden="true" />
              <div className="wb-float-title-group">
                <div className="wb-float-title">{t[slot]}</div>
                <div className="wb-float-subtitle">{t.floatDesc}</div>
              </div>
              <div className="wb-float-actions" data-no-drag="">
                <button
                  type="button"
                  className="wb-icon-btn"
                  aria-label={t.closePanel}
                  title={t.closePanel}
                  onClick={close}
                >
                  <X size={15} />
                </button>
              </div>
            </header>
          )}

          {slot === "resources" && (
            <div className="studio-list resources wb-float-body">
              {resources?.map((folder) => (
                <details open key={folder.id}>
                  <summary>
                    {folder.directory}
                    <small>{folder.files.length}</small>
                  </summary>
                  {folder.files.length ? (
                    folder.files.map((path) => (
                      <button
                        key={path}
                        type="button"
                        title={path}
                        onClick={() => openFile(path)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setMenu({ x: e.clientX, y: e.clientY, trigger: e.currentTarget, path });
                        }}
                      >
                        <FileText />
                        <span>{entryName(path)}</span>
                      </button>
                    ))
                  ) : (
                    <p>{t.explorerEmpty}</p>
                  )}
                </details>
              ))}
              {!resources?.length && <p>{t.noResources}</p>}
            </div>
          )}

          {slot === "forge" && hasWork && (
            <div className="wb-float-body">
              <ForgeInspector
                readOnly={readOnly}
                workId={workId}
                files={files}
                ask={ask}
                openFile={openFile}
              />
            </div>
          )}

          {isAssistant && <div className="assistant-host wb-assistant-popup-body">{children}</div>}
        </section>
      )}

      <nav
        className="right-rail wb-pill-dock"
        data-collapsed={railCollapsed ? "true" : "false"}
        data-rail-surface={EDITOR_RAIL_SURFACE}
        aria-label={tr.railAria}
        data-workbench-rail=""
      >
        {EDITOR_RAIL_SURFACE === "liquid-glass" && (
          <svg className="wb-liquid-svg-defs" aria-hidden="true" focusable="false">
            <defs>
              <filter
                id="zembla-liquid-glass-refract"
                x="-10%"
                y="-10%"
                width="120%"
                height="120%"
                colorInterpolationFilters="sRGB"
              >
                <feTurbulence
                  type="fractalNoise"
                  baseFrequency="0.012 0.032"
                  numOctaves="2"
                  seed="7"
                  result="noise"
                />
                <feGaussianBlur in="noise" stdDeviation="2.4" result="smooth" />
                <feDisplacementMap
                  in="SourceGraphic"
                  in2="smooth"
                  scale="14"
                  xChannelSelector="R"
                  yChannelSelector="G"
                />
              </filter>
            </defs>
          </svg>
        )}
        <div className="wb-pill-dock-body" aria-hidden={railCollapsed}>
          <div className="wb-pill-rail">
            <div className="wb-pill-scroll">
              <button
                type="button"
                className="wb-pill-btn"
                title={t.resources}
                aria-label={t.resources}
                aria-pressed={open && slot === "resources"}
                disabled={!hasWork}
                onClick={() => select("resources")}
              >
                <BookOpen />
              </button>
              <button
                type="button"
                className="wb-pill-btn"
                title={t.forge}
                aria-label={t.forge}
                aria-pressed={open && slot === "forge"}
                disabled={!hasWork}
                onClick={() => select("forge")}
              >
                <Layers />
              </button>
              <button
                type="button"
                className="wb-pill-btn"
                title={td.searchAll}
                aria-label={td.searchAll}
                aria-pressed={searchOpen}
                disabled={!hasWork}
                onClick={onToggleSearch}
              >
                <Search />
              </button>
              <button
                type="button"
                className="wb-pill-btn"
                title={t.search}
                aria-label={t.search}
                disabled={!hasWork}
                onClick={onQuickOpen}
              >
                <Compass />
              </button>

              <span className="wb-pill-sep" aria-hidden="true" />

              <button
                type="button"
                className="wb-pill-btn"
                title={tr.openStaffing}
                aria-label={tr.openStaffing}
                disabled={!hasWork}
                onClick={onOpenStaffing}
              >
                <Waypoints />
              </button>
              <button
                type="button"
                className="wb-pill-btn"
                title={td.find}
                aria-label={td.find}
                onClick={onOpenCollab}
              >
                <Users />
              </button>
              <button
                type="button"
                className="wb-pill-btn"
                title={td.terminal}
                aria-label={td.terminal}
                aria-pressed={terminalOpen}
                disabled={!hasWork}
                onClick={onToggleTerminal}
              >
                <Terminal />
              </button>
            </div>
          </div>

          <button
            type="button"
            className="wb-pill-fab"
            title={t.assistant}
            aria-label={t.assistant}
            aria-pressed={open && slot === "assistant"}
            onClick={() => select("assistant")}
          >
            <Sparkles />
          </button>
        </div>

        <button
          type="button"
          className="wb-pill-edge-toggle"
          data-rail-toggle=""
          aria-expanded={!railCollapsed}
          aria-label={railCollapsed ? tr.expandRail : tr.collapseRail}
          title={railCollapsed ? tr.expandRail : tr.collapseRail}
          onClick={() => setRailCollapsed((v) => !v)}
        >
          {railCollapsed ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
        </button>
      </nav>

      {menu && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={tc.resourceMenu}
          onClose={() => setMenu(undefined)}
          actions={[
            {
              label: tc.openFile,
              Icon: FileText,
              run: () => openFile(menu.path),
            },
            ...(onReferenceFile && !readOnly
              ? [
                  {
                    label: tc.referenceInAgent,
                    Icon: AtSign,
                    run: () => onReferenceFile(menu.path),
                  },
                ]
              : []),
            {
              label: tc.copyPath,
              Icon: Copy,
              run: () => {
                void navigator.clipboard?.writeText(menu.path).catch(() => {});
              },
            },
          ]}
        />
      )}
    </>
  );
}

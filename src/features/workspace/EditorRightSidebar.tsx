import { useRef, useState, type ReactNode } from "react";
import {
  AtSign,
  BookOpen,
  Copy,
  ExternalLink,
  FileText,
  PanelRight,
  PanelsTopLeft,
  Sparkles,
  X,
} from "lucide-react";
import { ForgeInspector } from "../forge/forge-inspector";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkFolder } from "../../ipc/client";
import { FileAreaContextMenu } from "./file-area-context-menu";
import { entryName } from "./file-tree-paths";

const t = zhCN.studio;
const tc = t.contextMenu;
export type EditorRightSlot = "assistant" | "resources" | "forge";

export function EditorRightSidebar({
  workId,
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
  children,
}: {
  workId: string;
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
  children: ReactNode;
}) {
  const [floating, setFloating] = useState(false);
  const [pos, setPos] = useState({ x: 240, y: 72 });
  const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement; path: string }>();
  const drag = useRef<{ x: number; y: number } | null>(null);
  const detached = floating && open;
  const resources = folders?.filter(
    (f) => f.id === "entry" || f.id === "material" || f.id === "guide",
  );
  return (
    <>
      <section
        className={detached ? "editor-dock liquid-float detached" : "editor-dock"}
        data-editor-right-sidebar=""
        hidden={!open}
        style={
          detached
            ? {
                left: `min(${pos.x}px, 100% - var(--dock-size))`,
                top: `min(${pos.y}px, 100% - min(590px, 78%))`,
              }
            : undefined
        }
      >
        {
          <header
            className={
              slot === "assistant" && !detached ? "dock-title wb-dock-actions" : "dock-title"
            }
            onPointerDown={(e) => {
              if (!detached || e.button !== 0 || (e.target as Element).closest("button,select"))
                return;
              const rect = e.currentTarget.getBoundingClientRect();
              drag.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const dock = e.currentTarget.parentElement;
              const box = dock?.offsetParent?.getBoundingClientRect();
              if (box && dock)
                setPos({
                  x: Math.max(
                    0,
                    Math.min(box.width - dock.offsetWidth, e.clientX - drag.current.x - box.left),
                  ),
                  y: Math.max(
                    0,
                    Math.min(box.height - dock.offsetHeight, e.clientY - drag.current.y - box.top),
                  ),
                });
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
          >
            {(slot !== "assistant" || detached) && (
              <div className="dock-title-copy">
                <strong>{t[slot]}</strong>
              </div>
            )}
            {detached && <small>{t.floatDesc}</small>}
            <button
              aria-label={detached ? t.toggleRightSidebar : t.detachFloat}
              title={detached ? t.toggleRightSidebar : t.detachFloat}
              onClick={() => {
                if (!open) select(slot);
                setFloating(!floating);
              }}
            >
              {detached ? <PanelRight /> : <ExternalLink />}
            </button>
            <button aria-label={t.closePanel} title={t.closePanel} onClick={close}>
              <X />
            </button>
          </header>
        }
        {slot === "resources" && (
          <div className="studio-list resources">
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
        {open && slot === "forge" && (
          <ForgeInspector
            readOnly={readOnly}
            workId={workId}
            files={files}
            ask={ask}
            openFile={openFile}
          />
        )}
        <div className="assistant-host" hidden={slot !== "assistant"}>
          {children}
        </div>
      </section>
      {
        <nav className="studio-rail right-rail" aria-label="工作区侧栏" data-workbench-rail="">
          <button
            title={t.assistant}
            aria-label={t.assistant}
            aria-pressed={open && slot === "assistant"}
            onClick={() => select("assistant")}
          >
            <Sparkles />
          </button>
          <button
            title={t.resources}
            aria-label={t.resources}
            aria-pressed={open && slot === "resources"}
            onClick={() => select("resources")}
          >
            <BookOpen />
          </button>
          <button
            title={t.forge}
            aria-label={t.forge}
            aria-pressed={open && slot === "forge"}
            onClick={() => select("forge")}
          >
            <PanelsTopLeft />
          </button>
        </nav>
      }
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

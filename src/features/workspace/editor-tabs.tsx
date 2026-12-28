import { useEffect, useRef, useState } from "react";
import { AtSign, Copy, FileText, X, XCircle } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { FileAreaContextMenu, type MenuAction } from "./file-area-context-menu";
import { entryName } from "./file-tree-paths";

const t = zhCN.studio;
const tc = t.contextMenu;

export function EditorTabs({
  paths,
  active,
  dirty,
  readOnly = false,
  open,
  close,
  closeOthers,
  closeRight,
  closeAll,
  onReferenceFile,
}: {
  paths: string[];
  active: string;
  dirty: boolean;
  readOnly?: boolean;
  open: (path: string) => void;
  close: (path: string) => void;
  closeOthers?: (path: string) => void;
  closeRight?: (path: string) => void;
  closeAll?: () => void;
  onReferenceFile?: (path: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement; path: string }>();

  useEffect(() => {
    list.current
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active, paths]);

  function buildActions(targetPath: string): MenuAction[] {
    const idx = paths.indexOf(targetPath);
    const hasOthers = paths.length > 1;
    const hasRight = idx >= 0 && idx < paths.length - 1;
    const actions: MenuAction[] = [
      {
        label: tc.closeTab,
        Icon: X,
        shortcut: "Ctrl+W",
        run: () => close(targetPath),
      },
    ];
    if (closeOthers) {
      actions.push({
        label: tc.closeOtherTabs,
        Icon: XCircle,
        disabled: !hasOthers,
        run: () => closeOthers(targetPath),
      });
    }
    if (closeRight) {
      actions.push({
        label: tc.closeRightTabs,
        Icon: XCircle,
        disabled: !hasRight,
        run: () => closeRight(targetPath),
      });
    }
    if (closeAll) {
      actions.push({
        label: tc.closeAllTabs,
        Icon: XCircle,
        run: closeAll,
      });
    }
    if (onReferenceFile && !readOnly) {
      actions.push({
        label: tc.referenceInAgent,
        Icon: AtSign,
        divider: true,
        run: () => onReferenceFile(targetPath),
      });
    }
    actions.push({
      label: tc.copyPath,
      Icon: Copy,
      divider: !(onReferenceFile && !readOnly),
      run: () => {
        void navigator.clipboard?.writeText(targetPath).catch(() => {});
      },
    });
    return actions;
  }

  return (
    <>
      <div
        role="tablist"
        aria-label={t.tabs}
        ref={list}
        className="editor-tabs"
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {paths.map((path) => (
          <div
            key={path}
            data-active={path === active}
            onAuxClick={(e) => {
              if (e.button === 1) close(path);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ x: e.clientX, y: e.clientY, trigger: e.currentTarget, path });
            }}
          >
            <button
              role="tab"
              aria-selected={path === active}
              title={path}
              onClick={() => open(path)}
            >
              <FileText />
              <span>{entryName(path)}</span>
            </button>
            <button
              className="tab-close"
              data-dirty={dirty && path === active}
              title={t.closeEditor}
              aria-label={t.closeTab(entryName(path))}
              onClick={() => close(path)}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      {menu && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={tc.tabMenu}
          onClose={() => setMenu(undefined)}
          actions={buildActions(menu.path)}
        />
      )}
    </>
  );
}

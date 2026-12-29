import { useState } from "react";
import { AtSign, CodeXml, Copy, PenLine, Replace, Save, Search } from "lucide-react";
import { FileAreaContextMenu, type MenuAction } from "../workspace/file-area-context-menu";
import { assistantPickerEvent } from "../harness/interaction-state";
import { zhCN } from "../../i18n/zh-CN";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { AnnotationsPanel } from "./AnnotationsPanel";
import { EditEditor } from "./EditEditor";
import { PropertiesBar } from "./PropertiesBar";
import { SourceEditor } from "./SourceEditor";
import { getEditorContextSnapshot, isMarkdownPath, useEditorStore } from "./store";

const t = zhCN.editor;
const tc = zhCN.studio.contextMenu;

/**
 * 编辑器主容器：统一承载编码/外部修改提示、共享文档属性条、审稿批注与三选项冲突对话框，
 * 并按当前模式互斥挂载 EditEditor（Milkdown）或 SourceEditor（CodeMirror 6）。
 */
export function EditorPane({
  workId = null,
  area = "manuscript",
  mentionArea = area,
}: {
  workId?: string | null;
  area?: WorkspaceArea;
  mentionArea?: WorkspaceArea;
}) {
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    trigger: HTMLElement;
    snapshot: ReturnType<typeof getEditorContextSnapshot>;
  }>();
  const activePath = useEditorStore((s) => s.activePath);
  const initialContent = useEditorStore((s) => s.initialContent);
  const transitionSnapshot = useEditorStore((s) => s.transitionSnapshot);
  const frontmatter = useEditorStore((s) => s.frontmatter);
  const loadSeq = useEditorStore((s) => s.loadSeq);
  const loading = useEditorStore((s) => s.loading);
  const encoding = useEditorStore((s) => s.encoding);
  const fileReadOnly = useEditorStore((s) => s.fileReadOnly);
  const workReadOnly = useEditorStore((s) => s.workReadOnly);
  const converting = useEditorStore((s) => s.converting);
  const error = useEditorStore((s) => s.error);
  const conflictMessage = useEditorStore((s) => s.conflictMessage);
  const resolvingConflict = useEditorStore((s) => s.resolvingConflict);
  const externalNotice = useEditorStore((s) => s.externalNotice);
  const editorMode = useEditorStore((s) => s.editorMode);
  const paragraphIndent = useEditorStore((s) => s.paragraphIndent);

  const updateStatusField = useEditorStore((s) => s.updateStatusField);
  const convertCurrentToUtf8 = useEditorStore((s) => s.convertCurrentToUtf8);
  const resolveConflict = useEditorStore((s) => s.resolveConflict);
  const dismissExternalNotice = useEditorStore((s) => s.dismissExternalNotice);
  const revealLine = useEditorStore((s) => s.revealLine);
  const openFindBar = useEditorStore((s) => s.openFindBar);
  const toggleEditorMode = useEditorStore((s) => s.toggleEditorMode);
  const saveCurrent = useEditorStore((s) => s.saveCurrent);

  const isReadOnly = fileReadOnly || workReadOnly || initialContent === null;
  const hasPropertiesHeader = Boolean(frontmatter && frontmatter.status !== "none");
  const isLegacyEncoding = fileReadOnly && encoding !== "UTF-8" && initialContent !== null;
  const isUnknownBinary = fileReadOnly && initialContent === null;

  const canUseEditMode = isMarkdownPath(activePath) && !isUnknownBinary;
  const effectiveMode = canUseEditMode ? editorMode : "source";

  function buildEditorMenuActions(
    snapshot: ReturnType<typeof getEditorContextSnapshot>,
  ): MenuAction[] {
    const hasSelection = Boolean(snapshot.selection_text?.trim());
    const actions: MenuAction[] = [];
    if (hasSelection) {
      actions.push(
        {
          label: zhCN.desk.selectionAsk,
          Icon: AtSign,
          disabled: workReadOnly,
          run: () =>
            window.dispatchEvent(
              new CustomEvent(assistantPickerEvent, {
                detail: { area: mentionArea, snapshot },
              }),
            ),
        },
        {
          label: zhCN.agent.mentionSelection,
          Icon: AtSign,
          disabled: workReadOnly,
          run: () =>
            window.dispatchEvent(
              new CustomEvent(assistantPickerEvent, {
                detail: { area: mentionArea, snapshot },
              }),
            ),
        },
        {
          label: zhCN.agent.copySelection,
          Icon: Copy,
          shortcut: "Ctrl+C",
          run: () => {
            const copy = () => document.execCommand("copy");
            if (!navigator.clipboard) copy();
            else void navigator.clipboard.writeText(snapshot.selection_text ?? "").catch(copy);
          },
        },
      );
    } else if (activePath) {
      actions.push(
        {
          label: zhCN.desk.fileAsk,
          Icon: AtSign,
          disabled: workReadOnly,
          run: () =>
            window.dispatchEvent(
              new CustomEvent(assistantPickerEvent, {
                detail: { area: mentionArea, path: activePath },
              }),
            ),
        },
        {
          label: zhCN.agent.mentionFile,
          Icon: AtSign,
          disabled: workReadOnly,
          run: () =>
            window.dispatchEvent(
              new CustomEvent(assistantPickerEvent, {
                detail: { area: mentionArea, path: activePath },
              }),
            ),
        },
        {
          label: tc.copyPath,
          Icon: Copy,
          run: () => {
            void navigator.clipboard?.writeText(activePath).catch(() => {});
          },
        },
      );
    }

    actions.push(
      {
        label: tc.find,
        Icon: Search,
        divider: actions.length > 0,
        shortcut: "Ctrl+F",
        run: () => openFindBar(false),
      },
      {
        label: tc.replace,
        Icon: Replace,
        shortcut: "Ctrl+H",
        run: () => openFindBar(true),
      },
    );

    if (canUseEditMode) {
      actions.push({
        label: effectiveMode === "edit" ? tc.switchToSource : tc.switchToEdit,
        Icon: effectiveMode === "edit" ? CodeXml : PenLine,
        shortcut: "Ctrl+/",
        run: toggleEditorMode,
      });
    }

    actions.push({
      label: tc.saveFile,
      Icon: Save,
      divider: true,
      shortcut: "Ctrl+S",
      disabled: isReadOnly,
      run: () => void saveCurrent("manual"),
    });

    return actions;
  }

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col bg-bg"
      onContextMenuCapture={(event) => {
        if (event.shiftKey || !activePath) return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest("input, textarea, [role=dialog], [data-testid='edit-find-bar']")) return;
        const trigger =
          target.closest<HTMLElement>(".ProseMirror, .cm-content") ?? event.currentTarget;
        const snapshot = getEditorContextSnapshot();
        event.preventDefault();
        event.stopPropagation();
        setMenu({ x: event.clientX, y: event.clientY, trigger, snapshot });
      }}
    >
      {menu && activePath && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={zhCN.agent.selectionMenu}
          onClose={() => setMenu(undefined)}
          actions={buildEditorMenuActions(menu.snapshot)}
        />
      )}
      {isLegacyEncoding && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-accent-soft px-6 py-2 text-[12.5px] text-ink"
        >
          <span>
            {t.encodingPrefix}
            {encoding}
            {t.encodingSuffix}
          </span>
          <button
            type="button"
            disabled={converting || workReadOnly}
            onClick={() => void convertCurrentToUtf8()}
            className="agent-btn-primary agent-btn-sm"
          >
            {converting ? t.converting : t.convertToUtf8}
          </button>
        </div>
      )}

      {isUnknownBinary && !loading && activePath && (
        <div
          role="status"
          className="flex shrink-0 items-center border-b border-line bg-panel px-6 py-2 text-[12.5px] text-ink-soft"
        >
          {t.unknownBinaryNotice}
        </div>
      )}

      {externalNotice && (
        <div
          role="status"
          data-testid="external-change-notice"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-6 py-1.5 text-[12px] text-ink-soft"
        >
          <span className="truncate">{externalNotice}</span>
          <button
            type="button"
            onClick={dismissExternalNotice}
            className="agent-btn-ghost agent-btn-sm"
          >
            {t.dismissNotice}
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="shrink-0 border-b border-line bg-panel px-6 py-2 text-[12px] text-danger"
        >
          {error}
        </div>
      )}

      {loading && (
        <div className="shrink-0 border-b border-line bg-panel px-6 py-1.5 text-[12px] text-ink-faint">
          {t.loading}
        </div>
      )}

      {frontmatter && (
        <PropertiesBar
          key={activePath ?? "none"}
          frontmatter={frontmatter}
          readOnly={isReadOnly}
          onChangeStatus={updateStatusField}
        />
      )}

      {workId && activePath && isMarkdownPath(activePath) && (
        <AnnotationsPanel
          workId={workId}
          area={area}
          activePath={activePath}
          readOnly={isReadOnly}
          onJumpToLine={revealLine}
        />
      )}

      {effectiveMode === "edit" ? (
        <EditEditor
          docKey={String(loadSeq)}
          initialBody={initialContent ?? ""}
          readOnly={isReadOnly}
          hasPropertiesHeader={hasPropertiesHeader}
          paragraphIndent={paragraphIndent}
          transitionSnapshot={transitionSnapshot}
        />
      ) : (
        <SourceEditor hasPropertiesHeader={hasPropertiesHeader} />
      )}

      {conflictMessage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6 backdrop-blur-[3px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="external-conflict-dialog-title"
          data-testid="external-conflict-dialog"
        >
          <div className="studio-dialog m-0 max-w-[480px]">
            <h2 id="external-conflict-dialog-title">{t.conflictTitle}</h2>
            <p className="studio-dialog-desc">{t.conflictDesc}</p>
            {activePath && (
              <p className="studio-dialog-box truncate font-mono text-[11.5px] text-ink-soft">
                {activePath}
              </p>
            )}

            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                disabled={resolvingConflict || workReadOnly}
                onClick={() => void resolveConflict("keep_both")}
                className="flex items-center justify-between rounded-[10px] bg-accent px-3.5 py-2.5 text-left text-[12.5px] text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <span className="font-medium">{t.conflictKeepBoth}</span>
                <span className="text-[11px] text-white/85">{t.conflictKeepBothHint}</span>
              </button>

              <button
                type="button"
                disabled={resolvingConflict || workReadOnly}
                onClick={() => void resolveConflict("keep_editor")}
                className="agent-option flex items-center justify-between px-3.5 py-2.5 text-[12.5px]"
              >
                <span className="font-medium">{t.conflictKeepEditor}</span>
                <span className="text-[11px] text-ink-faint">{t.conflictKeepEditorHint}</span>
              </button>

              <button
                type="button"
                disabled={resolvingConflict}
                onClick={() => void resolveConflict("use_disk")}
                className="agent-option flex items-center justify-between px-3.5 py-2.5 text-[12.5px]"
              >
                <span className="font-medium">{t.conflictUseDisk}</span>
                <span className="text-[11px] text-ink-faint">{t.conflictUseDiskHint}</span>
              </button>
            </div>

            {resolvingConflict && (
              <p className="mt-3 text-[12px] text-ink-faint">{t.conflictResolving}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

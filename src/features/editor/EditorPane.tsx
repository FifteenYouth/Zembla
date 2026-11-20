import { zhCN } from "../../i18n/zh-CN";
import { EditEditor } from "./EditEditor";
import { PropertiesBar } from "./PropertiesBar";
import { SourceEditor } from "./SourceEditor";
import { isMarkdownPath, useEditorStore } from "./store";

const t = zhCN.editor;

/**
 * 编辑器主容器：统一承载编码/冲突横幅、共享文档属性条，
 * 并按当前模式互斥挂载 EditEditor（Milkdown）或 SourceEditor（CodeMirror 6）。
 */
export function EditorPane() {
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
  const editorMode = useEditorStore((s) => s.editorMode);
  const paragraphIndent = useEditorStore((s) => s.paragraphIndent);

  const updateStatusField = useEditorStore((s) => s.updateStatusField);
  const convertCurrentToUtf8 = useEditorStore((s) => s.convertCurrentToUtf8);
  const reloadCurrentFile = useEditorStore((s) => s.reloadCurrentFile);
  const dismissConflict = useEditorStore((s) => s.dismissConflict);

  const isReadOnly = fileReadOnly || workReadOnly || initialContent === null;
  const hasPropertiesHeader = Boolean(frontmatter && frontmatter.status !== "none");
  const isLegacyEncoding = fileReadOnly && encoding !== "UTF-8" && initialContent !== null;
  const isUnknownBinary = fileReadOnly && initialContent === null;

  const canUseEditMode = isMarkdownPath(activePath) && !isUnknownBinary;
  const effectiveMode = canUseEditMode ? editorMode : "source";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-bg">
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
            className="h-7 shrink-0 rounded-sm bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {converting ? t.converting : t.convertToUtf8}
          </button>
        </div>
      )}

      {isUnknownBinary && !loading && activePath && (
        <div
          role="status"
          className="flex shrink-0 items-center border-b border-line bg-bg-subtle px-6 py-2 text-[12.5px] text-ink-soft"
        >
          {t.unknownBinaryNotice}
        </div>
      )}

      {conflictMessage && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-accent-soft px-6 py-2 text-[12.5px] text-ink"
        >
          <span>
            {t.conflictTitle}：{conflictMessage}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={dismissConflict}
              className="h-7 rounded-sm border border-line bg-bg px-2.5 text-[12px] text-ink hover:bg-bg-muted"
            >
              {t.conflictDismiss}
            </button>
            <button
              type="button"
              onClick={() => void reloadCurrentFile()}
              className="h-7 rounded-sm bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90"
            >
              {t.conflictReload}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="shrink-0 border-b border-line bg-bg-subtle px-6 py-2 text-[12px] text-danger"
        >
          {error}
        </div>
      )}

      {loading && (
        <div className="shrink-0 border-b border-line bg-bg-subtle px-6 py-1.5 text-[12px] text-ink-faint">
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

      {effectiveMode === "edit" ? (
        <EditEditor
          docKey={`${activePath ?? ""}:${loadSeq}`}
          initialBody={initialContent ?? ""}
          readOnly={isReadOnly}
          hasPropertiesHeader={hasPropertiesHeader}
          paragraphIndent={paragraphIndent}
          transitionSnapshot={transitionSnapshot}
        />
      ) : (
        <SourceEditor hasPropertiesHeader={hasPropertiesHeader} />
      )}
    </div>
  );
}

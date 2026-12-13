import { zhCN } from "../i18n/zh-CN";
import { useEditorStore } from "../features/editor/store";
import { formatCountNumber } from "../features/editor/wordcount";

const t = zhCN.statusbar;
const te = zhCN.editor;

/** 底部状态栏，高 26px，使用等宽数字避免字数变化时抖动（见 05 第 5 节、07 第 3 节）。 */
export function StatusBar({
  workTitle,
  selectedPath,
}: {
  workTitle?: string | undefined;
  selectedPath?: string | null | undefined;
}) {
  const activePath = useEditorStore((s) => s.activePath);
  const encoding = useEditorStore((s) => s.encoding);
  const hasBom = useEditorStore((s) => s.hasBom);
  const lineEnding = useEditorStore((s) => s.lineEnding);
  const wordCount = useEditorStore((s) => s.wordCount);
  const dirty = useEditorStore((s) => s.dirty);
  const saving = useEditorStore((s) => s.saving);
  const lastSavedAt = useEditorStore((s) => s.lastSavedAt);
  const fileReadOnly = useEditorStore((s) => s.fileReadOnly);
  const workReadOnly = useEditorStore((s) => s.workReadOnly);

  const rightStatus = activePath
    ? saving
      ? te.saving
      : fileReadOnly || workReadOnly
        ? te.readOnlyBadge
        : dirty
          ? te.unsaved
          : lastSavedAt
            ? `${te.savedAtPrefix} ${lastSavedAt}`
            : t.ready
    : t.ready;

  const wordCountText =
    activePath && wordCount !== null
      ? `${formatCountNumber(wordCount.chars)} ${t.wordCountUnit} · ${t.withPunctPrefix} ${formatCountNumber(wordCount.charsWithPunct)}`
      : null;

  const formatBadge = activePath
    ? `${encoding}${hasBom ? ` ${te.bomLabel}` : ""} · ${lineEnding.toUpperCase()}`
    : null;

  return (
    <footer className="flex h-[26px] shrink-0 items-center justify-between gap-4 border-t border-line bg-bg-subtle px-3 text-[11px] text-ink-soft tabular-nums">
      <span title={selectedPath ?? workTitle} className="truncate">
        {workTitle ?? t.noWork}
        {selectedPath ? ` · ${selectedPath}` : ""}
      </span>
      <span className="flex shrink-0 items-center gap-3">
        {wordCountText && (
          <span data-testid="statusbar-wordcount" className="text-ink-soft">
            {wordCountText}
          </span>
        )}
        {formatBadge && <span>{formatBadge}</span>}
        <span>{rightStatus}</span>
      </span>
    </footer>
  );
}

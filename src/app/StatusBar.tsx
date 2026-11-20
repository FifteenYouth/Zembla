import { zhCN } from "../i18n/zh-CN";
import { useEditorStore } from "../features/editor/store";

const t = zhCN.statusbar;
const te = zhCN.editor;

/** 底部状态栏，高 26px。 */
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

  const formatBadge = activePath
    ? `${encoding}${hasBom ? ` ${te.bomLabel}` : ""} · ${lineEnding.toUpperCase()}`
    : null;

  return (
    <footer className="flex h-[26px] shrink-0 items-center justify-between border-t border-line bg-bg-subtle px-3 text-[11px] text-ink-faint tabular-nums">
      <span className="truncate">
        {workTitle ?? t.noWork}
        {selectedPath ? ` · ${selectedPath}` : ""}
      </span>
      <span className="flex shrink-0 items-center gap-3">
        {formatBadge && <span>{formatBadge}</span>}
        <span>{rightStatus}</span>
      </span>
    </footer>
  );
}

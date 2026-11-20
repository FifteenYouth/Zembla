import { useEffect, useRef } from "react";
import { ArrowLeftRight, ChevronDown, ChevronUp, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";

const t = zhCN.editor;

interface FindBarProps {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
  totalMatches: number;
  focusSeq: number;
  onQueryChange: (next: string) => void;
  onToggleCaseSensitive: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSwitchToReplace: () => void;
  onClose: () => void;
}

export function FindBar({
  query,
  caseSensitive,
  activeIndex,
  totalMatches,
  focusSeq,
  onQueryChange,
  onToggleCaseSensitive,
  onNext,
  onPrev,
  onSwitchToReplace,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [focusSeq]);

  const countText =
    query.length === 0
      ? ""
      : totalMatches === 0
        ? t.findNoMatch
        : `${activeIndex + 1} / ${totalMatches}`;

  return (
    <div
      role="search"
      data-testid="edit-find-bar"
      className="absolute top-3 right-6 z-20 flex items-center gap-1.5 rounded-[8px] border border-line bg-bg px-2.5 py-1.5 shadow-pop"
    >
      <input
        ref={inputRef}
        type="text"
        value={query}
        placeholder={t.findPlaceholder}
        aria-label={t.findPlaceholder}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) {
              onPrev();
            } else {
              onNext();
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        className="h-7 w-48 rounded-sm border border-line bg-bg-subtle/60 px-2 text-[12.5px] text-ink placeholder:text-ink-faint focus:border-accent"
      />

      {countText && (
        <span
          data-testid="find-match-count"
          className="min-w-[44px] text-center text-[11px] text-ink-faint tabular-nums"
        >
          {countText}
        </span>
      )}

      <button
        type="button"
        title={t.findCaseSensitive}
        aria-label={t.findCaseSensitive}
        aria-pressed={caseSensitive}
        onClick={onToggleCaseSensitive}
        className={`flex h-7 w-7 items-center justify-center rounded-sm text-[11.5px] font-medium ${
          caseSensitive
            ? "bg-accent-soft text-accent"
            : "text-ink-soft hover:bg-bg-muted hover:text-ink"
        }`}
      >
        Aa
      </button>

      <button
        type="button"
        title={t.findPrev}
        aria-label={t.findPrev}
        disabled={totalMatches === 0}
        onClick={onPrev}
        className="flex h-7 w-7 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink disabled:opacity-40"
      >
        <ChevronUp size={14} strokeWidth={1.6} />
      </button>

      <button
        type="button"
        title={t.findNext}
        aria-label={t.findNext}
        disabled={totalMatches === 0}
        onClick={onNext}
        className="flex h-7 w-7 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink disabled:opacity-40"
      >
        <ChevronDown size={14} strokeWidth={1.6} />
      </button>

      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-line" />

      <button
        type="button"
        title={t.findSwitchReplaceTitle}
        onClick={onSwitchToReplace}
        className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-[11.5px] text-ink-soft hover:bg-bg-muted hover:text-ink"
      >
        <ArrowLeftRight size={12} strokeWidth={1.5} />
        <span>{t.findSwitchReplace}</span>
      </button>

      <button
        type="button"
        title={t.findClose}
        aria-label={t.findClose}
        onClick={onClose}
        className="flex h-7 w-7 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink"
      >
        <X size={14} strokeWidth={1.6} />
      </button>
    </div>
  );
}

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
      className="z-20 flex max-w-[calc(100%_-_1rem)] flex-wrap items-center justify-end gap-1.5 rounded-lg border border-line bg-bg px-2 py-1.5 shadow-pop @max-[430px]/document:mx-2 @max-[430px]/document:mt-2 @min-[430px]/document:absolute @min-[430px]/document:top-3 @min-[430px]/document:right-2 @min-[550px]/document:right-6"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 @max-[430px]/document:basis-full">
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
          className="h-7 w-48 min-w-0 flex-auto rounded-sm border border-line bg-bg-subtle/60 px-2 text-[12.5px] text-ink placeholder:text-ink-faint focus:border-accent"
        />

        {countText && (
          <span
            role="status"
            data-testid="find-match-count"
            className="min-w-[44px] text-center text-[11px] text-ink-soft tabular-nums"
          >
            {countText}
          </span>
        )}
      </div>
      <div className="flex max-w-full items-center gap-1 @max-[430px]/document:grow @max-[430px]/document:justify-between">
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
          aria-label={t.findSwitchReplace}
          title={t.findSwitchReplaceTitle}
          onClick={onSwitchToReplace}
          className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-[11.5px] text-ink-soft hover:bg-bg-muted hover:text-ink"
        >
          <ArrowLeftRight size={12} strokeWidth={1.5} />
          <span className="hidden @min-[270px]/document:inline">{t.findSwitchReplace}</span>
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
    </div>
  );
}

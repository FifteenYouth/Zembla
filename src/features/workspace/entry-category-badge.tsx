import { categoryTone } from "./entry-category";

export function EntryCategoryBadge({ category }: { category: string }) {
  const tone = categoryTone(category);
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium text-ink ${tone.tint}`}>
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${tone.mark}`} />
      <span className="truncate">{category}</span>
    </span>
  );
}

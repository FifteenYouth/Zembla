import { MapPin, Tags, UserRound } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";

export function CategoryIcon({ category }: { category: string }) {
  const Icon =
    category === zhCN.before.people ? UserRound : category === zhCN.before.places ? MapPin : Tags;
  return <Icon className="shrink-0" size={15} strokeWidth={1.6} aria-hidden="true" />;
}

export function EntryCategoryBadge({ category }: { category: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 text-[12px] font-medium text-accent">
      <CategoryIcon category={category} />
      <span className="truncate">{category}</span>
    </span>
  );
}

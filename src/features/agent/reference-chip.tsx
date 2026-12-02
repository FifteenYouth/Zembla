import { FileText, Folder } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { Reference, ReferenceView } from "./work-reference";

export function ReferenceChip({
  reference,
  onOpen,
}: {
  reference: Reference;
  onOpen: ReferenceView["onOpen"];
}) {
  const Icon = reference.directory ? Folder : FileText;
  const label = reference.path.split("/").at(-1) ?? reference.path;
  const style =
    "inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-bg-subtle px-1.5 py-0.5 align-baseline text-[0.88em] leading-[1.4] text-ink";
  const contents = (
    <>
      <Icon size={12} className="shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
    </>
  );

  return reference.openable ? (
    <button
      type="button"
      title={reference.path}
      aria-label={zhCN.agent.openReference(label)}
      className={`${style} text-left hover:border-accent/50 hover:bg-accent-soft`}
      onClick={() => void onOpen(reference.path)}
    >
      {contents}
    </button>
  ) : (
    <span title={reference.path} className={style}>
      {contents}
    </span>
  );
}

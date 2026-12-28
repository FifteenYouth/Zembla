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
      className="agent-ref-chip text-left"
      onClick={() => void onOpen(reference.path)}
    >
      {contents}
    </button>
  ) : (
    <span title={reference.path} className="agent-ref-chip">
      {contents}
    </span>
  );
}

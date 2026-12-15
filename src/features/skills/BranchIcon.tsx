import { Archive, BookOpen, LayoutGrid, Paperclip } from "lucide-react";
import type { SkillBranch } from "../../ipc/client";

function VagueBranchIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M4 5.5h16M8 12h12M12 18.5h8" />
    </svg>
  );
}

export function BranchIcon({ branch }: { branch: SkillBranch }) {
  switch (branch) {
    case "manuscript":
      return <BookOpen size={14} strokeWidth={1.7} className="shrink-0" aria-hidden="true" />;
    case "outline":
      return <VagueBranchIcon />;
    case "entry":
      return <Archive size={14} strokeWidth={1.7} className="shrink-0" aria-hidden="true" />;
    case "material":
      return <Paperclip size={14} strokeWidth={1.7} className="shrink-0" aria-hidden="true" />;
    case "board":
      return <LayoutGrid size={14} strokeWidth={1.7} className="shrink-0" aria-hidden="true" />;
  }
}

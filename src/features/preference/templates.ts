import type { WorkLevelInput } from "../../ipc/bindings";

export type TemplateKey =
  | "volume_act_chapter"
  | "volume_chapter"
  | "part_act_chapter"
  | "chapter_only";

export const HIERARCHY_TEMPLATES: Record<TemplateKey, WorkLevelInput[]> = {
  volume_act_chapter: [
    { key: "volume", name: "卷", numbering: "global", style: "chinese" },
    { key: "act", name: "幕", numbering: "local", style: "chinese" },
    { key: "chapter", name: "章", numbering: "global", style: "chinese" },
  ],
  volume_chapter: [
    { key: "volume", name: "卷", numbering: "global", style: "chinese" },
    { key: "chapter", name: "章", numbering: "global", style: "chinese" },
  ],
  part_act_chapter: [
    { key: "part", name: "部", numbering: "global", style: "chinese" },
    { key: "act", name: "幕", numbering: "local", style: "chinese" },
    { key: "chapter", name: "章", numbering: "global", style: "chinese" },
  ],
  chapter_only: [
    { key: "chapter", name: "章", numbering: "global", style: "chinese" },
  ],
};

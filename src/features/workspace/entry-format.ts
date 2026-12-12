import { parseDocument } from "yaml";
import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import { splitFrontmatter } from "../editor/frontmatter";

const t = zhCN.before;
const metadataSchema = z.object({
  title: z.string().trim().catch(""),
  summary: z.string().trim().catch(""),
});

export type EntryDraft = { title: string; summary: string; body: string };
export const emptyEntryDraft: EntryDraft = { title: "", summary: "", body: "" };

export function entryFileName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

export function readEntryDraft(content: string, fallbackTitle: string): EntryDraft {
  const parsed = splitFrontmatter(content);
  const fields = parsed.status === "valid"
    ? metadataSchema.parse(parseDocument(parsed.rawYaml).toJS() ?? {})
    : emptyEntryDraft;
  return {
    title: fields.title || parsed.fields.title || fallbackTitle,
    summary: fields.summary,
    body: parsed.body,
  };
}

function completeDraft(draft: EntryDraft) {
  return Boolean(draft.title.trim() && draft.summary.trim());
}

export function writeEntryDraft(original: string, draft: EntryDraft, baseline: EntryDraft) {
  const parsed = splitFrontmatter(original);
  if (parsed.status === "invalid") {
    if (splitFrontmatter(draft.body).status !== "valid" ||
        !completeDraft(readEntryDraft(draft.body, ""))) {
      throw new Error(t.required);
    }
    return draft.body;
  }
  if (!completeDraft(draft)) throw new Error(t.required);
  if (parsed.status === "valid" && draft.title === baseline.title && parsed.fields.title &&
      draft.summary === baseline.summary) {
    return parsed.rawPrefix + (!parsed.trailingSeparator && draft.body ? "\n\n" : "") + draft.body;
  }
  const doc = parseDocument(parsed.status === "valid" ? parsed.rawYaml : "");
  if (draft.title !== baseline.title || !parsed.fields.title) doc.set("title", draft.title.trim());
  if (draft.summary !== baseline.summary || parsed.status !== "valid") doc.set("summary", draft.summary.trim());
  return `---\n${doc.toString({ lineWidth: 0 })}${parsed.closingFence || "---"}${parsed.trailingSeparator || "\n\n"}${draft.body}`;
}

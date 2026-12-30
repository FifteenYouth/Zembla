import { zhCN } from "../../i18n/zh-CN";
import {
  agentExtractMaterial,
  agentReadFile,
  attachmentPaste,
  type MessageAttachment,
} from "../../ipc/client";
import type { EditorContextSnapshot } from "../editor/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import {
  MAX_MESSAGE_ATTACHMENTS,
  PER_ATTACHMENT_EXCERPT_CHARS,
  TOTAL_EXCERPT_CHARS,
} from "./attachments";
type AttachmentDraftStore = {
  getState: () => { attachments: MessageAttachment[] };
  setState: (patch: { attachments?: MessageAttachment[]; attachmentError: string }) => void;
};

const t = zhCN.agent;
export const imageExtension = /\.(png|jpe?g|webp|gif)$/i;
export const mentionSelectionEvent = "zembla-mention-selection";
export const mentionWorkFileEvent = "zembla-mention-work-file";

export function pastedFiles(clipboard: DataTransfer): File[] {
  if (clipboard.files?.length) return Array.from(clipboard.files);
  return Array.from(clipboard.items ?? []).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}

export function pasteFile(workId: string, file: File) {
  if (file.size > 20 * 1024 * 1024) throw new Error(t.attachmentTooLarge);
  const name = file.name || t.pastedImage + ".png";
  const result = new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(new Error(t.attachmentFailed));
    reader.onload = () => {
      if (typeof reader.result !== "string") return reject(new Error(t.attachmentFailed));
      resolve(reader.result.split(",")[1] ?? "");
    };
    reader.readAsDataURL(file);
  });
  return result.then((encoded) => attachmentPaste(workId, name, encoded));
}

function reference(path: string, name: string, kind: MessageAttachment["kind"]): MessageAttachment {
  return {
    path,
    name: "@" + name,
    kind,
    extension: path.split(".").at(-1)?.toLowerCase() ?? "",
    hash: "",
    size_bytes: 0,
  };
}

export async function workReference(
  workId: string,
  area: WorkspaceArea,
  path: string,
  isMaterial: boolean,
): Promise<MessageAttachment> {
  const name = path.split("/").at(-1) ?? path;
  if (imageExtension.test(path)) return reference(path, name, "image");
  const result = isMaterial
    ? await agentExtractMaterial(workId, path, 1, 120)
    : await agentReadFile(workId, area, path, 1, 120);
  const item = reference(path, name, "reference");
  if ("hash" in result) item.hash = result.hash;
  if ("size_bytes" in result) item.size_bytes = result.size_bytes;
  const clipped = result.truncated || (result.end_line ?? 0) < (result.total_lines ?? 0);
  item.excerpt = clipped ? result.text + "\n…" : result.text;
  return item;
}

export function selectedReference(snapshot: EditorContextSnapshot) {
  const {
    active_path: path,
    selection_text: text,
    selection_start_line: start,
    selection_end_line: end,
  } = snapshot;
  if (!path || !text?.trim()) return;
  const range = start ? " L" + start + (end && end !== start ? "–" + end : "") : "";
  const item = reference(path, (path.split("/").at(-1) ?? path) + range, "selection");
  item.excerpt = text;
  return item;
}

export function addReference(store: AttachmentDraftStore, item: MessageAttachment) {
  const { attachments } = store.getState();
  if (attachments.length >= MAX_MESSAGE_ATTACHMENTS) {
    store.setState({ attachmentError: t.attachmentLimit });
    return;
  }
  const text = item.excerpt ?? "";
  const clipped = text.length > PER_ATTACHMENT_EXCERPT_CHARS;
  if (clipped) {
    const prefix = text.slice(0, PER_ATTACHMENT_EXCERPT_CHARS - 1).replace(/[\uD800-\uDBFF]$/, "");
    item.excerpt = prefix + "…";
  }
  const used = attachments.reduce((sum, current) => sum + (current.excerpt?.length ?? 0), 0);
  if (used + (item.excerpt?.length ?? 0) > TOTAL_EXCERPT_CHARS) {
    store.setState({ attachmentError: t.referenceLimit });
    return;
  }
  const duplicate = attachments.some(
    (other) =>
      other.kind === item.kind &&
      other.path === item.path &&
      other.excerpt === item.excerpt &&
      other.name === item.name,
  );
  store.setState({
    attachments: duplicate ? attachments : [...attachments, item],
    attachmentError: clipped ? t.referenceClipped : "",
  });
}

export function referenceLabel(item: MessageAttachment) {
  if (item.kind === "selection") return t.selectionLabel;
  if (item.kind === "reference" || (item.kind === "image" && !item.size_bytes))
    return t.fileReference;
  return "";
}

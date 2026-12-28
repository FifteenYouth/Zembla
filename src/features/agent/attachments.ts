import {
  agentExtractMaterial,
  attachmentImageData,
  type AgentMessage,
  type AgentSettingsStatus,
  type MessageAttachment,
} from "../../ipc/client";
import { effectiveModelAdvanced } from "./reasoning-effort";

export const MAX_MESSAGE_ATTACHMENTS = 8;
export const PER_ATTACHMENT_EXCERPT_CHARS = 4000;
export const TOTAL_EXCERPT_CHARS = 12000;
const EXCERPT_LINES = 120;
export const IMAGE_BYTE_ESTIMATE = 256;
export const MAX_REPLAY_IMAGE_TURNS = 2;
export const MAX_REPLAY_IMAGE_BYTES = 8 * 1024 * 1024;
const TRUNCATED_NOTE = "\n…（摘录已截断，完整内容请用 extract_material 按行继续读取）";
const NO_EXCERPT_NOTE = "（未能自动提取摘录，请调用 extract_material 读取该路径。）";

export interface ChatImage {
  name: string;
  dataUrl?: string;
  missing?: boolean;
  omitted?: boolean;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  model_context?: AgentMessage["model_context"];
  attachments?: MessageAttachment[];
  images?: ChatImage[];
  tool_summary?: string;
}

export type ModelContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export function providerSupportsVision(
  statuses: AgentSettingsStatus[],
  preferences: { provider_id?: string | null | undefined; endpoint: string; model?: string | undefined },
): boolean {
  const providerId = preferences.provider_id ?? "legacy";
  const active =
    statuses.find((item) => item.settings.id === providerId) ??
    statuses.find((item) => item.endpoint === preferences.endpoint);
  return effectiveModelAdvanced(active?.settings, preferences.model ?? "").supports_vision;
}

export async function enrichAttachmentExcerpts(
  workId: string,
  attachments: MessageAttachment[],
): Promise<MessageAttachment[]> {
  const reserved = attachments.reduce((sum, item) =>
    sum + (item.kind === "reference" || item.kind === "selection" ? item.excerpt?.length ?? 0 : 0), 0);
  let remaining = TOTAL_EXCERPT_CHARS - reserved;
  const enriched: MessageAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.kind !== "document") {
      enriched.push(attachment);
      continue;
    }
    const next = { ...attachment };
    if (remaining <= 0) {
      delete next.excerpt;
      enriched.push(next);
      continue;
    }
    try {
      const extracted = await agentExtractMaterial(workId, attachment.path, 1, EXCERPT_LINES);
      const limit = Math.min(PER_ATTACHMENT_EXCERPT_CHARS, remaining);
      const truncated =
        extracted.text.length > limit ||
        extracted.truncated ||
        extracted.total_lines > extracted.end_line;
      const bodyLimit = Math.max(0, limit - (truncated ? TRUNCATED_NOTE.length : 0));
      const body = extracted.text.slice(0, bodyLimit);
      next.excerpt = truncated ? `${body}${TRUNCATED_NOTE}` : body;
      remaining -= Math.min(next.excerpt.length, remaining);
    } catch {
      delete next.excerpt;
    }
    enriched.push(next);
  }
  return enriched;
}

export function buildUserModelContent(
  content: string,
  attachments?: MessageAttachment[],
  images?: ChatImage[],
): string | ModelContentPart[] {
  const blocks: string[] = [content];
  for (const attachment of attachments ?? []) {
    if (attachment.kind === "image") {
      blocks.push(`[图片附件：${attachment.name}]\n作品路径：${attachment.path}`);
      continue;
    }
    if (attachment.kind === "selection" || attachment.kind === "reference") {
      const label = attachment.kind === "selection" ? "用户选中的文本" : "作品文件摘录";
      blocks.push(`[${label}：${attachment.name}]\n作品路径：${attachment.path}\n${attachment.excerpt ?? ""}`);
      continue;
    }
    const excerpt = attachment.excerpt?.trim();
    blocks.push(
      excerpt
        ? `[文本附件：${attachment.name}]\n作品路径：${attachment.path}\n格式：${attachment.extension}\n${excerpt}\n如需完整内容，请调用 extract_material 按行读取该路径。`
        : `[文本附件：${attachment.name}]\n作品路径：${attachment.path}\n格式：${attachment.extension}\n${NO_EXCERPT_NOTE}`,
    );
  }
  const usable: ChatImage[] = [];
  for (const image of images ?? []) {
    if (image.dataUrl) usable.push(image);
    else if (image.omitted)
      blocks.push(`[图片附件：${image.name}（早期轮次已省略原图以控制上下文体积，如需重新查看请提示作者重发）]`);
    else blocks.push(`[图片附件：${image.name} 暂时无法读取，已略过。]`);
  }
  const text = blocks.join("\n\n");
  if (!usable.length) return text;
  return [
    { type: "text", text },
    ...usable.map((image) => ({
      type: "image_url" as const,
      image_url: { url: image.dataUrl ?? "" },
    })),
  ];
}

export async function resolveChatImages(
  workId: string,
  messages: ChatMessage[],
  options?: { maxImageTurns?: number; maxTotalBytes?: number },
): Promise<ChatMessage[]> {
  const maxImageTurns = options?.maxImageTurns ?? MAX_REPLAY_IMAGE_TURNS;
  const maxTotalBytes = options?.maxTotalBytes ?? MAX_REPLAY_IMAGE_BYTES;
  const cache = new Map<string, Promise<ChatImage>>();
  const load = (attachment: MessageAttachment): Promise<ChatImage> => {
    const cached = cache.get(attachment.path);
    if (cached) return cached;
    const task = attachmentImageData(workId, attachment.path).then(
      (data): ChatImage => ({ name: attachment.name, dataUrl: data.data_url }),
      (): ChatImage => ({ name: attachment.name, missing: true }),
    );
    cache.set(attachment.path, task);
    return task;
  };
  const result = [...messages];
  let imageTurnsIncluded = 0;
  let totalImageBytes = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    const imageAttachments =
      message.role === "user"
        ? (message.attachments ?? []).filter((item) => item.kind === "image")
        : [];
    if (!imageAttachments.length) continue;
    if (imageTurnsIncluded >= maxImageTurns) {
      result[i] = {
        ...message,
        images: imageAttachments.map((item): ChatImage => ({ name: item.name, omitted: true })),
      };
      continue;
    }
    const isLatestImageTurn = imageTurnsIncluded === 0;
    imageTurnsIncluded += 1;
    const loaded = await Promise.all(imageAttachments.map(load));
    const budgeted: ChatImage[] = [];
    for (let j = 0; j < loaded.length; j++) {
      const item = loaded[j]!;
      if (!item.dataUrl) {
        budgeted.push(item);
        continue;
      }
      const bytes = item.dataUrl.length;
      if (totalImageBytes + bytes > maxTotalBytes && !(isLatestImageTurn && j === 0)) {
        budgeted.push({ name: item.name, omitted: true });
        continue;
      }
      totalImageBytes += bytes;
      budgeted.push(item);
    }
    result[i] = { ...message, images: budgeted };
  }
  return result;
}

export function modelContentText(content: string | ModelContentPart[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is Extract<ModelContentPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

export function attachmentTranscriptText(attachments?: MessageAttachment[]): string {
  return (attachments ?? [])
    .map((attachment) =>
      attachment.kind === "image"
        ? `[图片附件：${attachment.name}]`
        : attachment.kind === "selection" || attachment.kind === "reference"
          ? `[${attachment.kind === "selection" ? "选区" : "引用"}：${attachment.path}]\n${attachment.excerpt ?? ""}`
          : `[文本附件：${attachment.name}]\n${attachment.excerpt ?? ""}`,
    )
    .join("\n");
}

export function appendTextToModelContent(
  content: string | ModelContentPart[],
  suffix: string,
): string | ModelContentPart[] {
  if (typeof content === "string") return `${content}${suffix}`;
  const next = [...content];
  const firstText = next.findIndex((part) => part.type === "text");
  if (firstText >= 0) {
    const part = next[firstText];
    if (part?.type === "text") {
      next[firstText] = { ...part, text: `${part.text}${suffix}` };
    }
  } else {
    next.unshift({ type: "text", text: suffix });
  }
  return next;
}

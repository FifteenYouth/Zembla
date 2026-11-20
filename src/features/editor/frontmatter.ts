import { parseDocument } from "yaml";
import { z } from "zod";

export type FrontmatterStatus = "valid" | "none" | "invalid";

export interface RelationItem {
  to: string;
  type: string;
  note?: string | undefined;
}

export interface FrontmatterFields {
  title?: string | undefined;
  aliases?: string[] | undefined;
  tags?: string[] | undefined;
  status?: string | undefined;
  pov?: string | undefined;
  characters?: string[] | undefined;
  places?: string[] | undefined;
  relations?: RelationItem[] | undefined;
  created?: string | undefined;
  archived_to?: string[] | undefined;
  conversation?: string | undefined;
  url?: string | undefined;
  fetched?: string | undefined;
  extras: Array<{ key: string; value: string }>;
}

export interface ParsedFrontmatter {
  status: FrontmatterStatus;
  /** 从文档开头到正文首字符之间的完整原文前缀（含 ---、YAML、闭合 --- 及后续空行）。 */
  rawPrefix: string;
  /** 仅 YAML 内部文本（不含首尾 --- 行），供属性更新或源码查看。 */
  rawYaml: string;
  /** 闭合 --- 行与正文首字符之间的原始换行符（如 "\n\n" 或 "\n"）。 */
  trailingSeparator: string;
  /** 闭合标记（"---" 或 "..."）。 */
  closingFence: string;
  /** 供编辑器编辑的正文内容（valid 时已拆掉 frontmatter；none/invalid 时为全文）。 */
  body: string;
  /** 经 zod 校验后的结构化属性（仅 status === "valid" 时有效）。 */
  fields: FrontmatterFields;
  /** 是否在本次会话中被用户在属性栏里修改过。 */
  modified: boolean;
}

const KNOWN_KEYS = new Set([
  "title",
  "aliases",
  "tags",
  "status",
  "pov",
  "characters",
  "places",
  "relations",
  "created",
  "archived_to",
  "conversation",
  "url",
  "fetched",
]);

const stringLikeSchema = z
  .union([z.string(), z.number(), z.boolean(), z.date()])
  .transform((v) => (v instanceof Date ? v.toISOString() : String(v)).trim())
  .pipe(z.string().min(1));

const stringListSchema = z
  .union([z.array(stringLikeSchema), stringLikeSchema.transform((v) => [v])])
  .transform((arr) => arr.filter((item) => item.length > 0));

const relationItemSchema = z.object({
  to: stringLikeSchema,
  type: stringLikeSchema,
  note: stringLikeSchema.optional(),
});

const knownFieldsSchema = z.object({
  title: stringLikeSchema.optional(),
  aliases: stringListSchema.optional(),
  tags: stringListSchema.optional(),
  status: stringLikeSchema.optional(),
  pov: stringLikeSchema.optional(),
  characters: stringListSchema.optional(),
  places: stringListSchema.optional(),
  relations: z.array(relationItemSchema).optional(),
  created: stringLikeSchema.optional(),
  archived_to: stringListSchema.optional(),
  conversation: stringLikeSchema.optional(),
  url: stringLikeSchema.optional(),
  fetched: stringLikeSchema.optional(),
});

function emptyFields(): FrontmatterFields {
  return { extras: [] };
}

function formatExtraValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => formatExtraValue(item)).filter(Boolean).join("、");
  }
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function extractValidatedFields(rawObj: Record<string, unknown>): FrontmatterFields {
  const fields: FrontmatterFields = emptyFields();

  const tryField = <K extends keyof z.infer<typeof knownFieldsSchema>>(
    key: K,
    schema: z.ZodTypeAny,
  ) => {
    if (!(key in rawObj) || rawObj[key] === null || rawObj[key] === undefined) return;
    const parsed = schema.safeParse(rawObj[key]);
    if (parsed.success) {
      (fields as unknown as Record<string, unknown>)[key] = parsed.data;
    } else {
      const fallback = formatExtraValue(rawObj[key]);
      if (fallback) {
        fields.extras.push({ key, value: fallback });
      }
    }
  };

  tryField("title", knownFieldsSchema.shape.title);
  tryField("aliases", knownFieldsSchema.shape.aliases);
  tryField("tags", knownFieldsSchema.shape.tags);
  tryField("status", knownFieldsSchema.shape.status);
  tryField("pov", knownFieldsSchema.shape.pov);
  tryField("characters", knownFieldsSchema.shape.characters);
  tryField("places", knownFieldsSchema.shape.places);
  tryField("relations", knownFieldsSchema.shape.relations);
  tryField("created", knownFieldsSchema.shape.created);
  tryField("archived_to", knownFieldsSchema.shape.archived_to);
  tryField("conversation", knownFieldsSchema.shape.conversation);
  tryField("url", knownFieldsSchema.shape.url);
  tryField("fetched", knownFieldsSchema.shape.fetched);

  for (const [key, value] of Object.entries(rawObj)) {
    if (KNOWN_KEYS.has(key)) continue;
    const text = formatExtraValue(value);
    if (text) {
      fields.extras.push({ key, value: text });
    }
  }

  return fields;
}

/**
 * 拆出文档开头的 YAML frontmatter（与 Rust 侧 `core::tree` 规则保持一致）：
 * - 第一行必须为 `---`（行尾允许空格或制表符），闭合行为 `---` 或 `...`；
 * - YAML 解析失败时不报错退出，标记为 `invalid` 并将全文保留在 `body` 中供源码修复；
 * - 解析成功时原样保留 `rawPrefix`，保证未改动属性时写回逐字节不变。
 */
export function splitFrontmatter(lfText: string): ParsedFrontmatter {
  const firstNl = lfText.indexOf("\n");
  const firstLine = firstNl === -1 ? lfText : lfText.slice(0, firstNl);
  if (firstLine.replace(/[ \t]+$/, "") !== "---" || firstNl === -1) {
    return {
      status: "none",
      rawPrefix: "",
      rawYaml: "",
      trailingSeparator: "",
      closingFence: "---",
      body: lfText,
      fields: emptyFields(),
      modified: false,
    };
  }

  let cursor = firstNl + 1;
  let closeLineStart = -1;
  let closeLineEnd = -1;
  let closingFence = "---";

  while (cursor <= lfText.length) {
    const nextNl = lfText.indexOf("\n", cursor);
    const lineEnd = nextNl === -1 ? lfText.length : nextNl;
    const line = lfText.slice(cursor, lineEnd);
    const trimmed = line.replace(/[ \t]+$/, "");
    if (trimmed === "---" || trimmed === "...") {
      closeLineStart = cursor;
      closeLineEnd = lineEnd;
      closingFence = trimmed;
      break;
    }
    if (nextNl === -1) break;
    cursor = nextNl + 1;
  }

  if (closeLineStart === -1) {
    return {
      status: "none",
      rawPrefix: "",
      rawYaml: "",
      trailingSeparator: "",
      closingFence: "---",
      body: lfText,
      fields: emptyFields(),
      modified: false,
    };
  }

  const rawYaml = lfText.slice(firstNl + 1, closeLineStart);
  const doc = parseDocument(rawYaml, { prettyErrors: false });
  if (doc.errors.length > 0) {
    return {
      status: "invalid",
      rawPrefix: "",
      rawYaml,
      trailingSeparator: "",
      closingFence,
      body: lfText,
      fields: emptyFields(),
      modified: false,
    };
  }

  const jsValue: unknown = doc.toJS();
  if (jsValue !== null && (typeof jsValue !== "object" || Array.isArray(jsValue))) {
    return {
      status: "invalid",
      rawPrefix: "",
      rawYaml,
      trailingSeparator: "",
      closingFence,
      body: lfText,
      fields: emptyFields(),
      modified: false,
    };
  }

  // 闭合 --- 后紧跟的 1~2 个换行并入 rawPrefix，让编辑区首行干净紧贴正文标题。
  let bodyStart = closeLineEnd;
  if (lfText[bodyStart] === "\n") {
    bodyStart += 1;
    if (lfText[bodyStart] === "\n") {
      bodyStart += 1;
    }
  }

  const rawPrefix = lfText.slice(0, bodyStart);
  const trailingSeparator = lfText.slice(closeLineEnd, bodyStart);
  const body = lfText.slice(bodyStart);
  const record = (jsValue ?? {}) as Record<string, unknown>;

  return {
    status: "valid",
    rawPrefix,
    rawYaml,
    trailingSeparator,
    closingFence,
    body,
    fields: extractValidatedFields(record),
    modified: false,
  };
}

/**
 * 在保留原有 YAML 注释、键顺序与引号风格的前提下更新 `status` 字段。
 */
export function updateFrontmatterStatus(
  parsed: ParsedFrontmatter,
  nextStatus: string,
): ParsedFrontmatter {
  if (parsed.status !== "valid") {
    return parsed;
  }
  if (parsed.fields.status === nextStatus) {
    return parsed;
  }

  const doc = parseDocument(parsed.rawYaml, { prettyErrors: false });
  if (doc.errors.length > 0) {
    return parsed;
  }
  doc.set("status", nextStatus);
  let nextYaml = doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  if (nextYaml.length > 0 && !nextYaml.endsWith("\n")) {
    nextYaml += "\n";
  }

  const nextPrefix = `---\n${nextYaml}${parsed.closingFence}${parsed.trailingSeparator}`;
  const nextJs = (doc.toJS() ?? {}) as Record<string, unknown>;

  return {
    ...parsed,
    rawPrefix: nextPrefix,
    rawYaml: nextYaml,
    fields: extractValidatedFields(nextJs),
    modified: true,
  };
}

/**
 * 将 frontmatter 前缀与当前编辑器正文拼回完整文档：
 * 未修改 frontmatter 时逐字节保留 `rawPrefix`。
 */
export function reassembleDocument(parsed: ParsedFrontmatter, body: string): string {
  if (parsed.status !== "valid") {
    return body;
  }
  return parsed.rawPrefix + body;
}

export interface WikilinkDisplay {
  /** 用于界面展示的简洁名称（去掉 [[ ]]、路径前缀与锚点；若有别名优先显示别名）。 */
  label: string;
  /** 去掉 [[ ]] 后的完整目标路径，用于悬停提示。 */
  target: string;
  /** 若包含分类路径前缀（如 人物/阿青），提取路径提示。 */
  category?: string | undefined;
  isLink: boolean;
}

/** 解析 frontmatter 中的 `[[林晚]]`、`[[人物/阿青]]`、`[[林晚|她]]` 为简洁中文展示文本。 */
export function parseWikilinkDisplay(raw: string): WikilinkDisplay {
  const trimmed = raw.trim();
  const match = /^\[\[(.+?)\]\]$/.exec(trimmed);
  if (!match) {
    return { label: trimmed, target: trimmed, isLink: false };
  }
  const inner = match[1] ?? "";
  const pipeIdx = inner.indexOf("|");
  const targetPart = (pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)).trim();
  const aliasPart = pipeIdx === -1 ? "" : inner.slice(pipeIdx + 1).trim();

  const hashIdx = targetPart.indexOf("#");
  const pathOnly = (hashIdx === -1 ? targetPart : targetPart.slice(0, hashIdx)).trim();

  const slashIdx = pathOnly.lastIndexOf("/");
  const baseName = slashIdx === -1 ? pathOnly : pathOnly.slice(slashIdx + 1).trim();
  const category = slashIdx === -1 ? undefined : pathOnly.slice(0, slashIdx).trim();

  return {
    label: aliasPart || baseName || targetPart,
    target: targetPart,
    category: category || undefined,
    isLink: true,
  };
}

export function hasAnyFrontmatterField(fields: FrontmatterFields): boolean {
  return Boolean(
    fields.title ||
      fields.status ||
      fields.pov ||
      (fields.characters && fields.characters.length > 0) ||
      (fields.places && fields.places.length > 0) ||
      (fields.aliases && fields.aliases.length > 0) ||
      (fields.tags && fields.tags.length > 0) ||
      (fields.relations && fields.relations.length > 0) ||
      fields.created ||
      (fields.archived_to && fields.archived_to.length > 0) ||
      fields.conversation ||
      fields.url ||
      fields.fetched ||
      fields.extras.length > 0,
  );
}

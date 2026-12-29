/**
 * 阶段 2（上下文与 Agent Runtime）TypeScript 契约与 Zod 校验器。
 *
 * 字段与语义严格对齐 `docs/redesign/architecture-review.md` §5–§6、
 * `docs/redesign/folio-harness.md` 与 `crates/core/src/harness/`。
 */

import { z } from "zod";

export const capabilityActionSchema = z.enum([
  "read",
  "search",
  "propose",
  "write",
  "submit",
  "external",
  "network",
  "shell",
  "forge_mutation",
  "collaborate",
]);
export type CapabilityAction = z.infer<typeof capabilityActionSchema>;

export const promptSegmentKindSchema = z.enum([
  "protocol",
  "editor_core",
  "role",
  "assistant",
  "assignment",
  "memory",
  "skill",
  "goal",
  "material",
  "handoff",
  "tool_catalog",
]);
export type PromptSegmentKind = z.infer<typeof promptSegmentKindSchema>;

export const promptSegmentSchema = z.object({
  segmentId: z.string().min(1),
  kind: promptSegmentKindSchema,
  sourceId: z.string().min(1),
  sourceRevision: z.string().min(1),
  priority: z.number().int(),
  visibility: z.enum(["host-only", "model-visible"]),
  cachePolicy: z.enum(["stable", "scoped", "none"]),
  compressible: z.boolean(),
  textHash: z.string().min(1),
  invalidatedBy: z.array(z.string()),
});
export type PromptSegment = z.infer<typeof promptSegmentSchema>;

export const promptBudgetSchema = z.object({
  inputLimit: z.number().int().nonnegative(),
  reservedOutput: z.number().int().nonnegative(),
  estimatedInput: z.number().int().nonnegative(),
});
export type PromptBudget = z.infer<typeof promptBudgetSchema>;

export const promptAssemblyManifestSchema = z.object({
  promptAssemblyId: z.string().min(1),
  protocolRevision: z.string().min(1),
  segments: z.array(promptSegmentSchema),
  contextSnapshotId: z.string().min(1),
  toolGrantId: z.string().min(1),
  budget: promptBudgetSchema,
  assemblyHash: z.string().min(1),
});
export type PromptAssemblyManifest = z.infer<typeof promptAssemblyManifestSchema>;

export const peerVisibilitySchema = z.enum(["shared", "sealed", "lead_only"]);
export type PeerVisibility = z.infer<typeof peerVisibilitySchema>;

export const memoryInheritanceSchema = z.enum(["inherit", "isolated"]);
export type MemoryInheritance = z.infer<typeof memoryInheritanceSchema>;

export const isolationPolicySchema = z.object({
  peerVisibility: peerVisibilitySchema,
  storyCutoffChapter: z.number().int().positive().nullable(),
  storyCutoffAnchor: z.string().nullable().optional(),
  memoryInheritance: memoryInheritanceSchema,
});
export type IsolationPolicy = z.infer<typeof isolationPolicySchema>;

export const materialVisibilitySchema = z.object({
  workId: z.string().min(1),
  workInstanceId: z.string().min(1),
  allowedPrefixes: z.array(z.string()),
  cutoffChapter: z.string().nullable(),
  cutoffChapterOrder: z.number().int().positive().nullable(),
  blindRead: z.boolean(),
  peerVisibility: peerVisibilitySchema.optional(),
  memoryInheritance: memoryInheritanceSchema.optional(),
});
export type MaterialVisibility = z.infer<typeof materialVisibilitySchema>;

export const toolSpecSchema = z.object({
  capabilityId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  requiredActions: z.array(capabilityActionSchema).min(1),
  sideEffecting: z.boolean(),
  spoilerSensitive: z.boolean().default(false),
});
export type ToolSpec = z.infer<typeof toolSpecSchema>;

export const toolGrantSchema = z.object({
  toolGrantId: z.string().min(1),
  workId: z.string().nullable(),
  workInstanceId: z.string().nullable(),
  workInstanceGeneration: z.number().int().positive(),
  approvalMode: z.enum(["strict", "auto", "full"]),
  effectiveActions: z.array(capabilityActionSchema),
  invalidatedBy: z.array(z.string()),
});
export type ToolGrant = z.infer<typeof toolGrantSchema>;

export const modelToolCallSchema = z.object({
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  targetWorkId: z.string().optional(),
  targetPath: z.string().optional(),
  targetChapterOrder: z.number().int().positive().optional(),
  arguments: z.record(z.string(), z.unknown()),
});
export type ModelToolCall = z.infer<typeof modelToolCallSchema>;

export const editorIntentSchema = z.enum([
  "product_location",
  "discussion",
  "local_polish",
  "fact_check",
  "deliver_book",
  "distill_workflow",
  "settings_change",
]);
export type EditorIntent = z.infer<typeof editorIntentSchema>;

export const staffingProposalSchema = z.object({
  roleKey: z.string().min(1),
  slotKey: z.string().min(1),
  proposedDisplayName: z.string().min(1),
  rationale: z.string().min(1),
});
export type StaffingProposal = z.infer<typeof staffingProposalSchema>;

export const questionProposalSchema = z.object({
  topicKey: z.string().min(1),
  prompt: z.string().min(1),
  options: z.array(z.string()).default([]),
  recommendedOption: z.string().nullable().default(null),
  blocking: z.boolean().default(true),
});
export type QuestionProposal = z.infer<typeof questionProposalSchema>;

export const toolRecommendationSchema = z.object({
  toolId: z.string().min(1),
  benefitSummary: z.string().min(1),
  textFallback: z.string().min(1),
});
export type ToolRecommendation = z.infer<typeof toolRecommendationSchema>;

export const modelActionClaimSchema = z.object({
  claimKind: z.string().min(1),
  receiptId: z.string().nullable().default(null),
  summary: z.string().min(1),
});
export type ModelActionClaim = z.infer<typeof modelActionClaimSchema>;

export const editorProposalSchema = z.object({
  intent: editorIntentSchema,
  deliverable: z.string().min(1),
  authorKeeps: z.array(z.string()).default([]),
  staffingProposals: z.array(staffingProposalSchema).default([]),
  questions: z.array(questionProposalSchema).default([]),
  toolRecommendations: z.array(toolRecommendationSchema).default([]),
  actionClaims: z.array(modelActionClaimSchema).default([]),
  textAnswerReady: z.boolean().default(false),
});
export type EditorProposal = z.infer<typeof editorProposalSchema>;

export const structuredDeliverableSchema = z.object({
  kind: z.string().min(1),
  title: z.string().min(1),
  body: z.string(),
  evidenceIds: z.array(z.string()).default([]),
  uncoveredScope: z.array(z.string()).default([]),
  openIssues: z.array(z.string()).default([]),
  actionClaims: z.array(modelActionClaimSchema).default([]),
});
export type StructuredDeliverable = z.infer<typeof structuredDeliverableSchema>;

export const modelTurnResponseSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tool_calls"),
    complete: z.literal(true),
    calls: z.array(modelToolCallSchema).min(1),
  }),
  z.object({
    kind: z.literal("deliverable"),
    complete: z.literal(true),
    deliverable: structuredDeliverableSchema,
  }),
  z.object({
    kind: z.literal("editor_proposal"),
    complete: z.literal(true),
    proposal: editorProposalSchema,
    visibleText: z.string(),
  }),
  z.object({
    kind: z.literal("incomplete_stream"),
    complete: z.literal(false),
    partialText: z.string(),
  }),
]);
export type ModelTurnResponse = z.infer<typeof modelTurnResponseSchema>;

export const contextRingSnapshotSchema = z.object({
  usagePercent: z.number().int().min(0).max(100),
  availableInputTokens: z.number().int().nonnegative(),
  reservedOutputTokens: z.number().int().nonnegative(),
  systemAndToolsTokens: z.number().int().nonnegative(),
  sharedPoolTokens: z.number().int().nonnegative(),
  verifiedEvidenceTokens: z.number().int().nonnegative(),
  conversationHistoryTokens: z.number().int().nonnegative(),
  exceedsSoftThreshold: z.boolean(),
  exceedsHardLimit: z.boolean(),
});
export type ContextRingSnapshot = z.infer<typeof contextRingSnapshotSchema>;

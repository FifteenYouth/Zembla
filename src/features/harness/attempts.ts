import { z } from "zod";
import { toolCallsSchema } from "../agent/tool-calls";
import { F2_TOOLS, DESK_READ_TOOLS, DESK_REVIEW_TOOLS, DESK_WRITE_TOOLS } from "./desk-tools";
import type { Ticket } from "./desk-run";
export const attemptSchema = z.object({
  id: z.string(),
  index: z.number().int().nonnegative(),
  state: z.enum(["ready", "running", "completed", "approval", "stopped", "failed", "paused"]),
  text: z.string().default(""),
  reason: z.string().default(""),
  approval: z
    .object({
      toolName: z.enum([
        ...F2_TOOLS,
        ...DESK_READ_TOOLS,
        ...DESK_REVIEW_TOOLS,
        ...DESK_WRITE_TOOLS,
      ]),
      toolCallId: z.string(),
      rawArgs: z.string(),
      argsSummary: z.string(),
      risk: z.string(),
      reviewReason: z.string().optional(),
      approvalDecisionId: z.string().optional(),
    })
    .nullable()
    .default(null),
  calls: toolCallsSchema.default([]),
});
export type BeatAttempt = z.infer<typeof attemptSchema>;
export const freshAttempt = (index: number): BeatAttempt => ({
  id: crypto.randomUUID(),
  index,
  state: "ready",
  text: "",
  reason: "",
  approval: null,
  calls: [],
});
export const terminal = (a: BeatAttempt) => ["completed", "failed", "stopped"].includes(a.state);
export function progress(ticket: Ticket, attempts: BeatAttempt[]) {
  const output = attempts.flatMap((a) =>
    terminal(a)
      ? [
          {
            by: ticket.steps[a.index]!.person.name,
            text: a.state === "completed" ? a.text : "[缺席 · 不计入同意：" + a.reason + "]",
          },
        ]
      : [],
  );
  const absentMembers = attempts.flatMap((a) =>
    a.state === "failed" || a.state === "stopped"
      ? [{ name: ticket.steps[a.index]!.person.name, reason: a.reason }]
      : [],
  );
  return { attempts, output, absentMembers };
}
export function nextIndex(ticket: Ticket) {
  return ticket.attempts.find((a) => !terminal(a))?.index ?? ticket.steps.length;
}

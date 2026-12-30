import type { AgentFrontmatterEntry } from "../../ipc/client";

export function toFrontmatterEntries(
  set: Record<string, string | number | boolean | string[]> | undefined,
): AgentFrontmatterEntry[] {
  if (!set) return [];
  return Object.entries(set).map(([key, val]) => {
    if (typeof val === "string") {
      return { key, value: { type: "string", value: val } };
    }
    if (typeof val === "boolean") {
      return { key, value: { type: "bool", value: val } };
    }
    if (typeof val === "number") {
      return Number.isInteger(val) && val >= -2147483648 && val <= 2147483647
        ? { key, value: { type: "int", value: val } }
        : { key, value: { type: "float", value: val } };
    }
    return { key, value: { type: "strings", value: val } };
  });
}

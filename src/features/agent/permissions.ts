import type { AgentPermission } from "./harness";

// Permissions belong to this desktop, not to a portable project file. Opening
// a manuscript someone else sends cannot import an elevated permission mode.
const key = (work: string, area: string, id?: string) =>
  "zembla.permission.v1:" + JSON.stringify(id ? [work, area, id] : [work]);
function mode(raw: string | null) {
  return raw === "auto" || raw === "full" || raw === "strict" ? raw : undefined;
}
export function readPermission(work: string, area: string, id?: string): AgentPermission {
  const fallback = () => mode(localStorage.getItem(key(work, area))) ?? "strict";
  return id ? (mode(localStorage.getItem(key(work, area, id))) ?? fallback()) : fallback();
}
export function savePermission(
  work: string,
  area: string,
  id: string | undefined,
  value: AgentPermission,
  setDefault = true,
) {
  if (id) localStorage.setItem(key(work, area, id), value);
  if (setDefault) localStorage.setItem(key(work, area), value);
}

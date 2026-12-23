import { create } from "zustand";
import { getAgentPermissions, setAgentPermission } from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import type { AgentPermission } from "./harness";

// Permissions belong to this desktop's settings.json, not to a portable project file.
// Opening a manuscript someone else sends cannot import an elevated permission mode.
const permissionKey = (work: string, area: string, id?: string) =>
  JSON.stringify(id ? [work, area, id] : [work]);

type PermissionsState = {
  entries: Record<string, AgentPermission>;
  loaded: boolean;
  loadError: string;
};

export const useAgentPermissions = create<PermissionsState>(() => ({
  entries: {},
  loaded: false,
  loadError: "",
}));

export async function initializeAgentPermissions(): Promise<void> {
  if (typeof getAgentPermissions !== "function") {
    useAgentPermissions.setState({ loaded: true, loadError: "" });
    return;
  }
  try {
    const entries = await getAgentPermissions();
    useAgentPermissions.setState({ entries, loaded: true, loadError: "" });
  } catch {
    useAgentPermissions.setState({
      entries: {},
      loaded: true,
      loadError: zhCN.agent.permissionLoadFailed,
    });
  }
}

export function resetAgentPermissions(): void {
  useAgentPermissions.setState({ entries: {}, loaded: false, loadError: "" });
}

export function readPermission(work: string, area: string, id?: string): AgentPermission {
  const { entries } = useAgentPermissions.getState();
  const fallback = entries[permissionKey(work, area)] ?? "strict";
  return id ? (entries[permissionKey(work, area, id)] ?? fallback) : fallback;
}

export async function savePermission(
  work: string,
  area: string,
  id: string | undefined,
  value: AgentPermission,
  setDefault = true,
): Promise<boolean> {
  useAgentPermissions.setState((state) => {
    const next = { ...state.entries };
    if (id) next[permissionKey(work, area, id)] = value;
    if (setDefault) next[permissionKey(work, area)] = value;
    return { entries: next };
  });
  if (typeof setAgentPermission !== "function") return true;
  try {
    await setAgentPermission(work, area, id ?? null, value, setDefault);
    return true;
  } catch {
    return false;
  }
}

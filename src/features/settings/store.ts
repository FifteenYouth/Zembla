import {
  getAgentProfiles,
  getDesktopPreferences,
  getGlobalAgentNames,
  getWorkAgentNames,
  saveAgentMemoryMode,
  saveAgentProfile,
  saveDesktopPreferences,
  saveGlobalAgentNames,
  saveWorkAgentNames,
  type AgentMemoryMode,
  type AgentNames,
  type AgentProfiles,
  type AgentProfileTarget,
  type AgentSouls,
  type DesktopPreferences,
} from "../../ipc/client";
import type { WorkInfo } from "../../ipc/bindings";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

import { create } from "zustand";
import { zhCN } from "../../i18n/zh-CN";
import { getTheme, setTheme, type ThemeId } from "../../ipc/client";

type ThemeState = {
  theme: ThemeId;
  saving: boolean;
  error: string;
  initialize: () => Promise<void>;
  choose: (theme: ThemeId) => Promise<void>;
};

export const useThemeStore = create<ThemeState>((set, get) => {
  function apply(theme: ThemeId) {
    document.documentElement.dataset.theme = theme;
    set({ theme });
  }
  return {
    theme: "apricot",
    saving: false,
    error: "",
    initialize: async () => {
      try {
        apply(await getTheme());
        set({ error: "" });
      } catch {
        apply("apricot");
        set({ error: zhCN.settings.themeLoadFailed });
      }
    },
    choose: async (theme) => {
      let saved = get().theme;
      if (theme === saved) return;
      apply(theme);
      if (get().saving) return;

      // 连续切换时立即预览，按顺序写入，跳过已被替代的中间选项。
      set({ saving: true, error: "" });
      while (get().theme !== saved) {
        const next = get().theme;
        try {
          await setTheme(next);
          saved = next;
        } catch {
          if (get().theme === next) {
            apply(saved);
            set({ error: zhCN.settings.themeSaveFailed });
          }
        }
      }
      set({ saving: false });
    },
  };
});

export const defaults: DesktopPreferences = {
  reopen: false,
  remember: false,
  parent_dir: "",
  font: "serif",
  font_size: 17,
  line_height: 190,
  paragraph_gap: 6,
  width: 68,
  indent: true,
  source: false,
  focus: false,
  typewriter: false,
  save_delay: 1500,
  snapshot_minutes: 5,
  backup_dir: "",
  backup_minutes: 0,
  shell: false,
  agent_request_logs: false,
  auto_update: true,
};
export const fonts = {
  serif: "var(--font-body-serif)",
  sans: "var(--font-sans)",
  kai: '"KaiTi", "STKaiti", var(--font-body-serif)',
  wenkai: '"LXGW WenKai", "KaiTi", var(--font-body-serif)',
};
type PreferencesState = {
  prefs: DesktopPreferences;
  work: WorkInfo | null;
  outline: boolean;
  saving: boolean;
  error: string;
  loadFailed: boolean;
  initialize: () => Promise<void>;
  update: (change: Partial<DesktopPreferences>) => Promise<void>;
};
export const usePreferences = create<PreferencesState>((set, get) => ({
  prefs: defaults,
  work: null,
  outline: false,
  saving: false,
  error: "",
  loadFailed: false,
  initialize: async () => {
    try {
      set({ prefs: await getDesktopPreferences(), loadFailed: false, error: "" });
    } catch {
      set({ error: zhCN.settings.prefLoadError, loadFailed: true });
    }
  },
  update: async (change) => {
    if (get().loadFailed) return;
    let saved = get().prefs;
    set({ prefs: { ...saved, ...change }, error: "" });
    if (get().saving) return;
    set({ saving: true });
    while (get().prefs !== saved) {
      const next = get().prefs;
      try {
        await saveDesktopPreferences(next);
        saved = next;
      } catch (err) {
        if (get().prefs === next)
          set({
            prefs: saved,
            error: err instanceof Error ? err.message : zhCN.settings.prefSaveError,
          });
      }
    }
    set({ saving: false });
  },
}));

export type AgentId = "preference" | "manuscript" | "outline" | "entry" | "board" | "guide";

export const AGENT_IDS: readonly AgentId[] = [
  "preference",
  "manuscript",
  "outline",
  "entry",
  "board",
  "guide",
];

export const DEFAULT_AGENT_NAMES: Record<AgentId, string> = {
  preference: "Folio",
  manuscript: "Quill",
  outline: "Arc",
  entry: "Lore",
  board: "Atlas",
  guide: "Rubric",
};

export const emptyAgentNames: AgentNames = {
  preference: null,
  manuscript: null,
  outline: null,
  entry: null,
  board: null,
  guide: null,
};

export function normalizeAgentId(area: WorkspaceArea): AgentId {
  return area === "material" ? "entry" : area;
}

function cleanNameValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function resolveAgentName(
  area: WorkspaceArea,
  globalNames: AgentNames,
  workNames: AgentNames,
): string {
  const id = normalizeAgentId(area);
  return (
    cleanNameValue(workNames[id]) ?? cleanNameValue(globalNames[id]) ?? DEFAULT_AGENT_NAMES[id]
  );
}

type AgentNamesState = {
  globalNames: AgentNames;
  workId: string | null;
  workNames: AgentNames;
  saving: boolean;
  error: string;
  initialize: () => Promise<void>;
  loadWork: (workId: string | null) => Promise<void>;
  saveGlobal: (next: AgentNames) => Promise<boolean>;
  saveWork: (workId: string, next: AgentNames) => Promise<boolean>;
};

let latestWorkLoadToken = 0;

export const useAgentNames = create<AgentNamesState>((set, get) => ({
  globalNames: emptyAgentNames,
  workId: null,
  workNames: emptyAgentNames,
  saving: false,
  error: "",
  initialize: async () => {
    if (typeof getGlobalAgentNames !== "function") return;
    try {
      const globalNames = await getGlobalAgentNames();
      set({ globalNames, error: "" });
    } catch {
      // 保留默认命名，避免启动被阻塞。
    }
  },
  loadWork: async (workId) => {
    const token = ++latestWorkLoadToken;
    if (!workId) {
      set({ workId: null, workNames: emptyAgentNames, error: "" });
      return;
    }
    set({ workId, workNames: emptyAgentNames, error: "" });
    if (typeof getWorkAgentNames !== "function") return;
    try {
      const loaded = await getWorkAgentNames(workId);
      if (token === latestWorkLoadToken && get().workId === workId) {
        set({ workNames: loaded });
      }
    } catch {
      // 保持全局与默认回退。
    }
  },
  saveGlobal: async (next) => {
    set({ saving: true, error: "" });
    try {
      const saved = await saveGlobalAgentNames(next);
      set({ globalNames: saved, saving: false, error: "" });
      return true;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.settings.agentNamesSaveFailed,
      });
      return false;
    }
  },
  saveWork: async (workId, next) => {
    set({ saving: true, error: "" });
    try {
      const saved = await saveWorkAgentNames(workId, next);
      if (get().workId === workId) {
        set({ workNames: saved });
      }
      set({ saving: false, error: "" });
      return true;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.settings.agentNamesSaveFailed,
      });
      return false;
    }
  },
}));

export function getEffectiveAgentName(area: WorkspaceArea): string {
  const { globalNames, workNames } = useAgentNames.getState();
  return resolveAgentName(area, globalNames, workNames);
}

export function getEffectiveAgentNames(): Record<AgentId, string> {
  const { globalNames, workNames } = useAgentNames.getState();
  return {
    preference: resolveAgentName("preference", globalNames, workNames),
    manuscript: resolveAgentName("manuscript", globalNames, workNames),
    outline: resolveAgentName("outline", globalNames, workNames),
    entry: resolveAgentName("entry", globalNames, workNames),
    board: resolveAgentName("board", globalNames, workNames),
    guide: resolveAgentName("guide", globalNames, workNames),
  };
}

export function useAgentName(area: WorkspaceArea): string {
  const id = normalizeAgentId(area);
  return useAgentNames(
    (s) =>
      cleanNameValue(s.workNames[id]) ??
      cleanNameValue(s.globalNames[id]) ??
      DEFAULT_AGENT_NAMES[id],
  );
}

export function useEffectiveAgentNames(): Record<AgentId, string> {
  const globalNames = useAgentNames((s) => s.globalNames);
  const workNames = useAgentNames((s) => s.workNames);
  return {
    preference: resolveAgentName("preference", globalNames, workNames),
    manuscript: resolveAgentName("manuscript", globalNames, workNames),
    outline: resolveAgentName("outline", globalNames, workNames),
    entry: resolveAgentName("entry", globalNames, workNames),
    board: resolveAgentName("board", globalNames, workNames),
    guide: resolveAgentName("guide", globalNames, workNames),
  };
}

export const emptyAgentSouls: AgentSouls = {
  preference: "",
  manuscript: "",
  outline: "",
  entry: "",
  board: "",
  guide: "",
};

export const emptyAgentProfiles: AgentProfiles = {
  memory_mode: "passive",
  user_profile: "",
  souls: emptyAgentSouls,
};

type AgentProfilesState = {
  memoryMode: AgentMemoryMode;
  userProfile: string;
  souls: AgentSouls;
  saving: boolean;
  error: string;
  initialize: () => Promise<void>;
  setMemoryMode: (mode: AgentMemoryMode) => Promise<boolean>;
  saveProfile: (target: AgentProfileTarget, content: string) => Promise<boolean>;
  applyUpdatedBundle: (bundle: AgentProfiles) => void;
};

export const useAgentProfiles = create<AgentProfilesState>((set) => ({
  memoryMode: "passive",
  userProfile: "",
  souls: emptyAgentSouls,
  saving: false,
  error: "",
  initialize: async () => {
    if (typeof getAgentProfiles !== "function") return;
    try {
      const bundle = await getAgentProfiles();
      set({
        memoryMode: bundle.memory_mode,
        userProfile: bundle.user_profile,
        souls: bundle.souls,
        error: "",
      });
    } catch {
      // 启动阶段静默回退为空档案与消极模式。
    }
  },
  setMemoryMode: async (mode) => {
    set({ saving: true, error: "" });
    try {
      const bundle = await saveAgentMemoryMode(mode);
      set({
        memoryMode: bundle.memory_mode,
        userProfile: bundle.user_profile,
        souls: bundle.souls,
        saving: false,
        error: "",
      });
      return true;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.settings.agentPersonaSaveFailed,
      });
      return false;
    }
  },
  saveProfile: async (target, content) => {
    set({ saving: true, error: "" });
    try {
      const bundle = await saveAgentProfile(target, content);
      set({
        memoryMode: bundle.memory_mode,
        userProfile: bundle.user_profile,
        souls: bundle.souls,
        saving: false,
        error: "",
      });
      return true;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.settings.agentPersonaSaveFailed,
      });
      return false;
    }
  },
  applyUpdatedBundle: (bundle) => {
    set({
      memoryMode: bundle.memory_mode,
      userProfile: bundle.user_profile,
      souls: bundle.souls,
      error: "",
    });
  },
}));

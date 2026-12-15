import {
  getDesktopPreferences,
  saveDesktopPreferences,
  type DesktopPreferences,
} from "../../ipc/client";
import type { WorkInfo } from "../../ipc/bindings";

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

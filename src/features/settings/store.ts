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

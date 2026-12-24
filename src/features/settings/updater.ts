import { create } from "zustand";
import { zhCN } from "../../i18n/zh-CN";
import {
  appApplyUpdateNow,
  appCheckUpdate,
  appDownloadUpdate,
  appGetVersion,
} from "../../ipc/client";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "downloading"
  | "ready"
  | "manual"
  | "error";

interface AppUpdaterState {
  currentVersion: string;
  status: UpdateStatus;
  latestVersion: string;
  notes: string;
  releaseUrl: string;
  error: string;
  applying: boolean;
  initVersion: () => Promise<void>;
  checkAndStageUpdate: (silent: boolean) => Promise<void>;
  applyUpdateNow: (saveBeforeExit?: () => Promise<boolean>) => Promise<boolean>;
}

const initialState = {
  currentVersion: "",
  status: "idle" as UpdateStatus,
  latestVersion: "",
  notes: "",
  releaseUrl: "",
  error: "",
  applying: false,
};

let activeCheck: Promise<void> | null = null;

export const useAppUpdater = create<AppUpdaterState>((set, get) => ({
  ...initialState,
  initVersion: async () => {
    if (typeof appGetVersion !== "function") return;
    try {
      const version = await appGetVersion();
      if (version) set({ currentVersion: version });
    } catch {
      // 保留空版本号占位，不阻塞应用启动。
    }
  },
  checkAndStageUpdate: async (silent) => {
    if (activeCheck) return activeCheck;
    if (typeof appCheckUpdate !== "function") return;
    const task = (async () => {
      if (!silent) {
        set({ status: "checking", error: "" });
      }
      try {
        const info = await appCheckUpdate();
        set({
          currentVersion: info.current_version || get().currentVersion,
          latestVersion: info.latest_version,
          notes: info.notes,
          releaseUrl: info.release_url,
        });
        if (!info.has_update) {
          set({ status: silent ? "idle" : "up_to_date", error: "" });
          return;
        }
        if (info.staged) {
          set({ status: "ready", error: "" });
          return;
        }
        if (
          !info.verified_manifest ||
          !info.asset_name ||
          !info.download_url ||
          !info.blake3 ||
          !info.size
        ) {
          set({ status: "manual", error: "" });
          return;
        }
        set({ status: "downloading", error: "" });
        await appDownloadUpdate(
          info.latest_version,
          info.asset_name,
          info.download_url,
          info.blake3,
          info.size,
        );
        set({ status: "ready", error: "" });
      } catch (err) {
        if (silent) {
          set({ status: "idle", error: "" });
        } else {
          set({
            status: "error",
            error: err instanceof Error ? err.message : zhCN.settings.updateFailed,
          });
        }
      }
    })();
    activeCheck = task;
    try {
      await task;
    } finally {
      if (activeCheck === task) activeCheck = null;
    }
  },
  applyUpdateNow: async (saveBeforeExit) => {
    if (get().applying || get().status !== "ready") return false;
    set({ applying: true, error: "" });
    try {
      if (saveBeforeExit) {
        const saved = await saveBeforeExit();
        if (!saved) {
          set({ applying: false, error: zhCN.settings.updateSaveBlocked });
          return false;
        }
      }
      await appApplyUpdateNow();
      return true;
    } catch (err) {
      set({
        applying: false,
        error: err instanceof Error ? err.message : zhCN.settings.updateFailed,
      });
      return false;
    }
  },
}));

export function resetAppUpdater(): void {
  activeCheck = null;
  useAppUpdater.setState(initialState);
}

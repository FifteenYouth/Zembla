import { create } from "zustand";
import {
  forgeCreateView,
  forgeListViews,
  forgeLoadView,
  forgeSaveData,
  forgeSaveSource,
  forgeTrashView,
  type ForgeTemplateKind,
  type ForgeViewDetail,
  type ForgeViewSummary,
} from "../../ipc/client";

export interface PendingForgeDataProposal {
  viewId: string;
  dataJson: string;
  baseHash: string;
}

interface ForgeState {
  workId: string | null;
  views: ForgeViewSummary[];
  selectedId: string | null;
  detail: ForgeViewDetail | null;
  loading: boolean;
  loadingDetail: boolean;
  saving: boolean;
  error: string | null;
  pendingDataProposal: PendingForgeDataProposal | null;

  loadViews: (workId: string, preferredViewId?: string | null) => Promise<void>;
  selectView: (workId: string, viewId: string) => Promise<void>;
  createView: (
    workId: string,
    title: string,
    template: ForgeTemplateKind,
    description?: string,
  ) => Promise<ForgeViewDetail | null>;
  saveData: (workId: string, viewId: string, dataJson: string, baseHash: string) => Promise<boolean>;
  saveSource: (workId: string, path: string, content: string, baseHash: string) => Promise<boolean>;
  trashView: (workId: string, viewId: string) => Promise<boolean>;
  refreshIfLoaded: (workId: string) => Promise<void>;
  setPendingDataProposal: (proposal: PendingForgeDataProposal | null) => void;
  clearError: () => void;
  reset: () => void;
}

const initialState = {
  workId: null as string | null,
  views: [] as ForgeViewSummary[],
  selectedId: null as string | null,
  detail: null as ForgeViewDetail | null,
  loading: false,
  loadingDetail: false,
  saving: false,
  error: null as string | null,
  pendingDataProposal: null as PendingForgeDataProposal | null,
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useForgeStore = create<ForgeState>((set, get) => ({
  ...initialState,

  loadViews: async (workId, preferredViewId) => {
    set({
      workId,
      loading: true,
      error: null,
      ...(get().workId !== workId ? { views: [], selectedId: null, detail: null, pendingDataProposal: null } : {}),
    });
    try {
      const views = await forgeListViews(workId);
      if (get().workId !== workId) return;

      const currentSelected = preferredViewId ?? get().selectedId;
      const nextSelected =
        currentSelected && views.some((v) => v.id === currentSelected)
          ? currentSelected
          : (views[0]?.id ?? null);

      set({ views, selectedId: nextSelected, loading: false });
      if (nextSelected) {
        await get().selectView(workId, nextSelected);
      } else {
        set({ detail: null, loadingDetail: false, pendingDataProposal: null });
      }
    } catch (err) {
      if (get().workId !== workId) return;
      set({ loading: false, error: messageOf(err) });
    }
  },

  selectView: async (workId, viewId) => {
    set({ selectedId: viewId, loadingDetail: true, error: null, pendingDataProposal: null });
    try {
      const detail = await forgeLoadView(workId, viewId);
      if (get().workId !== workId || get().selectedId !== viewId) return;
      set((state) => ({
        detail,
        loadingDetail: false,
        views: state.views.some((v) => v.id === detail.summary.id)
          ? state.views.map((v) => (v.id === detail.summary.id ? detail.summary : v))
          : [...state.views, detail.summary],
      }));
    } catch (err) {
      if (get().workId !== workId || get().selectedId !== viewId) return;
      set({ loadingDetail: false, error: messageOf(err) });
    }
  },

  createView: async (workId, title, template, description) => {
    set({ saving: true, error: null });
    try {
      const detail = await forgeCreateView(workId, title, template, description);
      if (get().workId !== workId) return null;
      const views = await forgeListViews(workId);
      if (get().workId !== workId) return null;
      set({
        views,
        selectedId: detail.summary.id,
        detail,
        saving: false,
        pendingDataProposal: null,
      });
      return detail;
    } catch (err) {
      if (get().workId !== workId) return null;
      set({ saving: false, error: messageOf(err) });
      return null;
    }
  },

  saveData: async (workId, viewId, dataJson, baseHash) => {
    set({ saving: true, error: null });
    try {
      const detail = await forgeSaveData(workId, viewId, dataJson, baseHash);
      if (get().workId !== workId) return false;
      set((state) => ({
        detail: state.selectedId === viewId ? detail : state.detail,
        views: state.views.map((v) => (v.id === detail.summary.id ? detail.summary : v)),
        saving: false,
        pendingDataProposal:
          state.pendingDataProposal?.viewId === viewId ? null : state.pendingDataProposal,
      }));
      return true;
    } catch (err) {
      if (get().workId !== workId) return false;
      set({ saving: false, error: messageOf(err) });
      return false;
    }
  },

  saveSource: async (workId, path, content, baseHash) => {
    set({ saving: true, error: null });
    try {
      await forgeSaveSource(workId, path, content, baseHash);
      if (get().workId !== workId) return false;
      const selectedId = get().selectedId;
      const views = await forgeListViews(workId);
      if (get().workId !== workId) return false;
      set({ views });
      if (selectedId && views.some((v) => v.id === selectedId)) {
        const detail = await forgeLoadView(workId, selectedId);
        if (get().workId === workId && get().selectedId === selectedId) {
          set({ detail, saving: false, pendingDataProposal: null });
        }
      } else {
        set({ saving: false });
      }
      return true;
    } catch (err) {
      if (get().workId !== workId) return false;
      set({ saving: false, error: messageOf(err) });
      return false;
    }
  },

  trashView: async (workId, viewId) => {
    set({ saving: true, error: null });
    try {
      await forgeTrashView(workId, viewId);
      if (get().workId !== workId) return false;
      const views = await forgeListViews(workId);
      if (get().workId !== workId) return false;
      const nextSelected = views[0]?.id ?? null;
      set({
        views,
        selectedId: nextSelected,
        detail: null,
        saving: false,
        pendingDataProposal: null,
      });
      if (nextSelected) {
        await get().selectView(workId, nextSelected);
      }
      return true;
    } catch (err) {
      if (get().workId !== workId) return false;
      set({ saving: false, error: messageOf(err) });
      return false;
    }
  },

  refreshIfLoaded: async (workId) => {
    if (get().workId !== workId) return;
    await get().loadViews(workId, get().selectedId);
  },

  setPendingDataProposal: (pendingDataProposal) => set({ pendingDataProposal }),
  clearError: () => set({ error: null }),
  reset: () => set(initialState),
}));

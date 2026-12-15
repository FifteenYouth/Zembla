import { create } from "zustand";
import {
  skillCreateChild,
  skillDeleteNode,
  skillInitDefaults,
  skillSaveNode,
  skillSaveRoot,
  skillTreeGet,
  type CreateChildSkillInput,
  type SaveRootSkillInput,
  type SaveSkillNodeInput,
  type SkillNode,
  type SkillTree,
} from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import { findSkillNodeById } from "../agent/skills-context";

export const skillsChangedEvent = "zembla-skills-changed";

function notifySkillsChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(skillsChangedEvent));
  }
}

interface SkillTreeState {
  workId: string | null;
  tree: SkillTree | null;
  selectedId: string | null;
  loading: boolean;
  saving: boolean;
  error: string;
  load: (workId: string, options?: { silent?: boolean; selectId?: string }) => Promise<void>;
  select: (id: string) => void;
  saveRoot: (workId: string, input: SaveRootSkillInput) => Promise<string | null>;
  saveNode: (workId: string, input: SaveSkillNodeInput) => Promise<SkillNode | null>;
  createChild: (workId: string, input: CreateChildSkillInput) => Promise<SkillNode | null>;
  deleteNode: (workId: string, dirPath: string) => Promise<boolean>;
  initDefaults: (workId: string) => Promise<void>;
  reset: () => void;
}

let loadSeq = 0;

export const useSkillTreeStore = create<SkillTreeState>((set, get) => ({
  workId: null,
  tree: null,
  selectedId: null,
  loading: false,
  saving: false,
  error: "",

  load: async (workId, options) => {
    if (typeof skillTreeGet !== "function") return;
    const seq = ++loadSeq;
    const workChanged = get().workId !== workId;
    if (!options?.silent) {
      set({
        workId,
        loading: true,
        error: "",
        ...(workChanged ? { tree: null, selectedId: null } : {}),
      });
    }
    try {
      const tree = await skillTreeGet(workId);
      if (seq !== loadSeq) return;
      const requestedId = options?.selectId ?? get().selectedId;
      const defaultFirst = tree.root.children[0]?.id ?? tree.root.id;
      const resolvedId =
        requestedId && findSkillNodeById(tree.root, requestedId) ? requestedId : defaultFirst;
      set({
        workId,
        tree,
        selectedId: resolvedId,
        loading: false,
        error: "",
      });
    } catch (err) {
      if (seq !== loadSeq) return;
      set({
        loading: false,
        error: err instanceof Error ? err.message : zhCN.skills.loadFailed,
      });
    }
  },

  select: (id) => set({ selectedId: id }),

  saveRoot: async (workId, input) => {
    set({ saving: true, error: "" });
    try {
      const result = await skillSaveRoot(workId, input);
      const refreshed = await skillTreeGet(workId);
      set({ tree: refreshed, saving: false });
      notifySkillsChanged();
      return result.work_title;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.skills.saveFailed,
      });
      return null;
    }
  },

  saveNode: async (workId, input) => {
    set({ saving: true, error: "" });
    try {
      const saved = await skillSaveNode(workId, input);
      const refreshed = await skillTreeGet(workId);
      set({ tree: refreshed, selectedId: saved.id, saving: false });
      notifySkillsChanged();
      return saved;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.skills.saveFailed,
      });
      return null;
    }
  },

  createChild: async (workId, input) => {
    set({ saving: true, error: "" });
    try {
      const created = await skillCreateChild(workId, input);
      const refreshed = await skillTreeGet(workId);
      set({ tree: refreshed, selectedId: created.id, saving: false });
      notifySkillsChanged();
      return created;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.skills.createFailed,
      });
      return null;
    }
  },

  deleteNode: async (workId, dirPath) => {
    set({ saving: true, error: "" });
    try {
      const currentTree = get().tree;
      const target = currentTree ? findSkillNodeById(currentTree.root, dirPath) : null;
      const fallbackId = target?.parent_id ?? currentTree?.root.children[0]?.id ?? null;
      await skillDeleteNode(workId, dirPath);
      const refreshed = await skillTreeGet(workId);
      const nextSelected =
        fallbackId && findSkillNodeById(refreshed.root, fallbackId)
          ? fallbackId
          : (refreshed.root.children[0]?.id ?? refreshed.root.id);
      set({ tree: refreshed, selectedId: nextSelected, saving: false });
      notifySkillsChanged();
      return true;
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.skills.deleteFailed,
      });
      return false;
    }
  },

  initDefaults: async (workId) => {
    set({ saving: true, error: "" });
    try {
      const tree = await skillInitDefaults(workId);
      const current = get().selectedId;
      const resolved =
        current && findSkillNodeById(tree.root, current)
          ? current
          : (tree.root.children[0]?.id ?? tree.root.id);
      set({ tree, selectedId: resolved, saving: false });
      notifySkillsChanged();
    } catch (err) {
      set({
        saving: false,
        error: err instanceof Error ? err.message : zhCN.skills.initFailed,
      });
    }
  },

  reset: () => {
    loadSeq++;
    set({
      workId: null,
      tree: null,
      selectedId: null,
      loading: false,
      saving: false,
      error: "",
    });
  },
}));

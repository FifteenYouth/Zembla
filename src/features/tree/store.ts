import { create } from "zustand";
import {
  listWorkTree,
  type OutlineTreeNode,
  type ResourceTreeNode,
  type TreeNodeStatus,
  type WorkTree,
} from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";

export type SelectedTarget = "outline" | "manuscript" | "file";
export type SidebarTab = "after" | "before" | "forge";

export const DEFAULT_SIDEBAR_WIDTH = 248;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 360;

export function clampSidebarWidth(width: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));
}

interface TreeState {
  tree: WorkTree | null;
  loading: boolean;
  error: string;
  activeTab: SidebarTab;
  expandedIds: Record<string, boolean>;
  collapsedSections: Record<string, boolean>;
  selectedNodeId: string | null;
  selectedLabel: string | null;
  selectedPath: string | null;
  selectedTarget: SelectedTarget;
  selectedStatus: TreeNodeStatus | null;
  sidebarVisible: boolean;
  sidebarWidth: number;
  loadTree: () => Promise<void>;
  setTree: (tree: WorkTree) => void;
  clearTree: () => void;
  setActiveTab: (tab: SidebarTab) => void;
  toggleExpand: (id: string) => void;
  setExpanded: (id: string, expanded: boolean) => void;
  toggleSection: (sectionId: string) => void;
  selectOutlineNode: (node: OutlineTreeNode, target: "outline" | "manuscript") => void;
  selectResourceNode: (node: ResourceTreeNode) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
}

function defaultExpandedForTree(tree: WorkTree): Record<string, boolean> {
  const expanded: Record<string, boolean> = {
    [`outline:${tree.outline_root.id}`]: true,
  };
  const firstPart = tree.outline_root.children[0];
  if (firstPart && firstPart.children.length > 0) {
    expanded[`outline:${firstPart.id}`] = true;
    expanded[`manuscript:${firstPart.id}`] = true;
    const firstAct = firstPart.children[0];
    if (firstAct && firstAct.children.length > 0) {
      expanded[`outline:${firstAct.id}`] = true;
      expanded[`manuscript:${firstAct.id}`] = true;
    }
  }
  return expanded;
}

function findFirstChapter(node: OutlineTreeNode): OutlineTreeNode | null {
  if (node.kind === "chapter") return node;
  for (const child of node.children) {
    const found = findFirstChapter(child);
    if (found) return found;
  }
  return null;
}

export const useTreeStore = create<TreeState>((set) => ({
  tree: null,
  loading: false,
  error: "",
  activeTab: "after",
  expandedIds: {},
  collapsedSections: {},
  selectedNodeId: null,
  selectedLabel: null,
  selectedPath: null,
  selectedTarget: "manuscript",
  selectedStatus: null,
  sidebarVisible: true,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,

  setTree: (tree) => {
    const firstChapter = findFirstChapter(tree.outline_root);
    const initialNode = firstChapter ?? tree.outline_root;
    const initialTarget: SelectedTarget = initialNode.kind === "chapter" ? "manuscript" : "outline";
    const initialPath =
      initialTarget === "manuscript" ? initialNode.manuscript_path : initialNode.outline_path;

    set({
      tree,
      loading: false,
      error: "",
      expandedIds: defaultExpandedForTree(tree),
      collapsedSections: {},
      selectedNodeId: initialNode.id,
      selectedLabel: initialNode.label,
      selectedPath: initialPath,
      selectedTarget: initialTarget,
      selectedStatus: initialNode.status,
    });
  },

  loadTree: async () => {
    set({ loading: true, error: "" });
    try {
      const tree = await listWorkTree();
      useTreeStore.getState().setTree(tree);
    } catch (err) {
      const msg = err instanceof Error ? err.message : zhCN.tree.loadFailed;
      set({ loading: false, error: msg });
    }
  },

  clearTree: () =>
    set({
      tree: null,
      loading: false,
      error: "",
      expandedIds: {},
      collapsedSections: {},
      selectedNodeId: null,
      selectedLabel: null,
      selectedPath: null,
      selectedTarget: "manuscript",
      selectedStatus: null,
    }),

  setActiveTab: (activeTab) => set({ activeTab }),

  toggleExpand: (id) =>
    set((state) => ({
      expandedIds: {
        ...state.expandedIds,
        [id]: !state.expandedIds[id],
      },
    })),

  setExpanded: (id, expanded) =>
    set((state) => ({
      expandedIds: {
        ...state.expandedIds,
        [id]: expanded,
      },
    })),

  toggleSection: (sectionId) =>
    set((state) => ({
      collapsedSections: {
        ...state.collapsedSections,
        [sectionId]: !state.collapsedSections[sectionId],
      },
    })),

  selectOutlineNode: (node, target) =>
    set((state) => {
      const resolvedTarget: SelectedTarget = node.kind === "chapter" ? target : "outline";
      const path = resolvedTarget === "outline" ? node.outline_path : node.manuscript_path;
      const expandKey = `${target}:${node.id}`;
      const shouldExpand =
        node.kind !== "chapter" && node.children.length > 0 && !state.expandedIds[expandKey];

      return {
        selectedNodeId: node.id,
        selectedLabel: node.label,
        selectedPath: path,
        selectedTarget: resolvedTarget,
        selectedStatus: node.status,
        expandedIds: shouldExpand ? { ...state.expandedIds, [expandKey]: true } : state.expandedIds,
      };
    }),

  selectResourceNode: (node) =>
    set((state) => {
      if (node.is_dir) {
        return {
          expandedIds: {
            ...state.expandedIds,
            [node.id]: !state.expandedIds[node.id],
          },
        };
      }
      return {
        selectedNodeId: node.id,
        selectedLabel: node.label,
        selectedPath: node.path,
        selectedTarget: "file",
        selectedStatus: node.status,
      };
    }),

  toggleSidebar: () => set((state) => ({ sidebarVisible: !state.sidebarVisible })),

  setSidebarWidth: (width) => set({ sidebarWidth: clampSidebarWidth(width) }),
}));

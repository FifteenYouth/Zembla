import { create } from "zustand";
import {
  createTreeNode,
  deleteTreeNode,
  executeInsertLevel,
  executeRemoveLevel,
  listWorkTree,
  moveTreeNode,
  renameTreeNode,
  reorderTreeNodes,
  updateHierarchyLevels,
  type LevelDefInput,
  type OutlineTreeNode,
  type ResourceTreeNode,
  type TreeNodeStatus,
  type WorkTree,
} from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import { isPanelTab } from "../workspace/panel-tabs";
import { runPanelSwitchGuard } from "../workspace/panel-switch";

export type SelectedTarget = "outline" | "manuscript" | "file";
export type SidebarTab = "after" | "before" | "clips" | "forge" | "preference";

export const DEFAULT_SIDEBAR_WIDTH = 264;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 380;

export function clampSidebarWidth(width: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));
}

interface TreeState {
  tree: WorkTree | null;
  loading: boolean;
  mutating: boolean;
  error: string;
  notice: string;
  activeTab: SidebarTab;
  /**
   * 当前分栏是工作面板，但作者刚在左侧选中了一个文件 / 章节，主区域要回到编辑界面。
   * 见 07 第 7 节：切回作品文件时恢复正常编辑界面。切换分栏时重置。
   */
  panelHidden: boolean;
  expandedIds: Record<string, boolean>;
  collapsedSections: Record<string, boolean>;
  selectedNodeId: string | null;
  selectedLabel: string | null;
  selectedPath: string | null;
  selectedTarget: SelectedTarget;
  selectedStatus: TreeNodeStatus | null;
  sidebarVisible: boolean;
  sidebarWidth: number;
  loadTree: (opts?: { preserveSelection?: boolean }) => Promise<void>;
  setTree: (tree: WorkTree) => void;
  clearTree: () => void;
  clearNotice: () => void;
  setActiveTab: (tab: SidebarTab) => void;
  /**
   * 用户点活动栏时走这里：切到工作面板前先做一次收尾（T4.0a）。
   * 收尾失败就留在当前界面并给出提示，绝不因为切换丢掉未保存的正文。
   */
  switchTab: (tab: SidebarTab) => Promise<void>;
  toggleExpand: (id: string) => void;
  setExpanded: (id: string, expanded: boolean) => void;
  toggleSection: (sectionId: string) => void;
  selectOutlineNode: (node: OutlineTreeNode, target: "outline" | "manuscript") => void;
  selectResourceNode: (node: ResourceTreeNode) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  createNode: (parentPath: string | null, group: string, displayName: string) => Promise<void>;
  renameNode: (path: string, newDisplayName: string) => Promise<void>;
  deleteNode: (path: string) => Promise<void>;
  reorderNodes: (parentPath: string | null, orderedPaths: string[]) => Promise<void>;
  moveNode: (path: string, targetParentPath: string | null) => Promise<void>;
  updateLevels: (levels: LevelDefInput[]) => Promise<void>;
  insertLevel: (
    insertIndex: number,
    newLevel: LevelDefInput,
    defaultContainerName: string,
  ) => Promise<void>;
  removeLevel: (removeIndex: number) => Promise<void>;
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

function findOutlineNodeByPath(node: OutlineTreeNode, path: string): OutlineTreeNode | null {
  if (node.outline_path === path || node.manuscript_path === path) {
    return node;
  }
  for (const child of node.children) {
    const found = findOutlineNodeByPath(child, path);
    if (found) return found;
  }
  return null;
}

function findResourceNodeByPath(
  nodes: readonly ResourceTreeNode[],
  path: string,
): ResourceTreeNode | null {
  for (const item of nodes) {
    if (item.path === path) return item;
    if (item.children.length > 0) {
      const found = findResourceNodeByPath(item.children, path);
      if (found) return found;
    }
  }
  return null;
}

export const useTreeStore = create<TreeState>((set, get) => ({
  tree: null,
  loading: false,
  mutating: false,
  error: "",
  notice: "",
  activeTab: "after",
  panelHidden: false,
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

  loadTree: async (opts) => {
    set({ loading: true, error: "" });
    try {
      const tree = await listWorkTree();
      if (opts?.preserveSelection) {
        const currentId = get().selectedNodeId;
        const currentTarget = get().selectedTarget;
        const matched =
          currentId && currentTarget !== "file"
            ? (function findById(node: OutlineTreeNode): OutlineTreeNode | null {
                if (node.id === currentId) return node;
                for (const child of node.children) {
                  const found = findById(child);
                  if (found) return found;
                }
                return null;
              })(tree.outline_root)
            : null;
        if (matched) {
          const resolvedTarget: SelectedTarget =
            matched.kind === "chapter" && currentTarget === "manuscript" ? "manuscript" : "outline";
          const nextPath =
            resolvedTarget === "manuscript" ? matched.manuscript_path : matched.outline_path;
          set({
            tree,
            loading: false,
            error: "",
            selectedLabel: matched.label,
            selectedPath: nextPath,
            selectedTarget: resolvedTarget,
            selectedStatus: matched.status,
          });
          return;
        }
      }
      get().setTree(tree);
    } catch (err) {
      const msg = err instanceof Error ? err.message : zhCN.tree.loadFailed;
      set({ loading: false, error: msg });
    }
  },

  clearTree: () =>
    set({
      tree: null,
      loading: false,
      mutating: false,
      error: "",
      notice: "",
      panelHidden: false,
      expandedIds: {},
      collapsedSections: {},
      selectedNodeId: null,
      selectedLabel: null,
      selectedPath: null,
      selectedTarget: "manuscript",
      selectedStatus: null,
    }),

  clearNotice: () => set({ notice: "" }),

  setActiveTab: (activeTab) => set({ activeTab }),

  switchTab: async (tab) => {
    const state = get();
    const sameTab = state.activeTab === tab;
    // 同分栏再点一次：面板被「选中文件」藏起来时，把它重新叫出来；其余情况什么都不做。
    if (sameTab && !(isPanelTab(tab) && state.panelHidden)) return;
    if (isPanelTab(tab)) {
      const canLeave = await runPanelSwitchGuard();
      if (!canLeave) {
        set({ notice: zhCN.workspace.panelSwitchBlocked });
        return;
      }
    }
    set({ activeTab: tab, panelHidden: false });
  },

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
        panelHidden: true,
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
        panelHidden: true,
      };
    }),

  toggleSidebar: () => set((state) => ({ sidebarVisible: !state.sidebarVisible })),

  setSidebarWidth: (width) => set({ sidebarWidth: clampSidebarWidth(width) }),

  createNode: async (parentPath, group, displayName) => {
    set({ mutating: true, error: "" });
    try {
      const res = await createTreeNode(parentPath, group, displayName);
      const nextNotice = res.path_length_warning ? zhCN.tree.dialog.pathTooLong : "";
      const outlineMatch = findOutlineNodeByPath(res.tree.outline_root, res.target_path);
      if (outlineMatch) {
        set((state) => ({
          tree: res.tree,
          mutating: false,
          notice: nextNotice,
          selectedNodeId: outlineMatch.id,
          selectedLabel: outlineMatch.label,
          selectedPath:
            outlineMatch.kind === "chapter" ? outlineMatch.outline_path : outlineMatch.outline_path,
          selectedTarget: "outline",
          selectedStatus: outlineMatch.status,
          expandedIds: {
            ...state.expandedIds,
            [`outline:${res.tree.outline_root.id}`]: true,
            [`outline:${outlineMatch.id}`]: true,
          },
        }));
        return;
      }
      for (const grp of res.tree.groups) {
        const found = findResourceNodeByPath(grp.items, res.target_path);
        if (found) {
          set({
            tree: res.tree,
            mutating: false,
            notice: nextNotice,
            selectedNodeId: found.id,
            selectedLabel: found.label,
            selectedPath: found.path,
            selectedTarget: "file",
            selectedStatus: found.status,
          });
          return;
        }
      }
      set({ tree: res.tree, mutating: false, notice: nextNotice });
    } catch (err) {
      set({ mutating: false });
      throw err;
    }
  },

  renameNode: async (path, newDisplayName) => {
    set({ mutating: true, error: "" });
    try {
      const res = await renameTreeNode(path, newDisplayName);
      const nextNotice = res.path_length_warning ? zhCN.tree.dialog.pathTooLong : "";
      const prevTarget = get().selectedTarget;
      const outlineMatch = findOutlineNodeByPath(res.tree.outline_root, res.target_path);
      if (outlineMatch) {
        const target =
          outlineMatch.kind === "chapter" && prevTarget === "manuscript" ? "manuscript" : "outline";
        set({
          tree: res.tree,
          mutating: false,
          notice: nextNotice,
          selectedNodeId: outlineMatch.id,
          selectedLabel: outlineMatch.label,
          selectedPath:
            target === "manuscript" ? outlineMatch.manuscript_path : outlineMatch.outline_path,
          selectedTarget: target,
          selectedStatus: outlineMatch.status,
        });
        return;
      }
      for (const grp of res.tree.groups) {
        const found = findResourceNodeByPath(grp.items, res.target_path);
        if (found) {
          set({
            tree: res.tree,
            mutating: false,
            notice: nextNotice,
            selectedNodeId: found.id,
            selectedLabel: found.label,
            selectedPath: found.path,
            selectedTarget: "file",
            selectedStatus: found.status,
          });
          return;
        }
      }
      set({ tree: res.tree, mutating: false, notice: nextNotice });
    } catch (err) {
      set({ mutating: false });
      throw err;
    }
  },

  deleteNode: async (path) => {
    set({ mutating: true, error: "" });
    try {
      const nextTree = await deleteTreeNode(path);
      set((state) => {
        const stillExists =
          state.selectedPath !== null &&
          (findOutlineNodeByPath(nextTree.outline_root, state.selectedPath) !== null ||
            nextTree.groups.some(
              (g) => findResourceNodeByPath(g.items, state.selectedPath ?? "") !== null,
            ));
        return {
          tree: nextTree,
          mutating: false,
          ...(stillExists
            ? {}
            : {
                selectedNodeId: null,
                selectedLabel: null,
                selectedPath: null,
                selectedStatus: null,
              }),
        };
      });
    } catch (err) {
      set({ mutating: false });
      throw err;
    }
  },

  reorderNodes: async (parentPath, orderedPaths) => {
    set({ mutating: true, error: "" });
    try {
      const nextTree = await reorderTreeNodes(parentPath, orderedPaths);
      set({ tree: nextTree, mutating: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : zhCN.tree.dialog.actionFailed;
      set({ mutating: false, error: msg });
      throw err;
    }
  },

  moveNode: async (path, targetParentPath) => {
    set({ mutating: true, error: "" });
    try {
      const res = await moveTreeNode(path, targetParentPath);
      set({ tree: res.tree, mutating: false, notice: zhCN.preference.moveSuccess });
    } catch (err) {
      set({ mutating: false });
      throw err;
    }
  },

  updateLevels: async (levels) => {
    set({ mutating: true, error: "" });
    try {
      const nextTree = await updateHierarchyLevels(levels);
      set({ tree: nextTree, mutating: false, notice: zhCN.preference.applyTemplateSuccess });
    } catch (err) {
      set({ mutating: false });
      throw err;
    }
  },

  insertLevel: async (insertIndex, newLevel, defaultContainerName) => {
    set({ mutating: true, error: "" });
    try {
      const nextTree = await executeInsertLevel(insertIndex, newLevel, defaultContainerName);
      set({ tree: nextTree, mutating: false });
    } catch (err) {
      set({ mutating: false });
      throw err;
    }
  },

  removeLevel: async (removeIndex) => {
    set({ mutating: true, error: "" });
    try {
      const nextTree = await executeRemoveLevel(removeIndex);
      set({ tree: nextTree, mutating: false });
    } catch (err) {
      set({ mutating: false });
      throw err;
    }
  },
}));

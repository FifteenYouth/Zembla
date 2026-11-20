import {
  memo,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Flame,
  Folder,
  Globe,
  Layers,
  MapPin,
  Network,
  NotebookPen,
  Pencil,
  PenLine,
  Plus,
  ScrollText,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  previewTreeImpact,
  type ImpactPreview,
  type OutlineTreeNode,
  type ResourceGroup,
  type ResourceTreeNode,
  type TreeNodeStatus,
} from "../../ipc/client";
import { ActivityRail } from "./ActivityRail";
import { clampSidebarWidth, useTreeStore } from "./store";
import { PreferencePanel } from "../preference/PreferencePanel";

const t = zhCN.tree;

const STATUS_DOT_CLASS: Record<TreeNodeStatus, string> = {
  draft: "bg-ink-faint",
  revising: "bg-accent",
  done: "bg-ok",
};

type ContextMenuState =
  | {
      kind: "outline";
      x: number;
      y: number;
      node: OutlineTreeNode;
      nodePath: string | null;
      parentPath: string | null;
      siblingPaths: string[];
      siblingIndex: number;
    }
  | {
      kind: "resource";
      x: number;
      y: number;
      groupId: string;
      node: ResourceTreeNode;
      folderPath: string | null;
    };

type DialogState =
  | {
      mode: "create";
      parentPath: string | null;
      group: string;
      heading: string;
    }
  | {
      mode: "rename";
      path: string;
      initialName: string;
    }
  | {
      mode: "delete";
      path: string;
      label: string;
    };

interface DragState {
  sectionKey: string;
  parentPath: string | null;
  siblingPaths: string[];
  fromIndex: number;
}

interface DropTargetState {
  sectionKey: string;
  index: number;
  position: "before" | "after";
}

function StatusDot({ status }: { status: TreeNodeStatus | null }) {
  if (!status) return null;
  const label = t.statusLabels[status];
  return (
    <span
      title={label}
      aria-label={label}
      data-status={status}
      className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_CLASS[status]}`}
    />
  );
}

function GroupIcon({ groupId }: { groupId: string }) {
  switch (groupId) {
    case "entries":
      return <Users size={14} strokeWidth={1.5} className="shrink-0" />;
    case "materials":
      return <NotebookPen size={14} strokeWidth={1.5} className="shrink-0" />;
    case "guides":
      return <ScrollText size={14} strokeWidth={1.5} className="shrink-0" />;
    case "workbench":
      return <Network size={14} strokeWidth={1.5} className="shrink-0" />;
    default:
      return <Folder size={14} strokeWidth={1.5} className="shrink-0" />;
  }
}

function ResourceNodeIcon({ groupId, node }: { groupId: string; node: ResourceTreeNode }) {
  if (node.is_dir) {
    if (groupId === "entries") {
      if (node.label === "人物") {
        return <Users size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
      }
      if (node.label === "地点") {
        return <MapPin size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
      }
    }
    if (groupId === "materials") {
      if (node.label === "灵感") {
        return <Flame size={14} strokeWidth={1.5} className="shrink-0 text-accent" />;
      }
      if (node.label === "网页摘录") {
        return <Globe size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
      }
      if (node.label === "笔记") {
        return <NotebookPen size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
      }
    }
    return <Folder size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
  }
  if (groupId === "guides") {
    return <ScrollText size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
  }
  if (groupId === "workbench") {
    return <Network size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
  }
  return <FileText size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />;
}

function nodePrimaryPath(node: OutlineTreeNode): string | null {
  return node.outline_path ?? node.manuscript_path;
}

function resolveResourceFolderPath(groupId: string, node: ResourceTreeNode): string | null {
  if (!node.is_dir) return null;
  if (node.id.startsWith("dir:")) {
    const raw = node.id.slice(4);
    const prefixMap: Record<string, string> = {
      entries: "设定",
      materials: "资料",
      guides: "指南",
      workbench: "工作台",
    };
    const slash = raw.indexOf("/");
    const head = slash === -1 ? raw : raw.slice(0, slash);
    const tail = slash === -1 ? "" : raw.slice(slash + 1);
    const mappedHead = prefixMap[head] ?? head;
    return tail ? `${mappedHead}/${tail}` : mappedHead;
  }
  return groupId;
}

const OutlineNodeRow = memo(function OutlineNodeRow({
  node,
  depth,
  sectionTarget,
  parentPath,
  siblingPaths,
  siblingIndex,
  dragState,
  dropTarget,
  onOpenContextMenu,
  onStartDrag,
  onDragOverRow,
  onDropRow,
  onEndDrag,
}: {
  node: OutlineTreeNode;
  depth: number;
  sectionTarget: "outline" | "manuscript";
  parentPath: string | null;
  siblingPaths: string[];
  siblingIndex: number;
  dragState: DragState | null;
  dropTarget: DropTargetState | null;
  onOpenContextMenu: (
    event: ReactMouseEvent,
    node: OutlineTreeNode,
    parentPath: string | null,
    siblingPaths: string[],
    siblingIndex: number,
  ) => void;
  onStartDrag: (
    sectionKey: string,
    parentPath: string | null,
    siblingPaths: string[],
    index: number,
  ) => void;
  onDragOverRow: (
    event: ReactDragEvent,
    sectionKey: string,
    parentPath: string | null,
    index: number,
  ) => void;
  onDropRow: (event: ReactDragEvent) => void;
  onEndDrag: () => void;
}) {
  const expandKey = `${sectionTarget}:${node.id}`;
  const expanded = useTreeStore((s) => Boolean(s.expandedIds[expandKey]));
  const isSelected = useTreeStore(
    (s) => s.selectedNodeId === node.id && s.selectedTarget === sectionTarget,
  );
  const toggleExpand = useTreeStore((s) => s.toggleExpand);
  const selectOutlineNode = useTreeStore((s) => s.selectOutlineNode);

  const hasChildren = node.children.length > 0;
  const isChapter = node.kind === "chapter";
  const isRoot = node.kind === "root";
  const nodePath = nodePrimaryPath(node);
  // 缩进 16px/层，见 07 第 7 节
  const indentPx = 9 + depth * 16;
  const mutedUncreated =
    isChapter && sectionTarget === "manuscript" && node.manuscript_path === null;

  const sectionKey = `${sectionTarget}:${parentPath ?? "root"}`;
  const canDrag = !isRoot && nodePath !== null && siblingPaths.length > 1;
  const isDropMatch =
    dragState !== null &&
    dragState.sectionKey === sectionKey &&
    dropTarget !== null &&
    dropTarget.sectionKey === sectionKey &&
    dropTarget.index === siblingIndex;

  const childPaths = node.children.map(nodePrimaryPath).filter((p): p is string => p !== null);

  function onRowClick() {
    if (isChapter) {
      selectOutlineNode(node, sectionTarget);
      return;
    }
    if (sectionTarget === "manuscript") {
      toggleExpand(expandKey);
      return;
    }
    if (hasChildren && expanded && isSelected) {
      toggleExpand(expandKey);
    } else {
      selectOutlineNode(node, "outline");
    }
  }

  return (
    <li role="treeitem" aria-expanded={hasChildren ? expanded : undefined}>
      <div
        draggable={canDrag}
        onDragStart={() => {
          if (canDrag) {
            onStartDrag(sectionKey, parentPath, siblingPaths, siblingIndex);
          }
        }}
        onDragOver={(e) => onDragOverRow(e, sectionKey, parentPath, siblingIndex)}
        onDrop={onDropRow}
        onDragEnd={onEndDrag}
        onContextMenu={(e) => onOpenContextMenu(e, node, parentPath, siblingPaths, siblingIndex)}
        className={`relative flex h-[34px] items-center gap-1 rounded-sm pr-2 text-[13px] whitespace-nowrap ${
          isDropMatch && dropTarget.position === "before"
            ? "border-t-2 border-accent"
            : isDropMatch && dropTarget.position === "after"
              ? "border-b-2 border-accent"
              : ""
        } ${
          isSelected
            ? "bg-accent-soft font-semibold text-ink before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-[2px] before:rounded-full before:bg-accent"
            : mutedUncreated
              ? "text-ink-soft hover:bg-row-hover"
              : "text-ink hover:bg-row-hover"
        }`}
        style={{ paddingLeft: `${indentPx}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={expanded ? `折叠${node.label}` : `展开${node.label}`}
            onClick={(e) => {
              e.stopPropagation();
              toggleExpand(expandKey);
            }}
            className="flex h-4 w-3.5 shrink-0 items-center justify-center rounded-sm text-ink-faint hover:text-ink"
          >
            {expanded ? (
              <ChevronDown size={12} strokeWidth={1.5} />
            ) : (
              <ChevronRight size={12} strokeWidth={1.5} />
            )}
          </button>
        ) : (
          <span className="w-3.5 shrink-0" aria-hidden="true" />
        )}

        <button
          type="button"
          title={node.label}
          onClick={onRowClick}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {isRoot ? (
            <BookOpen size={14} strokeWidth={1.5} className="shrink-0 text-ink-soft" />
          ) : node.kind === "container" ? (
            <Layers size={14} strokeWidth={1.5} className="shrink-0 text-ink-soft" />
          ) : (
            <FileText size={14} strokeWidth={1.5} className="shrink-0 text-ink-faint" />
          )}
          <span className="min-w-0 flex-1 truncate">{node.label}</span>
        </button>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {!isChapter && hasChildren && !expanded && node.chapter_count > 0 && (
            <span className="text-[11px] text-ink-faint tabular-nums">{node.chapter_count}</span>
          )}
          {(isChapter || sectionTarget === "outline") && <StatusDot status={node.status} />}
        </div>
      </div>

      {hasChildren && expanded && (
        <ul role="group" className="m-0 list-none p-0">
          {node.children.map((child, idx) => (
            <OutlineNodeRow
              key={`${sectionTarget}:${child.id}`}
              node={child}
              depth={depth + 1}
              sectionTarget={sectionTarget}
              parentPath={isRoot ? null : nodePath}
              siblingPaths={childPaths}
              siblingIndex={idx}
              dragState={dragState}
              dropTarget={dropTarget}
              onOpenContextMenu={onOpenContextMenu}
              onStartDrag={onStartDrag}
              onDragOverRow={onDragOverRow}
              onDropRow={onDropRow}
              onEndDrag={onEndDrag}
            />
          ))}
        </ul>
      )}
    </li>
  );
});

const ResourceNodeRow = memo(function ResourceNodeRow({
  groupId,
  node,
  depth,
  onOpenContextMenu,
}: {
  groupId: string;
  node: ResourceTreeNode;
  depth: number;
  onOpenContextMenu: (event: ReactMouseEvent, groupId: string, node: ResourceTreeNode) => void;
}) {
  const expanded = useTreeStore((s) => Boolean(s.expandedIds[node.id]));
  const isSelected = useTreeStore(
    (s) => s.selectedNodeId === node.id && s.selectedTarget === "file",
  );
  const selectResourceNode = useTreeStore((s) => s.selectResourceNode);

  const hasChildren = node.children.length > 0;
  const indentPx = 9 + depth * 16;

  return (
    <li role="treeitem" aria-expanded={node.is_dir && hasChildren ? expanded : undefined}>
      <div
        onContextMenu={(e) => onOpenContextMenu(e, groupId, node)}
        className={`relative flex h-[34px] items-center gap-1 rounded-sm pr-2 text-[13px] whitespace-nowrap ${
          isSelected
            ? "bg-accent-soft font-semibold text-ink before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-[2px] before:rounded-full before:bg-accent"
            : "text-ink hover:bg-row-hover"
        }`}
        style={{ paddingLeft: `${indentPx}px` }}
      >
        {node.is_dir && hasChildren ? (
          <span className="flex h-4 w-3.5 shrink-0 items-center justify-center text-ink-faint">
            {expanded ? (
              <ChevronDown size={12} strokeWidth={1.5} />
            ) : (
              <ChevronRight size={12} strokeWidth={1.5} />
            )}
          </span>
        ) : (
          <span className="w-3.5 shrink-0" aria-hidden="true" />
        )}

        <button
          type="button"
          title={node.label}
          onClick={() => selectResourceNode(node)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <ResourceNodeIcon groupId={groupId} node={node} />
          <span className="min-w-0 flex-1 truncate">{node.label}</span>
        </button>

        {node.is_dir ? (
          node.file_count > 0 && (
            <span className="ml-auto text-[11px] text-ink-faint tabular-nums">
              {node.file_count}
            </span>
          )
        ) : (
          <StatusDot status={node.status} />
        )}
      </div>

      {node.is_dir && hasChildren && expanded && (
        <ul role="group" className="m-0 list-none p-0">
          {node.children.map((child) => (
            <ResourceNodeRow
              key={child.id}
              groupId={groupId}
              node={child}
              depth={depth + 1}
              onOpenContextMenu={onOpenContextMenu}
            />
          ))}
        </ul>
      )}
    </li>
  );
});

function CollapsibleSectionHeader({
  sectionId,
  label,
  count,
  icon,
  onCreate,
}: {
  sectionId: string;
  label: string;
  count: number;
  icon: React.ReactNode;
  onCreate?: (() => void) | undefined;
}) {
  const collapsed = useTreeStore((s) => Boolean(s.collapsedSections[sectionId]));
  const toggleSection = useTreeStore((s) => s.toggleSection);

  return (
    <div className="group/sec flex h-9 items-center justify-between rounded-sm px-[9px] text-[13px] font-semibold text-ink-soft hover:bg-row-hover/70 hover:text-ink">
      <button
        type="button"
        aria-expanded={!collapsed}
        onClick={() => toggleSection(sectionId)}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        {collapsed ? (
          <ChevronRight size={12} strokeWidth={1.5} className="text-ink-faint" />
        ) : (
          <ChevronDown size={12} strokeWidth={1.5} className="text-ink-faint" />
        )}
        {icon}
        <span>{label}</span>
      </button>
      <div className="flex items-center gap-1">
        {onCreate && (
          <button
            type="button"
            title={`${t.actions.createItem} · ${label}`}
            aria-label={`${t.actions.createItem}${label}`}
            onClick={(e) => {
              e.stopPropagation();
              onCreate();
            }}
            className="flex h-5 w-5 items-center justify-center rounded-sm text-ink-faint opacity-0 transition-opacity group-focus-within/sec:opacity-100 group-hover/sec:opacity-100 hover:bg-bg-muted hover:text-ink"
          >
            <Plus size={13} strokeWidth={1.6} />
          </button>
        )}
        {count > 0 && <span className="font-normal text-ink-faint tabular-nums">{count}</span>}
      </div>
    </div>
  );
}

function ResourceGroupSection({
  group,
  onCreate,
  onOpenContextMenu,
}: {
  group: ResourceGroup;
  onCreate?: (() => void) | undefined;
  onOpenContextMenu: (event: ReactMouseEvent, groupId: string, node: ResourceTreeNode) => void;
}) {
  const collapsed = useTreeStore((s) => Boolean(s.collapsedSections[group.id]));

  return (
    <section className="mb-3" aria-label={group.label}>
      <CollapsibleSectionHeader
        sectionId={group.id}
        label={group.label}
        count={group.file_count}
        icon={<GroupIcon groupId={group.id} />}
        onCreate={onCreate}
      />
      {!collapsed &&
        (group.items.length === 0 ? (
          <p className="px-6 py-1 text-[12px] text-ink-faint">{t.emptyGroup}</p>
        ) : (
          <ul role="tree" className="m-0 list-none p-0 pt-0.5">
            {group.items.map((item) => (
              <ResourceNodeRow
                key={item.id}
                groupId={group.id}
                node={item}
                depth={0}
                onOpenContextMenu={onOpenContextMenu}
              />
            ))}
          </ul>
        ))}
    </section>
  );
}

/** 左侧文件树侧栏：支持 After/Before/Forge 分栏切换、新建、改名、删除与拖拽/菜单排序。 */
export function FileTree() {
  const tree = useTreeStore((s) => s.tree);
  const loading = useTreeStore((s) => s.loading);
  const mutating = useTreeStore((s) => s.mutating);
  const error = useTreeStore((s) => s.error);
  const notice = useTreeStore((s) => s.notice);
  const activeTab = useTreeStore((s) => s.activeTab);
  const setActiveTab = useTreeStore((s) => s.setActiveTab);
  const collapsedSections = useTreeStore((s) => s.collapsedSections);
  const sidebarVisible = useTreeStore((s) => s.sidebarVisible);
  const sidebarWidth = useTreeStore((s) => s.sidebarWidth);
  const loadTree = useTreeStore((s) => s.loadTree);
  const clearNotice = useTreeStore((s) => s.clearNotice);
  const toggleSidebar = useTreeStore((s) => s.toggleSidebar);
  const setSidebarWidth = useTreeStore((s) => s.setSidebarWidth);
  const createNode = useTreeStore((s) => s.createNode);
  const renameNode = useTreeStore((s) => s.renameNode);
  const deleteNode = useTreeStore((s) => s.deleteNode);
  const reorderNodes = useTreeStore((s) => s.reorderNodes);

  const draggingResizeRef = useRef(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [inputValue, setInputValue] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [impact, setImpact] = useState<ImpactPreview | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);

  const [dragState, setDragState] = useState<DragState | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTargetState | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    function close() {
      setContextMenu(null);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setContextMenu(null);
    }
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [contextMenu]);

  function fetchImpact(path: string) {
    setImpact(null);
    setImpactLoading(true);
    previewTreeImpact(path)
      .then((res) => {
        setImpact(res);
      })
      .catch(() => {
        setImpact(null);
      })
      .finally(() => {
        setImpactLoading(false);
      });
  }

  function startResize(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    draggingResizeRef.current = true;
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    document.body.style.cursor = "col-resize";

    function onMove(moveEvent: MouseEvent) {
      if (!draggingResizeRef.current) return;
      setSidebarWidth(clampSidebarWidth(startWidth + (moveEvent.clientX - startX)));
    }

    function onUp() {
      draggingResizeRef.current = false;
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function openCreateDialog(parentPath: string | null, group: string, heading: string) {
    setContextMenu(null);
    setDialogError("");
    setInputValue("");
    setImpact(null);
    setImpactLoading(false);
    setDialog({ mode: "create", parentPath, group, heading });
  }

  function openRenameDialog(path: string, initialName: string) {
    setContextMenu(null);
    setDialogError("");
    setInputValue(initialName);
    setDialog({ mode: "rename", path, initialName });
    fetchImpact(path);
  }

  function openDeleteDialog(path: string, label: string) {
    setContextMenu(null);
    setDialogError("");
    setDialog({ mode: "delete", path, label });
    fetchImpact(path);
  }

  function handleOutlineContextMenu(
    event: ReactMouseEvent,
    node: OutlineTreeNode,
    parentPath: string | null,
    siblingPaths: string[],
    siblingIndex: number,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const x = Math.min(event.clientX, window.innerWidth - 180);
    const y = Math.min(event.clientY, window.innerHeight - 200);
    setContextMenu({
      kind: "outline",
      x,
      y,
      node,
      nodePath: nodePrimaryPath(node),
      parentPath,
      siblingPaths,
      siblingIndex,
    });
  }

  function handleResourceContextMenu(
    event: ReactMouseEvent,
    groupId: string,
    node: ResourceTreeNode,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const x = Math.min(event.clientX, window.innerWidth - 180);
    const y = Math.min(event.clientY, window.innerHeight - 160);
    setContextMenu({
      kind: "resource",
      x,
      y,
      groupId,
      node,
      folderPath: resolveResourceFolderPath(groupId, node),
    });
  }

  function handleStartDrag(
    sectionKey: string,
    parentPath: string | null,
    siblingPaths: string[],
    fromIndex: number,
  ) {
    setDragState({ sectionKey, parentPath, siblingPaths, fromIndex });
  }

  function handleDragOverRow(
    event: ReactDragEvent,
    sectionKey: string,
    _parentPath: string | null,
    index: number,
  ) {
    if (!dragState || dragState.sectionKey !== sectionKey) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const position = event.clientY - rect.top < rect.height / 2 ? "before" : "after";
    setDropTarget({ sectionKey, index, position });
  }

  function handleDropRow(event: ReactDragEvent) {
    event.preventDefault();
    if (!dragState || !dropTarget || dragState.sectionKey !== dropTarget.sectionKey) {
      setDragState(null);
      setDropTarget(null);
      return;
    }
    const nextOrder = [...dragState.siblingPaths];
    const [moved] = nextOrder.splice(dragState.fromIndex, 1);
    if (!moved) {
      setDragState(null);
      setDropTarget(null);
      return;
    }
    let insertAt = dropTarget.index;
    if (dropTarget.position === "after") {
      insertAt += 1;
    }
    if (dragState.fromIndex < insertAt) {
      insertAt -= 1;
    }
    nextOrder.splice(insertAt, 0, moved);
    const parent = dragState.parentPath;
    setDragState(null);
    setDropTarget(null);
    if (nextOrder.some((p, idx) => p !== dragState.siblingPaths[idx])) {
      void reorderNodes(parent, nextOrder);
    }
  }

  function handleEndDrag() {
    setDragState(null);
    setDropTarget(null);
  }

  async function moveSiblingBy(
    parentPath: string | null,
    siblingPaths: string[],
    fromIndex: number,
    delta: -1 | 1,
  ) {
    setContextMenu(null);
    const toIndex = fromIndex + delta;
    if (toIndex < 0 || toIndex >= siblingPaths.length) return;
    const nextOrder = [...siblingPaths];
    const [item] = nextOrder.splice(fromIndex, 1);
    if (!item) return;
    nextOrder.splice(toIndex, 0, item);
    await reorderNodes(parentPath, nextOrder);
  }

  async function submitDialog(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog || mutating) return;
    setDialogError("");
    try {
      if (dialog.mode === "create") {
        if (!inputValue.trim()) return;
        await createNode(dialog.parentPath, dialog.group, inputValue.trim());
        setDialog(null);
      } else if (dialog.mode === "rename") {
        if (!inputValue.trim()) return;
        await renameNode(dialog.path, inputValue.trim());
        setDialog(null);
      } else if (dialog.mode === "delete") {
        await deleteNode(dialog.path);
        setDialog(null);
      }
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : t.dialog.actionFailed);
    }
  }

  // 四个工作区域各自看什么：After 是大纲与正文（走 outline 树），其余三栏看资源分组。
  // 设定与资料原本合并在 Before，加入 Clips 后拆开：设定归 Before，资料与灵感归 Clips。
  const visibleGroups =
    tree?.groups.filter((group) => {
      if (activeTab === "before") {
        return group.id === "entries";
      }
      if (activeTab === "clips") {
        return group.id === "materials";
      }
      if (activeTab === "forge") {
        return group.id === "guides" || group.id === "workbench" || group.id === "other";
      }
      return false;
    }) ?? [];

  const outlineCollapsed = Boolean(collapsedSections.outline);
  const manuscriptCollapsed = Boolean(collapsedSections.manuscript);
  const manuscriptRootChildren = tree?.outline_root.children ?? [];
  const manuscriptTopPaths = manuscriptRootChildren
    .map(nodePrimaryPath)
    .filter((p): p is string => p !== null);

  const tabMeta = t.tabMeta[activeTab];

  return (
    <div className="relative flex h-full shrink-0">
      <ActivityRail />

      <aside
        aria-label={tabMeta.en}
        aria-hidden={!sidebarVisible}
        style={{ width: sidebarVisible ? `${sidebarWidth}px` : "0px" }}
        className={`h-full overflow-hidden bg-panel transition-[width] duration-160 ease-out ${
          sidebarVisible ? "border-r border-line" : "border-r-0"
        }`}
      >
        <div
          className="flex h-full flex-col"
          style={{ width: `${sidebarWidth}px` }}
          hidden={!sidebarVisible}
        >
          <div className="shrink-0 px-[19px] pt-[22px] pb-[14px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold tracking-[0.17em] text-ink-faint select-none">
                {t.navEyebrow}
              </span>
              <button
                type="button"
                title={t.collapseSidebar}
                aria-label={t.collapseSidebar}
                onClick={toggleSidebar}
                className="flex h-6 w-6 items-center justify-center rounded-[5px] text-ink-faint hover:bg-bg-muted/70 hover:text-ink"
              >
                <ChevronLeft size={15} strokeWidth={1.5} />
              </button>
            </div>

            <div className="mt-1.5 mb-[15px] flex items-baseline gap-2.5">
              <h1 className="font-[family-name:var(--font-serif)] text-[23px] leading-tight font-semibold tracking-[0.01em] text-ink">
                {tabMeta.en}
              </h1>
              <span className="text-[12.5px] text-ink-soft">{tabMeta.cn}</span>
            </div>

            {/* 搜索入口占位（阶段 9 接入 Ctrl+Shift+F / Ctrl+P） */}
            <div className="flex h-9 items-center gap-2 rounded-[7px] border border-line bg-row-hover px-2.5 text-[12.5px] text-ink-soft">
              <Search size={14} strokeWidth={1.5} className="shrink-0" />
              <span>{t.searchPlaceholder}</span>
              <kbd className="ml-auto font-[family-name:var(--font-sans)] text-[11px] text-ink-faint">
                {t.searchShortcut}
              </kbd>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2.5 pb-5">
            {notice && (
              <div
                role="status"
                className="mx-0.5 mb-2 flex items-start justify-between gap-1.5 rounded-sm bg-accent-soft px-2 py-1.5 text-[11px] text-ink"
              >
                <span>{notice}</span>
                <button
                  type="button"
                  aria-label={t.dialog.cancel}
                  onClick={clearNotice}
                  className="shrink-0 text-ink-soft hover:text-ink"
                >
                  ×
                </button>
              </div>
            )}

            {loading && !tree && (
              <p className="px-2 py-2 text-[12px] text-ink-faint">{t.loading}</p>
            )}

            {error && (
              <div className="px-2 py-2 text-[12px] text-danger">
                <p>{error}</p>
                <button
                  type="button"
                  onClick={() => void loadTree()}
                  className="mt-1 rounded-sm border border-line bg-bg px-2 py-0.5 text-[12px] text-ink hover:bg-bg-muted"
                >
                  {t.retry}
                </button>
              </div>
            )}

            {tree && activeTab === "preference" && <PreferencePanel />}

            {tree && activeTab === "after" && (tree.levels ?? []).length === 0 && (
              <div className="mx-1 my-3 rounded-md border border-line bg-bg p-4 text-center">
                <Layers size={22} className="mx-auto mb-2 text-ink-faint" />
                <h2 className="text-xs font-medium text-ink">{t.afterNoLevelsTitle}</h2>
                <p className="mt-1 text-[11px] leading-normal text-ink-soft">
                  {t.afterNoLevelsDesc}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab("preference")}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-sm bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                >
                  <SlidersHorizontal size={13} />
                  <span>{t.goToPreference}</span>
                </button>
              </div>
            )}

            {tree && activeTab === "after" && (tree.levels ?? []).length > 0 && (
              <>
                <section className="mb-3" aria-label={t.outlineGroup}>
                  <CollapsibleSectionHeader
                    sectionId="outline"
                    label={t.outlineGroup}
                    count={tree.outline_root.chapter_count}
                    icon={<BookOpen size={14} strokeWidth={1.5} className="shrink-0" />}
                    onCreate={() => openCreateDialog(null, "outline", t.outlineGroup)}
                  />
                  {!outlineCollapsed && (
                    <ul role="tree" className="m-0 list-none p-0 pt-0.5">
                      <OutlineNodeRow
                        node={tree.outline_root}
                        depth={0}
                        sectionTarget="outline"
                        parentPath={null}
                        siblingPaths={[]}
                        siblingIndex={0}
                        dragState={dragState}
                        dropTarget={dropTarget}
                        onOpenContextMenu={handleOutlineContextMenu}
                        onStartDrag={handleStartDrag}
                        onDragOverRow={handleDragOverRow}
                        onDropRow={handleDropRow}
                        onEndDrag={handleEndDrag}
                      />
                    </ul>
                  )}
                </section>

                <section className="mb-3" aria-label={t.manuscriptGroup}>
                  <CollapsibleSectionHeader
                    sectionId="manuscript"
                    label={t.manuscriptGroup}
                    count={tree.outline_root.chapter_count}
                    icon={<PenLine size={14} strokeWidth={1.5} className="shrink-0" />}
                    onCreate={() => openCreateDialog(null, "outline", t.manuscriptGroup)}
                  />
                  {!manuscriptCollapsed && (
                    <ul role="tree" className="m-0 list-none p-0 pt-0.5">
                      {manuscriptRootChildren.map((child, idx) => (
                        <OutlineNodeRow
                          key={`manuscript:${child.id}`}
                          node={child}
                          depth={0}
                          sectionTarget="manuscript"
                          parentPath={null}
                          siblingPaths={manuscriptTopPaths}
                          siblingIndex={idx}
                          dragState={dragState}
                          dropTarget={dropTarget}
                          onOpenContextMenu={handleOutlineContextMenu}
                          onStartDrag={handleStartDrag}
                          onDragOverRow={handleDragOverRow}
                          onDropRow={handleDropRow}
                          onEndDrag={handleEndDrag}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}

            {tree && activeTab === "clips" && (
              <p className="px-2.5 pb-3 text-[11.5px] leading-[1.7] text-ink-faint">
                {t.clipsIntro}
              </p>
            )}

            {tree &&
              activeTab !== "after" &&
              activeTab !== "preference" &&
              visibleGroups.map((group) => (
                <ResourceGroupSection
                  key={group.id}
                  group={group}
                  onCreate={
                    group.id === "other"
                      ? undefined
                      : () => openCreateDialog(null, group.id, group.label)
                  }
                  onOpenContextMenu={handleResourceContextMenu}
                />
              ))}
          </div>

          <div className="shrink-0 border-t border-line px-[19px] py-3 text-[11px] leading-relaxed text-ink-faint">
            <strong className="block text-[12px] font-medium text-ink-soft">
              {tree?.work_title ?? t.workMark}
            </strong>
            {t.navFoot}
          </div>
        </div>
      </aside>

      {sidebarVisible && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t.resizeSidebar}
          onMouseDown={startResize}
          className="absolute top-0 right-0 z-10 h-full w-[6px] translate-x-1/2 cursor-col-resize"
        />
      )}

      {contextMenu && (
        <div
          role="menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-40 min-w-[148px] rounded-[8px] border border-line bg-bg p-1 text-[12.5px] text-ink shadow-pop"
        >
          {contextMenu.kind === "outline" ? (
            <>
              {(contextMenu.node.kind === "root" || contextMenu.node.kind === "container") && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    openCreateDialog(
                      contextMenu.node.kind === "root" ? null : contextMenu.nodePath,
                      "outline",
                      contextMenu.node.label,
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-muted"
                >
                  <Plus size={13} strokeWidth={1.5} />
                  <span>{t.actions.createChild}</span>
                </button>
              )}
              {contextMenu.node.kind !== "root" && contextMenu.nodePath && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      openRenameDialog(contextMenu.nodePath ?? "", contextMenu.node.title)
                    }
                    className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-muted"
                  >
                    <Pencil size={13} strokeWidth={1.5} />
                    <span>{t.actions.rename}</span>
                  </button>
                  {contextMenu.siblingIndex > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        void moveSiblingBy(
                          contextMenu.parentPath,
                          contextMenu.siblingPaths,
                          contextMenu.siblingIndex,
                          -1,
                        )
                      }
                      className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-muted"
                    >
                      <ArrowUp size={13} strokeWidth={1.5} />
                      <span>{t.actions.moveUp}</span>
                    </button>
                  )}
                  {contextMenu.siblingIndex + 1 < contextMenu.siblingPaths.length && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() =>
                        void moveSiblingBy(
                          contextMenu.parentPath,
                          contextMenu.siblingPaths,
                          contextMenu.siblingIndex,
                          1,
                        )
                      }
                      className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-muted"
                    >
                      <ArrowDown size={13} strokeWidth={1.5} />
                      <span>{t.actions.moveDown}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      openDeleteDialog(contextMenu.nodePath ?? "", contextMenu.node.label)
                    }
                    className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-danger hover:bg-bg-muted"
                  >
                    <Trash2 size={13} strokeWidth={1.5} />
                    <span>{t.actions.delete}</span>
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {contextMenu.node.is_dir && contextMenu.folderPath && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    openCreateDialog(
                      contextMenu.folderPath,
                      contextMenu.groupId,
                      contextMenu.node.label,
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-muted"
                >
                  <Plus size={13} strokeWidth={1.5} />
                  <span>{t.actions.createItem}</span>
                </button>
              )}
              {!contextMenu.node.is_dir && contextMenu.node.path && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      openRenameDialog(contextMenu.node.path ?? "", contextMenu.node.label)
                    }
                    className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-muted"
                  >
                    <Pencil size={13} strokeWidth={1.5} />
                    <span>{t.actions.rename}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      openDeleteDialog(contextMenu.node.path ?? "", contextMenu.node.label)
                    }
                    className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-danger hover:bg-bg-muted"
                  >
                    <Trash2 size={13} strokeWidth={1.5} />
                    <span>{t.actions.delete}</span>
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {dialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tree-dialog-title"
        >
          <form
            onSubmit={(e) => void submitDialog(e)}
            className="w-full max-w-[460px] rounded-[10px] border border-line bg-bg p-6 text-left shadow-pop"
          >
            <h2 id="tree-dialog-title" className="text-[15px] font-semibold">
              {dialog.mode === "create"
                ? `${t.dialog.createTitle} · ${dialog.heading}`
                : dialog.mode === "rename"
                  ? t.dialog.renameTitle
                  : `${t.dialog.deleteTitle} · ${dialog.label}`}
            </h2>

            {dialog.mode !== "delete" && (
              <>
                <label className="mt-4 block text-[12px] text-ink-soft" htmlFor="tree-node-name">
                  {t.dialog.nameLabel}
                </label>
                <input
                  id="tree-node-name"
                  autoFocus
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  disabled={mutating}
                  className="mt-1 h-9 w-full rounded-sm border border-line bg-bg px-2.5 text-[13px] text-ink"
                />
              </>
            )}

            {(dialog.mode === "rename" || dialog.mode === "delete") && (
              <div className="mt-3 space-y-2 text-[12px] text-ink-soft">
                {impactLoading && <p>{t.dialog.checkingImpact}</p>}
                {impact && dialog.mode === "delete" && impact.delete_targets.length > 0 && (
                  <div>
                    <p className="font-medium text-ink">{t.dialog.deleteFilesHeading}</p>
                    <ul className="mt-1 max-h-28 overflow-y-auto rounded-sm bg-bg-subtle px-2.5 py-1.5 text-[11.5px] text-ink-soft">
                      {impact.delete_targets.map((p) => (
                        <li key={p} className="truncate">
                          {p}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {impact &&
                  (impact.affected_links.length > 0 ? (
                    <div>
                      <p className="font-medium text-ink">
                        {dialog.mode === "rename"
                          ? t.dialog.affectedLinksRenameHeading
                              .replace("{files}", String(impact.affected_links.length))
                              .replace(
                                "{links}",
                                String(
                                  impact.affected_links.reduce(
                                    (sum, item) => sum + item.match_count,
                                    0,
                                  ),
                                ),
                              )
                          : t.dialog.affectedLinksHeading}
                      </p>
                      <ul className="mt-1 max-h-28 overflow-y-auto rounded-sm bg-bg-subtle px-2.5 py-1.5 text-[11.5px] text-ink-soft">
                        {impact.affected_links.map((item) => (
                          <li key={item.path} className="truncate">
                            {item.path}（{item.match_count}）
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    !impactLoading && <p>{t.dialog.noAffectedLinks}</p>
                  ))}
              </div>
            )}

            {dialogError && (
              <p role="alert" className="mt-3 text-[12px] text-danger">
                {dialogError}
              </p>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={mutating}
                onClick={() => setDialog(null)}
                className="h-7 rounded-sm border border-line bg-bg px-3 text-[13px] text-ink hover:bg-bg-muted disabled:opacity-50"
              >
                {t.dialog.cancel}
              </button>
              <button
                type="submit"
                disabled={mutating || (dialog.mode !== "delete" && !inputValue.trim())}
                className={`h-7 rounded-sm px-3 text-[13px] text-white hover:opacity-90 disabled:opacity-50 ${
                  dialog.mode === "delete" ? "bg-danger" : "bg-accent"
                }`}
              >
                {dialog.mode === "create"
                  ? t.dialog.confirmCreate
                  : dialog.mode === "rename"
                    ? t.dialog.confirmRename
                    : t.dialog.confirmDelete}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

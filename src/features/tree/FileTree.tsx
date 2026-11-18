import { memo, useRef, type MouseEvent as ReactMouseEvent } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Flame,
  Folder,
  Globe,
  Layers,
  MapPin,
  Network,
  NotebookPen,
  PenLine,
  ScrollText,
  Search,
  Users,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type {
  OutlineTreeNode,
  ResourceGroup,
  ResourceTreeNode,
  TreeNodeStatus,
} from "../../ipc/client";
import { clampSidebarWidth, useTreeStore, type SidebarTab } from "./store";

const t = zhCN.tree;

const SIDEBAR_TABS: readonly SidebarTab[] = ["after", "before", "forge"];

const STATUS_DOT_CLASS: Record<TreeNodeStatus, string> = {
  draft: "bg-ink-faint",
  revising: "bg-accent",
  done: "bg-ok",
};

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

const OutlineNodeRow = memo(function OutlineNodeRow({
  node,
  depth,
  sectionTarget,
}: {
  node: OutlineTreeNode;
  depth: number;
  sectionTarget: "outline" | "manuscript";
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
  const indentPx = 6 + depth * 11;
  const mutedUncreated =
    isChapter && sectionTarget === "manuscript" && node.manuscript_path === null;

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
        className={`relative flex h-[26px] items-center gap-1 rounded-sm pr-1.5 text-[13px] whitespace-nowrap ${
          isSelected
            ? "bg-accent-soft text-ink before:absolute before:top-1 before:bottom-1 before:left-0 before:w-[2px] before:rounded-full before:bg-accent"
            : mutedUncreated
              ? "text-ink-soft hover:bg-bg-muted/70"
              : "text-ink hover:bg-bg-muted/70"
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
          {node.kind === "root" ? (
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
          {node.children.map((child) => (
            <OutlineNodeRow
              key={`${sectionTarget}:${child.id}`}
              node={child}
              depth={depth + 1}
              sectionTarget={sectionTarget}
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
}: {
  groupId: string;
  node: ResourceTreeNode;
  depth: number;
}) {
  const expanded = useTreeStore((s) => Boolean(s.expandedIds[node.id]));
  const isSelected = useTreeStore(
    (s) => s.selectedNodeId === node.id && s.selectedTarget === "file",
  );
  const selectResourceNode = useTreeStore((s) => s.selectResourceNode);

  const hasChildren = node.children.length > 0;
  const indentPx = 6 + depth * 11;

  return (
    <li role="treeitem" aria-expanded={node.is_dir && hasChildren ? expanded : undefined}>
      <div
        className={`relative flex h-[26px] items-center gap-1 rounded-sm pr-1.5 text-[13px] whitespace-nowrap ${
          isSelected
            ? "bg-accent-soft text-ink before:absolute before:top-1 before:bottom-1 before:left-0 before:w-[2px] before:rounded-full before:bg-accent"
            : "text-ink hover:bg-bg-muted/70"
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
            <ResourceNodeRow key={child.id} groupId={groupId} node={child} depth={depth + 1} />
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
}: {
  sectionId: string;
  label: string;
  count: number;
  icon: React.ReactNode;
}) {
  const collapsed = useTreeStore((s) => Boolean(s.collapsedSections[sectionId]));
  const toggleSection = useTreeStore((s) => s.toggleSection);

  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      onClick={() => toggleSection(sectionId)}
      className="flex w-full items-center justify-between rounded-sm px-2 py-1 text-[12px] font-semibold text-ink-soft hover:bg-bg-muted/60 hover:text-ink"
    >
      <span className="flex items-center gap-1.5">
        {collapsed ? (
          <ChevronRight size={12} strokeWidth={1.5} className="text-ink-faint" />
        ) : (
          <ChevronDown size={12} strokeWidth={1.5} className="text-ink-faint" />
        )}
        {icon}
        <span>{label}</span>
      </span>
      {count > 0 && <span className="font-normal text-ink-faint tabular-nums">{count}</span>}
    </button>
  );
}

function ResourceGroupSection({ group }: { group: ResourceGroup }) {
  const collapsed = useTreeStore((s) => Boolean(s.collapsedSections[group.id]));

  return (
    <section className="mb-3" aria-label={group.label}>
      <CollapsibleSectionHeader
        sectionId={group.id}
        label={group.label}
        count={group.file_count}
        icon={<GroupIcon groupId={group.id} />}
      />
      {!collapsed &&
        (group.items.length === 0 ? (
          <p className="px-6 py-1 text-[12px] text-ink-faint">{t.emptyGroup}</p>
        ) : (
          <ul role="tree" className="m-0 list-none p-0 pt-0.5">
            {group.items.map((item) => (
              <ResourceNodeRow key={item.id} groupId={group.id} node={item} depth={0} />
            ))}
          </ul>
        ))}
    </section>
  );
}

/** 左侧文件树侧栏：按 After（大纲/正文）、Before（设定/资料）、Forge（指南/工作台）分组切换。 */
export function FileTree() {
  const tree = useTreeStore((s) => s.tree);
  const loading = useTreeStore((s) => s.loading);
  const error = useTreeStore((s) => s.error);
  const activeTab = useTreeStore((s) => s.activeTab);
  const collapsedSections = useTreeStore((s) => s.collapsedSections);
  const sidebarVisible = useTreeStore((s) => s.sidebarVisible);
  const sidebarWidth = useTreeStore((s) => s.sidebarWidth);
  const loadTree = useTreeStore((s) => s.loadTree);
  const setActiveTab = useTreeStore((s) => s.setActiveTab);
  const setSidebarWidth = useTreeStore((s) => s.setSidebarWidth);

  const draggingRef = useRef(false);

  function startResize(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    draggingRef.current = true;
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    document.body.style.cursor = "col-resize";

    function onMove(moveEvent: MouseEvent) {
      if (!draggingRef.current) return;
      setSidebarWidth(clampSidebarWidth(startWidth + (moveEvent.clientX - startX)));
    }

    function onUp() {
      draggingRef.current = false;
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  const visibleGroups =
    tree?.groups.filter((group) => {
      if (activeTab === "before") {
        return group.id === "entries" || group.id === "materials";
      }
      if (activeTab === "forge") {
        return group.id === "guides" || group.id === "workbench" || group.id === "other";
      }
      return false;
    }) ?? [];

  const outlineCollapsed = Boolean(collapsedSections.outline);
  const manuscriptCollapsed = Boolean(collapsedSections.manuscript);

  return (
    <div className="relative flex h-full shrink-0">
      <aside
        aria-label={t.tabs[activeTab]}
        aria-hidden={!sidebarVisible}
        style={{ width: sidebarVisible ? `${sidebarWidth}px` : "0px" }}
        className={`h-full overflow-x-hidden overflow-y-auto bg-bg-subtle transition-[width] duration-160 ease-out ${
          sidebarVisible ? "border-r border-line" : "border-r-0"
        }`}
      >
        <div className="px-2 pt-2.5 pb-4" style={{ width: `${sidebarWidth}px` }}>
          {/* 搜索入口占位（阶段 9 接入 Ctrl+Shift+F / Ctrl+P） */}
          <div className="mx-0.5 mb-2 flex h-7 items-center gap-1.5 rounded-sm bg-bg-muted/75 px-2 text-[12px] text-ink-faint">
            <Search size={13} strokeWidth={1.5} className="shrink-0" />
            <span>{t.searchPlaceholder}</span>
            <kbd className="ml-auto text-[11px] text-ink-faint">{t.searchShortcut}</kbd>
          </div>

          {/* After / Before / Forge 精致分段切换 */}
          <div
            role="tablist"
            aria-label={t.sidebarTabsLabel}
            className="mx-0.5 mb-3 grid grid-cols-3 gap-0.5 rounded-[8px] border border-line/90 bg-bg-muted/70 p-[3px] shadow-[inset_0_1px_2px_rgba(44,42,38,0.06)]"
          >
            {SIDEBAR_TABS.map((tab) => {
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab)}
                  className={`relative flex h-[26px] items-center justify-center rounded-[5px] border font-[family-name:var(--font-mark)] text-[12.5px] tracking-[0.03em] transition-all duration-150 ${
                    active
                      ? "border-line/80 bg-bg font-semibold text-ink shadow-[0_1px_2px_rgba(44,42,38,0.08)] after:absolute after:bottom-[3px] after:h-[1.5px] after:w-4 after:rounded-full after:bg-accent"
                      : "border-transparent text-ink-soft hover:bg-bg/45 hover:text-ink"
                  }`}
                >
                  {t.tabs[tab]}
                </button>
              );
            })}
          </div>

          {loading && !tree && <p className="px-2 py-2 text-[12px] text-ink-faint">{t.loading}</p>}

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

          {tree && activeTab === "after" && (
            <>
              <section className="mb-3" aria-label={t.outlineGroup}>
                <CollapsibleSectionHeader
                  sectionId="outline"
                  label={t.outlineGroup}
                  count={tree.outline_root.chapter_count}
                  icon={<BookOpen size={14} strokeWidth={1.5} className="shrink-0" />}
                />
                {!outlineCollapsed && (
                  <ul role="tree" className="m-0 list-none p-0 pt-0.5">
                    <OutlineNodeRow node={tree.outline_root} depth={0} sectionTarget="outline" />
                  </ul>
                )}
              </section>

              <section className="mb-3" aria-label={t.manuscriptGroup}>
                <CollapsibleSectionHeader
                  sectionId="manuscript"
                  label={t.manuscriptGroup}
                  count={tree.outline_root.chapter_count}
                  icon={<PenLine size={14} strokeWidth={1.5} className="shrink-0" />}
                />
                {!manuscriptCollapsed && (
                  <ul role="tree" className="m-0 list-none p-0 pt-0.5">
                    {tree.outline_root.children.map((child) => (
                      <OutlineNodeRow
                        key={`manuscript:${child.id}`}
                        node={child}
                        depth={0}
                        sectionTarget="manuscript"
                      />
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {tree &&
            activeTab !== "after" &&
            visibleGroups.map((group) => <ResourceGroupSection key={group.id} group={group} />)}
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
    </div>
  );
}

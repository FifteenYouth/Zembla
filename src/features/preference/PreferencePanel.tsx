import {
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
} from "react";
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  FileText,
  Layers,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  previewInsertLevel,
  previewRemoveLevel,
  type InsertLevelPreview,
  type LevelDef,
  type OutlineTreeNode,
  type RemoveLevelPreview,
} from "../../ipc/client";
import { HIERARCHY_TEMPLATES, type TemplateKey } from "./templates";
import { useTreeStore } from "../tree/store";

const t = zhCN.preference;
const tt = zhCN.tree;

interface InsertModalState {
  insertIndex: number;
  key: string;
  name: string;
  defaultContainerName: string;
  preview: InsertLevelPreview | null;
  loadingPreview: boolean;
  error: string;
}

interface RemoveModalState {
  removeIndex: number;
  preview: RemoveLevelPreview | null;
  loadingPreview: boolean;
  error: string;
}

interface MoveModalState {
  sourcePath: string;
  sourceLabel: string;
  targetParentPath: string | null;
  eligibleParents: { path: string | null; label: string }[];
}

interface DeleteModalState {
  node: OutlineTreeNode;
  path: string;
  hasChildren: boolean;
}

export function PreferencePanel() {
  const tree = useTreeStore((s) => s.tree);
  const mutating = useTreeStore((s) => s.mutating);
  const error = useTreeStore((s) => s.error);
  const updateLevels = useTreeStore((s) => s.updateLevels);
  const insertLevel = useTreeStore((s) => s.insertLevel);
  const removeLevel = useTreeStore((s) => s.removeLevel);
  const moveNode = useTreeStore((s) => s.moveNode);
  const createNode = useTreeStore((s) => s.createNode);
  const renameNode = useTreeStore((s) => s.renameNode);
  const deleteNode = useTreeStore((s) => s.deleteNode);

  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({});
  const [insertModal, setInsertModal] = useState<InsertModalState | null>(null);
  const [removeModal, setRemoveModal] = useState<RemoveModalState | null>(null);
  const [moveModal, setMoveModal] = useState<MoveModalState | null>(null);
  const [deleteModal, setDeleteModal] = useState<DeleteModalState | null>(null);
  const [createChildParent, setCreateChildParent] = useState<{
    path: string | null;
    label: string;
  } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ path: string; label: string } | null>(null);
  const [inputValue, setInputValue] = useState("");
  const [actionError, setActionError] = useState("");

  const levels: LevelDef[] = tree?.levels ?? [];
  const outlineRoot = tree?.outline_root;

  function toggleNodeExpand(id: string) {
    setExpandedNodes((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  // 1. 全书层级：应用预设模板
  async function handleApplyTemplate(key: TemplateKey) {
    setActionError("");
    try {
      const templateLevels = HIERARCHY_TEMPLATES[key];
      await updateLevels(templateLevels);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 2. 插入下一级弹窗
  async function openInsertModal() {
    setActionError("");
    // 默认在最后一个容器后插入（即章之前）
    const insertIdx = Math.max(0, levels.length - 1);
    const initial: InsertModalState = {
      insertIndex: insertIdx,
      key: "act",
      name: "幕",
      defaultContainerName: "第一幕",
      preview: null,
      loadingPreview: true,
      error: "",
    };
    setInsertModal(initial);
    try {
      const prev = await previewInsertLevel(
        insertIdx,
        { key: "act", name: "幕", numbering: "local", style: "chinese" },
        "第一幕",
      );
      setInsertModal((m) => (m ? { ...m, preview: prev, loadingPreview: false } : null));
    } catch (err) {
      setInsertModal((m) =>
        m
          ? {
              ...m,
              error: err instanceof Error ? err.message : tt.dialog.actionFailed,
              loadingPreview: false,
            }
          : null,
      );
    }
  }

  async function updateInsertPreview(insertIdx: number, name: string, containerName: string) {
    if (!insertModal) return;
    setInsertModal((m) =>
      m
        ? {
            ...m,
            insertIndex: insertIdx,
            name,
            defaultContainerName: containerName,
            loadingPreview: true,
            error: "",
          }
        : null,
    );
    try {
      const key = name === "幕" ? "act" : name === "卷" ? "volume" : name === "部" ? "part" : "sub";
      const prev = await previewInsertLevel(
        insertIdx,
        { key, name, numbering: "local", style: "chinese" },
        containerName.trim() || "第一幕",
      );
      setInsertModal((m) => (m ? { ...m, preview: prev, loadingPreview: false } : null));
    } catch (err) {
      setInsertModal((m) =>
        m
          ? {
              ...m,
              error: err instanceof Error ? err.message : tt.dialog.actionFailed,
              loadingPreview: false,
            }
          : null,
      );
    }
  }

  async function confirmInsertLevel() {
    if (!insertModal || !insertModal.preview) return;
    setActionError("");
    try {
      const key =
        insertModal.name === "幕"
          ? "act"
          : insertModal.name === "卷"
            ? "volume"
            : insertModal.name === "部"
              ? "part"
              : "sub";
      await insertLevel(
        insertModal.insertIndex,
        { key, name: insertModal.name, numbering: "local", style: "chinese" },
        insertModal.defaultContainerName.trim() || "第一幕",
      );
      setInsertModal(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 3. 删除中间层级弹窗
  async function openRemoveModal(removeIdx: number) {
    setActionError("");
    setRemoveModal({
      removeIndex: removeIdx,
      preview: null,
      loadingPreview: true,
      error: "",
    });
    try {
      const prev = await previewRemoveLevel(removeIdx);
      setRemoveModal((m) => (m ? { ...m, preview: prev, loadingPreview: false } : null));
    } catch (err) {
      setRemoveModal((m) =>
        m
          ? {
              ...m,
              error: err instanceof Error ? err.message : tt.dialog.actionFailed,
              loadingPreview: false,
            }
          : null,
      );
    }
  }

  async function confirmRemoveLevel() {
    if (!removeModal || !removeModal.preview) return;
    setActionError("");
    try {
      await removeLevel(removeModal.removeIndex);
      setRemoveModal(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 4. 移动节点到同级其他容器
  function openMoveModal(node: OutlineTreeNode) {
    const nodePath = node.outline_path ?? node.manuscript_path;
    if (!nodePath || !outlineRoot) return;

    // 收集所有深度相同、合法的父容器节点
    const eligibleParents: { path: string | null; label: string }[] = [];
    // 如果是顶级章节，合法目标是 null（大纲根）；如果下级，遍历同深度容器
    function collectEligibleContainers(curr: OutlineTreeNode, currentDepth: number) {
      // 遍历找所有可能作为父容器的节点
      for (const child of curr.children) {
        if (child.kind === "container") {
          const childPath = child.outline_path ?? child.manuscript_path;
          if (childPath && childPath !== nodePath) {
            eligibleParents.push({ path: childPath, label: child.label });
          }
          collectEligibleContainers(child, currentDepth + 1);
        }
      }
    }
    collectEligibleContainers(outlineRoot, 0);

    setMoveModal({
      sourcePath: nodePath,
      sourceLabel: node.label,
      targetParentPath: eligibleParents[0]?.path ?? null,
      eligibleParents,
    });
  }

  async function confirmMoveNode() {
    if (!moveModal) return;
    setActionError("");
    try {
      await moveNode(moveModal.sourcePath, moveModal.targetParentPath);
      setMoveModal(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 5. 新建子节点
  function openCreateChild(node: OutlineTreeNode) {
    const path = node.kind === "root" ? null : (node.outline_path ?? node.manuscript_path);
    setInputValue("");
    setActionError("");
    setCreateChildParent({ path, label: node.label });
  }

  async function submitCreateChild(e: FormEvent) {
    e.preventDefault();
    if (!createChildParent || !inputValue.trim()) return;
    setActionError("");
    try {
      await createNode(createChildParent.path, "outline", inputValue.trim());
      setCreateChildParent(null);
      setInputValue("");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 6. 重命名节点
  function openRename(node: OutlineTreeNode) {
    const path = node.outline_path ?? node.manuscript_path;
    if (!path) return;
    setInputValue(node.title);
    setActionError("");
    setRenameTarget({ path, label: node.label });
  }

  async function submitRename(e: FormEvent) {
    e.preventDefault();
    if (!renameTarget || !inputValue.trim()) return;
    setActionError("");
    try {
      await renameNode(renameTarget.path, inputValue.trim());
      setRenameTarget(null);
      setInputValue("");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 7. 删除节点
  function openDelete(node: OutlineTreeNode) {
    const path = node.outline_path ?? node.manuscript_path;
    if (!path) return;
    setDeleteModal({
      node,
      path,
      hasChildren: node.children.length > 0,
    });
  }

  async function confirmDeleteNode() {
    if (!deleteModal) return;
    setActionError("");
    try {
      await deleteNode(deleteModal.path);
      setDeleteModal(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 8. 拖拽章节到同级容器
  function handleDragStart(e: ReactDragEvent, node: OutlineTreeNode) {
    const path = node.outline_path ?? node.manuscript_path;
    if (path) {
      e.dataTransfer.setData("text/plain", path);
      e.dataTransfer.effectAllowed = "move";
    }
  }

  function handleDragOver(e: ReactDragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }

  async function handleDropOnContainer(e: ReactDragEvent, targetContainer: OutlineTreeNode) {
    e.preventDefault();
    const sourcePath = e.dataTransfer.getData("text/plain");
    const targetPath = targetContainer.outline_path ?? targetContainer.manuscript_path;
    if (!sourcePath || !targetPath || sourcePath === targetPath) return;
    setActionError("");
    try {
      await moveNode(sourcePath, targetPath);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : tt.dialog.actionFailed);
    }
  }

  // 递归渲染结构节点
  function renderStructureNode(node: OutlineTreeNode, depth: number) {
    const isRoot = node.kind === "root";
    const isLeaf = node.kind === "chapter";
    const expanded = expandedNodes[node.id] ?? true;
    const hasChildren = node.children.length > 0;
    const currentLevelDef = levels[depth - 1];

    if (isRoot) {
      return (
        <div key={node.id} className="space-y-1">
          <div className="flex items-center justify-between rounded-sm bg-bg-muted/50 px-2 py-1.5 text-xs text-ink font-medium">
            <span className="flex items-center gap-1.5">
              <Layers size={14} className="text-accent" />
              <span>{node.label}</span>
              <span className="rounded bg-bg-subtle px-1 py-0.2 text-[10px] text-ink-faint">
                {levels.length > 0 ? `${levels.length} 层结构` : "未配置"}
              </span>
            </span>
            {levels.length > 0 && (
              <button
                type="button"
                onClick={() => openCreateChild(node)}
                title={`新建第一层（${levels[0]?.name ?? "节点"}）`}
                className="flex h-5 w-5 items-center justify-center rounded hover:bg-bg-muted text-ink-soft hover:text-ink"
              >
                <Plus size={13} />
              </button>
            )}
          </div>
          {node.children.length === 0 ? (
            <p className="px-3 py-2 text-xs text-ink-faint italic">{t.noNodes}</p>
          ) : (
            <div className="pl-1">
              {node.children.map((child) => renderStructureNode(child, depth + 1))}
            </div>
          )}
        </div>
      );
    }

    const canAddChild = depth < levels.length;

    return (
      <div
        key={node.id}
        onDragOver={!isLeaf ? handleDragOver : undefined}
        onDrop={!isLeaf ? (e) => void handleDropOnContainer(e, node) : undefined}
        className="group relative my-0.5 rounded transition-colors"
      >
        <div
          draggable={isLeaf}
          onDragStart={(e) => handleDragStart(e, node)}
          style={{ paddingLeft: `${(depth - 1) * 12 + 4}px` }}
          className="flex h-7 items-center justify-between rounded pr-1 text-[12px] hover:bg-row-hover text-ink"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {hasChildren ? (
              <button
                type="button"
                onClick={() => toggleNodeExpand(node.id)}
                className="flex h-4 w-4 shrink-0 items-center justify-center text-ink-faint hover:text-ink"
              >
                {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            {isLeaf ? (
              <FileText size={13} className="shrink-0 text-ink-faint" />
            ) : (
              <Layers size={13} className="shrink-0 text-accent" />
            )}

            <span className="truncate font-medium">{node.label}</span>

            {currentLevelDef && (
              <span className="rounded bg-bg-subtle px-1 py-0.2 text-[10px] text-ink-faint shrink-0">
                {currentLevelDef.name}
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
            {canAddChild && (
              <button
                type="button"
                onClick={() => openCreateChild(node)}
                title={`新建下级（${levels[depth]?.name ?? "子项"}）`}
                className="flex h-5 w-5 items-center justify-center rounded hover:bg-bg-muted text-ink-soft hover:text-ink"
              >
                <Plus size={12} />
              </button>
            )}

            {isLeaf && (
              <button
                type="button"
                onClick={() => openMoveModal(node)}
                title={t.moveChapter}
                className="flex h-5 w-5 items-center justify-center rounded hover:bg-bg-muted text-ink-soft hover:text-ink"
              >
                <ArrowRightLeft size={11} />
              </button>
            )}

            <button
              type="button"
              onClick={() => openRename(node)}
              title={tt.actions.rename}
              className="flex h-5 w-5 items-center justify-center rounded hover:bg-bg-muted text-ink-soft hover:text-ink"
            >
              <Pencil size={11} />
            </button>

            <button
              type="button"
              onClick={() => openDelete(node)}
              title={tt.actions.delete}
              className="flex h-5 w-5 items-center justify-center rounded hover:bg-bg-muted text-danger hover:opacity-80"
            >
              <Trash2 size={11} />
            </button>
          </div>
        </div>

        {hasChildren && expanded && (
          <div>{node.children.map((child) => renderStructureNode(child, depth + 1))}</div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 p-3 text-ink">
      {(error || actionError) && (
        <div role="alert" className="rounded border border-danger/30 bg-danger/10 p-2 text-xs text-danger">
          {error || actionError}
        </div>
      )}

      {/* 1. 全书层级定义区 */}
      <section aria-labelledby="hierarchy-def-title" className="rounded-lg border border-line bg-bg p-3">
        <div className="flex items-center justify-between">
          <h2 id="hierarchy-def-title" className="text-xs font-semibold uppercase tracking-wider text-ink-soft">
            {t.hierarchyTitle}
          </h2>
          {levels.length > 0 && (
            <span className="text-[11px] text-ink-faint">
              共 {levels.length} 层
            </span>
          )}
        </div>
        <p className="mt-1 text-[11px] text-ink-faint leading-normal">
          {t.hierarchyDesc}
        </p>

        {levels.length === 0 ? (
          <div className="mt-3 rounded border border-dashed border-line bg-bg-muted/40 p-3 text-center">
            <SlidersHorizontal size={20} className="mx-auto text-ink-faint mb-1.5" />
            <h3 className="text-xs font-medium text-ink">{t.emptyLevelsTitle}</h3>
            <p className="mt-1 text-[11px] text-ink-soft">{t.emptyLevelsDesc}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleApplyTemplate("volume_chapter")}
                disabled={mutating}
                className="rounded border border-line bg-bg px-2 py-1 text-[11px] text-ink hover:bg-bg-muted"
              >
                卷 → 章
              </button>
              <button
                type="button"
                onClick={() => void handleApplyTemplate("volume_act_chapter")}
                disabled={mutating}
                className="rounded border border-line bg-bg px-2 py-1 text-[11px] text-ink hover:bg-bg-muted"
              >
                卷 → 幕 → 章
              </button>
              <button
                type="button"
                onClick={() => void handleApplyTemplate("part_act_chapter")}
                disabled={mutating}
                className="rounded border border-line bg-bg px-2 py-1 text-[11px] text-ink hover:bg-bg-muted"
              >
                部 → 幕 → 章
              </button>
              <button
                type="button"
                onClick={() => void handleApplyTemplate("chapter_only")}
                disabled={mutating}
                className="rounded border border-line bg-bg px-2 py-1 text-[11px] text-ink hover:bg-bg-muted"
              >
                单层章
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {levels.map((level, idx) => (
                <div key={level.key} className="flex items-center gap-1">
                  <div className="flex items-center gap-1 rounded bg-bg-subtle border border-line px-2 py-1 text-xs">
                    <span className="font-medium text-ink">{level.name}</span>
                    <span className="text-[10px] text-ink-faint">
                      {idx === levels.length - 1 ? t.leafNodeBadge : t.containerNodeBadge}
                    </span>
                    {idx > 0 && idx < levels.length - 1 && (
                      <button
                        type="button"
                        onClick={() => void openRemoveModal(idx)}
                        title={`删除中间层级「${level.name}」`}
                        className="ml-1 text-ink-faint hover:text-danger"
                      >
                        ×
                      </button>
                    )}
                  </div>
                  {idx < levels.length - 1 && (
                    <ChevronRight size={12} className="text-ink-faint shrink-0" />
                  )}
                </div>
              ))}
            </div>

            <div className="pt-2 flex gap-2">
              <button
                type="button"
                onClick={() => void openInsertModal()}
                disabled={mutating}
                className="inline-flex items-center gap-1 rounded border border-line bg-bg px-2.5 py-1 text-[11px] text-ink hover:bg-bg-muted disabled:opacity-50"
              >
                <Plus size={12} />
                <span>{t.insertLevel}</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 2. 作品结构节点管理区 */}
      <section aria-labelledby="structure-nodes-title" className="rounded-lg border border-line bg-bg p-3">
        <h2 id="structure-nodes-title" className="text-xs font-semibold uppercase tracking-wider text-ink-soft">
          {t.structureTitle}
        </h2>
        <p className="mt-1 text-[11px] text-ink-faint leading-normal">
          {t.structureDesc}
        </p>

        <div className="mt-3">
          {outlineRoot ? (
            renderStructureNode(outlineRoot, 0)
          ) : (
            <p className="text-xs text-ink-faint">{tt.loading}</p>
          )}
        </div>
      </section>

      {/* 插入层级弹窗 */}
      {insertModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-md rounded-lg border border-line bg-bg p-5 shadow-pop text-left">
            <h3 className="text-sm font-semibold text-ink">{t.insertPreviewTitle}</h3>
            <p className="mt-1 text-xs text-ink-soft">{t.insertPreviewDesc}</p>

            <div className="mt-3 space-y-3">
              <div>
                <label className="block text-xs font-medium text-ink-soft" htmlFor="new-level-name">
                  {t.newLevelName}
                </label>
                <input
                  id="new-level-name"
                  value={insertModal.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    void updateInsertPreview(insertModal.insertIndex, name, insertModal.defaultContainerName);
                  }}
                  className="mt-1 h-8 w-full rounded border border-line bg-bg px-2 text-xs text-ink"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-ink-soft" htmlFor="default-container-name">
                  {t.defaultContainerName}
                </label>
                <input
                  id="default-container-name"
                  value={insertModal.defaultContainerName}
                  onChange={(e) => {
                    const containerName = e.target.value;
                    void updateInsertPreview(insertModal.insertIndex, insertModal.name, containerName);
                  }}
                  className="mt-1 h-8 w-full rounded border border-line bg-bg px-2 text-xs text-ink"
                />
              </div>

              {insertModal.loadingPreview ? (
                <p className="text-xs text-ink-faint">{tt.loading}</p>
              ) : insertModal.error ? (
                <p className="text-xs text-danger">{insertModal.error}</p>
              ) : insertModal.preview ? (
                <div className="rounded bg-bg-muted/50 p-2 text-xs space-y-1.5 border border-line">
                  <div className="text-ink font-medium">变更影响范围：</div>
                  <div className="text-ink-soft">
                    {t.affectedVolumes}{" "}
                    {insertModal.preview.affected_volumes.length > 0
                      ? insertModal.preview.affected_volumes.join("、")
                      : "无"}
                  </div>
                  <div className="text-ink-soft">
                    {t.movedChapters} {insertModal.preview.moved_chapters_count} 章
                  </div>
                </div>
              ) : null}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setInsertModal(null)}
                className="h-7 rounded border border-line bg-bg px-3 text-xs text-ink hover:bg-bg-muted"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={mutating || insertModal.loadingPreview || Boolean(insertModal.error)}
                onClick={() => void confirmInsertLevel()}
                className="h-7 rounded bg-accent px-3 text-xs text-white hover:opacity-90 disabled:opacity-50"
              >
                {t.confirmInsert}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除层级弹窗 */}
      {removeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-md rounded-lg border border-line bg-bg p-5 shadow-pop text-left">
            <h3 className="text-sm font-semibold text-danger">{t.removePreviewTitle}</h3>
            <p className="mt-1 text-xs text-ink-soft">{t.removePreviewDesc}</p>

            <div className="mt-3">
              {removeModal.loadingPreview ? (
                <p className="text-xs text-ink-faint">{tt.loading}</p>
              ) : removeModal.error ? (
                <p className="text-xs text-danger">{removeModal.error}</p>
              ) : removeModal.preview ? (
                <div className="rounded bg-bg-muted/50 p-2 text-xs space-y-1.5 border border-line">
                  <div className="text-ink font-medium">变更影响：</div>
                  <div className="text-ink-soft">
                    {t.promotedChapters} {removeModal.preview.promoted_chapters_count} 章
                  </div>
                  {removeModal.preview.preserved_outlines.length > 0 && (
                    <div className="text-ink-soft">
                      {t.archivedOutlines}
                      <ul className="mt-1 list-disc pl-4 text-[11px] text-ink-faint">
                        {removeModal.preview.preserved_outlines.map((p) => (
                          <li key={p.destination_archive_path}>
                            {p.destination_archive_path}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRemoveModal(null)}
                className="h-7 rounded border border-line bg-bg px-3 text-xs text-ink hover:bg-bg-muted"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={mutating || removeModal.loadingPreview || Boolean(removeModal.error)}
                onClick={() => void confirmRemoveLevel()}
                className="h-7 rounded bg-danger px-3 text-xs text-white hover:opacity-90 disabled:opacity-50"
              >
                {t.confirmRemove}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 移动章节弹窗 */}
      {moveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-sm rounded-lg border border-line bg-bg p-4 shadow-pop text-left">
            <h3 className="text-sm font-semibold text-ink">{t.moveChapter}</h3>
            <p className="mt-1 text-xs text-ink-soft">移动「{moveModal.sourceLabel}」至：</p>
            <div className="mt-3">
              <select
                value={moveModal.targetParentPath ?? ""}
                onChange={(e) =>
                  setMoveModal((m) => (m ? { ...m, targetParentPath: e.target.value || null } : null))
                }
                className="h-8 w-full rounded border border-line bg-bg px-2 text-xs text-ink"
              >
                {moveModal.eligibleParents.map((p) => (
                  <option key={p.path ?? "root"} value={p.path ?? ""}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveModal(null)}
                className="h-7 rounded border border-line bg-bg px-3 text-xs text-ink hover:bg-bg-muted"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={mutating}
                onClick={() => void confirmMoveNode()}
                className="h-7 rounded bg-accent px-3 text-xs text-white hover:opacity-90 disabled:opacity-50"
              >
                确定移动
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 新建子节点弹窗 */}
      {createChildParent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <form
            onSubmit={(e) => void submitCreateChild(e)}
            className="w-full max-w-sm rounded-lg border border-line bg-bg p-4 shadow-pop text-left"
          >
            <h3 className="text-sm font-semibold text-ink">{t.addChildNode}</h3>
            <p className="mt-1 text-xs text-ink-soft">在「{createChildParent.label}」下新建节点：</p>
            <input
              autoFocus
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              className="mt-3 h-8 w-full rounded border border-line bg-bg px-2 text-xs text-ink"
              placeholder="节点名称"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateChildParent(null)}
                className="h-7 rounded border border-line bg-bg px-3 text-xs text-ink hover:bg-bg-muted"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={mutating || !inputValue.trim()}
                className="h-7 rounded bg-accent px-3 text-xs text-white hover:opacity-90 disabled:opacity-50"
              >
                新建
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 重命名节点弹窗 */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <form
            onSubmit={(e) => void submitRename(e)}
            className="w-full max-w-sm rounded-lg border border-line bg-bg p-4 shadow-pop text-left"
          >
            <h3 className="text-sm font-semibold text-ink">{tt.dialog.renameTitle}</h3>
            <p className="mt-1 text-xs text-ink-soft">重命名「{renameTarget.label}」：</p>
            <input
              autoFocus
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              className="mt-3 h-8 w-full rounded border border-line bg-bg px-2 text-xs text-ink"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="h-7 rounded border border-line bg-bg px-3 text-xs text-ink hover:bg-bg-muted"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={mutating || !inputValue.trim()}
                className="h-7 rounded bg-accent px-3 text-xs text-white hover:opacity-90 disabled:opacity-50"
              >
                保存改名
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 删除节点弹窗 */}
      {deleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-sm rounded-lg border border-line bg-bg p-4 shadow-pop text-left">
            <h3 className="text-sm font-semibold text-danger">{t.deleteNodeTitle}</h3>
            <p className="mt-1 text-xs text-ink-soft">
              确定要删除「{deleteModal.node.label}」吗？
            </p>
            <p className="mt-1 text-xs text-ink-faint leading-normal">
              {deleteModal.hasChildren ? t.hasChildrenWarning : t.deleteNodeWarning}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteModal(null)}
                className="h-7 rounded border border-line bg-bg px-3 text-xs text-ink hover:bg-bg-muted"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={mutating}
                onClick={() => void confirmDeleteNode()}
                className="h-7 rounded bg-danger px-3 text-xs text-white hover:opacity-90 disabled:opacity-50"
              >
                {deleteModal.hasChildren ? t.deleteBranchConfirm : tt.dialog.confirmDelete}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

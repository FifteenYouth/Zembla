import { workFileDrag } from "../workspace/file-drag";
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { SkillNode, SkillTrigger } from "../../ipc/client";
import { useEffectiveAgentNames } from "../settings/store";
import { BranchIcon } from "./BranchIcon";
import { GUIDE_COLLECTION_VIEW_ID, useSkillTreeStore } from "./store";

const ts = zhCN.skills;

function countDescendants(node: SkillNode): number {
  let count = 0;
  for (const child of node.children) {
    count += 1 + countDescendants(child);
  }
  return count;
}

export function SkillTreeSidebar({
  workId,
  readOnly,
  onJumpToPreference,
}: {
  workId: string;
  readOnly: boolean;
  onJumpToPreference: () => void;
}) {
  const tree = useSkillTreeStore((s) => s.tree);
  const selectedId = useSkillTreeStore((s) => s.selectedId);
  const loading = useSkillTreeStore((s) => s.loading);
  const saving = useSkillTreeStore((s) => s.saving);
  const select = useSkillTreeStore((s) => s.select);
  const createChild = useSkillTreeStore((s) => s.createChild);
  const deleteNode = useSkillTreeStore((s) => s.deleteNode);
  const initDefaults = useSkillTreeStore((s) => s.initDefaults);
  const agentNames = useEffectiveAgentNames();
  const inCollection = !selectedId || selectedId === GUIDE_COLLECTION_VIEW_ID;

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [createParent, setCreateParent] = useState<SkillNode | null>(null);
  const [childName, setChildName] = useState("");
  const [childCommand, setChildCommand] = useState("");
  const [childTrigger, setChildTrigger] = useState<SkillTrigger>("manual");
  const [deleteTarget, setDeleteTarget] = useState<SkillNode | null>(null);

  const hasVirtualBranch = Boolean(
    tree && (!tree.root.on_disk || tree.root.children.some((item) => !item.on_disk)),
  );

  function toggleExpand(id: string) {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function openCreateDialog(parent: SkillNode) {
    setCreateParent(parent);
    setChildName("");
    setChildCommand("");
    setChildTrigger("manual");
  }

  async function submitCreate() {
    if (!createParent || !childName.trim()) return;
    const created = await createChild(workId, {
      parent_dir: createParent.dir_path,
      name: childName.trim(),
      description: "",
      command: childCommand.trim() || childName.trim(),
      trigger: childTrigger,
      enabled: true,
      scope_paths: [],
      body: `# ${childName.trim()}\n\n`,
    });
    if (created) {
      setCollapsed((prev) => ({ ...prev, [createParent.id]: false }));
      setCreateParent(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const ok = await deleteNode(workId, deleteTarget.dir_path);
    if (ok) setDeleteTarget(null);
  }

  function renderChildNode(node: SkillNode, depthOffset: number) {
    const isCollapsed = Boolean(collapsed[node.id]);
    const isSelected = selectedId === node.id;
    const hasChildren = node.children.length > 0;
    const Chevron = isCollapsed ? ChevronRight : ChevronDown;

    return (
      <li key={node.id} className="space-y-0.5">
        <div
          style={{ paddingLeft: `${depthOffset * 12 + 4}px` }}
          className={`group flex min-h-[32px] items-center gap-1 rounded-sm pr-1 transition-colors ${
            isSelected ? "bg-row-active text-ink" : "text-ink-soft hover:bg-row-hover/70 hover:text-ink"
          }`}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-expanded={!isCollapsed}
              aria-label={`${isCollapsed ? zhCN.editor.properties.expand : zhCN.editor.properties.collapse} ${node.name}`}
              onClick={() => toggleExpand(node.id)}
              className="grid size-5 shrink-0 place-items-center rounded-sm text-ink-faint hover:text-ink"
            >
              <Chevron size={12} strokeWidth={1.6} aria-hidden="true" />
            </button>
          ) : (
            <span className="w-4 shrink-0" aria-hidden="true" />
          )}

          <button
            type="button"
            aria-label={node.name}
            aria-current={isSelected ? "page" : undefined}
            onClick={() => select(node.id)}
            {...(node.on_disk && workFileDrag(node.file_path))}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-[12.5px]"
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${
                node.enabled ? "bg-ok" : "bg-ink-faint/50"
              }`}
            />
            <span className={`min-w-0 flex-1 truncate ${isSelected ? "font-medium text-ink" : ""}`}>
              {node.name}
            </span>
            {node.command && (
              <span className="shrink-0 font-mono text-[10.5px] text-ink-faint">
                /{node.command}
              </span>
            )}
          </button>

          {!readOnly && (
            <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <button
                type="button"
                title={`${ts.form.addNestedChildButton} (${node.name})`}
                aria-label={`${ts.form.addNestedChildButton} (${node.name})`}
                onClick={() => openCreateDialog(node)}
                className="grid size-5 place-items-center rounded-sm text-ink-faint hover:bg-bg hover:text-accent"
              >
                <Plus size={12} strokeWidth={1.6} aria-hidden="true" />
              </button>
              <button
                type="button"
                title={`${ts.form.deleteButton} (${node.name})`}
                aria-label={`${ts.form.deleteButton} (${node.name})`}
                onClick={() => setDeleteTarget(node)}
                className="grid size-5 place-items-center rounded-sm text-ink-faint hover:bg-bg hover:text-danger"
              >
                <Trash2 size={11.5} strokeWidth={1.6} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {hasChildren && !isCollapsed && (
          <ul className="ml-3 space-y-0.5 border-l border-line/70 pl-1">
            {node.children.map((child) => renderChildNode(child, depthOffset + 1))}
          </ul>
        )}
      </li>
    );
  }

  function renderBranchPartition(branchNode: SkillNode) {
    const branchKey = branchNode.branch ?? "manuscript";
    const meta = ts.branches[branchKey];
    const isCollapsed = Boolean(collapsed[branchNode.id]);
    const isSelected = selectedId === branchNode.id;
    const childCount = countDescendants(branchNode);
    const Chevron = isCollapsed ? ChevronRight : ChevronDown;

    return (
      <section
        key={branchNode.id}
        aria-label={meta.title}
        className="overflow-hidden rounded-md border border-line/80 bg-bg/55"
      >
        <div
          className={`flex items-center gap-1 px-1.5 py-1.5 transition-colors ${
            isSelected
              ? "bg-accent-soft/85 text-accent"
              : "bg-panel/60 text-ink hover:bg-row-hover/70"
          }`}
        >
          <button
            type="button"
            aria-expanded={!isCollapsed}
            aria-label={`${isCollapsed ? zhCN.editor.properties.expand : zhCN.editor.properties.collapse} ${meta.title}`}
            onClick={() => toggleExpand(branchNode.id)}
            className="grid size-5 shrink-0 place-items-center rounded-sm text-ink-faint hover:text-ink"
          >
            <Chevron size={12} strokeWidth={1.7} aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label={meta.title}
            aria-current={isSelected ? "page" : undefined}
            onClick={() => select(branchNode.id)}
            {...(branchNode.on_disk && workFileDrag(branchNode.file_path))}
            className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
          >
            <span className={isSelected ? "text-accent" : "text-ink-soft"}>
              <BranchIcon branch={branchKey} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-[family-name:var(--font-serif)] text-[13px] leading-tight font-semibold">
                {meta.title}
              </span>
              <span className="block truncate text-[10.5px] leading-tight text-ink-soft">
                {agentNames[branchKey]} · {meta.sub}
              </span>
            </span>
            {childCount > 0 && (
              <span className="shrink-0 rounded-full bg-bg-subtle px-1.5 py-0.5 text-[10px] font-medium text-ink-soft tabular-nums">
                {ts.tierChildCount(childCount)}
              </span>
            )}
          </button>

          {!readOnly && (
            <button
              type="button"
              title={`${ts.form.addChildButton} (${meta.title})`}
              aria-label={`${ts.form.addChildButton} (${meta.title})`}
              onClick={() => openCreateDialog(branchNode)}
              className="grid size-6 shrink-0 place-items-center rounded-sm text-ink-soft hover:bg-bg hover:text-accent"
            >
              <Plus size={13} strokeWidth={1.7} aria-hidden="true" />
            </button>
          )}
        </div>

        {!isCollapsed && (
          <div className="border-t border-line/60 px-1.5 py-1.5">
            {branchNode.children.length === 0 ? (
              <p className="px-2 py-1 text-[11px] text-ink-faint">{ts.emptySubtree}</p>
            ) : (
              <ul className="space-y-0.5">
                {branchNode.children.map((child) => renderChildNode(child, 0))}
              </ul>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <button
          type="button"
          aria-current={inCollection ? "page" : undefined}
          onClick={() => select(GUIDE_COLLECTION_VIEW_ID)}
          className={`flex w-full items-center gap-2 rounded-sm border px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors ${
            inCollection
              ? "border-accent/45 bg-accent-soft/85 text-accent"
              : "border-line bg-bg/80 text-ink hover:bg-bg-muted/70"
          }`}
        >
          <BookOpen size={14} strokeWidth={1.65} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{ts.collectionNavTitle}</span>
        </button>

        <button
          type="button"
          onClick={onJumpToPreference}
          className="flex w-full items-center justify-between gap-2 rounded-sm border border-line bg-bg/80 px-2.5 py-1.5 text-left text-[12px] font-medium text-ink-soft hover:border-accent/50 hover:text-accent"
        >
          <span className="truncate">{ts.rootShortcut}</span>
          <ArrowUpRight size={13} className="shrink-0" aria-hidden="true" />
        </button>
      </div>

      <div className="flex items-center justify-between px-1">
        <span className="text-[11px] font-semibold tracking-wider text-ink-faint uppercase">
          {ts.navTitle}
        </span>
        {hasVirtualBranch && !readOnly && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void initDefaults(workId)}
            className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] text-accent hover:bg-accent-soft disabled:opacity-50"
          >
            <Sparkles size={11} aria-hidden="true" />
            <span>{ts.initDefaultsButton}</span>
          </button>
        )}
      </div>

      {loading && !tree ? (
        <p className="px-2 py-2 text-[12px] text-ink-faint">{ts.loading}</p>
      ) : tree ? (
        <div aria-label={ts.navTitle} className="space-y-2.5">
          {tree.root.children.map((branch) => renderBranchPartition(branch))}
        </div>
      ) : null}

      {createParent && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="skill-create-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6"
        >
          <div className="w-full max-w-[420px] rounded-[10px] border border-line bg-bg p-5 text-left shadow-pop">
            <h2 id="skill-create-dialog-title" className="text-[15px] font-semibold text-ink">
              {ts.createDialog.title}
            </h2>
            <p className="mt-1 text-[12px] text-ink-soft">
              {ts.createDialog.parentLabel}：
              {createParent.is_builtin_branch && createParent.branch
                ? ts.branches[createParent.branch].title
                : createParent.name}
            </p>
            <div className="mt-4 space-y-3">
              <label className="block space-y-1">
                <span className="block text-[12px] font-medium text-ink">{ts.form.name}</span>
                <input
                  type="text"
                  autoFocus
                  value={childName}
                  placeholder={ts.form.namePlaceholder}
                  onChange={(event) => setChildName(event.currentTarget.value)}
                  className="h-9 w-full rounded-sm border border-line bg-bg px-3 text-[13px] text-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block space-y-1">
                <span className="block text-[12px] font-medium text-ink">{ts.form.command}</span>
                <input
                  type="text"
                  value={childCommand}
                  placeholder={childName || ts.form.commandPlaceholder}
                  onChange={(event) => setChildCommand(event.currentTarget.value)}
                  className="h-9 w-full rounded-sm border border-line bg-bg px-3 font-mono text-[13px] text-ink outline-none focus:border-accent"
                />
              </label>
              <div className="space-y-1">
                <span className="block text-[12px] font-medium text-ink">{ts.form.trigger}</span>
                <div className="inline-flex rounded-sm border border-line bg-bg p-0.5">
                  <button
                    type="button"
                    aria-pressed={childTrigger === "always"}
                    onClick={() => setChildTrigger("always")}
                    className={`rounded-sm px-2.5 py-1 text-[12px] ${
                      childTrigger === "always"
                        ? "bg-accent-soft font-medium text-accent"
                        : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    {ts.form.triggerAlways}
                  </button>
                  <button
                    type="button"
                    aria-pressed={childTrigger === "manual"}
                    onClick={() => setChildTrigger("manual")}
                    className={`rounded-sm px-2.5 py-1 text-[12px] ${
                      childTrigger === "manual"
                        ? "bg-accent-soft font-medium text-accent"
                        : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    {ts.form.triggerManual}
                  </button>
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateParent(null)}
                className="h-8 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
              >
                {ts.createDialog.cancel}
              </button>
              <button
                type="button"
                disabled={saving || !childName.trim()}
                onClick={() => void submitCreate()}
                className="h-8 rounded-sm bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {ts.createDialog.submit}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="skill-delete-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6"
        >
          <div className="w-full max-w-[440px] rounded-[10px] border border-line bg-bg p-5 text-left shadow-pop">
            <h2 id="skill-delete-dialog-title" className="text-[15px] font-semibold text-ink">
              {ts.deleteDialog.title}
            </h2>
            <p className="mt-2 text-[13px] leading-6 text-ink-soft">
              {ts.deleteDialog.desc(deleteTarget.name, deleteTarget.children.length > 0)}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-8 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
              >
                {ts.deleteDialog.cancel}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void confirmDelete()}
                className="h-8 rounded-sm bg-danger px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {ts.deleteDialog.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

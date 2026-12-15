import { Check, Lock, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { SkillNode, SkillTrigger } from "../../ipc/client";
import { findSkillNodeById } from "../agent/skills-context";
import { BranchIcon } from "./BranchIcon";
import { useSkillTreeStore } from "./store";

const ts = zhCN.skills;

interface NodeDraft {
  name: string;
  description: string;
  command: string;
  trigger: SkillTrigger;
  enabled: boolean;
  scopeText: string;
  body: string;
}

function buildDraft(node: SkillNode): NodeDraft {
  return {
    name: node.name,
    description: node.description,
    command: node.command,
    trigger: node.trigger,
    enabled: node.enabled,
    scopeText: node.scope_paths.join("\n"),
    body: node.body,
  };
}

function findNodeTrail(current: SkillNode, targetId: string, trail: SkillNode[] = []): SkillNode[] | null {
  const nextTrail = [...trail, current];
  if (current.id === targetId) return nextTrail;
  for (const child of current.children) {
    const found = findNodeTrail(child, targetId, nextTrail);
    if (found) return found;
  }
  return null;
}

function displayNodeTitle(node: SkillNode): string {
  if (node.is_builtin_branch && node.branch) {
    return ts.branches[node.branch].title;
  }
  return node.name;
}

function SkillEditorForm({
  workId,
  root,
  selectedNode,
  readOnly,
  saving,
  error,
  savedNotice,
  onClearNotice,
  onSaved,
  onOpenPreference,
  onSelectNode,
}: {
  workId: string;
  root: SkillNode;
  selectedNode: SkillNode;
  readOnly: boolean;
  saving: boolean;
  error: string;
  savedNotice: string;
  onClearNotice: () => void;
  onSaved: (isBuiltinBranch: boolean) => void;
  onOpenPreference: () => void;
  onSelectNode: (id: string) => void;
}) {
  const saveNode = useSkillTreeStore((s) => s.saveNode);
  const createChild = useSkillTreeStore((s) => s.createChild);
  const deleteNode = useSkillTreeStore((s) => s.deleteNode);

  const [draft, setDraft] = useState<NodeDraft>(() => buildDraft(selectedNode));
  const [createOpen, setCreateOpen] = useState(false);
  const [childName, setChildName] = useState("");
  const [childCommand, setChildCommand] = useState("");
  const [childTrigger, setChildTrigger] = useState<SkillTrigger>("manual");
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const isTierBranch = selectedNode.is_builtin_branch;
  const branchKey = selectedNode.branch ?? "manuscript";
  const branchMeta = ts.branches[branchKey];
  const branchAgentName = ts.branchAgents[branchKey];
  const trail = findNodeTrail(root, selectedNode.id) ?? [root, selectedNode];
  const previewCmd = (draft.command || draft.name || "skill").replace(/^\/+/, "").trim();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (readOnly || saving) return;
    if (!isTierBranch && !draft.name.trim()) return;
    onClearNotice();
    const scope_paths = isTierBranch
      ? selectedNode.scope_paths
      : draft.scopeText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
    const saved = await saveNode(workId, {
      file_path: selectedNode.file_path,
      name: isTierBranch ? branchMeta.title : draft.name.trim(),
      description: isTierBranch ? selectedNode.description : draft.description,
      command: isTierBranch ? "" : draft.command,
      trigger: isTierBranch ? "always" : draft.trigger,
      enabled: isTierBranch ? true : draft.enabled,
      scope_paths,
      body: draft.body,
    });
    if (saved) {
      onSaved(isTierBranch);
    }
  }

  async function onCreateChild() {
    if (!childName.trim()) return;
    const created = await createChild(workId, {
      parent_dir: selectedNode.dir_path,
      name: childName.trim(),
      description: "",
      command: childCommand.trim() || childName.trim(),
      trigger: childTrigger,
      enabled: true,
      scope_paths: [],
      body: `# ${childName.trim()}\n\n`,
    });
    if (created) {
      setCreateOpen(false);
      setChildName("");
      setChildCommand("");
      onClearNotice();
    }
  }

  async function onDeleteCurrent() {
    if (selectedNode.depth < 2) return;
    const ok = await deleteNode(workId, selectedNode.dir_path);
    if (ok) {
      setDeleteConfirmOpen(false);
      onClearNotice();
    }
  }

  return (
    <>
      <form onSubmit={(event) => void onSubmit(event)} className="mx-auto max-w-[74ch] space-y-6">
        <header className="space-y-3 border-b border-line pb-5">
          <nav aria-label={ts.navTitle} className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-soft">
            {trail.map((item, idx) => (
              <span key={item.id} className="inline-flex items-center gap-1.5">
                {idx > 0 && <span aria-hidden="true">/</span>}
                {item.is_root ? (
                  <button
                    type="button"
                    onClick={onOpenPreference}
                    className="hover:text-accent hover:underline"
                  >
                    {ts.rootBreadcrumb}
                  </button>
                ) : idx < trail.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => onSelectNode(item.id)}
                    className="hover:text-accent hover:underline"
                  >
                    {displayNodeTitle(item)}
                  </button>
                ) : (
                  <span className="font-medium text-ink">{displayNodeTitle(item)}</span>
                )}
              </span>
            ))}
          </nav>

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                {isTierBranch && (
                  <span className="text-accent">
                    <BranchIcon branch={branchKey} />
                  </span>
                )}
                <h1 className="font-[family-name:var(--font-serif)] text-[24px] leading-snug font-semibold text-ink">
                  {isTierBranch ? branchMeta.title : selectedNode.name}
                </h1>
                {isTierBranch ? (
                  <>
                    <span className="rounded-sm bg-bg-subtle px-2 py-0.5 text-[11px] text-ink-soft">
                      {branchMeta.sub}
                    </span>
                    <span
                      title={ts.lockedBadgeTitle}
                      className="inline-flex items-center gap-1 rounded-sm bg-bg-subtle px-1.5 py-0.5 text-[11px] text-ink-soft"
                    >
                      <Lock size={10.5} aria-hidden="true" />
                      <span>{ts.lockedBadge}</span>
                    </span>
                  </>
                ) : (
                  <span className="rounded-sm bg-bg-subtle px-2 py-0.5 text-[11px] text-ink-soft">
                    {ts.customChildBadge}
                  </span>
                )}
              </div>
              {!isTierBranch && (
                <p className="mt-2 flex items-center gap-1.5 text-[12px] text-ink-soft">
                  <ShieldAlert size={13} className="shrink-0 text-accent" aria-hidden="true" />
                  <span>{ts.isolationHint(branchMeta.title, branchAgentName)}</span>
                </p>
              )}
            </div>

            {!readOnly && (
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setChildName("");
                    setChildCommand("");
                    setChildTrigger("manual");
                    setCreateOpen(true);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
                >
                  <Plus size={13} strokeWidth={1.6} aria-hidden="true" />
                  <span>{ts.form.addChildButton}</span>
                </button>
                {!isTierBranch && selectedNode.depth >= 2 && (
                  <button
                    type="button"
                    onClick={() => setDeleteConfirmOpen(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-danger hover:bg-danger/10"
                  >
                    <Trash2 size={13} strokeWidth={1.6} aria-hidden="true" />
                    <span>{ts.form.deleteButton}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </header>

        {isTierBranch ? (
          <section className="space-y-4 rounded-lg border border-line bg-panel/45 p-5">
            <label className="block space-y-1.5">
              <span className="block text-[12px] font-medium text-ink">{ts.tierBodyLabel}</span>
              <textarea
                rows={14}
                disabled={readOnly}
                value={draft.body}
                placeholder={ts.form.bodyPlaceholder}
                onChange={(event) => {
                  const body = event.currentTarget.value;
                  setDraft((cur) => ({ ...cur, body }));
                  onClearNotice();
                }}
                className="w-full resize-y rounded-sm border border-line bg-bg px-3 py-2.5 font-mono text-[13px] leading-6 text-ink outline-none focus:border-accent"
              />
            </label>
          </section>
        ) : (
          <section className="space-y-4 rounded-lg border border-line bg-panel/45 p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="block text-[12px] font-medium text-ink">{ts.form.name}</span>
                <input
                  type="text"
                  required
                  disabled={readOnly}
                  value={draft.name}
                  placeholder={ts.form.namePlaceholder}
                  onChange={(event) => {
                    const name = event.currentTarget.value;
                    setDraft((cur) => ({ ...cur, name }));
                    onClearNotice();
                  }}
                  className="h-9 w-full rounded-sm border border-line bg-bg px-3 text-[13px] text-ink outline-none focus:border-accent"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="block text-[12px] font-medium text-ink">{ts.form.command}</span>
                <input
                  type="text"
                  disabled={readOnly}
                  value={draft.command}
                  placeholder={ts.form.commandPlaceholder}
                  onChange={(event) => {
                    const command = event.currentTarget.value;
                    setDraft((cur) => ({ ...cur, command }));
                    onClearNotice();
                  }}
                  className="h-9 w-full rounded-sm border border-line bg-bg px-3 font-mono text-[13px] text-ink outline-none focus:border-accent"
                />
                <span className="block text-[11px] text-ink-soft">
                  {ts.form.commandPreview(previewCmd)}
                </span>
              </label>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <span className="block text-[12px] font-medium text-ink">{ts.form.trigger}</span>
                <div className="inline-flex rounded-sm border border-line bg-bg p-0.5">
                  <button
                    type="button"
                    disabled={readOnly}
                    aria-pressed={draft.trigger === "always"}
                    onClick={() => {
                      setDraft((cur) => ({ ...cur, trigger: "always" }));
                      onClearNotice();
                    }}
                    className={`rounded-sm px-3 py-1 text-[12px] ${
                      draft.trigger === "always"
                        ? "bg-accent-soft font-medium text-accent"
                        : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    {ts.form.triggerAlways}
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    aria-pressed={draft.trigger === "manual"}
                    onClick={() => {
                      setDraft((cur) => ({ ...cur, trigger: "manual" }));
                      onClearNotice();
                    }}
                    className={`rounded-sm px-3 py-1 text-[12px] ${
                      draft.trigger === "manual"
                        ? "bg-accent-soft font-medium text-accent"
                        : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    {ts.form.triggerManual}
                  </button>
                </div>
                <p className="text-[11px] text-ink-soft">
                  {draft.trigger === "always" ? ts.form.triggerAlwaysHint : ts.form.triggerManualHint}
                </p>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[12px] font-medium text-ink">{ts.form.enabled}</span>
                <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-sm border border-line bg-bg px-3 text-[12.5px] text-ink">
                  <input
                    type="checkbox"
                    disabled={readOnly}
                    checked={draft.enabled}
                    onChange={(event) => {
                      const enabled = event.currentTarget.checked;
                      setDraft((cur) => ({ ...cur, enabled }));
                      onClearNotice();
                    }}
                    className="accent-accent"
                  />
                  <span>{ts.form.enabledToggle}</span>
                </label>
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="block text-[12px] font-medium text-ink">{ts.form.description}</span>
              <input
                type="text"
                disabled={readOnly}
                value={draft.description}
                placeholder={ts.form.descriptionPlaceholder}
                onChange={(event) => {
                  const description = event.currentTarget.value;
                  setDraft((cur) => ({ ...cur, description }));
                  onClearNotice();
                }}
                className="h-9 w-full rounded-sm border border-line bg-bg px-3 text-[13px] text-ink outline-none focus:border-accent"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="block text-[12px] font-medium text-ink">{ts.form.scopePaths}</span>
              <textarea
                rows={2}
                disabled={readOnly}
                value={draft.scopeText}
                placeholder={ts.form.scopePathsPlaceholder}
                onChange={(event) => {
                  const scopeText = event.currentTarget.value;
                  setDraft((cur) => ({ ...cur, scopeText }));
                  onClearNotice();
                }}
                className="w-full resize-y rounded-sm border border-line bg-bg px-3 py-2 font-mono text-[12.5px] leading-5 text-ink outline-none focus:border-accent"
              />
              <span className="block text-[11px] text-ink-soft">{ts.form.scopePathsHint}</span>
            </label>

            <label className="block space-y-1.5">
              <span className="block text-[12px] font-medium text-ink">{ts.form.body}</span>
              <textarea
                rows={12}
                disabled={readOnly}
                value={draft.body}
                placeholder={ts.form.bodyPlaceholder}
                onChange={(event) => {
                  const body = event.currentTarget.value;
                  setDraft((cur) => ({ ...cur, body }));
                  onClearNotice();
                }}
                className="w-full resize-y rounded-sm border border-line bg-bg px-3 py-2.5 font-mono text-[13px] leading-6 text-ink outline-none focus:border-accent"
              />
            </label>
          </section>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="min-h-5 text-[12px]">
            {error ? (
              <span role="alert" className="block text-danger">
                {error}
              </span>
            ) : savedNotice ? (
              <span role="status" className="inline-flex items-center gap-1 text-ok">
                <Check size={13} aria-hidden="true" />
                {savedNotice}
              </span>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={readOnly || saving || (!isTierBranch && !draft.name.trim())}
            className="inline-flex h-9 items-center rounded-sm bg-accent px-4 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {saving
              ? ts.form.savingButton
              : isTierBranch
                ? ts.tierSaveButton
                : ts.form.saveButton}
          </button>
        </div>
      </form>

      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="editor-skill-create-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6"
        >
          <div className="w-full max-w-[420px] rounded-[10px] border border-line bg-bg p-5 text-left shadow-pop">
            <h2 id="editor-skill-create-title" className="text-[15px] font-semibold text-ink">
              {ts.createDialog.title}
            </h2>
            <p className="mt-1 text-[12px] text-ink-soft">
              {ts.createDialog.parentLabel}：{displayNodeTitle(selectedNode)}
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
                onClick={() => setCreateOpen(false)}
                className="h-8 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
              >
                {ts.createDialog.cancel}
              </button>
              <button
                type="button"
                disabled={saving || !childName.trim()}
                onClick={() => void onCreateChild()}
                className="h-8 rounded-sm bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {ts.createDialog.submit}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="editor-skill-delete-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6"
        >
          <div className="w-full max-w-[440px] rounded-[10px] border border-line bg-bg p-5 text-left shadow-pop">
            <h2 id="editor-skill-delete-title" className="text-[15px] font-semibold text-ink">
              {ts.deleteDialog.title}
            </h2>
            <p className="mt-2 text-[13px] leading-6 text-ink-soft">
              {ts.deleteDialog.desc(selectedNode.name, selectedNode.children.length > 0)}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmOpen(false)}
                className="h-8 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
              >
                {ts.deleteDialog.cancel}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void onDeleteCurrent()}
                className="h-8 rounded-sm bg-danger px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {ts.deleteDialog.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function SkillEditorPane({
  workId,
  readOnly,
  onOpenPreference,
}: {
  workId: string;
  readOnly: boolean;
  onOpenPreference: () => void;
}) {
  const tree = useSkillTreeStore((s) => s.tree);
  const selectedId = useSkillTreeStore((s) => s.selectedId);
  const loading = useSkillTreeStore((s) => s.loading);
  const saving = useSkillTreeStore((s) => s.saving);
  const error = useSkillTreeStore((s) => s.error);
  const select = useSkillTreeStore((s) => s.select);
  const [savedNotice, setSavedNotice] = useState("");

  const selectedNode = (() => {
    if (!tree) return null;
    if (selectedId && selectedId !== tree.root.id) {
      const matched = findSkillNodeById(tree.root, selectedId);
      if (matched && !matched.is_root) return matched;
    }
    return tree.root.children[0] ?? null;
  })();

  if ((loading && !tree) || !tree || !selectedNode) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-8 py-12">
        <p className="text-[13px] text-ink-soft">{error || ts.loading}</p>
      </div>
    );
  }

  const formKey = `${workId}:${selectedNode.id}:${selectedNode.on_disk}:${selectedNode.name}:${selectedNode.description}:${selectedNode.command}:${selectedNode.trigger}:${selectedNode.enabled}:${selectedNode.scope_paths.join(",")}:${selectedNode.body}`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 md:px-10">
      <SkillEditorForm
        key={formKey}
        workId={workId}
        root={tree.root}
        selectedNode={selectedNode}
        readOnly={readOnly}
        saving={saving}
        error={error}
        savedNotice={savedNotice}
        onClearNotice={() => setSavedNotice("")}
        onSaved={(isBranch) =>
          setSavedNotice(isBranch ? ts.tierSavedNotice : ts.form.savedNotice)
        }
        onOpenPreference={onOpenPreference}
        onSelectNode={(id) => {
          setSavedNotice("");
          select(id);
        }}
      />
    </div>
  );
}

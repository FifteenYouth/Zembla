import {
  ArrowRight,
  BookOpen,
  Check,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { SkillNode, SkillTrigger } from "../../ipc/client";
import { findSkillNodeById } from "../agent/skills-context";
import { openSettingsDialogEvent, type OpenSettingsDialogDetail } from "../settings/settings-controls";
import { useAgentName, useEffectiveAgentNames } from "../settings/store";
import { BranchIcon } from "./BranchIcon";
import { GUIDE_COLLECTION_VIEW_ID, useSkillTreeStore } from "./store";

const ts = zhCN.skills;
const tp = zhCN.workPreference;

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

function flattenSkills(nodes: readonly SkillNode[], out: SkillNode[] = []): SkillNode[] {
  for (const item of nodes) {
    out.push(item);
    if (item.children.length > 0) {
      flattenSkills(item.children, out);
    }
  }
  return out;
}

function summarizeMarkdownExcerpt(body: string, maxLines = 2): string {
  const cleaned = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => line.replace(/^[-*]\s+/, ""))
    .filter(Boolean);
  return cleaned.slice(0, maxLines).join(" ");
}

function CreateSkillDialog({
  parentNode,
  saving,
  onClose,
  onSubmit,
}: {
  parentNode: SkillNode;
  saving: boolean;
  onClose: () => void;
  onSubmit: (payload: { name: string; command: string; trigger: SkillTrigger }) => Promise<void>;
}) {
  const [childName, setChildName] = useState("");
  const [childCommand, setChildCommand] = useState("");
  const [childTrigger, setChildTrigger] = useState<SkillTrigger>("manual");

  return (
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
          {ts.createDialog.parentLabel}：{displayNodeTitle(parentNode)}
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
            onClick={onClose}
            className="h-8 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
          >
            {ts.createDialog.cancel}
          </button>
          <button
            type="button"
            disabled={saving || !childName.trim()}
            onClick={() =>
              void onSubmit({
                name: childName.trim(),
                command: childCommand.trim() || childName.trim(),
                trigger: childTrigger,
              })
            }
            className="h-8 rounded-sm bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {ts.createDialog.submit}
          </button>
        </div>
      </div>
    </div>
  );
}

function GuideCollectionOverview({
  workId,
  root,
  readOnly,
  saving,
  onSelectNode,
  onOpenPreference,
  onInitDefaults,
}: {
  workId: string;
  root: SkillNode;
  readOnly: boolean;
  saving: boolean;
  onSelectNode: (id: string) => void;
  onOpenPreference: () => void;
  onInitDefaults: () => void;
}) {
  const createChild = useSkillTreeStore((s) => s.createChild);
  const agentNames = useEffectiveAgentNames();
  const [createParent, setCreateParent] = useState<SkillNode | null>(null);

  const hasVirtualBranch = !root.on_disk || root.children.some((branch) => !branch.on_disk);
  const meta = root.book_meta;
  const rootExcerpt =
    summarizeMarkdownExcerpt(root.body, 2) ||
    meta?.summary?.trim() ||
    ts.collectionRootEmptySummary;

  function openAgentSettings() {
    window.dispatchEvent(
      new CustomEvent<OpenSettingsDialogDetail>(openSettingsDialogEvent, {
        detail: { section: "agents", subtab: "persona" },
      }),
    );
  }

  return (
    <div className="mx-auto max-w-[78ch] space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
        <div className="min-w-0 flex-1 space-y-1.5">
          <span className="block text-[11px] font-semibold tracking-wider text-accent uppercase">
            {ts.collectionEyebrow}
          </span>
          <h1 className="font-[family-name:var(--font-serif)] text-[26px] leading-snug font-semibold text-ink">
            {ts.collectionTitle}
          </h1>
          <p className="text-[13px] leading-6 text-ink-soft">{ts.collectionSubtitle}</p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openAgentSettings}
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
          >
            <SlidersHorizontal size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{ts.collectionConfigureAgentsButton}</span>
          </button>
          {hasVirtualBranch && !readOnly && (
            <button
              type="button"
              disabled={saving}
              onClick={onInitDefaults}
              className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50"
            >
              <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>{ts.initDefaultsButton}</span>
            </button>
          )}
        </div>
      </header>

      <section className="rounded-lg border border-line bg-panel/50 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <BookOpen size={14} strokeWidth={1.65} className="text-accent" aria-hidden="true" />
              <span className="text-[11.5px] font-semibold text-accent">
                {ts.collectionRootCardEyebrow}
              </span>
              {meta?.genre && (
                <span className="rounded-sm bg-bg px-2 py-0.5 text-[11px] text-ink-soft">
                  {meta.genre}
                </span>
              )}
              {meta?.style && (
                <span className="rounded-sm bg-bg px-2 py-0.5 text-[11px] text-ink-soft">
                  {meta.style}
                </span>
              )}
            </div>
            <h2 className="font-[family-name:var(--font-serif)] text-[18px] font-semibold text-ink">
              {meta?.title ? `《${meta.title}》` : tp.rootNavLabel}
            </h2>
            <p className="line-clamp-2 text-[13px] leading-6 text-ink-soft">{rootExcerpt}</p>
          </div>
          <button
            type="button"
            onClick={onOpenPreference}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
          >
            <span>{ts.collectionRootCardEditButton}</span>
            <ArrowRight size={13} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>
      </section>

      <section aria-label={ts.navTitle} className="grid gap-4 md:grid-cols-2">
        {root.children.map((branch) => {
          const branchKey = branch.branch ?? "manuscript";
          const metaBranch = ts.branches[branchKey];
          const agentLabel = agentNames[branchKey];
          const bodyExcerpt = summarizeMarkdownExcerpt(branch.body, 3) || ts.collectionVolumeEmptyBody;
          const skillsList = flattenSkills(branch.children);
          const visibleChips = skillsList.slice(0, 4);
          const extraCount = Math.max(0, skillsList.length - visibleChips.length);

          return (
            <article
              key={branch.id}
              className="flex flex-col justify-between rounded-lg border border-line bg-bg p-4.5 shadow-[0_1px_2px_rgba(108,74,50,0.04)]"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="grid size-7 shrink-0 place-items-center rounded-md bg-accent-soft text-accent">
                      <BranchIcon branch={branchKey} />
                    </span>
                    <div className="min-w-0">
                      <h2 className="truncate font-[family-name:var(--font-serif)] text-[16px] font-semibold text-ink">
                        {metaBranch.title}
                      </h2>
                      <p className="truncate text-[11px] text-ink-soft">{metaBranch.sub}</p>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-full bg-bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink-soft">
                    {ts.collectionVolumeRoleBadge(agentLabel)}
                  </span>
                </div>

                <p className="line-clamp-3 min-h-[3.75rem] text-[12.5px] leading-5 text-ink-soft">
                  {bodyExcerpt}
                </p>

                <div className="space-y-1.5 border-t border-line/70 pt-3">
                  <div className="text-[11px] font-medium text-ink-faint">
                    {ts.collectionVolumeSkillsHeading}
                  </div>
                  {skillsList.length === 0 ? (
                    <p className="text-[11.5px] text-ink-faint">{ts.collectionVolumeNoSkills}</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {visibleChips.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onSelectNode(item.id)}
                          className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line/80 bg-panel/60 px-2 py-0.5 text-[11.5px] text-ink hover:border-accent/50 hover:text-accent"
                        >
                          <span
                            aria-hidden="true"
                            className={`size-1.5 shrink-0 rounded-full ${
                              item.enabled ? "bg-ok" : "bg-ink-faint/50"
                            }`}
                          />
                          <span className="truncate">
                            {item.trigger === "manual" && item.command
                              ? `/${item.command}`
                              : item.name}
                          </span>
                        </button>
                      ))}
                      {extraCount > 0 && (
                        <span className="inline-flex items-center rounded-sm bg-bg-subtle px-2 py-0.5 text-[11px] text-ink-soft">
                          {ts.collectionVolumeMoreSkills(extraCount)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
                <button
                  type="button"
                  onClick={() => onSelectNode(branch.id)}
                  className="inline-flex h-8 items-center gap-1 rounded-sm bg-accent-soft px-3 text-[12px] font-medium text-accent hover:opacity-90"
                >
                  <span>{ts.collectionEditVolumeButton}</span>
                  <ArrowRight size={12.5} strokeWidth={1.7} aria-hidden="true" />
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => setCreateParent(branch)}
                    className="inline-flex h-8 items-center gap-1 rounded-sm border border-line bg-bg px-2.5 text-[12px] text-ink hover:bg-bg-muted"
                  >
                    <Plus size={12.5} strokeWidth={1.7} aria-hidden="true" />
                    <span>{ts.collectionAddSkillButton}</span>
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </section>

      {createParent && (
        <CreateSkillDialog
          parentNode={createParent}
          saving={saving}
          onClose={() => setCreateParent(null)}
          onSubmit={async ({ name, command, trigger }) => {
            const created = await createChild(workId, {
              parent_dir: createParent.dir_path,
              name,
              description: "",
              command,
              trigger,
              enabled: true,
              scope_paths: [],
              body: `# ${name}\n\n`,
            });
            if (created) {
              setCreateParent(null);
            }
          }}
        />
      )}
    </div>
  );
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
  onSelectNode: (id: string) => void;
}) {
  const saveNode = useSkillTreeStore((s) => s.saveNode);
  const createChild = useSkillTreeStore((s) => s.createChild);
  const deleteNode = useSkillTreeStore((s) => s.deleteNode);

  const [draft, setDraft] = useState<NodeDraft>(() => buildDraft(selectedNode));
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const isTierBranch = selectedNode.is_builtin_branch;
  const branchKey = selectedNode.branch ?? "manuscript";
  const branchMeta = ts.branches[branchKey];
  const branchAgentName = useAgentName(branchKey);
  const trail = (findNodeTrail(root, selectedNode.id) ?? [root, selectedNode]).filter(
    (item) => !item.is_root,
  );
  const previewCmd = (draft.command || draft.name || "skill").replace(/^\/+/, "").trim();
  const volumeSkills = isTierBranch ? flattenSkills(selectedNode.children) : [];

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
      name: isTierBranch ? selectedNode.name : draft.name.trim(),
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
            <button
              type="button"
              onClick={() => onSelectNode(GUIDE_COLLECTION_VIEW_ID)}
              className="hover:text-accent hover:underline"
            >
              {ts.collectionBreadcrumb}
            </button>
            {trail.map((item, idx) => (
              <span key={item.id} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true">/</span>
                {idx < trail.length - 1 ? (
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
                      className="rounded-sm bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent"
                    >
                      {ts.lockedBadgeWithAgent(branchAgentName)}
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
                  onClick={() => setCreateOpen(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
                >
                  <Plus size={13} strokeWidth={1.6} aria-hidden="true" />
                  <span>
                    {isTierBranch ? ts.form.addChildButton : ts.form.addNestedChildButton}
                  </span>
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
          <>
            <section className="space-y-4 rounded-lg border border-line bg-panel/45 p-5">
              <label className="block space-y-1.5">
                <span className="block text-[12px] font-medium text-ink">{ts.tierBodyLabel}</span>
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

            <section className="space-y-3 rounded-lg border border-line bg-panel/35 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[14px] font-semibold text-ink">
                    {ts.volumeSkillsSectionTitle}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-ink-soft">
                    {ts.volumeSkillsSectionHint}
                  </p>
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => setCreateOpen(true)}
                    className="inline-flex h-8 items-center gap-1 rounded-sm border border-line bg-bg px-2.5 text-[12px] text-ink hover:bg-bg-muted"
                  >
                    <Plus size={12.5} strokeWidth={1.6} aria-hidden="true" />
                    <span>{ts.collectionAddSkillButton}</span>
                  </button>
                )}
              </div>

              {volumeSkills.length === 0 ? (
                <p className="rounded-sm border border-dashed border-line bg-bg/60 px-3.5 py-3 text-[12px] text-ink-faint">
                  {ts.volumeEmptySkillsDesc}
                </p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {volumeSkills.map((skill) => (
                    <button
                      key={skill.id}
                      type="button"
                      onClick={() => onSelectNode(skill.id)}
                      className="flex flex-col gap-1 rounded-md border border-line bg-bg p-3 text-left transition-colors hover:border-accent/45 hover:bg-bg-muted/40"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-ink">
                          <span
                            aria-hidden="true"
                            className={`size-1.5 shrink-0 rounded-full ${
                              skill.enabled ? "bg-ok" : "bg-ink-faint/50"
                            }`}
                          />
                          <span className="truncate">{skill.name}</span>
                        </span>
                        <span className="shrink-0 rounded-sm bg-bg-subtle px-1.5 py-0.5 font-mono text-[10.5px] text-ink-soft">
                          {skill.trigger === "manual" && skill.command
                            ? `/${skill.command}`
                            : ts.form.triggerAlways}
                        </span>
                      </div>
                      {skill.description && (
                        <p className="line-clamp-2 text-[11.5px] leading-4 text-ink-soft">
                          {skill.description}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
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
        <CreateSkillDialog
          parentNode={selectedNode}
          saving={saving}
          onClose={() => setCreateOpen(false)}
          onSubmit={async ({ name, command, trigger }) => {
            const created = await createChild(workId, {
              parent_dir: selectedNode.dir_path,
              name,
              description: "",
              command,
              trigger,
              enabled: true,
              scope_paths: [],
              body: `# ${name}\n\n`,
            });
            if (created) {
              setCreateOpen(false);
              onClearNotice();
            }
          }}
        />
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
  const initDefaults = useSkillTreeStore((s) => s.initDefaults);
  const [savedNotice, setSavedNotice] = useState("");

  if ((loading && !tree) || !tree) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-8 py-12">
        <p className="text-[13px] text-ink-soft">{error || ts.loading}</p>
      </div>
    );
  }

  const inCollection = !selectedId || selectedId === GUIDE_COLLECTION_VIEW_ID;
  const selectedNode = inCollection
    ? null
    : (() => {
        const matched = findSkillNodeById(tree.root, selectedId);
        return matched && !matched.is_root ? matched : null;
      })();

  if (!selectedNode) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 md:px-10">
        <GuideCollectionOverview
          workId={workId}
          root={tree.root}
          readOnly={readOnly}
          saving={saving}
          onSelectNode={(id) => {
            setSavedNotice("");
            select(id);
          }}
          onOpenPreference={onOpenPreference}
          onInitDefaults={() => void initDefaults(workId)}
        />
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
        onSelectNode={(id) => {
          setSavedNotice("");
          select(id);
        }}
      />
    </div>
  );
}

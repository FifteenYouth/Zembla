import { workFileDrag } from "../workspace/file-drag";
import { Code2, LayoutGrid, Plus, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { ForgeTemplateKind, ForgeViewSummary } from "../../ipc/client";
import { useForgeStore } from "./store";

const tf = zhCN.forge;

const templateOptions: readonly { kind: ForgeTemplateKind; label: string; hint: string }[] = [
  {
    kind: "graph",
    label: tf.templates.options.graph.label,
    hint: tf.templates.options.graph.hint,
  },
  {
    kind: "timeline",
    label: tf.templates.options.timeline.label,
    hint: tf.templates.options.timeline.hint,
  },
  {
    kind: "matrix",
    label: tf.templates.options.matrix.label,
    hint: tf.templates.options.matrix.hint,
  },
  {
    kind: "sandbox_html",
    label: tf.templates.options.sandbox_html.label,
    hint: tf.templates.options.sandbox_html.hint,
  },
];

export function ForgeSidebar({
  workId,
  readOnly,
  onAskAtlas,
}: {
  workId: string;
  readOnly: boolean;
  onAskAtlas: (prompt: string) => void;
}) {
  const views = useForgeStore((s) => s.views);
  const selectedId = useForgeStore((s) => s.selectedId);
  const loading = useForgeStore((s) => s.loading);
  const saving = useForgeStore((s) => s.saving);
  const selectView = useForgeStore((s) => s.selectView);
  const createView = useForgeStore((s) => s.createView);
  const trashView = useForgeStore((s) => s.trashView);

  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [template, setTemplate] = useState<ForgeTemplateKind>("graph");
  const [deleteTarget, setDeleteTarget] = useState<ForgeViewSummary | null>(null);

  async function submitCreate() {
    const clean = title.trim();
    if (!clean || saving) return;
    const created = await createView(workId, clean, template, description.trim());
    if (created) {
      setCreateOpen(false);
      setTitle("");
      setDescription("");
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || saving) return;
    const ok = await trashView(workId, deleteTarget.id);
    if (ok) setDeleteTarget(null);
  }

  return (
    <div className="flex flex-col gap-3 px-1">
      <div className="flex flex-col gap-1.5">
        {!readOnly && (
          <button
            type="button"
            onClick={() => setCreateOpen((open) => !open)}
            className="flex items-center justify-center gap-1.5 rounded-sm bg-accent px-2.5 py-1.5 text-[12px] font-medium text-bg hover:opacity-90"
          >
            <Plus size={14} strokeWidth={1.7} />
            <span>{tf.sidebar.newButton}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => onAskAtlas(tf.sidebar.askAtlasPrompt)}
          className="flex items-center justify-center gap-1.5 rounded-sm border border-line bg-bg px-2.5 py-1.5 text-[12px] text-ink hover:bg-bg-subtle"
        >
          <Sparkles size={13} strokeWidth={1.6} className="text-accent" />
          <span>{tf.sidebar.askAtlasButton}</span>
        </button>
      </div>

      {createOpen && !readOnly && (
        <div className="rounded-md border border-line bg-bg p-2.5 text-[12px]">
          <p className="mb-2 font-semibold text-ink">{tf.templates.title}</p>
          <div className="flex flex-col gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tf.templates.namePlaceholder}
              aria-label={tf.templates.nameLabel}
              className="w-full rounded-sm border border-line bg-bg-subtle px-2 py-1 text-[12px] text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
            />
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={tf.templates.descPlaceholder}
              aria-label={tf.templates.descLabel}
              className="w-full rounded-sm border border-line bg-bg-subtle px-2 py-1 text-[12px] text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
            />
            <div className="flex flex-col gap-1">
              {templateOptions.map((opt) => (
                <button
                  key={opt.kind}
                  type="button"
                  onClick={() => setTemplate(opt.kind)}
                  className={`rounded-sm border px-2 py-1.5 text-left ${
                    template === opt.kind
                      ? "border-accent bg-accent-soft/60 text-ink"
                      : "border-line bg-bg-subtle/60 text-ink-soft hover:text-ink"
                  }`}
                >
                  <div className="font-medium text-ink">{opt.label}</div>
                  <div className="mt-0.5 text-[11px] leading-snug text-ink-faint">{opt.hint}</div>
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-sm border border-line px-2 py-1 text-[11.5px] text-ink-soft hover:text-ink"
              >
                {tf.sidebar.cancel}
              </button>
              <button
                type="button"
                disabled={!title.trim() || saving}
                onClick={() => void submitCreate()}
                className="rounded-sm bg-accent px-2.5 py-1 text-[11.5px] font-medium text-bg disabled:opacity-50"
              >
                {saving ? tf.templates.creating : tf.templates.submit}
              </button>
            </div>
          </div>
        </div>
      )}

      {views.length === 0 && !loading ? (
        <div className="rounded-md border border-dashed border-line px-3 py-4 text-center">
          <p className="text-[12.5px] font-medium text-ink">{tf.sidebar.emptyTitle}</p>
          <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">
            {tf.sidebar.emptyHint}
          </p>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {views.map((view) => {
            const active = selectedId === view.id;
            const isBundle = view.kind === "bundle";
            return (
              <li key={view.id} className="group relative flex items-center">
                <button
                  type="button"
                  aria-label={view.title}
                  {...(workFileDrag(view.data_path ?? view.manifest_path))}
                  onClick={() => void selectView(workId, view.id)}
                  className={`flex min-w-0 flex-1 items-start gap-2 rounded-sm px-2 py-2 text-left transition-colors ${
                    active
                      ? "bg-accent-soft/80 text-ink"
                      : "text-ink-soft hover:bg-row-hover hover:text-ink"
                  }`}
                >
                  {isBundle ? (
                    <Code2 size={14} className="mt-0.5 shrink-0 text-accent" />
                  ) : (
                    <LayoutGrid size={14} className="mt-0.5 shrink-0 text-ink-soft" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink">
                      {view.title}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[10.5px] text-ink-faint">
                      <span>{isBundle ? tf.sidebar.bundleBadge : tf.sidebar.fileBadge}</span>
                      <span>·</span>
                      <span className="truncate">{view.renderer}</span>
                      {!view.valid && (
                        <span className="rounded bg-danger/10 px-1 text-danger">
                          {tf.sidebar.invalidBadge}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    aria-label={`${tf.sidebar.deleteConfirmTitle} ${view.title}`}
                    title={tf.sidebar.deleteConfirmTitle}
                    onClick={() => setDeleteTarget(view)}
                    className="mr-1 hidden size-6 shrink-0 items-center justify-center rounded text-ink-faint group-hover:flex hover:bg-bg-muted hover:text-danger"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tf.sidebar.deleteConfirmTitle}
          className="rounded-md border border-danger/30 bg-bg p-3 text-[12px] shadow-sm"
        >
          <p className="font-semibold text-ink">{tf.sidebar.deleteConfirmTitle}</p>
          <p className="mt-1 text-ink-soft">{tf.sidebar.deleteConfirmDesc(deleteTarget.title)}</p>
          <div className="mt-2.5 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="rounded-sm border border-line px-2 py-1 text-ink-soft hover:text-ink"
            >
              {tf.sidebar.cancel}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void confirmDelete()}
              className="rounded-sm bg-danger px-2.5 py-1 font-medium text-bg disabled:opacity-50"
            >
              {tf.sidebar.deleteConfirm}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

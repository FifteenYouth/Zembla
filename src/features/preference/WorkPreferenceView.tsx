import { AgentMap } from "./AgentMap";
import type { Child } from "../agent/papyrus";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { BookMarked, Check, Lock, Sparkles } from "lucide-react";
import { useState, type FormEvent } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { BookLength, SkillNode } from "../../ipc/client";
import { useSkillTreeStore } from "../skills/store";

const tp = zhCN.workPreference;
const ts = zhCN.skills;

const LENGTH_OPTIONS: readonly BookLength[] = ["short", "novella", "long"];

interface DraftState {
  title: string;
  length: BookLength;
  genre: string;
  style: string;
  audience: string;
  summary: string;
  body: string;
}

function buildDraft(root: SkillNode): DraftState {
  const meta = root.book_meta;
  return {
    title: meta?.title ?? "",
    length: meta?.length ?? "long",
    genre: meta?.genre ?? "",
    style: meta?.style ?? "",
    audience: meta?.audience ?? "",
    summary: meta?.summary ?? "",
    body: root.body,
  };
}

function WorkPreferenceForm({
  workId,
  root,
  hasVirtualNodes,
  readOnly,
  saving,
  error,
  savedNotice,
  onClearNotice,
  onSaved,
  onTitleUpdated,
  onOpenTutorial,
  onInitDefaults,
}: {
  workId: string;
  root: SkillNode;
  hasVirtualNodes: boolean;
  readOnly: boolean;
  saving: boolean;
  error: string;
  savedNotice: string;
  onClearNotice: () => void;
  onSaved: () => void;
  onTitleUpdated: (title: string) => void;
  onOpenTutorial: (skillId?: string) => void;
  onInitDefaults: () => void;
}) {
  const saveRoot = useSkillTreeStore((s) => s.saveRoot);
  const [draft, setDraft] = useState<DraftState>(() => buildDraft(root));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (readOnly || saving || !draft.title.trim()) return;
    onClearNotice();
    const updatedTitle = await saveRoot(workId, {
      name: tp.rootSkillName,
      description: root.description,
      command: "",
      trigger: "always",
      enabled: true,
      scope_paths: root.scope_paths,
      body: draft.body,
      book_meta: {
        title: draft.title.trim(),
        length: draft.length,
        genre: draft.genre,
        style: draft.style,
        audience: draft.audience,
        summary: draft.summary,
      },
    });
    if (updatedTitle !== null) {
      onTitleUpdated(updatedTitle);
      onSaved();
    }
  }

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="mx-auto max-w-[74ch] space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-accent uppercase">
              {tp.eyebrow}
            </span>
          </div>
          <h1 className="mt-1.5 font-[family-name:var(--font-serif)] text-[26px] leading-snug font-semibold text-ink">
            {tp.heading}
          </h1>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {hasVirtualNodes && !readOnly && (
            <button
              type="button"
              disabled={saving}
              onClick={onInitDefaults}
              className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50"
            >
              <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>{tp.initDefaultsButton}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenTutorial()}
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
          >
            <BookMarked size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{tp.openTutorialButton}</span>
          </button>
        </div>
      </header>

      <section className="space-y-4 rounded-lg border border-line bg-panel/45 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="block text-[12px] font-medium text-ink">{tp.fields.title}</span>
            <input
              type="text"
              required
              disabled={readOnly}
              value={draft.title}
              placeholder={tp.fields.titlePlaceholder}
              onChange={(event) => {
                const title = event.currentTarget.value;
                setDraft((cur) => ({ ...cur, title }));
                onClearNotice();
              }}
              className="h-9 w-full rounded-sm border border-line bg-bg px-3 text-[13px] text-ink outline-none focus:border-accent"
            />
          </label>

          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-ink">{tp.fields.length}</span>
            <div
              role="group"
              aria-label={tp.fields.length}
              className="grid h-9 grid-cols-3 rounded-sm border border-line bg-bg p-0.5"
            >
              {LENGTH_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  disabled={readOnly}
                  aria-pressed={draft.length === opt}
                  onClick={() => {
                    setDraft((cur) => ({ ...cur, length: opt }));
                    onClearNotice();
                  }}
                  className={`rounded-sm text-[12.5px] transition-colors ${
                    draft.length === opt
                      ? "bg-accent-soft font-medium text-accent"
                      : "text-ink-soft hover:text-ink"
                  }`}
                >
                  {tp.fields.lengthOptions[opt]}
                </button>
              ))}
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="block text-[12px] font-medium text-ink">{tp.fields.genre}</span>
            <input
              type="text"
              disabled={readOnly}
              value={draft.genre}
              placeholder={tp.fields.genrePlaceholder}
              onChange={(event) => {
                const genre = event.currentTarget.value;
                setDraft((cur) => ({ ...cur, genre }));
                onClearNotice();
              }}
              className="h-9 w-full rounded-sm border border-line bg-bg px-3 text-[13px] text-ink outline-none focus:border-accent"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="block text-[12px] font-medium text-ink">{tp.fields.style}</span>
            <input
              type="text"
              disabled={readOnly}
              value={draft.style}
              placeholder={tp.fields.stylePlaceholder}
              onChange={(event) => {
                const style = event.currentTarget.value;
                setDraft((cur) => ({ ...cur, style }));
                onClearNotice();
              }}
              className="h-9 w-full rounded-sm border border-line bg-bg px-3 text-[13px] text-ink outline-none focus:border-accent"
            />
          </label>
        </div>

        <label className="block space-y-1.5">
          <span className="block text-[12px] font-medium text-ink">{tp.fields.audience}</span>
          <input
            type="text"
            disabled={readOnly}
            value={draft.audience}
            placeholder={tp.fields.audiencePlaceholder}
            onChange={(event) => {
              const audience = event.currentTarget.value;
              setDraft((cur) => ({ ...cur, audience }));
              onClearNotice();
            }}
            className="h-9 w-full rounded-sm border border-line bg-bg px-3 text-[13px] text-ink outline-none focus:border-accent"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="block text-[12px] font-medium text-ink">{tp.fields.summary}</span>
          <textarea
            rows={3}
            disabled={readOnly}
            value={draft.summary}
            placeholder={tp.fields.summaryPlaceholder}
            onChange={(event) => {
              const summary = event.currentTarget.value;
              setDraft((cur) => ({ ...cur, summary }));
              onClearNotice();
            }}
            className="w-full resize-y rounded-sm border border-line bg-bg px-3 py-2 text-[13px] leading-6 text-ink outline-none focus:border-accent"
          />
        </label>
      </section>

      <section className="space-y-4 rounded-lg border border-line bg-panel/45 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold text-ink">{tp.rootSkillBodyTitle}</h2>
            <span
              title={ts.lockedBadgeTitle}
              className="inline-flex items-center gap-1 rounded-sm bg-bg-subtle px-1.5 py-0.5 text-[11px] text-ink-soft"
            >
              <Lock size={10.5} aria-hidden="true" />
              <span>{ts.lockedBadge}</span>
            </span>
          </div>
        </div>

        <label className="block space-y-1.5">
          <span className="block text-[12px] font-medium text-ink">{tp.fields.body}</span>
          <textarea
            rows={10}
            disabled={readOnly}
            value={draft.body}
            placeholder={tp.fields.bodyPlaceholder}
            onChange={(event) => {
              const body = event.currentTarget.value;
              setDraft((cur) => ({ ...cur, body }));
              onClearNotice();
            }}
            className="w-full resize-y rounded-sm border border-line bg-bg px-3 py-2.5 font-mono text-[13px] leading-6 text-ink outline-none focus:border-accent"
          />
        </label>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="min-h-5 text-[12px]">
          {error ? (
            <span role="alert" className="text-danger">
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
          disabled={readOnly || saving || !draft.title.trim()}
          className="inline-flex h-9 items-center rounded-sm bg-accent px-4 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {saving ? tp.savingButton : tp.saveButton}
        </button>
      </div>
    </form>
  );
}

export function WorkPreferenceView({
  workId,
  onOpenAgent,
  readOnly,
  onTitleUpdated,
  onOpenTutorial,
}: {
  workId: string;
  onOpenAgent: (area: WorkspaceArea, node?: Child)=>void;
  readOnly: boolean;
  onTitleUpdated: (title: string) => void;
  onOpenTutorial: (skillId?: string) => void;
}) {
  const tree = useSkillTreeStore((s) => s.tree);
  const loading = useSkillTreeStore((s) => s.loading);
  const saving = useSkillTreeStore((s) => s.saving);
  const error = useSkillTreeStore((s) => s.error);
  const initDefaults = useSkillTreeStore((s) => s.initDefaults);
  const [savedNotice, setSavedNotice] = useState("");

  if ((loading && !tree) || !tree) {
    return (
      <div className="min-h-0 flex-1 overflow-auto px-6 py-8">
        <AgentMap workId={workId} open={onOpenAgent}/>
        <p className="text-[13px] text-ink-soft">{error || ts.loading}</p>
      </div>
    );
  }

  const root = tree.root;
  const hasVirtualNodes =
    !root.on_disk || root.children.some((branch) => !branch.on_disk);
  const formKey = `${workId}:${root.on_disk}:${root.body}:${JSON.stringify(root.book_meta)}`;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 md:px-10">
      <AgentMap workId={workId} open={onOpenAgent}/>
      <WorkPreferenceForm
        key={formKey}
        workId={workId}
        root={root}
        hasVirtualNodes={hasVirtualNodes}
        readOnly={readOnly}
        saving={saving}
        error={error}
        savedNotice={savedNotice}
        onClearNotice={() => setSavedNotice("")}
        onSaved={() => setSavedNotice(tp.savedNotice)}
        onTitleUpdated={onTitleUpdated}
        onOpenTutorial={onOpenTutorial}
        onInitDefaults={() => void initDefaults(workId)}
      />
    </div>
  );
}

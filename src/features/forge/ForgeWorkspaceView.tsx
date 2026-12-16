import { RefreshCw, Save, Sparkles, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import type { ForgeTemplateKind, ForgeViewDetail } from "../../ipc/client";
import { ForgeRendererSlot } from "./renderers/registry";
import { type PendingForgeDataProposal, useForgeStore } from "./store";

const tf = zhCN.forge;
const tw = zhCN.forge.workspace;
const areaLabel = zhCN.workFolders.areas.board.cn;

type ViewTab = "preview" | "data" | "manifest" | "html";

const quickTemplates: readonly { kind: ForgeTemplateKind; title: string; hint: string }[] = [
  {
    kind: "graph",
    title: tf.templates.options.graph.label,
    hint: tf.templates.options.graph.hint,
  },
  {
    kind: "timeline",
    title: tf.templates.options.timeline.label,
    hint: tf.templates.options.timeline.hint,
  },
  {
    kind: "matrix",
    title: tf.templates.options.matrix.label,
    hint: tf.templates.options.matrix.hint,
  },
  {
    kind: "sandbox_html",
    title: tf.templates.options.sandbox_html.label,
    hint: tf.templates.options.sandbox_html.hint,
  },
];

function ForgeDetailPanel({
  workId,
  detail,
  readOnly,
  saving,
  error,
  pendingDataProposal,
  onRefresh,
  onSaveData,
  onSaveSource,
  onTrash,
  onSetPendingProposal,
  onNavigate,
  onAskAtlas,
}: {
  workId: string;
  detail: ForgeViewDetail;
  readOnly: boolean;
  saving: boolean;
  error: string | null;
  pendingDataProposal: PendingForgeDataProposal | null;
  onRefresh: () => void;
  onSaveData: (workId: string, viewId: string, dataJson: string, baseHash: string) => Promise<boolean>;
  onSaveSource: (workId: string, path: string, content: string, baseHash: string) => Promise<boolean>;
  onTrash: () => void;
  onSetPendingProposal: (proposal: PendingForgeDataProposal | null) => void;
  onNavigate: (path: string, line?: number) => void;
  onAskAtlas: (prompt: string) => void;
}) {
  const [tab, setTab] = useState<ViewTab>("preview");
  const [dataDraft, setDataDraft] = useState(() => detail.data_raw);
  const [manifestDraft, setManifestDraft] = useState(() => detail.manifest_raw);
  const [htmlDraft, setHtmlDraft] = useState(() => detail.html_raw ?? "");
  const [savedNotice, setSavedNotice] = useState("");
  const [confirmTrash, setConfirmTrash] = useState(false);

  const effectiveTab: ViewTab = !detail.summary.html_path && tab === "html" ? "preview" : tab;

  const parsedJson = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(detail.data_raw) as unknown };
    } catch {
      return { ok: false as const, value: null };
    }
  }, [detail.data_raw]);

  const activeProposal =
    pendingDataProposal && pendingDataProposal.viewId === detail.summary.id
      ? pendingDataProposal
      : null;

  async function handleSaveActiveTab() {
    if (readOnly || saving) return;
    setSavedNotice("");
    let ok = false;
    if (effectiveTab === "data") {
      ok = await onSaveData(workId, detail.summary.id, dataDraft, detail.data_hash);
    } else if (effectiveTab === "manifest") {
      ok = await onSaveSource(
        workId,
        detail.summary.manifest_path,
        manifestDraft,
        detail.manifest_hash,
      );
    } else if (
      effectiveTab === "html" &&
      detail.summary.html_path &&
      detail.html_hash !== null
    ) {
      ok = await onSaveSource(workId, detail.summary.html_path, htmlDraft, detail.html_hash);
    }
    if (ok) setSavedNotice(tw.savedNotice);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-[family-name:var(--font-serif)] text-[20px] font-semibold text-ink">
              {detail.summary.title}
            </h1>
            <span className="rounded bg-bg-subtle px-2 py-0.5 text-[11px] text-ink-soft">
              {detail.summary.renderer}
            </span>
          </div>
          {detail.summary.description && (
            <p className="mt-0.5 truncate text-[12.5px] text-ink-soft">
              {detail.summary.description}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex rounded-sm border border-line bg-bg-subtle p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setTab("preview")}
              className={`rounded-sm px-2.5 py-1 ${
                effectiveTab === "preview"
                  ? "bg-bg font-medium text-ink shadow-xs"
                  : "text-ink-soft"
              }`}
            >
              {tw.modes.preview}
            </button>
            <button
              type="button"
              onClick={() => setTab("data")}
              className={`rounded-sm px-2.5 py-1 ${
                effectiveTab === "data" ? "bg-bg font-medium text-ink shadow-xs" : "text-ink-soft"
              }`}
            >
              {tw.modes.data}
            </button>
            <button
              type="button"
              onClick={() => setTab("manifest")}
              className={`rounded-sm px-2.5 py-1 ${
                effectiveTab === "manifest"
                  ? "bg-bg font-medium text-ink shadow-xs"
                  : "text-ink-soft"
              }`}
            >
              {tw.modes.manifest}
            </button>
            {detail.summary.html_path && (
              <button
                type="button"
                onClick={() => setTab("html")}
                className={`rounded-sm px-2.5 py-1 ${
                  effectiveTab === "html"
                    ? "bg-bg font-medium text-ink shadow-xs"
                    : "text-ink-soft"
                }`}
              >
                {tw.modes.html}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onRefresh}
            title={tw.refresh}
            aria-label={tw.refresh}
            className="inline-flex items-center gap-1 rounded-sm border border-line bg-bg px-2.5 py-1.5 text-[12px] text-ink-soft hover:text-ink"
          >
            <RefreshCw size={13} />
            <span>{tw.refresh}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onAskAtlas(tw.askAdjustPrompt(detail.summary.title, detail.summary.manifest_path))
            }
            className="inline-flex items-center gap-1 rounded-sm border border-line bg-bg px-2.5 py-1.5 text-[12px] text-ink hover:bg-bg-subtle"
          >
            <Sparkles size={13} className="text-accent" />
            <span>{tw.askAdjust}</span>
          </button>

          {!readOnly && (
            <button
              type="button"
              onClick={() => setConfirmTrash((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-sm border border-line bg-bg px-2.5 py-1.5 text-[12px] text-ink-soft hover:text-danger"
            >
              <Trash2 size={13} />
              <span>{tw.trash}</span>
            </button>
          )}
        </div>
      </div>

      {confirmTrash && !readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-danger/30 bg-danger/5 px-5 py-2 text-[12px]">
          <span className="text-ink">{tf.sidebar.deleteConfirmDesc(detail.summary.title)}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmTrash(false)}
              className="rounded border border-line bg-bg px-2 py-0.5 text-ink-soft"
            >
              {tf.sidebar.cancel}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onTrash}
              className="rounded bg-danger px-2.5 py-0.5 font-medium text-bg disabled:opacity-50"
            >
              {tf.sidebar.deleteConfirm}
            </button>
          </div>
        </div>
      )}

      {activeProposal && (
        <div
          role="region"
          aria-label={tw.proposalBannerTitle}
          className="flex flex-wrap items-center justify-between gap-2 border-b border-accent/30 bg-accent-soft/60 px-5 py-2.5 text-[12.5px]"
        >
          <div>
            <strong className="text-ink">{tw.proposalBannerTitle}</strong>
            <span className="ml-2 text-ink-soft">{tw.proposalBannerDesc}</span>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => onSetPendingProposal(null)}
              className="rounded border border-line bg-bg px-2.5 py-1 text-[12px] text-ink-soft"
            >
              {tw.proposalDiscard}
            </button>
            <button
              type="button"
              disabled={readOnly || saving}
              onClick={() =>
                void onSaveData(
                  workId,
                  activeProposal.viewId,
                  activeProposal.dataJson,
                  activeProposal.baseHash,
                )
              }
              className="rounded bg-accent px-2.5 py-1 text-[12px] font-medium text-bg disabled:opacity-50"
            >
              {tw.proposalApply}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="border-b border-danger/30 bg-danger/5 px-5 py-2 text-[12.5px] text-danger">
          {error}
        </p>
      )}
      {savedNotice && (
        <p className="border-b border-ok/30 bg-ok/10 px-5 py-2 text-[12.5px] text-ok">
          {savedNotice}
        </p>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-auto px-5 py-4">
        {effectiveTab === "preview" ? (
          !detail.summary.valid || !parsedJson.ok ? (
            <div className="rounded-md border border-danger/30 bg-danger/5 p-4 text-[13px]">
              <p className="font-medium text-danger">
                {detail.summary.error ?? tw.parseErrorTitle}
              </p>
              <p className="mt-1 text-ink-soft">{tw.parseErrorHint}</p>
            </div>
          ) : (
            <ForgeRendererSlot
              detail={detail}
              parsedData={parsedJson.value}
              readOnly={readOnly}
              onNavigate={onNavigate}
              onProposeDataUpdate={(nextDataJson) => {
                if (readOnly) return;
                onSetPendingProposal({
                  viewId: detail.summary.id,
                  dataJson: nextDataJson,
                  baseHash: detail.data_hash,
                });
              }}
              onAskAtlas={onAskAtlas}
              onInspectSource={() => setTab("data")}
            />
          )
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex items-center justify-between text-[12px] text-ink-soft">
              <span>
                {effectiveTab === "data"
                  ? (detail.summary.data_path ?? detail.summary.manifest_path)
                  : effectiveTab === "manifest"
                    ? detail.summary.manifest_path
                    : detail.summary.html_path}
              </span>
              {!readOnly ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveActiveTab()}
                  className="inline-flex items-center gap-1.5 rounded-sm bg-accent px-3 py-1 text-[12px] font-medium text-bg disabled:opacity-50"
                >
                  <Save size={13} />
                  <span>{saving ? tw.saving : tw.save}</span>
                </button>
              ) : (
                <span>{tw.readonlyHint}</span>
              )}
            </div>
            <textarea
              readOnly={readOnly}
              value={
                effectiveTab === "data"
                  ? dataDraft
                  : effectiveTab === "manifest"
                    ? manifestDraft
                    : htmlDraft
              }
              onChange={(e) => {
                setSavedNotice("");
                if (effectiveTab === "data") setDataDraft(e.target.value);
                else if (effectiveTab === "manifest") setManifestDraft(e.target.value);
                else setHtmlDraft(e.target.value);
              }}
              className="min-h-[360px] flex-1 resize-none rounded-md border border-line bg-bg-subtle/60 p-3 font-mono text-[12.5px] leading-relaxed text-ink focus:border-accent focus:outline-none"
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function ForgeWorkspaceView({
  workId,
  readOnly,
  onNavigate,
  onAskAtlas,
}: {
  workId: string;
  readOnly: boolean;
  onNavigate: (path: string, line?: number) => void;
  onAskAtlas: (prompt: string) => void;
}) {
  const detail = useForgeStore((s) => s.detail);
  const selectedId = useForgeStore((s) => s.selectedId);
  const loadingDetail = useForgeStore((s) => s.loadingDetail);
  const saving = useForgeStore((s) => s.saving);
  const error = useForgeStore((s) => s.error);
  const pendingDataProposal = useForgeStore((s) => s.pendingDataProposal);
  const createView = useForgeStore((s) => s.createView);
  const selectView = useForgeStore((s) => s.selectView);
  const saveData = useForgeStore((s) => s.saveData);
  const saveSource = useForgeStore((s) => s.saveSource);
  const trashView = useForgeStore((s) => s.trashView);
  const setPendingDataProposal = useForgeStore((s) => s.setPendingDataProposal);

  if (!selectedId || !detail) {
    return (
      <div className="flex min-h-0 flex-1 justify-center overflow-auto px-8 py-12">
        <div className="flex w-full max-w-[74ch] flex-col gap-6">
          <div>
            <h1 className="font-[family-name:var(--font-serif)] text-[26px] leading-snug font-semibold tracking-[0.02em] text-ink">
              {areaLabel}
            </h1>
            <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft">{tw.emptySubtitle}</p>
            {loadingDetail && <p className="mt-2 text-[12px] text-ink-faint">{tw.loading}</p>}
            {error && (
              <p role="alert" className="mt-2 text-[12.5px] text-danger">
                {error}
              </p>
            )}
          </div>

          <section className="rounded-md border border-line bg-bg-subtle/50 p-4">
            <h2 className="text-[14px] font-semibold text-ink">{tw.askAtlasTitle}</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">{tw.askAtlasDesc}</p>
            <button
              type="button"
              onClick={() => onAskAtlas(tf.sidebar.askAtlasPrompt)}
              className="mt-3 inline-flex items-center gap-1.5 rounded-sm bg-accent px-3 py-1.5 text-[12.5px] font-medium text-bg hover:opacity-90"
            >
              <Sparkles size={14} />
              <span>{tw.askAtlasCta}</span>
            </button>
          </section>

          {!readOnly && (
            <section>
              <h2 className="mb-2.5 text-[13px] font-semibold text-ink">{tw.quickCreateTitle}</h2>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {quickTemplates.map((tpl) => (
                  <button
                    key={tpl.kind}
                    type="button"
                    aria-label={tpl.title}
                    disabled={saving}
                    onClick={() => void createView(workId, tpl.title, tpl.kind)}
                    className="rounded-md border border-line bg-bg-subtle/40 p-3 text-left transition-colors hover:border-accent hover:bg-accent-soft/40 disabled:opacity-50"
                  >
                    <div className="text-[13.5px] font-semibold text-ink">{tpl.title}</div>
                    <div className="mt-1 text-[12px] leading-relaxed text-ink-soft">
                      {tpl.hint}
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    );
  }

  const detailKey = `${detail.summary.id}:${detail.manifest_hash}:${detail.data_hash}:${detail.html_hash ?? ""}`;

  return (
    <ForgeDetailPanel
      key={detailKey}
      workId={workId}
      detail={detail}
      readOnly={readOnly}
      saving={saving}
      error={error}
      pendingDataProposal={pendingDataProposal}
      onRefresh={() => void selectView(workId, detail.summary.id)}
      onSaveData={saveData}
      onSaveSource={saveSource}
      onTrash={() => void trashView(workId, detail.summary.id)}
      onSetPendingProposal={setPendingDataProposal}
      onNavigate={onNavigate}
      onAskAtlas={onAskAtlas}
    />
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { Clock, Layers, PanelsTopLeft, Plus, Sparkles, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  forgeListViews,
  harnessForgeSources,
  type HarnessForgeProvenance,
  forgeLoadView,
  type ForgeViewDetail,
  type ForgeViewSummary,
} from "../../ipc/client";
import { useEditorStore } from "../editor/store";
import { resolveEffectiveHarnessPref, useHarnessStore } from "../harness/store";
import { ForgeRendererSlot } from "./renderers/registry";

const t = zhCN.forge;
const tf = zhCN.harness.forgePanel;
const ti = zhCN.harness.inspector;
type Actions = { files: string[]; openFile: (path: string) => void; ask: (text: string) => void };

function Preview({
  detail,
  files,
  openFile,
  ask,
  close,
}: Actions & { detail: ForgeViewDetail; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState(false);
  const [message, setMessage] = useState("");
  const [prompt, setPrompt] = useState("");
  const data = useMemo(() => {
    try {
      return JSON.parse(detail.data_raw) as unknown;
    } catch {
      return null;
    }
  }, [detail]);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      className="forge-preview"
      aria-label={detail.summary.title}
    >
      <header>
        <strong>{detail.summary.title}</strong>
        <button onClick={() => setSource(!source)}>
          {source ? t.workspace.modes.preview : t.workspace.modes.data}
        </button>
        <button aria-label={zhCN.titlebar.close} onClick={close}>
          <X size={16} />
        </button>
      </header>
      {message && <p role="status">{message}</p>}
      {prompt && (
        <div className="forge-prompt">
          <p className="selectable">{prompt}</p>
          <button
            onClick={() => {
              close();
              ask(prompt);
            }}
          >
            {t.sendToDraft}
          </button>
          <button onClick={() => setPrompt("")}>{zhCN.workActions.cancel}</button>
        </div>
      )}
      <div className="forge-content">
        {source || data === null ? (
          <pre className="selectable whitespace-pre-wrap wrap-anywhere">{detail.data_raw}</pre>
        ) : (
          <ForgeRendererSlot
            detail={detail}
            parsedData={data}
            readOnly
            onNavigate={(path) => {
              if (files.includes(path)) {
                close();
                openFile(path);
              } else setMessage(t.outside);
            }}
            onProposeDataUpdate={() => setMessage(t.previewOnly)}
            onAskAtlas={setPrompt}
            onInspectSource={() => setSource(true)}
          />
        )}
      </div>
    </dialog>
  );
}

function Sources({
  workId,
  target,
  files,
  openFile,
  ask,
}: { workId: string; target: { id: string; title: string; plugin_id: string } } & Actions) {
  const [rows, show] = useState<HarnessForgeProvenance[]>();
  const [error, set] = useState("");
  return (
    <details
      className="wb-sources"
      onToggle={(e) => {
        if (!e.currentTarget.open) return;
        set("");
        void harnessForgeSources(workId, target.id)
          .then((items) => show(items.filter((item) => item.plugin_id === target.plugin_id)))
          .catch(() => set(zhCN.desk.unavailable));
      }}
    >
      <summary>{zhCN.desk.source}</summary>
      {error && <p role="alert">{error}</p>}
      {rows?.map((link) => (
        <button
          key={link.id}
          title={link.source_path}
          disabled={!files.includes(link.source_path)}
          onClick={() => openFile(link.source_path)}
        >
          <span>
            {link.source_path} {link.stale && ti.staleBadge}
            <br />
            {link.excerpt_text}
          </span>
        </button>
      ))}
      {rows?.length === 0 && <small>{zhCN.desk.noSource}</small>}
      <button onClick={() => ask(zhCN.desk.traceEvent + target.title)}>
        <Sparkles size={13} />
        {zhCN.desk.find}
      </button>
    </details>
  );
}

export function ForgeInspector({
  workId,
  seed = "",
  seedPath = null,
  readOnly = false,
  ...actions
}: Actions & { workId: string; readOnly?: boolean; seedPath?: string | null; seed?: string }) {
  const [views, setViews] = useState<ForgeViewSummary[]>([]);
  const [detail, setDetail] = useState<ForgeViewDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [addingEvent, setAddingEvent] = useState(Boolean(seed));
  const [eventTitle, setEventTitle] = useState(seed.split("\n")[0]?.slice(0, 100) ?? "");
  const [storyOrder, setStoryOrder] = useState("");
  const [chapterOrder, setChapterOrder] = useState("");
  const [excerptText, setExcerptText] = useState("");

  const [source, setSource] = useState(seed ? seedPath : null);
  const [filter, search] = useState("");
  const matches = (record: { title: string }) =>
    record.title.toLowerCase().includes(filter.trim().toLowerCase());
  const notices = useHarnessStore((s) => s.error);
  const forgeItems = useHarnessStore((s) => s.forgeItemsByWork[workId]);
  const provenance = useHarnessStore((s) => s.activePathProvenance);
  const studioPrefs = useHarnessStore((s) => s.studioPrefs);
  const bookPrefs = useHarnessStore((s) => s.bookPrefsByWork[workId]);
  const loading = useHarnessStore((s) => s.loading);
  const loadForgeItems = useHarnessStore((s) => s.loadForgeItems);
  const installOfficialForge = useHarnessStore((s) => s.installOfficialForge);
  const saveForgeEvent = useHarnessStore((s) => s.saveForgeEvent);
  const updateBookPref = useHarnessStore((s) => s.updateBookPref);

  const effectiveOrder = resolveEffectiveHarnessPref("timelineOrder", studioPrefs, bookPrefs).value;

  useEffect(() => {
    let alive = true;
    void loadForgeItems(workId);
    void forgeListViews(workId).then(
      (items) => {
        if (alive) setViews(items);
      },
      () => {
        if (alive) setError(zhCN.workFolders.loadFailed);
      },
    );
    return () => {
      alive = false;
    };
  }, [workId, loadForgeItems]);

  const sortedEvents = useMemo(() => {
    const list = [...(forgeItems?.events ?? [])];
    if (effectiveOrder === "narrative") {
      list.sort(
        (a, b) =>
          (a.narrative_chapter_order ?? Number.MAX_SAFE_INTEGER) -
            (b.narrative_chapter_order ?? Number.MAX_SAFE_INTEGER) ||
          (a.story_order ?? Number.MAX_SAFE_INTEGER) - (b.story_order ?? Number.MAX_SAFE_INTEGER),
      );
    } else {
      list.sort(
        (a, b) =>
          (a.story_order ?? Number.MAX_SAFE_INTEGER) - (b.story_order ?? Number.MAX_SAFE_INTEGER) ||
          (a.narrative_chapter_order ?? Number.MAX_SAFE_INTEGER) -
            (b.narrative_chapter_order ?? Number.MAX_SAFE_INTEGER),
      );
    }
    return list;
  }, [forgeItems?.events, effectiveOrder]);

  async function load(id: string) {
    setBusy(true);
    setError("");
    try {
      setDetail(await forgeLoadView(workId, id));
    } catch (e) {
      setError(e instanceof Error ? e.message : zhCN.editor.openFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div
        className="studio-list resources forge-inspector-shell space-y-2.5"
        data-forge-inspector=""
      >
        {notices && <p role="alert">{notices}</p>}
        {forgeItems?.installed && (
          <input
            type="search"
            placeholder={zhCN.desk.searchEvents}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        )}
        {!!forgeItems?.records.length && (
          <details open>
            <summary>
              {zhCN.desk.records} <small>{forgeItems.records.length}</small>
            </summary>
            {forgeItems.records.filter(matches).map((record) => (
              <div key={record.id}>
                <strong>{record.title}</strong>
                <Sources workId={workId} target={record} {...actions} />
              </div>
            ))}
          </details>
        )}
        {seed && (
          <details open>
            <summary>{zhCN.desk.result}</summary>
            <pre className="selectable whitespace-pre-wrap">{seed}</pre>
          </details>
        )}
        {error && <p role="alert">{error}</p>}

        {/* 官方 Forge：时间线与物件追踪 */}
        <details open data-official-forge-panel="">
          <summary>
            <Clock />
            {tf.officialTitle}
            <small>{sortedEvents.length}</small>
          </summary>

          {!forgeItems?.installed ? (
            <div className="mt-1 space-y-2 px-1">
              <p className="p-0 text-[11.5px] leading-relaxed text-ink-soft">
                {tf.officialSubtitle}
              </p>
              <button
                type="button"
                disabled={loading || readOnly}
                onClick={() => void installOfficialForge(workId)}
                className="agent-btn-primary w-full justify-center"
              >
                <Sparkles size={13} />
                {loading ? tf.installing : tf.installBtn}
              </button>
            </div>
          ) : (
            <div className="mt-1.5 space-y-2 px-1">
              <div className="wb-timeline-tools">
                <div className="inline-flex rounded-[7px] border border-line bg-panel p-0.5 text-[11px]">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => void updateBookPref(workId, "timelineOrder", "story")}
                    className={`w-auto rounded-[5px] px-2 py-0.5 ${
                      effectiveOrder === "story" ? "bg-surface font-medium text-ink shadow-xs" : ""
                    }`}
                  >
                    {tf.orderStory}
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => void updateBookPref(workId, "timelineOrder", "narrative")}
                    className={`w-auto rounded-[5px] px-2 py-0.5 ${
                      effectiveOrder === "narrative"
                        ? "bg-surface font-medium text-ink shadow-xs"
                        : ""
                    }`}
                  >
                    {tf.orderNarrative}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => {
                    setSource(null);
                    setExcerptText("");
                    setAddingEvent((v) => !v);
                  }}
                  className="w-auto px-1.5 py-0.5 text-[11px] text-accent"
                >
                  <Plus size={12} />
                  {tf.addEventTitle}
                </button>
              </div>

              {addingEvent && (
                <form
                  className="space-y-1.5 rounded-[9px] border border-line bg-bg p-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (
                      readOnly ||
                      !eventTitle.trim() ||
                      (source && !actions.files.includes(source))
                    )
                      return;
                    const parsedStory = storyOrder.trim() ? Number(storyOrder) : null;
                    const parsedChapter = chapterOrder.trim() ? Number(chapterOrder) : null;
                    void saveForgeEvent(
                      workId,
                      eventTitle,
                      Number.isFinite(parsedStory) ? parsedStory : null,
                      Number.isFinite(parsedChapter) && (parsedChapter ?? 0) >= 0
                        ? parsedChapter
                        : null,
                      source,
                      (source && excerptText.trim()) || null,
                    ).then(() => {
                      if (source && useEditorStore.getState().activePath === source)
                        void useHarnessStore.getState().loadPathProvenance(source);
                      if (useHarnessStore.getState().error) return;
                      setSource(null);
                      setEventTitle("");
                      setStoryOrder("");
                      setChapterOrder("");
                      setExcerptText("");
                      setAddingEvent(false);
                    });
                  }}
                >
                  <input
                    required
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    placeholder={tf.eventNamePlaceholder}
                    className="w-full rounded-[6px] border border-line bg-surface px-2 py-1 text-[11.5px] text-ink"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      value={storyOrder}
                      onChange={(e) => setStoryOrder(e.target.value)}
                      placeholder={tf.storyOrderPlaceholder}
                      className="w-full rounded-[6px] border border-line bg-surface px-2 py-1 text-[11px] text-ink"
                    />
                    <input
                      type="number"
                      min={1}
                      value={chapterOrder}
                      onChange={(e) => setChapterOrder(e.target.value)}
                      placeholder={tf.chapterOrderPlaceholder}
                      className="w-full rounded-[6px] border border-line bg-surface px-2 py-1 text-[11px] text-ink"
                    />
                  </div>
                  <select
                    value={source ?? ""}
                    aria-label={zhCN.desk.source}
                    onChange={(e) => {
                      setSource(e.target.value || null);
                      setExcerptText("");
                    }}
                  >
                    <option value="">{zhCN.desk.none}</option>
                    {actions.files.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                  {source && (
                    <input
                      required
                      value={excerptText}
                      onChange={(e) => setExcerptText(e.target.value)}
                      placeholder={tf.excerptPlaceholder}
                      className="w-full rounded-[6px] border border-line bg-surface px-2 py-1 text-[11px] text-ink"
                    />
                  )}
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      className="agent-btn-ghost agent-btn-sm w-auto"
                      onClick={() => setAddingEvent(false)}
                    >
                      {zhCN.workActions.cancel}
                    </button>
                    <button
                      type="submit"
                      disabled={loading || readOnly}
                      className="agent-btn-primary agent-btn-sm w-auto"
                    >
                      {tf.saveEventBtn}
                    </button>
                  </div>
                </form>
              )}

              {sortedEvents.some(matches) ? (
                <div className="wb-timeline">
                  {sortedEvents.filter(matches).map((ev) => (
                    <div key={ev.id} className="wb-event">
                      <div className="font-medium text-ink">{ev.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-ink-faint">
                        {ev.story_order !== null && <span>{tf.storyOrderTag(ev.story_order)}</span>}
                        {ev.narrative_chapter_order !== null && (
                          <span>{tf.chapterOrderTag(ev.narrative_chapter_order)}</span>
                        )}
                      </div>
                      <Sources workId={workId} target={ev} {...actions} />
                    </div>
                  ))}
                </div>
              ) : (
                <p className="p-0 text-[11.5px] text-ink-faint">
                  {filter ? zhCN.desk.noResults : tf.noEvents}
                </p>
              )}

              {provenance.length > 0 && (
                <div className="border-t border-line pt-2">
                  <div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-ink-soft">
                    <Layers size={11} />
                    {tf.provenanceHeading}
                  </div>
                  {provenance.map((p) => (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => actions.openFile(p.source_path)}
                      disabled={!actions.files.includes(p.source_path)}
                      className="w-full text-[11px]"
                    >
                      <span className="truncate">{p.excerpt_text}</span>
                      {p.stale && <small className="text-accent">{ti.staleBadge}</small>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </details>

        {/* 兼容旧自定义工作台视图 */}
        <details open={views.length > 0}>
          <summary>
            <PanelsTopLeft />
            {tf.legacyViewsHeading}
            <small>{views.length}</small>
          </summary>
          {views.map((view) => (
            <button
              key={view.id}
              disabled={busy}
              title={view.error ?? view.description}
              onClick={() => void load(view.id)}
            >
              <PanelsTopLeft />
              <span>{view.title}</span>
            </button>
          ))}
          {!views.length && !error && <p>{t.sidebar.emptyTitle}</p>}
          <button onClick={() => actions.ask(t.sidebar.askAtlasPrompt)}>
            {t.sidebar.askAtlasButton}
          </button>
        </details>
      </div>
      {detail && <Preview detail={detail} {...actions} close={() => setDetail(null)} />}
    </>
  );
}

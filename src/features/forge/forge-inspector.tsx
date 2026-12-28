import { useEffect, useMemo, useRef, useState } from "react";
import { PanelsTopLeft, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  forgeListViews,
  forgeLoadView,
  type ForgeViewDetail,
  type ForgeViewSummary,
} from "../../ipc/client";
import { ForgeRendererSlot } from "./renderers/registry";
const t = zhCN.forge;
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

export function ForgeInspector({ workId, ...actions }: Actions & { workId: string }) {
  const [views, setViews] = useState<ForgeViewSummary[]>([]);
  const [detail, setDetail] = useState<ForgeViewDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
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
  }, [workId]);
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
      <div className="studio-list resources">
        {error && <p role="alert">{error}</p>}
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
      </div>
      {detail && <Preview detail={detail} {...actions} close={() => setDetail(null)} />}
    </>
  );
}

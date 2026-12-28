import { usePreferences } from "../settings/store";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Trash2 } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  AppErrorException,
  createWork,
  importWork,
  openWork,
  recentWorks,
  trashRecentWork,
} from "../../ipc/client";
import type { RecentWorkInfo, WorkInfo } from "../../ipc/bindings";

const t = zhCN.workActions;
type Pending = { kind: "import" | "create"; path: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : t.unknownError;
}
function folderName(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) ?? ""
  );
}

/** 作品切换由外壳串行执行，只有成功才替换当前编辑器。 */
export function useWorkActions(
  work: WorkInfo | null,
  switchWork: (open: () => Promise<WorkInfo>) => Promise<WorkInfo>,
) {
  const [recent, setRecent] = useState<RecentWorkInfo[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [trash, setTrash] = useState<RecentWorkInfo | null>(null);
  const workDialog = useRef<HTMLDialogElement>(null);
  const trashDialog = useRef<HTMLDialogElement>(null);
  const [trashError, setTrashError] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let alive = true;
    recentWorks()
      .then((items) => {
        if (alive) setRecent(items);
      })
      .catch(() => {
        if (alive) setNotice(t.recentLoadFailed);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (trash && !trashDialog.current?.open) trashDialog.current?.showModal();
  }, [trash]);

  useEffect(() => {
    const dialog = workDialog.current;
    if (!pending || !dialog) return;
    dialog.showModal();
    dialog.querySelector("input")?.select();
  }, [pending]);

  function cancelPending() {
    if (busy) return;
    workDialog.current?.close();
    setPending(null);
    setError("");
  }

  function closeTrash() {
    trashDialog.current?.close();
    setTrash(null);
    setTrashError("");
  }

  async function confirmTrash() {
    if (!trash || busy) return;
    setBusy(true);
    setTrashError("");
    try {
      const historySaved = await trashRecentWork(trash.id, trash.path);
      setRecent((items) =>
        items.filter((item) => item.path !== trash.path || item.id !== trash.id),
      );
      setNotice(historySaved ? t.recycled : t.recycledHistoryFailed);
      closeTrash();
    } catch (err) {
      setTrashError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function refreshRecent() {
    try {
      setRecent(await recentWorks());
    } catch {
      setNotice(t.recentLoadFailed);
    }
  }
  function opened(value: WorkInfo) {
    workDialog.current?.close();
    setPending(null);
    setNotice(value.recent_saved ? "" : t.recentSaveFailed);
  }
  async function openPath(path: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (work?.path === path) return;
      opened(await switchWork(() => openWork(path)));
      await refreshRecent();
    } catch (err) {
      if (err instanceof AppErrorException && err.code === "NOT_FOUND") {
        setTitle(folderName(path));
        setPending({ kind: "import", path });
      } else setError(message(err));
    } finally {
      setBusy(false);
    }
  }
  async function chooseFolder(kind: "open" | "create") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const path = await open({
        directory: true,
        multiple: false,
        ...(kind === "create" && usePreferences.getState().prefs.parent_dir
          ? { defaultPath: usePreferences.getState().prefs.parent_dir }
          : {}),
        title: kind === "open" ? t.folderChoose : t.parentChoose,
      });
      if (typeof path !== "string") return;
      if (kind === "open") {
        await openPath(path);
      } else {
        setTitle("");
        setPending({ kind: "create", path });
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending || busy || !title.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    let created = false;
    try {
      if (pending.kind === "import") {
        opened(await switchWork(() => importWork(pending.path, title.trim())));
      } else {
        opened(
          await switchWork(async () => {
            const path = await createWork(pending.path, title.trim());
            created = true;
            return openWork(path);
          }),
        );
      }
      await refreshRecent();
    } catch (err) {
      if (created) {
        setPending(null);
        setError(`${t.createOpenFailed} ${message(err)}`);
      } else setError(message(err));
    } finally {
      setBusy(false);
    }
  }
  return {
    recent,
    busy,
    chooseFolder,
    openPath,
    setTrash,
    message: notice || (pending ? "" : error),
    dismiss: () => {
      setNotice("");
      setError("");
    },
    dialogs: (
      <>
        {pending && (
          <dialog
            ref={workDialog}
            onCancel={(event) => {
              event.preventDefault();
              cancelPending();
            }}
            className="studio-dialog"
            aria-labelledby="work-dialog-title"
          >
            <form onSubmit={(event) => void submit(event)}>
              <h2 id="work-dialog-title">
                {pending.kind === "import" ? t.importHeading : t.createHeading}
              </h2>
              <p className="studio-dialog-desc">
                {pending.kind === "import" ? t.importDescription : t.createDescription}
              </p>
              <p className="studio-dialog-box selectable break-all text-ink-soft">
                {t.pathLabel}：{pending.path}
              </p>
              <label className="mt-4 block text-[12px] text-ink-soft" htmlFor="work-title">
                {t.titleLabel}
              </label>
              <input
                id="work-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={busy}
                className="studio-dialog-input"
              />
              {error && (
                <p role="alert" className="agent-alert mt-3">
                  {error}
                </p>
              )}
              <div className="studio-dialog-actions">
                <button type="button" className="agent-btn" disabled={busy} onClick={cancelPending}>
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  className="agent-btn-primary"
                  disabled={busy || !title.trim()}
                >
                  {pending.kind === "import" ? t.confirmImport : t.confirmCreate}
                </button>
              </div>
            </form>
          </dialog>
        )}
        {trash && (
          <dialog
            ref={trashDialog}
            aria-labelledby="recent-trash-heading"
            aria-describedby="recent-trash-description"
            onCancel={(event) => {
              event.preventDefault();
              if (!busy) closeTrash();
            }}
            className="studio-dialog"
          >
            <div className="studio-dialog-head">
              <div className="studio-dialog-icon studio-dialog-icon-danger">
                <Trash2 size={17} strokeWidth={1.65} />
              </div>
              <h2 id="recent-trash-heading">{t.deleteHeading}</h2>
            </div>
            <p id="recent-trash-description" className="studio-dialog-desc">
              {t.deleteDescription}
            </p>
            <div className="studio-dialog-box">
              <p className="wrap-anywhere font-medium text-ink">{trash.title}</p>
              <p className="selectable wrap-anywhere text-[11.5px] text-ink-soft">{trash.path}</p>
            </div>
            {trashError && (
              <p role="alert" className="agent-alert mt-3">
                {trashError}
              </p>
            )}
            <div className="studio-dialog-actions">
              <button
                type="button"
                className="agent-btn"
                autoFocus
                disabled={busy}
                onClick={closeTrash}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                className="agent-btn-danger"
                disabled={busy}
                onClick={() => void confirmTrash()}
              >
                {t.confirmDelete}
              </button>
            </div>
          </dialog>
        )}
      </>
    ),
  };
}

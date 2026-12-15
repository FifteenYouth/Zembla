import { usePreferences } from "../settings/store";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { BookOpen, FolderOpen, Plus, Trash2 } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import {
  AppErrorException,
  closeWork,
  createWork,
  importWork,
  openWork,
  recentWorks,
  trashRecentWork,
} from "../../ipc/client";
import type { RecentWorkInfo, WorkInfo } from "../../ipc/bindings";

const t = zhCN.welcome;
type Pending = { kind: "import" | "create"; path: string };
const button =
  "h-8 rounded-sm border border-line bg-bg px-3 text-[13px] text-ink hover:bg-bg-muted disabled:opacity-50";
const primary =
  "h-8 rounded-sm bg-accent px-3 text-[13px] text-white hover:opacity-90 disabled:opacity-50";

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

/** 打开、创建与导入作品。 */
export function Welcome({
  work,
  onWorkChange,
}: {
  work: WorkInfo | null;
  onWorkChange: (work: WorkInfo | null) => void;
}) {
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
    onWorkChange(value);
    setPending(null);
    setNotice(value.recent_saved ? "" : t.recentSaveFailed);
  }
  async function openPath(path: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      opened(await openWork(path));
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
        ...(kind==="create" && usePreferences.getState().prefs.parent_dir ? {defaultPath: usePreferences.getState().prefs.parent_dir}:{}),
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
        opened(await importWork(pending.path, title.trim()));
      } else {
        const path = await createWork(pending.path, title.trim());
        created = true;
        opened(await openWork(path));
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
  async function close() {
    setBusy(true);
    setError("");
    try {
      await closeWork();
      onWorkChange(null);
      setNotice("");
      await refreshRecent();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4 px-8 py-8 text-center">
      {work ? (
        <>
          <p className="text-ink-soft">
            {t.opened}
            {work.read_only ? ` · ${t.readonly}` : ""}
          </p>
          <h1 className="text-[18px] font-medium text-ink">{work.title}</h1>
          <p className="selectable max-w-xl break-all text-ink-faint">{work.path}</p>
          <p className="text-ink-soft">{t.workspacePending}</p>
          <button type="button" className={button} disabled={busy} onClick={() => void close()}>
            {t.closeWork}
          </button>
        </>
      ) : (
        <>
          <div className="w-full max-w-lg text-left">
            <div className="mb-5 flex items-baseline gap-3">
              <span className="font-[family-name:var(--font-mark)] text-[34px] leading-none font-semibold italic">
                <span className="text-accent">{zhCN.app.name[0]}</span>
                {zhCN.app.name.slice(1)}
              </span>
              <span className="tracking-[0.22em] text-ink-soft">{zhCN.app.tagline}</span>
            </div>
            <h1 className="sr-only">{t.heading}</h1>
            <p className="mb-5 text-ink-soft">{t.body}</p>
            <div className="flex gap-2.5">
              <button
                type="button"
                className={`${primary} inline-flex items-center gap-1.5`}
                disabled={busy}
                onClick={() => void chooseFolder("create")}
              >
                <Plus size={15} strokeWidth={1.6} aria-hidden="true" />
                {t.createWork}
              </button>
              <button
                type="button"
                className={`${button} inline-flex items-center gap-1.5`}
                disabled={busy}
                onClick={() => void chooseFolder("open")}
              >
                <FolderOpen size={15} strokeWidth={1.6} aria-hidden="true" />
                {t.openFolder}
              </button>
            </div>
          </div>
          <section className="mt-4 w-full max-w-lg text-left" aria-label={t.recent}>
            <h2 className="mb-2 border-b border-line pb-2 text-[12px] font-semibold text-ink-soft">
              {t.recent}
            </h2>
            {recent.length === 0 ? (
              <p className="py-3 text-ink-soft">{t.noRecent}</p>
            ) : (
              <ul className="max-h-[42vh] space-y-1 overflow-y-auto overscroll-contain p-1">
                {recent.map((item) => (
                  <li
                    key={item.path}
                    className="group flex items-center gap-1 rounded-md bg-bg-subtle/60 hover:bg-bg-subtle focus-within:bg-bg-subtle"
                  >
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void openPath(item.path)}
                      title={item.path}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-3 py-2.5 text-left disabled:opacity-50"
                    >
                      <BookOpen
                        size={17}
                        strokeWidth={1.5}
                        className="shrink-0 text-accent"
                        aria-hidden="true"
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">{item.title}</span>
                        <span className="mt-0.5 block truncate text-[12px] text-ink-soft">
                          {item.path}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`${t.deleteWork}：${item.title}`}
                      title={t.deleteWork}
                      disabled={busy}
                      onClick={() => {
                        setTrash(item);
                        setNotice("");
                        setError("");
                      }}
                      className="mr-2 grid size-8 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                    >
                      <Trash2 aria-hidden="true" size={16} strokeWidth={1.6} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      {notice && (
        <p role="status" className="max-w-xl text-ink-soft">
          {notice}
        </p>
      )}
      {error && !pending && (
        <p role="alert" className="max-w-xl text-danger">
          {error}
        </p>
      )}
      {pending && (
        <dialog
          ref={workDialog}
          onCancel={(event) => {
            event.preventDefault();
            cancelPending();
          }}
          className="m-auto w-full max-w-md rounded-[10px] border border-line bg-bg text-ink shadow-pop backdrop:bg-ink/35"
          aria-labelledby="work-dialog-title"
        >
          <form onSubmit={(event) => void submit(event)} className="p-6 text-left">
            <h2 id="work-dialog-title" className="text-[15px] font-medium">
              {pending.kind === "import" ? t.importHeading : t.createHeading}
            </h2>
            <p className="mt-2 text-ink-soft">
              {pending.kind === "import" ? t.importDescription : t.createDescription}
            </p>
            <p className="selectable mt-3 max-h-28 overflow-auto rounded-sm bg-bg-subtle px-3 py-2 text-[12px] break-all text-ink-soft">
              {t.pathLabel}：{pending.path}
            </p>
            <label className="mt-4 block text-ink-soft" htmlFor="work-title">
              {t.titleLabel}
            </label>
            <input
              id="work-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={busy}
              className="mt-1 h-9 w-full rounded-sm border border-line bg-bg px-2 text-ink"
            />
            {error && (
              <p role="alert" className="mt-2 text-danger">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={cancelPending}>
                {t.cancel}
              </button>
              <button type="submit" className={primary} disabled={busy || !title.trim()}>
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
          className="fixed inset-0 m-auto w-[min(440px,calc(100%-2rem))] rounded-[10px] border border-line bg-bg p-6 text-left text-ink shadow-pop backdrop:bg-ink/35"
        >
          <div className="mb-3 grid size-9 place-items-center rounded-lg bg-danger/10 text-danger">
            <Trash2 size={18} strokeWidth={1.6} />
          </div>
          <h2 id="recent-trash-heading" className="text-[16px] font-semibold">
            {t.deleteHeading}
          </h2>
          <p
            id="recent-trash-description"
            className="mt-2 text-[13px] leading-relaxed text-ink-soft"
          >
            {t.deleteDescription}
          </p>
          <div className="my-4 max-h-40 overflow-auto rounded-md border border-line bg-panel px-3 py-2">
            <p className="wrap-anywhere font-medium">{trash.title}</p>
            <p className="selectable wrap-anywhere text-[12px] text-ink-soft">{trash.path}</p>
          </div>
          {trashError && (
            <p role="alert" className="mb-3 text-[13px] text-danger">
              {trashError}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={button} autoFocus disabled={busy} onClick={closeTrash}>
              {t.cancel}
            </button>
            <button
              type="button"
              className="h-8 rounded-sm bg-danger px-3 text-[13px] text-white disabled:opacity-50"
              disabled={busy}
              onClick={() => void confirmTrash()}
            >
              {t.confirmDelete}
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { zhCN } from "../../i18n/zh-CN";
import {
  AppErrorException,
  closeWork,
  createWork,
  importWork,
  openWork,
  recentWorks,
} from "../../ipc/client";
import type {
  RecentWorkInfo,
  WorkInfo,
  WorkLevelInput,
} from "../../ipc/bindings";

import {
  HIERARCHY_TEMPLATES,
  type TemplateKey,
} from "../preference/templates";

const t = zhCN.welcome;
const defaultImportLevels: WorkLevelInput[] = HIERARCHY_TEMPLATES.volume_chapter;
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

/** 打开、创建与导入作品；正文编辑器尚未接入。 */
export function Welcome({
  work,
  onWorkChange,
}: {
  work: WorkInfo | null;
  onWorkChange: (work: WorkInfo | null) => void;
}) {
  const [recent, setRecent] = useState<RecentWorkInfo[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [title, setTitle] = useState("");
  const [creationType, setCreationType] = useState<"template" | "blank">("template");
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateKey>("volume_chapter");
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
        opened(await importWork(pending.path, title.trim(), defaultImportLevels));
      } else {
        const levels =
          creationType === "blank" ? [] : HIERARCHY_TEMPLATES[selectedTemplate];
        const path = await createWork(pending.path, title.trim(), levels);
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
          <p className="selectable max-w-xl break-all text-ink-faint">
            {work.path}
          </p>
          <p className="text-ink-soft">{t.workspacePending}</p>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => void close()}
          >
            {t.closeWork}
          </button>
        </>
      ) : (
        <>
          <h1 className="text-[15px] font-medium text-ink">{t.heading}</h1>
          <p className="max-w-[42ch] text-ink-soft">{t.body}</p>
          <div className="flex gap-2">
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => void chooseFolder("open")}
            >
              {t.openFolder}
            </button>
            <button
              type="button"
              className={primary}
              disabled={busy}
              onClick={() => void chooseFolder("create")}
            >
              {t.createWork}
            </button>
          </div>
          <section
            className="mt-4 w-full max-w-lg text-left"
            aria-label={t.recent}
          >
            <h2 className="mb-2 font-medium text-ink-soft">{t.recent}</h2>
            {recent.length === 0 ? (
              <p className="text-ink-faint">{t.noRecent}</p>
            ) : (
              <ul className="space-y-1">
                {recent.map((item) => (
                  <li key={item.path}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void openPath(item.path)}
                      className="w-full rounded-sm border border-line px-3 py-2 text-left hover:bg-bg-muted disabled:opacity-50"
                    >
                      <span className="block text-ink">{item.title}</span>
                      <span className="block break-all text-[11px] text-ink-faint">
                        {item.path}
                      </span>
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
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="work-dialog-title"
        >
          <form
            onSubmit={(event) => void submit(event)}
            className="w-full max-w-md rounded-lg border border-line bg-bg p-6 text-left shadow-pop"
          >
            <h2 id="work-dialog-title" className="text-[15px] font-medium">
              {pending.kind === "import" ? t.importHeading : t.createHeading}
            </h2>
            <p className="mt-2 text-ink-soft">
              {pending.kind === "import"
                ? t.importDescription
                : t.createDescription}
            </p>
            <p className="selectable mt-3 break-all text-[11px] text-ink-faint">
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
            {pending.kind === "create" && (
              <div className="mt-4">
                <span className="block text-ink-soft">{t.creationType}</span>
                <div className="mt-1.5 flex gap-4 text-[13px]">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="creation-type"
                      value="template"
                      checked={creationType === "template"}
                      onChange={() => setCreationType("template")}
                      disabled={busy}
                    />
                    <span>{t.templateCreation}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="creation-type"
                      value="blank"
                      checked={creationType === "blank"}
                      onChange={() => setCreationType("blank")}
                      disabled={busy}
                    />
                    <span>{t.blankCreation}</span>
                  </label>
                </div>
                {creationType === "template" ? (
                  <div className="mt-3">
                    <label
                      className="block text-xs text-ink-soft"
                      htmlFor="template-select"
                    >
                      {t.templateLabel}
                    </label>
                    <select
                      id="template-select"
                      value={selectedTemplate}
                      onChange={(e) =>
                        setSelectedTemplate(e.target.value as TemplateKey)
                      }
                      disabled={busy}
                      className="mt-1 h-8 w-full rounded-sm border border-line bg-bg px-2 text-[13px] text-ink"
                    >
                      <option value="volume_act_chapter">
                        {t.templates.volume_act_chapter}
                      </option>
                      <option value="volume_chapter">
                        {t.templates.volume_chapter}
                      </option>
                      <option value="part_act_chapter">
                        {t.templates.part_act_chapter}
                      </option>
                      <option value="chapter_only">
                        {t.templates.chapter_only}
                      </option>
                    </select>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-ink-faint">{t.blankHint}</p>
                )}
              </div>
            )}
            {error && (
              <p role="alert" className="mt-2 text-danger">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => {
                  setPending(null);
                  setError("");
                }}
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                className={primary}
                disabled={busy || !title.trim()}
              >
                {pending.kind === "import" ? t.confirmImport : t.confirmCreate}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

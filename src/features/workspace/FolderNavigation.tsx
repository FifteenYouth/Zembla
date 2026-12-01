import { useEffect, useState, type FormEvent } from "react";
import { FileText, Folder, Plus } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { listWorkFolders, type WorkFolder, type WorkFolderId } from "../../ipc/client";

const t = zhCN.workFolders;
const navigationItems = [
  { id: "outline", label: t.vague, accessibleLabel: t.vagueLabel, Icon: VagueIcon },
  { id: "manuscript", label: t.folders.manuscript, Icon: FileText },
  { id: "entry", label: t.folders.entry, Icon: Folder },
  { id: "material", label: t.folders.material, Icon: Folder },
  { id: "guide", label: t.folders.guide, Icon: Folder },
  { id: "board", label: t.folders.board, Icon: Folder },
] satisfies Array<{
  id: WorkFolderId;
  label: string;
  accessibleLabel?: string;
  Icon: typeof Folder | typeof VagueIcon;
}>;

function VagueIcon({ size, strokeWidth }: { size: number; strokeWidth: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    >
      <path d="M4 5.5h16M8 12h12M12 18.5h8" />
    </svg>
  );
}

interface FolderNavigationProps {
  selected: WorkFolderId;
  onSelect: (folder: WorkFolderId) => Promise<boolean>;
  activePath: string | null;
  visible: boolean;
  revision: number;
  readOnly: boolean;
  canEditFiles: boolean;
  onOpen: (path: string) => Promise<void>;
  onCreate: (folder: WorkFolderId, title: string) => Promise<void>;
}

function useWorkFolders(revision: number) {
  const [folders, setFolders] = useState<WorkFolder[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    void listWorkFolders().then(
      (next) => {
        if (!current) return;
        setError("");
        setFolders(next);
      },
      (err: unknown) => {
        if (!current) return;
        setError(err instanceof Error ? err.message : t.loadFailed);
      },
    );
    return () => {
      current = false;
    };
  }, [revision, retry]);

  return { folders, error, retry: () => setRetry((n) => n + 1) };
}

export function FolderNavigation({
  selected,
  onSelect,
  activePath,
  visible,
  revision,
  readOnly,
  canEditFiles,
  onOpen,
  onCreate,
}: FolderNavigationProps) {
  const [draftTitle, setDraftTitle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const { folders, error, retry } = useWorkFolders(revision);
  const files = folders?.find((folder) => folder.id === selected)?.files ?? [];

  async function submitDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = draftTitle?.trim();
    if (!title || creating || readOnly || !canEditFiles) return;
    setCreating(true);
    setCreateError("");
    try {
      await onCreate(selected, title);
      setDraftTitle(null);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t.createFailed);
    } finally {
      setCreating(false);
    }
  }

  if (!visible) return null;

  const FileRow = canEditFiles ? "button" : "span";

  return (
    <aside className="flex w-[264px] shrink-0 flex-col border-r border-line bg-panel">
      <nav aria-label={t.navigation} className="grid grid-cols-2 gap-1 border-b border-line p-3">
        {navigationItems.map(({ id, label, accessibleLabel, Icon }) => (
          <button
            key={id}
            type="button"
            aria-label={accessibleLabel}
            title={accessibleLabel}
            aria-pressed={id === selected}
            disabled={creating}
            onClick={() => {
              void onSelect(id).then((changed) => {
                if (changed) {
                  setDraftTitle(null);
                  setCreateError("");
                }
              });
            }}
            className={`flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] ${
              id === selected
                ? "bg-accent-soft font-semibold text-accent"
                : "text-ink-soft hover:bg-row-hover"
            }`}
          >
            <Icon aria-hidden="true" size={16} strokeWidth={1.5} />
            {label}
          </button>
        ))}
      </nav>
      {canEditFiles && !readOnly && folders && (
        <div className="border-b border-line px-3 py-2">
          {draftTitle === null ? (
            <button
              type="button"
              onClick={() => setDraftTitle("")}
              className="flex items-center gap-2 rounded-sm px-2 py-1 text-[13px] text-accent hover:bg-row-hover"
            >
              <Plus aria-hidden="true" size={14} strokeWidth={1.5} />
              {t.create}
            </button>
          ) : (
            <form onSubmit={(event) => void submitDraft(event)}>
              <label htmlFor="draft-title" className="block text-[12px] text-ink-soft">
                {t.draftTitle}
              </label>
              <input
                id="draft-title"
                value={draftTitle}
                disabled={creating}
                onChange={(event) => setDraftTitle(event.target.value)}
                className="mt-1 h-8 w-full rounded-sm border border-line bg-bg px-2 text-[13px] text-ink"
              />
              {createError && (
                <p role="alert" className="mt-2 text-[12px] text-danger">
                  {createError}
                </p>
              )}
              <div className="mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => {
                    setDraftTitle(null);
                    setCreateError("");
                  }}
                  className="h-7 rounded-sm px-2 text-[12px] text-ink-soft hover:bg-row-hover"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={creating || !draftTitle.trim()}
                  className="h-7 rounded-sm bg-accent px-3 text-[12px] text-white disabled:opacity-50"
                >
                  {t.confirmCreate}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {error ? (
          <div className="px-2 py-1 text-[12px]">
            <p role="alert" className="text-danger">
              {error}
            </p>
            <button type="button" className="mt-2 text-accent" onClick={retry}>
              {t.retry}
            </button>
          </div>
        ) : folders === null || files.length === 0 ? (
          <p className="px-2 py-1 text-[12px] text-ink-soft">{folders ? t.empty : t.loading}</p>
        ) : (
          <ul aria-label={t.folders[selected]} className="space-y-0.5">
            {files.map((path) => (
              <li key={path} title={path}>
                <FileRow
                  type={canEditFiles ? "button" : undefined}
                  aria-label={canEditFiles ? path : undefined}
                  aria-current={path === activePath ? "true" : undefined}
                  onClick={canEditFiles ? () => void onOpen(path) : undefined}
                  className={`flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left ${
                    path === activePath ? "bg-accent-soft text-accent" : "text-ink"
                  } ${canEditFiles && path !== activePath ? "hover:bg-row-hover" : ""}`}
                >
                  <FileText
                    aria-hidden="true"
                    size={14}
                    strokeWidth={1.5}
                    className="mt-0.5 shrink-0"
                  />
                  <span className="min-w-0 break-all text-[13px]">
                    {path.slice(path.lastIndexOf("/") + 1)}
                    {path.indexOf("/") !== path.lastIndexOf("/") && (
                      <span className="block text-[11px] text-ink-soft">
                        {path.slice(path.indexOf("/") + 1, path.lastIndexOf("/"))}
                      </span>
                    )}
                  </span>
                </FileRow>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

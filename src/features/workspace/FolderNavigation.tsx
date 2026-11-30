import { useEffect, useState } from "react";
import { FileText, Folder } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { listWorkFolders, type WorkFolder, type WorkFolderId } from "../../ipc/client";

const t = zhCN.workFolders;

interface FolderNavigationProps {
  activePath: string | null;
  visible: boolean;
  revision: number;
  onOpen: (path: string) => Promise<void>;
}

export function FolderNavigation({ activePath, visible, revision, onOpen }: FolderNavigationProps) {
  const [selected, setSelected] = useState<WorkFolderId>("outline");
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

  const files = folders?.find((folder) => folder.id === selected)?.files ?? [];

  if (!visible) return null;

  return (
    <aside className="flex w-[264px] shrink-0 flex-col border-r border-line bg-panel">
      <nav aria-label={t.navigation} className="grid grid-cols-2 gap-1 border-b border-line p-3">
        {Object.entries(t.folders).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === selected}
            onClick={() => {
              const folder = folders?.find((item) => item.id === id);
              if (folder) setSelected(folder.id);
            }}
            className={`flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px] ${
              id === selected
                ? "bg-accent-soft font-semibold text-accent"
                : "text-ink-soft hover:bg-row-hover"
            }`}
          >
            <Folder aria-hidden="true" size={14} strokeWidth={1.5} />
            {label}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {error ? (
          <div className="px-2 py-1 text-[12px]">
            <p role="alert" className="text-danger">
              {error}
            </p>
            <button
              type="button"
              className="mt-2 text-accent"
              onClick={() => setRetry((n) => n + 1)}
            >
              {t.retry}
            </button>
          </div>
        ) : folders === null || files.length === 0 ? (
          <p className="px-2 py-1 text-[12px] text-ink-soft">{folders ? t.empty : t.loading}</p>
        ) : (
          <ul aria-label={t.folders[selected]} className="space-y-0.5">
            {files.map((path) => (
              <li key={path}>
                <button
                  type="button"
                  aria-label={path}
                  aria-current={path === activePath ? "true" : undefined}
                  title={path}
                  onClick={() => void onOpen(path)}
                  className={`flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left ${
                    path === activePath
                      ? "bg-accent-soft text-accent"
                      : "text-ink hover:bg-row-hover"
                  }`}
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
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

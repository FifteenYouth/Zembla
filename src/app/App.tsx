import { useEffect, useState } from "react";
import { PanelLeft } from "lucide-react";
import { TitleBar } from "./TitleBar";
import { StatusBar } from "./StatusBar";
import { Welcome } from "../features/welcome/Welcome";
import { FileTree } from "../features/tree/FileTree";
import { useTreeStore } from "../features/tree/store";
import { zhCN } from "../i18n/zh-CN";
import { closeWork } from "../ipc/client";
import type { WorkInfo } from "../ipc/bindings";

const tw = zhCN.workspace;
const tt = zhCN.tree;

/** 应用外壳：未打开作品时显示欢迎页，打开后显示左侧文件树与主工作区。 */
export function App() {
  const [work, setWork] = useState<WorkInfo | null>(null);
  const [closing, setClosing] = useState(false);

  const selectedLabel = useTreeStore((s) => s.selectedLabel);
  const selectedPath = useTreeStore((s) => s.selectedPath);
  const selectedTarget = useTreeStore((s) => s.selectedTarget);
  const selectedStatus = useTreeStore((s) => s.selectedStatus);
  const sidebarVisible = useTreeStore((s) => s.sidebarVisible);
  const loadTree = useTreeStore((s) => s.loadTree);
  const clearTree = useTreeStore((s) => s.clearTree);
  const toggleSidebar = useTreeStore((s) => s.toggleSidebar);

  useEffect(() => {
    if (work) {
      void loadTree();
    } else {
      clearTree();
    }
  }, [work, loadTree, clearTree]);

  useEffect(() => {
    if (!work) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.ctrlKey || event.metaKey) && event.key === "\\") {
        event.preventDefault();
        toggleSidebar();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [work, toggleSidebar]);

  async function onCloseWork() {
    if (closing) return;
    setClosing(true);
    try {
      await closeWork();
      clearTree();
      setWork(null);
    } finally {
      setClosing(false);
    }
  }

  const viewLabel =
    selectedTarget === "outline"
      ? tw.outlineView
      : selectedTarget === "manuscript"
        ? tw.manuscriptView
        : tw.fileView;

  return (
    <div className="flex h-full flex-col">
      <TitleBar workTitle={work?.title} activeLabel={selectedLabel} />

      {work ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <FileTree />
          <main className="flex min-w-0 flex-1 flex-col bg-bg">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-6 text-[12px] text-ink-soft">
              <div className="flex min-w-0 items-center gap-2.5">
                <button
                  type="button"
                  title={tt.toggleSidebar}
                  aria-label={tt.toggleSidebar}
                  aria-pressed={sidebarVisible}
                  onClick={toggleSidebar}
                  className="flex h-6 w-6 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink"
                >
                  <PanelLeft size={15} strokeWidth={1.5} />
                </button>
                <span className="truncate font-medium text-ink">{selectedLabel ?? work.title}</span>
                {selectedLabel && (
                  <span className="rounded-sm bg-bg-subtle px-1.5 py-0.5 text-[11px] text-ink-soft">
                    {viewLabel}
                  </span>
                )}
                {selectedStatus && (
                  <span className="text-[11px] text-ink-faint">
                    {tt.statusLabels[selectedStatus]}
                  </span>
                )}
                {work.read_only && <span className="text-[11px] text-accent">{tw.readonly}</span>}
              </div>

              <button
                type="button"
                disabled={closing}
                onClick={() => void onCloseWork()}
                className="h-7 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50"
              >
                {tw.closeWork}
              </button>
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8 py-12">
              <div className="w-full max-w-[68ch] text-left">
                {selectedLabel ? (
                  <>
                    <h1 className="text-[20px] font-semibold text-ink">{selectedLabel}</h1>
                    {selectedPath ? (
                      <p className="selectable mt-2 text-[12px] text-ink-faint">{selectedPath}</p>
                    ) : (
                      <p className="mt-2 text-[13px] text-ink-soft">
                        {selectedTarget === "manuscript" ? tw.missingManuscript : tw.missingOutline}
                      </p>
                    )}
                    <p className="mt-4 text-[13px] text-ink-soft">{tw.editorPending}</p>
                  </>
                ) : (
                  <p className="text-[13px] text-ink-soft">{tw.selectPrompt}</p>
                )}
              </div>
            </div>
          </main>
        </div>
      ) : (
        <main className="min-h-0 flex-1 overflow-auto">
          <Welcome work={work} onWorkChange={setWork} />
        </main>
      )}

      <StatusBar workTitle={work?.title} selectedPath={selectedPath} />
    </div>
  );
}

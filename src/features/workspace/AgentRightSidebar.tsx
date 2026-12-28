import { useEffect, useState } from "react";
import { AtSign, Copy, FileText, Files, GitFork, ListChecks, Search } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { openPapyrus, usePapyrus, type Child } from "../agent/papyrus";
import { FileAreaContextMenu } from "./file-area-context-menu";
import { entryName } from "./file-tree-paths";

const t = zhCN.studio;
const tc = t.contextMenu;
const tr = t.agentRight;

export function AgentRightSidebar({
  workId,
  files,
  paths,
  review,
  activePath,
  readOnly = false,
  open,
  onReferenceFile,
  onChild,
}: {
  workId: string;
  files: string[];
  paths: string[];
  review: () => void;
  activePath: string | null;
  readOnly?: boolean;
  open: (path: string) => void;
  onReferenceFile?: (path: string) => void;
  onChild: (node: Child) => void;
}) {
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; trigger: HTMLElement; path: string }>();
  const { nodes, error } = usePapyrus(workId);
  useEffect(() => {
    void openPapyrus(workId);
  }, [workId]);
  const filtered = files.filter((path) => path.toLowerCase().includes(query.trim().toLowerCase()));

  function file(path: string) {
    return (
      <button
        type="button"
        key={path}
        title={path}
        onClick={() => open(path)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY, trigger: e.currentTarget, path });
        }}
      >
        <FileText />
        <span>{entryName(path)}</span>
      </button>
    );
  }

  return (
    <>
      <aside className="agent-inspector studio-list">
        <label>
          <Search />
          <input
            placeholder={tr.searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <details open>
          <summary>
            <ListChecks />
            {tr.review}
            <small>{paths.length}</small>
          </summary>
          {paths.length ? (
            paths.map((path) => (
              <button key={path} onClick={review} title={t.openChanges}>
                <FileText />
                <span>{path}</span>
              </button>
            ))
          ) : (
            <p>{t.noChanges}</p>
          )}
        </details>
        <details open>
          <summary>
            <GitFork />
            {tr.subagentsSection}
            <small>{nodes.length}</small>
          </summary>
          {error && <p role="alert">{error}</p>}
          {nodes.length ? (
            nodes.map((node) => (
              <button key={node.id} title={node.task} onClick={() => onChild(node)}>
                <span>{node.name}</span>
                <small>{zhCN.agent.papyrus.status[node.status]}</small>
              </button>
            ))
          ) : (
            <p>{t.noTasks}</p>
          )}
        </details>
        <details open>
          <summary>
            <FileText />
            {tr.currentDoc}
          </summary>
          {activePath ? file(activePath) : <p>{tr.noActiveDoc}</p>}
        </details>
        <details open>
          <summary>
            <Files />
            {tr.filesSection}
            <small>{filtered.length}</small>
          </summary>
          {filtered.length ? filtered.map(file) : <p>{tr.noMatch}</p>}
        </details>
      </aside>
      {menu && (
        <FileAreaContextMenu
          x={menu.x}
          y={menu.y}
          trigger={menu.trigger}
          label={tc.resourceMenu}
          onClose={() => setMenu(undefined)}
          actions={[
            {
              label: tc.openFile,
              Icon: FileText,
              run: () => open(menu.path),
            },
            ...(onReferenceFile && !readOnly
              ? [
                  {
                    label: tc.referenceInAgent,
                    Icon: AtSign,
                    run: () => onReferenceFile(menu.path),
                  },
                ]
              : []),
            {
              label: tc.copyPath,
              Icon: Copy,
              run: () => {
                void navigator.clipboard?.writeText(menu.path).catch(() => {});
              },
            },
          ]}
        />
      )}
    </>
  );
}
